import { Logger } from '@nestjs/common';
import Anthropic from '@anthropic-ai/sdk';
import type { UsageSink } from './ai-budget';

import {
  FAST_LLM_TASKS,
  LlmOutputError,
  type ChatMessage,
  type LlmProvider,
  type LlmStreamOptions,
  type SpeechToText,
  type TranscribeInput,
  type TranscribeResult,
} from './llm-provider.interface';

export interface ClaudeProviderOptions {
  apiKey: string;
  /** Model for reports and chat (default `claude-opus-5-5`, env ANTHROPIC_MODEL). */
  model?: string;
  /** Cheaper model for high-volume calls (default `claude-haiku-5-5`, env ANTHROPIC_FAST_MODEL). */
  fastModel?: string;
  /** Floor for `max_tokens` (thinking counts toward it on current models). */
  maxTokens?: number;
  /** Tests point the SDK at a fake server (env ANTHROPIC_BASE_URL). */
  baseURL?: string;
  /** Server-side refusal fallback (`fallbacks: "default"`), off with ANTHROPIC_FALLBACKS=off. */
  fallbacks?: boolean;
}

const FALLBACK_BETA = 'server-side-fallback-2026-07-01';

/**
 * Claude (Anthropic Messages API) through the official `@anthropic-ai/sdk`.
 *
 * - Every call streams and waits for `finalMessage()`, so long reports never
 *   hit an HTTP timeout; `max_tokens` is at least ~16 000 because adaptive
 *   thinking (always on for Opus 5.5) is counted inside it.
 * - No `temperature`: current Claude models reject sampling parameters, so
 *   the callers' temperature hints are ignored here.
 * - `stop_reason` is checked: a refusal or an answer cut by `max_tokens`
 *   throws {@link LlmOutputError} (`llm_refused` / `llm_truncated`); HTTP
 *   errors keep the SDK's `status` so the jobs map them to `llm_*` codes.
 * - Calls marked as cheap ({@link FAST_LLM_TASKS} or `tier: 'fast'`) go to
 *   the fast model (Haiku).
 * - Claude has no speech-to-text: `transcribe()` delegates to the configured
 *   {@link SpeechToText} (ElevenLabs or Groq Whisper).
 *
 * The API key lives only on the server (CLAUDE.md hard rule #4).
 */
export class ClaudeProvider implements LlmProvider {
  readonly name = 'claude';
  private readonly logger = new Logger(ClaudeProvider.name);
  private readonly client: Anthropic;
  readonly model: string;
  readonly fastModel: string;
  private readonly maxTokens: number;
  private readonly fallbacks: boolean;
  private usageSink: UsageSink | null = null;

  constructor(
    opts: ClaudeProviderOptions,
    private readonly transcriber: SpeechToText | null,
  ) {
    if (!opts.apiKey) {
      this.logger.warn('ANTHROPIC_API_KEY is not set; Claude calls will fail until it is configured.');
    }
    this.client = new Anthropic({
      // A placeholder keeps boot working without a key; calls then fail with 401.
      apiKey: opts.apiKey || 'not-configured',
      ...(opts.baseURL ? { baseURL: opts.baseURL } : {}),
      maxRetries: 2,
      timeout: 15 * 60_000,
    });
    this.model = opts.model || 'claude-opus-5-5';
    this.fastModel = opts.fastModel || 'claude-haiku-5-5';
    this.maxTokens = Math.max(1024, opts.maxTokens ?? 16_000);
    this.fallbacks = opts.fallbacks ?? true;
  }

  get transcriberName(): string {
    return this.transcriber?.name ?? 'none';
  }

  /** Which model a call goes to: explicit model > fast tier / fast marker > default. */
  private pickModel(messages: ChatMessage[], opts?: LlmStreamOptions): string {
    if (opts?.model) return opts.model;
    if (opts?.tier === 'fast') return this.fastModel;
    if (opts?.tier !== 'default') {
      const system = messages.find((m) => m.role === 'system')?.content ?? '';
      if (FAST_LLM_TASKS.some((marker) => system.includes(marker))) return this.fastModel;
    }
    return this.model;
  }

