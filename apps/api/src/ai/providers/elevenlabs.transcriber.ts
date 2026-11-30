import type {
  SpeechToText,
  TranscribeInput,
  TranscribeResult,
  TranscriptSegment,
} from './llm-provider.interface';

/** One item of ElevenLabs' `words` array. */
interface ElevenWord {
  text?: string;
  start?: number;
  end?: number;
  type?: 'word' | 'spacing' | 'audio_event' | string;
  speaker_id?: string | null;
}

interface ElevenResponse {
  language_code?: string;
  text?: string;
  words?: ElevenWord[];
}

/** Error shaped like the vendor SDK errors (`status`, `headers`) so the jobs' retry / reason mapping works. */
function httpError(status: number, headers: Headers, body: string): Error {
  return Object.assign(new Error(`elevenlabs_${status}: ${body.slice(0, 300)}`), { status, headers });
}

/**
 * ElevenLabs Speech-to-Text (Scribe): `POST /v1/speech-to-text`, multipart
 * `file` + `model_id`, `xi-api-key` header. Word timestamps (+ speaker ids
 * from diarisation) are grouped into sentence-sized {@link TranscriptSegment}s.
 * Handles Russian / Uzbek / Kazakh well and takes much larger files than
 * Whisper; the analysis job still sends ≤ 24 MB chunks.
 *
 * `ELEVENLABS_API_URL` overrides the origin (tests use a fake server).
 */
export class ElevenLabsTranscriber implements SpeechToText {
  readonly name = 'elevenlabs';

  constructor(
    private readonly apiKey: string,
    private readonly model = 'scribe_v1',
    private readonly baseUrl = 'https://api.elevenlabs.io',
  ) {}

  async transcribe(input: TranscribeInput): Promise<TranscribeResult> {
    if (input.audio.length === 0) return { text: '', segments: [], durationSec: 0, language: null };
    const form = new FormData();
    form.append(
      'file',
      new Blob([new Uint8Array(input.audio)], { type: input.mimeType }),
      input.fileName,
    );
    form.append('model_id', this.model);
    form.append('timestamps_granularity', 'word');
    form.append('diarize', 'true');
    form.append('tag_audio_events', 'false');
    if (input.language) form.append('language_code', input.language);

    const timeout = AbortSignal.timeout(15 * 60_000);
    const signal = input.signal ? AbortSignal.any([input.signal, timeout]) : timeout;
    const res = await fetch(`${this.baseUrl.replace(/\/+$/, '')}/v1/speech-to-text`, {
      method: 'POST',
      headers: { 'xi-api-key': this.apiKey },
      body: form,
      signal,
    });
    if (!res.ok) {
      throw httpError(res.status, res.headers, await res.text().catch(() => ''));
    }
    const body = (await res.json()) as ElevenResponse;
    const segments = groupWords(body.words ?? []);
    const text = (body.text ?? segments.map((s) => s.text).join(' ')).trim();
    const lastEnd = segments.at(-1)?.end;
    return {
      text,
      segments: segments.length ? segments : text ? [{ start: 0, end: 0, text }] : [],
      durationSec: lastEnd != null ? Math.round(lastEnd) : null,
      language: body.language_code ?? null,
    };
  }
}

/**
 * Words → segments: a new segment starts on a speaker change, after a pause
 * longer than 1.2 s, after a sentence end once the segment is ≥ 3 s long, or
 * when it reaches 15 s.
 */
export function groupWords(words: ElevenWord[]): TranscriptSegment[] {
  const out: TranscriptSegment[] = [];
  let cur: { start: number; end: number; parts: string[]; speaker?: string } | null = null;
  const push = () => {
    if (!cur) return;
    const text = cur.parts.join('').replace(/\s+/g, ' ').trim();
    if (text) {
      out.push({
        start: cur.start,
        end: cur.end,
        text,
        ...(cur.speaker ? { speaker: cur.speaker } : {}),
      });
    }
    cur = null;
  };
  for (const w of words) {
    if (w.type === 'audio_event') continue;
    const t = w.text ?? '';
    if (w.type === 'spacing') {
      if (cur) cur.parts.push(t || ' ');
      continue;
    }
    const start = Number(w.start) || 0;
    const end = Number(w.end) || start;
    const speaker = w.speaker_id ? shortSpeaker(w.speaker_id) : undefined;
    if (cur) {
      const c: { start: number; end: number; parts: string[]; speaker?: string } = cur;
      const pause = start - c.end;
      const long = end - c.start;
      const sentenceEnd = /[.!?…]["»)]?\s*$/.test(c.parts.join('').trim());
      if (
        (speaker && c.speaker && speaker !== c.speaker) ||
        pause > 1.2 ||
        long > 15 ||
        (sentenceEnd && end - c.start > 3)
      ) {
        push();
      }
    }
    if (!cur) cur = { start, end, parts: [], speaker };
    const c2: { start: number; end: number; parts: string[]; speaker?: string } = cur;
    if (c2.parts.length && !/\s$/.test(c2.parts[c2.parts.length - 1]!)) c2.parts.push(' ');
    c2.parts.push(t);
    c2.end = end;
  }
  push();
  return out;
}

/** `speaker_0` → `S1`. */
function shortSpeaker(id: string): string {
  const m = /(\d+)\s*$/.exec(id);
  return m ? `S${Number(m[1]) + 1}` : id.slice(0, 8);
}
