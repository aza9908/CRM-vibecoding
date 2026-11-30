import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';

import { ClaudeProvider } from './claude.provider';
import { ElevenLabsTranscriber } from './elevenlabs.transcriber';
import { GroqProvider } from './groq.provider';
import { GroqWhisperTranscriber } from './groq-whisper.transcriber';
import type { LlmProvider, SpeechToText } from './llm-provider.interface';
import { MockLlmProvider } from './mock.provider';
import { BudgetedProvider, aiBudget } from './ai-budget';

export type LlmProviderName = 'claude' | 'groq' | 'mock';

/**
 * .trim(): a secret set via `echo "$key" | …` picks up a trailing newline
 * that breaks the HTTP header — cheap insurance (see GroqProvider).
 */
const key = (config: ConfigService, name: string) => (config.get<string>(name) ?? '').trim();

/** ElevenLabs Scribe when ELEVENLABS_API_KEY is set, else Groq Whisper, else none. */
export function selectTranscriber(config: ConfigService): SpeechToText | null {
  const eleven = key(config, 'ELEVENLABS_API_KEY');
  if (eleven) {
    return new ElevenLabsTranscriber(
      eleven,
      config.get<string>('ELEVENLABS_STT_MODEL') || 'scribe_v1',
      config.get<string>('ELEVENLABS_API_URL') || 'https://api.elevenlabs.io',
    );
  }
  const groq = key(config, 'GROQ_API_KEY');
  if (groq) {
    return new GroqWhisperTranscriber(
      groq,
      config.get<string>('GROQ_TRANSCRIBE_MODEL') || 'whisper-large-v3-turbo',
    );
  }
  return null;
}

/**
 * LLM_PROVIDER = claude | groq | mock. Unset: claude if ANTHROPIC_API_KEY,
 * else groq if GROQ_API_KEY, else the offline mock.
 */
export function selectProviderName(config: ConfigService): LlmProviderName {
  const wanted = (config.get<string>('LLM_PROVIDER') ?? '').trim().toLowerCase();
  if (wanted === 'claude' || wanted === 'groq' || wanted === 'mock') return wanted;
  if (key(config, 'ANTHROPIC_API_KEY')) return 'claude';
  if (key(config, 'GROQ_API_KEY')) return 'groq';
  return 'mock';
}

export function createLlmProvider(config: ConfigService): LlmProvider {
  const logger = new Logger('AiProviders');
  const name = selectProviderName(config);
  let provider: LlmProvider;
  let model = '';
  if (name === 'claude') {
    const claude = new ClaudeProvider(
      {
        apiKey: key(config, 'ANTHROPIC_API_KEY'),
        model: config.get<string>('ANTHROPIC_MODEL') || undefined,
        fastModel: config.get<string>('ANTHROPIC_FAST_MODEL') || undefined,
        maxTokens: Number(config.get<string>('ANTHROPIC_MAX_TOKENS')) || undefined,
        baseURL: config.get<string>('ANTHROPIC_BASE_URL') || undefined,
        fallbacks: (config.get<string>('ANTHROPIC_FALLBACKS') ?? '').trim().toLowerCase() !== 'off',
      },
      selectTranscriber(config),
    );
    model = `${claude.model}, fast ${claude.fastModel}`;
    provider = claude;
  } else if (name === 'groq') {
    provider = new GroqProvider(config, selectTranscriber(config));
    model = config.get<string>('GROQ_MODEL') ?? 'openai/gpt-oss-120b';
  } else {
    provider = new MockLlmProvider();
  }
  // Paid vendors go through the spending limit (AI_DAILY_LIMIT_USD / AI_MONTHLY_LIMIT_USD).
  if (name !== 'mock') {
    const budget = aiBudget();
    provider = new BudgetedProvider(
      provider,
      budget,
      name === 'claude' ? 'claude-opus-5-5' : 'groq',
      Number(config.get<string>('AI_STT_USD_PER_HOUR')) || 0.5,
    );
    logger.log(`AI spending limit: ${budget.dailyUsd} USD/day, ${budget.monthlyUsd} USD/month`);
  }
  // One greppable line (the deploy workflow's analysis-smoke reads it). No keys.
  logger.log(
    `AI providers: llm=${name}${model ? ` (${model})` : ''} transcriber=${provider.transcriberName ?? 'none'}`,
  );
  return provider;
}