  /** Our OpenAI-style turns → Messages API `system` + alternating turns. */
  private toRequest(messages: ChatMessage[], opts?: LlmStreamOptions) {
    const model = this.pickModel(messages, opts);
    const system = messages
      .filter((m) => m.role === 'system')
      .map((m) => m.content)
      .join('\n\n');
    const turns: Anthropic.Beta.BetaMessageParam[] = [];
    for (const m of messages) {
      if (m.role === 'system') continue;
      const last = turns.at(-1);
      if (last && last.role === m.role && typeof last.content === 'string') {
        last.content = `${last.content}\n\n${m.content}`;
      } else {
        turns.push({ role: m.role, content: m.content });
      }
    }
    // Prefill is not supported: the conversation must end on a user turn.
    if (turns.length === 0 || turns.at(-1)!.role !== 'user') {
      turns.push({ role: 'user', content: 'Continue.' });
    }
    // Server-side refusal fallback exists for Opus/Sonnet-class models, not Haiku.
    const withFallback = this.fallbacks && !/haiku/i.test(model);
    const body: Anthropic.Beta.Messages.MessageCreateParamsNonStreaming = {
      model,
      max_tokens: Math.max(this.maxTokens, opts?.maxTokens ?? 0),
      messages: turns,
      ...(system ? { system } : {}),
      ...(withFallback ? { betas: [FALLBACK_BETA], fallbacks: 'default' as const } : {}),
    };
    return body;
  }

  private check(message: Anthropic.Beta.BetaMessage): void {
    if (message.stop_reason === 'refusal') {
      const category = (message as { stop_details?: { category?: string | null } | null }).stop_details
        ?.category;
      throw new LlmOutputError('llm_refused', `Claude declined the request${category ? ` (${category})` : ''}`);
    }
    if (message.stop_reason === 'max_tokens') {
      throw new LlmOutputError('llm_truncated', 'Claude answer was cut by max_tokens');
    }
  }

  private textOf(message: Anthropic.Beta.BetaMessage): string {
    return message.content
      .map((b) => (b.type === 'text' ? b.text : ''))
      .join('')
      .trim();
  }

  /** Receives the billed tokens of every call (the spending limit). */
  setUsageSink(sink: UsageSink): void {
    this.usageSink = sink;
  }

  private report(message: Anthropic.Beta.BetaMessage): void {
    const u = message.usage;
    if (!u || !this.usageSink) return;
    const input =
      (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0);
    this.usageSink(message.model, input, u.output_tokens ?? 0);
  }

  async complete(messages: ChatMessage[], opts?: LlmStreamOptions): Promise<string> {
    const body = this.toRequest(messages, opts);
    const message = await this.client.beta.messages
      .stream(body, { signal: opts?.signal })
      .finalMessage();
    this.report(message);
    this.check(message);
    return this.textOf(message);
  }

  async *stream(messages: ChatMessage[], opts?: LlmStreamOptions): AsyncIterable<string> {
    const body = this.toRequest(messages, opts);
    const stream = this.client.beta.messages.stream(body, { signal: opts?.signal });
    for await (const event of stream) {
      if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
        yield event.delta.text;
      }
    }
    const message = await stream.finalMessage();
    this.report(message);
    if (message.stop_reason === 'refusal') {
      throw new LlmOutputError('llm_refused', 'Claude declined the request');
    }
  }

  async transcribe(input: TranscribeInput): Promise<TranscribeResult> {
    if (!this.transcriber) {
      throw new LlmOutputError(
        'stt_not_configured',
        'Claude has no speech-to-text: set ELEVENLABS_API_KEY or GROQ_API_KEY.',
      );
    }
    return this.transcriber.transcribe(input);
  }
}
