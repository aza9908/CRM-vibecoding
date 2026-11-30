import OpenAI, { toFile } from 'openai';

import type { SpeechToText, TranscribeInput, TranscribeResult } from './llm-provider.interface';

/**
 * Speech-to-text through Groq's OpenAI-compatible `/audio/transcriptions`
 * (Whisper). `verbose_json` returns segment timestamps. The endpoint accepts
 * files up to 25 MB — the analysis job sends ≤ 24 MB chunks.
 */
export class GroqWhisperTranscriber implements SpeechToText {
  readonly name = 'groq-whisper';
  private readonly client: OpenAI;

  constructor(
    apiKey: string,
    private readonly model = 'whisper-large-v3-turbo',
    baseURL = 'https://api.groq.com/openai/v1',
  ) {
    this.client = new OpenAI({ apiKey, baseURL });
  }

  async transcribe(input: TranscribeInput): Promise<TranscribeResult> {
    const file = await toFile(input.audio, input.fileName, { type: input.mimeType });
    const res = (await this.client.audio.transcriptions.create(
      {
        file,
        model: this.model,
        response_format: 'verbose_json',
        temperature: 0,
        ...(input.language ? { language: input.language } : {}),
      },
      { signal: input.signal, timeout: 10 * 60_000 },
    )) as unknown as {
      text?: string;
      duration?: number;
      language?: string;
      segments?: { start?: number; end?: number; text?: string }[];
    };
    const segments = (res.segments ?? [])
      .map((s) => ({
        start: Number(s.start) || 0,
        end: Number(s.end) || 0,
        text: (s.text ?? '').trim(),
      }))
      .filter((s) => s.text.length > 0);
    return {
      text: (res.text ?? '').trim(),
      segments,
      durationSec: typeof res.duration === 'number' ? Math.round(res.duration) : null,
      language: res.language ?? null,
    };
  }
}
