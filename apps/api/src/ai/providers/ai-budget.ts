import { readFileSync, promises as fs } from 'node:fs';
import { dirname, join } from 'node:path';
import { Logger } from '@nestjs/common';
import {
  LlmOutputError,
  type ChatMessage,
  type LlmProvider,
  type LlmStreamOptions,
  type TranscribeInput,
  type TranscribeResult,
} from './llm-provider.interface';

/**
 * Spending cap for the paid AI vendors (Claude, ElevenLabs, Groq): every call
 * is priced and added to a daily and a monthly total kept on the server's
 * volume. Once a total reaches its limit, new AI calls are refused with
 * `ai_budget_exceeded` until the next day / month. Limits come from
 * AI_DAILY_LIMIT_USD and AI_MONTHLY_LIMIT_USD.
 *
 * This is a safety net, not the bill: list prices per 1M tokens, cache
 * discounts ignored, so it overestimates. The hard cap belongs in the
 * vendors' consoles too.
 */

/** USD per 1M tokens. Unknown models are priced high on purpose. */
const PRICES: { match: RegExp; input: number; output: number }[] = [
  { match: /haiku-5/i, input: 0.1, output: 0.5 },
  { match: /haiku/i, input: 1, output: 5 },
  { match: /sonnet/i, input: 3, output: 15 },
  { match: /opus-5-5/i, input: 4, output: 20 },
  { match: /opus|fable|mythos/i, input: 10, output: 50 },
  { match: /gpt-oss|llama|groq/i, input: 0.2, output: 0.8 },
];
const DEFAULT_PRICE = { input: 10, output: 50 };

export function priceOf(model: string, inputTokens: number, outputTokens: number): number {
  const p = PRICES.find((x) => x.match.test(model)) ?? DEFAULT_PRICE;
  return (inputTokens * p.input + outputTokens * p.output) / 1_000_000;
}

interface State {
  day: string;
  dayUsd: number;
  month: string;
  monthUsd: number;
  calls: number;
}

const today = () => new Date().toISOString().slice(0, 10);

export class AiBudget {
  private readonly logger = new Logger('AiBudget');
  private state: State;
  private saving: Promise<void> = Promise.resolve();

  constructor(
    private readonly file: string,
    readonly dailyUsd: number,
    readonly monthlyUsd: number,
  ) {
    let loaded: Partial<State> = {};
    try {
      loaded = JSON.parse(readFileSync(file, 'utf8')) as Partial<State>;
    } catch {
      /* first start */
    }
    this.state = {
      day: loaded.day ?? today(),
      dayUsd: Number(loaded.dayUsd) || 0,
      month: loaded.month ?? today().slice(0, 7),
      monthUsd: Number(loaded.monthUsd) || 0,
      calls: Number(loaded.calls) || 0,
    };
  }

  private roll(): void {
    const d = today();
    if (this.state.day !== d) {
      this.state.day = d;
      this.state.dayUsd = 0;
    }
    if (this.state.month !== d.slice(0, 7)) {
      this.state.month = d.slice(0, 7);
      this.state.monthUsd = 0;
    }
  }

  /** Money left before a limit stops AI calls (the smaller of the two). */
  remaining(): number {
    this.roll();
    return Math.max(0, Math.min(this.dailyUsd - this.state.dayUsd, this.monthlyUsd - this.state.monthUsd));
  }

  /** Throws `ai_budget_exceeded` when today's or this month's limit is reached. */
  assert(): void {
    if (this.remaining() <= 0) {
      throw new LlmOutputError(
        'ai_budget_exceeded',
        `AI spending limit reached (day $${this.state.dayUsd.toFixed(2)} of $${this.dailyUsd}, month $${this.state.monthUsd.toFixed(2)} of $${this.monthlyUsd})`,
      );
    }
  }

  add(usd: number, what: string): void {
    if (!(usd > 0)) return;
    this.roll();
    this.state.dayUsd += usd;
    this.state.monthUsd += usd;
    this.state.calls += 1;
    if (this.remaining() <= 0) this.logger.warn(`AI spending limit reached after ${what}`);
    const snapshot = JSON.stringify(this.state);
    this.saving = this.saving
      .then(async () => {
        await fs.mkdir(dirname(this.file), { recursive: true });
        await fs.writeFile(this.file, snapshot);
      })
      .catch((err: unknown) => this.logger.warn(`could not save AI usage: ${String(err)}`));
  }

  snapshot(): State & { dailyUsd: number; monthlyUsd: number } {
    this.roll();
    return { ...this.state, dailyUsd: this.dailyUsd, monthlyUsd: this.monthlyUsd };
  }
}

let shared: AiBudget | null = null;

/** The process-wide budget (file on the recordings volume, limits from env). */
export function aiBudget(): AiBudget {
  if (!shared) {
    const dir = process.env.RECORDINGS_DIR || '/data/recordings';
    shared = new AiBudget(
      process.env.AI_USAGE_FILE || join(dir, 'ai-usage.json'),
      Number(process.env.AI_DAILY_LIMIT_USD) || 10,
      Number(process.env.AI_MONTHLY_LIMIT_USD) || 100,
    );
  }
  return shared;
}

/** Usage a provider reports after a call (tokens as billed). */
export type UsageSink = (model: string, inputTokens: number, outputTokens: number) => void;

const textLength = (messages: ChatMessage[]) => messages.reduce((n, m) => n + m.content.length, 0);

/**
 * Wraps a paid provider: refuses calls over the limit and adds each call's
 * cost. Providers that report real token usage (Claude) do so through
 * `setUsageSink`; for the others the cost is estimated from the text length.
 */
export class BudgetedProvider implements LlmProvider {
  readonly name?: string;
  readonly transcriberName?: string;

  constructor(
    private readonly inner: LlmProvider & { setUsageSink?: (sink: UsageSink) => void },
    private readonly budget: AiBudget,
    private readonly estimateModel: string,
    /** USD per hour of transcribed audio. */
    private readonly sttUsdPerHour: number,
  ) {
    this.name = inner.name;
    this.transcriberName = inner.transcriberName;
    inner.setUsageSink?.((model, input, output) => this.budget.add(priceOf(model, input, output), model));
  }

  private get reportsUsage(): boolean {
    return typeof this.inner.setUsageSink === 'function';
  }

  async complete(messages: ChatMessage[], opts?: LlmStreamOptions): Promise<string> {
    this.budget.assert();
    const text = await this.inner.complete(messages, opts);
    if (!this.reportsUsage) {
      this.budget.add(priceOf(this.estimateModel, textLength(messages) / 3, text.length / 3), this.estimateModel);
    }
    return text;
  }

  async *stream(messages: ChatMessage[], opts?: LlmStreamOptions): AsyncIterable<string> {
    this.budget.assert();
    let out = 0;
    for await (const delta of this.inner.stream(messages, opts)) {
      out += delta.length;
      yield delta;
    }
    if (!this.reportsUsage) {
      this.budget.add(priceOf(this.estimateModel, textLength(messages) / 3, out / 3), this.estimateModel);
    }
  }

  async transcribe(input: TranscribeInput): Promise<TranscribeResult> {
    this.budget.assert();
    const result = await this.inner.transcribe(input);
    // ~24 kbps audio when the vendor gave no duration.
    const seconds = result.durationSec ?? (input.audio.length * 8) / 24_000;
    this.budget.add((seconds / 3600) * this.sttUsdPerHour, 'transcription');
    return result;
  }
}
