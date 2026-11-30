import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import OpenAI from 'openai';

import { GroqWhisperTranscriber } from './groq-whisper.transcriber';

import type {
  ChatMessage,
  LlmProvider,
  LlmStreamOptions,
  SpeechToText,
  TranscribeInput,
  TranscribeResult,
} from './llm-provider.interface';

/**
 * Groq LLM provider.
 *
 * Groq exposes an OpenAI-compatible REST API, so we reuse the official `openai`
 * SDK with a different `baseURL`. The `GROQ_API_KEY` is read from config on the
 * server only and never leaves the backend (CLAUDE.md hard rule #4).
 */
@Injectable()
export class GroqProvider implements LlmProvider {
  readonly name = 'groq';
  private readonly logger = new Logger(GroqProvider.name);
  private readonly client: OpenAI;
  private readonly defaultModel: string;
  private readonly transcriber: SpeechToText;

  constructor(
    private readonly config: ConfigService,
    transcriber?: SpeechToText | null,
  ) {
    // .trim(): a secret set via `echo "$key" | secrets:set` (rather than
    // `printf '%s'`) picks up a trailing newline that Secret Manager stores
    // verbatim — the key still "looks right" everywhere (length off by one
    // is easy to miss) but every request fails, since a raw \n in a header
    // value gets rejected outright by fetch/undici with "not a legal HTTP
    // header value". Cheap insurance against that class of mistake.
    const apiKey = (this.config.get<string>('GROQ_API_KEY') ?? '').trim();
    if (!apiKey) {
      // Don't crash boot — fail loudly only when a call is actually attempted.
      this.logger.warn(
        'GROQ_API_KEY is not set; AI calls will fail until it is configured.',
      );
    }
    this.client = new OpenAI({
      apiKey,
      baseURL: 'https://api.groq.com/openai/v1',
    });
    // `llama-3.3-70b-versatile` (the previous default) has been retired from
    // Groq's catalog — GET /openai/v1/models no longer lists it, and every
    // completion call 404s with "model_not_found". Verified against the
    // live API on 2026-08-29 that `openai/gpt-oss-120b` is available and
    // produces well-formed Russian JSON output for this app's block-
    // generation prompts.
    this.defaultModel =
      this.config.get<string>('GROQ_MODEL') ?? 'openai/gpt-oss-120b';
    // Whisper on Groq: the turbo model is ~8× cheaper than large-v3 and
    // handles Russian / Uzbek / Kazakh lessons well.
    this.transcriber =
      transcriber ??
      new GroqWhisperTranscriber(
        apiKey,
        this.config.get<string>('GROQ_TRANSCRIBE_MODEL') ?? 'whisper-large-v3-turbo',
      );
  }

  /** Stream completion tokens as they are generated. */
  async *stream(
    messages: ChatMessage[],
    opts?: LlmStreamOptions,
  ): AsyncIterable<string> {
    const res = await this.client.chat.completions.create(
      {
        model: opts?.model ?? this.defaultModel,
        temperature: opts?.temperature ?? 0.4,
        max_tokens: opts?.maxTokens,
        messages,
        stream: true,
      },
      { signal: opts?.signal },
    );

    for await (const chunk of res) {
      const delta = chunk.choices[0]?.delta?.content;
      if (delta) {
        yield delta;
      }
    }
  }

  /** Non-streaming completion — returns the full assistant message text. */
  async complete(
    messages: ChatMessage[],
    opts?: LlmStreamOptions,
  ): Promise<string> {
    const res = await this.client.chat.completions.create(
      {
        model: opts?.model ?? this.defaultModel,
        temperature: opts?.temperature ?? 0.2,
        max_tokens: opts?.maxTokens,
        messages,
        stream: false,
      },
      { signal: opts?.signal },
    );

    return res.choices[0]?.message?.content ?? '';
  }

  get transcriberName(): string {
    return this.transcriber.name;
  }

  /**
   * Speech-to-text: the configured transcriber (ElevenLabs when
   * ELEVENLABS_API_KEY is set), otherwise Groq's own Whisper.
   */
  async transcribe(input: TranscribeInput): Promise<TranscribeResult> {
    return this.transcriber.transcribe(input);
  }
}
