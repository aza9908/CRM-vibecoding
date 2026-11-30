import {
  BadRequestException,
  ConflictException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { and, desc, eq, gt, inArray } from 'drizzle-orm';
import {
  ANALYSIS_AUDIO_MAX_BYTES,
  LESSON_QUALITY_CRITERIA,
  LESSON_QUALITY_MIN_CRITERION,
  LESSON_QUALITY_PASS_TOTAL,
  lessonAnalysisReportSchema,
  lessonQualitySchema,
  type AiControlItem,
  type LessonQuality,
  type FinishAnalysisDto,
  type LessonAnalysis,
  type LessonAnalysisAudioSource,
  type LessonAnalysisLocale,
  type LessonAnalysisReport,
  type LessonAnalysisStage,
  type LessonAnalysisStatus,
  type SessionAnalysisState,
} from '@lms/shared';
import { DRIZZLE, type Db } from '../db/db.module';
import { lessonAnalyses, lessons, liveSessions } from '../db/schema';
import {
  LLM_PROVIDER,
  LlmOutputError,
  type ChatMessage,
  type LlmProvider,
  type TranscriptSegment,
} from '../ai/providers/llm-provider.interface';
import { SessionsService } from '../sessions/sessions.service';
import { LessonsService } from '../lessons/lessons.service';
import { RecordingsService } from '../recordings/recordings.service';
import { SessionEventsService } from '../session-events/session-events.service';
import {
  formatStamp,
  notesMessages,
  qualityMessages,
  repairMessages,
  reportMessages,
  splitIntoWindows,
  transcriptLines,
} from './analysis.prompts';
import { buildSessionDigest } from './analysis.signals';
import { aiBudget } from '../ai/providers/ai-budget';
import { AudioExtractorService } from './audio-extractor.service';

type AnalysisRow = typeof lessonAnalyses.$inferSelect;

/**
 * Where the audio of recordings in progress (and the chunks extracted from
 * server recordings) is kept: on the recordings volume, so a redeploy in the
 * middle of a lesson or a job does not lose it.
 */
const AUDIO_DIR =
  process.env.ANALYSIS_AUDIO_DIR ??
  join(process.env.RECORDINGS_DIR ?? join(process.cwd(), 'recordings-data'), 'analysis-audio');
const JOBS_DIR = join(AUDIO_DIR, 'jobs');
/** A whole job (transcription + all LLM calls) may take this long at most. */
const JOB_TIMEOUT_MS = 60 * 60_000;
/** A job cut by restarts is resumed this many times at most. */
const MAX_ATTEMPTS = 3;
/** Open analysis jobs one organisation may have at a time («Сформировать протокол»). */
const MAX_OPEN_JOBS_PER_ORG = 2;
/** «Сформировать протокол»: requests per user per window. */
const GENERATE_LIMIT = { max: 4, windowMs: 10 * 60_000 };
/** Transcripts shorter than this go to the report call directly (no notes step). */
const DIRECT_TRANSCRIPT_CHARS = 9_000;

interface AudioMeta {
  sessionId: string;
  orgId: string;
  /** Next piece number the server expects. */
  nextSeq: number;
  bytes: number;
  /** Pieces past Whisper's size limit are acknowledged but not stored. */
  truncated: boolean;
  /** Set at `finish` (needed to resume the job after a restart). */
  mimeType?: string;
}

/**
 * Language of every protocol and report, whatever the trainer's interface
 * language is (the owner wants them in Russian). ANALYSIS_REPORT_LOCALE
 * overrides it (ru | uz | kk | en).
 */
const REPORT_LOCALE: LessonAnalysisLocale = (['ru', 'uz', 'kk', 'en'] as const).includes(
  process.env.ANALYSIS_REPORT_LOCALE as LessonAnalysisLocale,
)
  ? (process.env.ANALYSIS_REPORT_LOCALE as LessonAnalysisLocale)
  : 'ru';
/** Category of the service lessons the deploy checks create (hidden in «ИИ-контроль»). */
const SERVICE_CATEGORY = 'Служебное';
/** Automatic protocol: a finished server recording quiet this long gets one. */
const AUTO_QUIET_MS = 10 * 60_000;
const AUTO_SWEEP_MS = 10 * 60_000;
/** Server copies live 7 days — older recordings are not picked up. */
const AUTO_MAX_AGE_MS = 7 * 24 * 3600_000;
const AUTO_MAX_FAILED = 2;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * «ИИ-разбор урока»: collects a recording's audio, then runs the analysis
 * job — transcription, lesson context, notes per part of the lesson, final
 * report — and stores the result.
 *
 * Audio pieces live on the recordings volume and the job queue in memory:
 * the API runs as a single instance. Jobs run one at a time; a job that was
 * queued or running when the API restarted is resumed at boot (at most
 * MAX_ATTEMPTS times), reusing the transcript when it was already made.
 *
 * Sound source: the browser's audio copy; if there is none (or it was cut at
 * the size limit) but the server kept the call recording, the audio is
 * extracted from it with ffmpeg in ≤ 20-minute chunks. The final report adds
 * the «Протокол урока», built from the transcript plus an anonymised digest
 * of the session's signals (attendance, chat, Q&A, pulse, tech problems,
 * task completion, focus timeline).
 */
@Injectable()
export class AnalysisService implements OnModuleInit {
  private readonly logger = new Logger(AnalysisService.name);
  private readonly queue: string[] = [];
  private running = false;
  /** Serialises writes per recording so pieces cannot interleave. */
  private readonly locks = new Map<string, Promise<unknown>>();

  constructor(
    @Inject(DRIZZLE) private readonly db: Db,
    @Inject(LLM_PROVIDER) private readonly llm: LlmProvider,
    private readonly sessions: SessionsService,
    private readonly lessonsService: LessonsService,
    private readonly recordings: RecordingsService,
    private readonly events: SessionEventsService,
    private readonly extractor: AudioExtractorService,
  ) {}

  async onModuleInit(): Promise<void> {
    await fs.mkdir(JOBS_DIR, { recursive: true }).catch(() => undefined);
    // Whatever was queued or running was cut by the restart: its audio is on
    // the volume, so resume it — unless it has been cut too often already.
    try {
      const unfinished = await this.db
        .select({ id: lessonAnalyses.id, attempts: lessonAnalyses.attempts })
        .from(lessonAnalyses)
        .where(inArray(lessonAnalyses.status, ['queued', 'processing']))
        .orderBy(lessonAnalyses.createdAt);
      for (const row of unfinished) {
        if (row.attempts >= MAX_ATTEMPTS) {
          await this.fail(row.id, 'interrupted');
          continue;
        }
        await this.db
          .update(lessonAnalyses)
          .set({ status: 'queued', stage: 'queued' })
          .where(eq(lessonAnalyses.id, row.id));
        this.logger.log(`analysis ${row.id}: resumed after a restart`);
        this.enqueue(row.id);
      }
    } catch (err) {
      // The table may not exist yet on a database that is being migrated.
      this.logger.warn(`could not resume unfinished analyses: ${String(err)}`);
    }
    // The AI protocol + «Норма контроля» run by themselves after every
    // recorded lesson (AUTO_LESSON_PROTOCOL=off disables it).
    if (process.env.AUTO_LESSON_PROTOCOL !== 'off' && process.env.NODE_ENV !== 'test') {
      setTimeout(() => void this.autoSweep(), 2 * 60_000).unref();
      setInterval(() => void this.autoSweep(), AUTO_SWEEP_MS).unref();
    }
  }

  private sweeping = false;

  /**
   * One step per sweep, to keep the server light: either start the protocol
   * for a finished server recording that has none, or run the quality agent
   * on a finished protocol that has no «Норма контроля» yet.
   */
  async autoSweep(): Promise<void> {
    if (this.sweeping) return;
    // Automatic work never eats the last part of the AI budget: live lessons
    // (assistant, answers) keep a reserve of 30%.
    const budget = aiBudget();
    if (this.llm.name !== 'mock' && budget.remaining() < Math.min(budget.dailyUsd, budget.monthlyUsd) * 0.3) return;
    this.sweeping = true;
    try {
      const now = Date.now();
      for (const rec of await this.recordings.finishedSessions(AUTO_QUIET_MS)) {
        if (now - rec.lastAt > AUTO_MAX_AGE_MS) continue;
        const session = await this.db.query.liveSessions.findFirst({
          where: and(eq(liveSessions.id, rec.sessionId), eq(liveSessions.organizationId, rec.orgId)),
          columns: { status: true },
        });
        if (!session || session.status === 'live') continue;
        const rows = await this.db
          .select({ id: lessonAnalyses.id, status: lessonAnalyses.status, report: lessonAnalyses.report })
          .from(lessonAnalyses)
          .where(and(eq(lessonAnalyses.sessionId, rec.sessionId), eq(lessonAnalyses.organizationId, rec.orgId)));
        if (rows.some((r) => r.status === 'queued' || r.status === 'processing')) continue;
        const done = rows.find((r) => r.status === 'done' && (r.report as LessonAnalysisReport | null)?.protocol);
        if (done) continue;
        if (rows.filter((r) => r.status === 'failed').length >= AUTO_MAX_FAILED) continue;
        await this.generateFromRecording(rec.orgId, 'auto', rec.sessionId, 'ru');
        this.logger.log(`analysis: automatic protocol started for a recorded session`);
        return;
      }
      // A protocol written in another language than REPORT_LOCALE (made from
      // an English interface before the switch): redo it from the transcript
      // it already has — no second transcription bill.
      const wrong = await this.db
        .select()
        .from(lessonAnalyses)
        .where(and(eq(lessonAnalyses.status, 'done'), gt(lessonAnalyses.createdAt, new Date(now - AUTO_MAX_AGE_MS))))
        .orderBy(desc(lessonAnalyses.createdAt));
      const latestPerSession = new Map<string, AnalysisRow>();
      for (const r of await this.db
        .select()
        .from(lessonAnalyses)
        .where(gt(lessonAnalyses.createdAt, new Date(now - AUTO_MAX_AGE_MS)))
        .orderBy(desc(lessonAnalyses.createdAt))) {
        if (!latestPerSession.has(r.sessionId)) latestPerSession.set(r.sessionId, r);
      }
      const redo = wrong.find(
        (r) =>
          r.locale !== REPORT_LOCALE &&
          r.transcript &&
          latestPerSession.get(r.sessionId)?.id === r.id,
      );
      if (redo) {
        const [row] = await this.db
          .insert(lessonAnalyses)
          .values({
            sessionId: redo.sessionId,
            lessonId: redo.lessonId,
            organizationId: redo.organizationId,
            recordingId: `srv-${randomUUID()}`,
            title: redo.title,
            locale: REPORT_LOCALE,
            durationSec: redo.durationSec,
            transcript: redo.transcript,
            audioSource: redo.audioSource,
          })
          .returning();
        this.enqueue(row!.id);
        this.logger.log('analysis: protocol redone in the report language from the existing transcript');
        return;
      }
      // No new recording to process: give one finished protocol its quality check.
      const recent = await this.db
        .select()
        .from(lessonAnalyses)
        .where(and(eq(lessonAnalyses.status, 'done'), gt(lessonAnalyses.createdAt, new Date(now - AUTO_MAX_AGE_MS))))
        .orderBy(desc(lessonAnalyses.createdAt));
      const target = recent.find((r) => {
        const rep = r.report as LessonAnalysisReport | null;
        return rep?.protocol && !rep.quality;
      });
      if (target) await this.addQuality(target.id);
    } catch (err) {
      this.logger.warn(`automatic protocol sweep: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      this.sweeping = false;
    }
  }

  /** Runs the quality agent on a finished analysis that lacks «Норма контроля». */
  /** Sessions the quality agent is working on right now (for the progress bar). */
  private readonly qualityRunning = new Set<string>();

  private async addQuality(id: string, force = false, claimed = false): Promise<void> {
    const row = await this.db.query.lessonAnalyses.findFirst({ where: eq(lessonAnalyses.id, id) });
    const report = row?.report as LessonAnalysisReport | null;
    if (!row || row.status !== 'done' || !report?.protocol || (report.quality && !force)) return;
    if (!claimed && this.qualityRunning.has(row.sessionId)) return;
    this.qualityRunning.add(row.sessionId);
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), 10 * 60_000);
    try {
      const quality = await this.assessQuality(
        report,
        { locale: REPORT_LOCALE, lessonTitle: row.title, durationSec: row.durationSec },
        abort.signal,
      );
      if (!quality) return;
      await this.db
        .update(lessonAnalyses)
        .set({ report: { ...report, quality } })
        .where(eq(lessonAnalyses.id, id));
    } finally {
      clearTimeout(timer);
      this.qualityRunning.delete(row.sessionId);
    }
  }

  /**
   * «Оценить тренера» by hand: runs (or re-runs) the quality agent on the
   * session's finished protocol in the background. Org-scoped.
   */
  async runQuality(orgId: string, sessionId: string): Promise<{ started: boolean }> {
    await this.sessions.assertSessionInOrg(sessionId, orgId);
    const rows = await this.db
      .select()
      .from(lessonAnalyses)
      .where(and(eq(lessonAnalyses.sessionId, sessionId), eq(lessonAnalyses.organizationId, orgId)))
      .orderBy(desc(lessonAnalyses.createdAt));
    const done = rows.find((r) => r.status === 'done' && (r.report as LessonAnalysisReport | null)?.protocol);
    if (!done) throw new ConflictException('no_protocol');
    if (this.qualityRunning.has(sessionId)) return { started: true };
    if (this.llm.name !== 'mock' && aiBudget().remaining() <= 0) {
      throw new HttpException('ai_budget_exceeded', HttpStatus.TOO_MANY_REQUESTS);
    }
    // Marked before the background call so the very next poll shows progress.
    this.qualityRunning.add(sessionId);
    void this.addQuality(done.id, true, true)
      .catch((err: unknown) =>
        this.logger.warn(`quality agent: ${err instanceof Error ? err.message : String(err)}`),
      )
      .finally(() => this.qualityRunning.delete(sessionId));
    return { started: true };
  }

  /**
   * «ИИ-контроль»: every recorded lesson of the organisation — sessions with a
   * server call recording and sessions with an analysis — newest first, with
   * the latest analysis and the quality agent's state.
   */
  async overview(orgId: string): Promise<AiControlItem[]> {
    const analyses = await this.db
      .select()
      .from(lessonAnalyses)
      .where(eq(lessonAnalyses.organizationId, orgId))
      .orderBy(desc(lessonAnalyses.createdAt))
      .limit(300);
    const latest = new Map<string, AnalysisRow>();
    for (const a of analyses) if (!latest.has(a.sessionId)) latest.set(a.sessionId, a);
    const recorded = new Map<string, number>();
    for (const r of await this.recordings.finishedSessions(0)) {
      if (r.orgId === orgId) recorded.set(r.sessionId, r.lastAt);
    }
    const ids = [...new Set([...latest.keys(), ...recorded.keys()])];
    if (ids.length === 0) return [];
    const sessions = await this.db
      .select({ id: liveSessions.id, lessonId: liveSessions.lessonId, createdAt: liveSessions.createdAt })
      .from(liveSessions)
      .where(and(eq(liveSessions.organizationId, orgId), inArray(liveSessions.id, ids)));
    const lessonIds = [...new Set(sessions.map((s) => s.lessonId).filter((x): x is string => !!x))];
    const meta = new Map<string, { title: string; category: string | null }>();
    if (lessonIds.length) {
      for (const l of await this.db
        .select({ id: lessons.id, title: lessons.title, category: lessons.category })
        .from(lessons)
        .where(inArray(lessons.id, lessonIds))) {
        meta.set(l.id, { title: l.title, category: l.category ?? null });
      }
    }
    // Service lessons of the automatic checks («Служебное») are not real lessons.
    const isService = (lessonId: string | null) => {
      const m = lessonId ? meta.get(lessonId) : undefined;
      return m?.category === SERVICE_CATEGORY || (m?.title ?? '').startsWith('Проверка видеосвязи');
    };
    const items: AiControlItem[] = sessions.filter((s) => !isService(s.lessonId ?? null)).map((s) => {
      const a = latest.get(s.id) ?? null;
      const m = s.lessonId ? meta.get(s.lessonId) : undefined;
      return {
        sessionId: s.id,
        lessonId: s.lessonId ?? null,
        category: m?.category ?? null,
        title: m?.title ?? a?.title ?? '—',
        date: (s.createdAt ?? new Date()).toISOString(),
        hasRecording: recorded.has(s.id),
        analysis: a ? this.toDto(a, false) : null,
        qualityRunning: this.qualityRunning.has(s.id),
      };
    });
    return items.sort((x, y) => y.date.localeCompare(x.date));
  }

  /**
   * Agent 2 — «Норма контроля». Scores come from the model; the total and the
   * pass/fail verdict are computed here. Never fails the analysis: null when
   * the answer is unusable.
   */
  private async assessQuality(
    report: LessonAnalysisReport,
    input: { locale: LessonAnalysisLocale; lessonTitle: string; durationSec: number | null; signals?: string },
    signal: AbortSignal,
  ): Promise<LessonQuality | null> {
    try {
      const { signals: _signals, quality: _quality, ...review } = report;
      const raw = await this.withRetry(
        () =>
          this.llm.complete(
            qualityMessages({ ...input, review: JSON.stringify(review).slice(0, 40_000) }),
            { temperature: 0.1, maxTokens: 2_500, signal },
          ),
        signal,
      );
      const json = this.extractJson(raw) as { criteria?: unknown; forTrainer?: unknown; mustFix?: unknown } | null;
      if (!json || !Array.isArray(json.criteria)) return null;
      const byKey = new Map<string, LessonQuality['criteria'][number]>();
      for (const c of json.criteria as Record<string, unknown>[]) {
        const key = String(c?.key ?? '') as LessonQuality['criteria'][number]['key'];
        const score = Number(c?.score);
        if (!LESSON_QUALITY_CRITERIA.includes(key) || !Number.isFinite(score) || byKey.has(key)) continue;
        byKey.set(key, {
          key,
          score: Math.round(Math.min(10, Math.max(0, score)) * 10) / 10,
          comment: String(c?.comment ?? '').trim().slice(0, 500) || '—',
        });
      }
      if (byKey.size < LESSON_QUALITY_CRITERIA.length) return null;
      const criteria = LESSON_QUALITY_CRITERIA.map((k) => byKey.get(k)!);
      const total = Math.round((criteria.reduce((a, c) => a + c.score, 0) / criteria.length) * 10);
      const verdict =
        total >= LESSON_QUALITY_PASS_TOTAL && criteria.every((c) => c.score >= LESSON_QUALITY_MIN_CRITERION)
          ? 'pass'
          : 'fail';
      const parsed = lessonQualitySchema.safeParse({
        verdict,
        total,
        criteria,
        forTrainer: String(json.forTrainer ?? '').trim().slice(0, 1200) || '—',
        mustFix: Array.isArray(json.mustFix)
          ? json.mustFix.map((m) => String(m).trim().slice(0, 300)).filter(Boolean).slice(0, 5)
          : [],
      });
      return parsed.success ? parsed.data : null;
    } catch (err) {
      if (signal.aborted) throw err;
      this.logger.warn(`quality agent: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
  }

  /** Every analysis of the organisation, newest first (no transcripts) — «ИИ-контроль». */
  async listForOrg(orgId: string): Promise<LessonAnalysis[]> {
    const rows = await this.db
      .select()
      .from(lessonAnalyses)
      .where(eq(lessonAnalyses.organizationId, orgId))
      .orderBy(desc(lessonAnalyses.createdAt))
      .limit(100);
    return rows.map((r) => this.toDto(r, false));
  }

  // ── audio pieces ─────────────────────────────────────────────────────────

  private audioPath(recordingId: string): string {
    return join(AUDIO_DIR, `${recordingId}.audio`);
  }
  private metaPath(recordingId: string): string {
    return join(AUDIO_DIR, `${recordingId}.json`);
  }

  private async readMeta(recordingId: string): Promise<AudioMeta | null> {
    try {
      return JSON.parse(await fs.readFile(this.metaPath(recordingId), 'utf8')) as AudioMeta;
    } catch {
      return null;
    }
  }

  private withLock<T>(recordingId: string, run: () => Promise<T>): Promise<T> {
    const prev = this.locks.get(recordingId) ?? Promise.resolve();
    const next = prev.catch(() => undefined).then(run);
    this.locks.set(recordingId, next);
    void next
      .catch(() => undefined)
      .finally(() => {
        if (this.locks.get(recordingId) === next) this.locks.delete(recordingId);
      });
    return next;
  }

  /**
   * Append one piece of a recording's audio. Pieces arrive in order; a piece
   * that was already stored is acknowledged again (the client retries after a
   * network drop), a piece from the future is refused with the number the
   * server is waiting for.
   */
  async appendAudio(
    orgId: string,
    sessionId: string,
    recordingId: string,
    seq: number,
    data: Buffer,
  ): Promise<{ ok: true; nextSeq: number; duplicate?: true; truncated?: true }> {
    await this.sessions.assertSessionInOrg(sessionId, orgId);
    return this.withLock(recordingId, async () => {
      let meta = await this.readMeta(recordingId);
      if (meta && (meta.sessionId !== sessionId || meta.orgId !== orgId)) {
        // Someone else's recording id — do not reveal that it exists.
        throw new NotFoundException('recording_not_found');
      }
      if (!meta) {
        if (seq !== 0) {
          throw new ConflictException({ message: 'gap', nextSeq: 0 });
        }
        meta = { sessionId, orgId, nextSeq: 0, bytes: 0, truncated: false };
        await fs.mkdir(AUDIO_DIR, { recursive: true });
        await fs.writeFile(this.audioPath(recordingId), Buffer.alloc(0));
      }
      if (seq < meta.nextSeq) return { ok: true, nextSeq: meta.nextSeq, duplicate: true };
      if (seq > meta.nextSeq) {
        throw new ConflictException({ message: 'gap', nextSeq: meta.nextSeq });
      }
      if (meta.truncated || meta.bytes + data.length > ANALYSIS_AUDIO_MAX_BYTES) {
        // Past the transcription limit (~2 h 15 min): the analysis covers
        // what fits; later pieces are accepted so the client keeps going.
        meta.truncated = true;
      } else {
        await fs.appendFile(this.audioPath(recordingId), data);
        meta.bytes += data.length;
      }
      meta.nextSeq += 1;
      await fs.writeFile(this.metaPath(recordingId), JSON.stringify(meta));
      return {
        ok: true,
        nextSeq: meta.nextSeq,
        ...(meta.truncated ? { truncated: true as const } : {}),
      };
    });
  }

  private async removeAudio(recordingId: string): Promise<void> {
    await fs.rm(this.audioPath(recordingId), { force: true }).catch(() => undefined);
    await fs.rm(this.metaPath(recordingId), { force: true }).catch(() => undefined);
  }

  // ── rows ─────────────────────────────────────────────────────────────────

  private toDto(row: AnalysisRow, withTranscript = true): LessonAnalysis {
    return {
      id: row.id,
      sessionId: row.sessionId,
      lessonId: row.lessonId,
      status: row.status as LessonAnalysisStatus,
      progress: row.progress,
      stage: row.stage as LessonAnalysisStage,
      title: row.title,
      locale: row.locale as LessonAnalysisLocale,
      durationSec: row.durationSec,
      audioSource: (row.audioSource as LessonAnalysisAudioSource | null) ?? null,
      transcript: withTranscript ? row.transcript : null,
      report: (row.report as LessonAnalysisReport | null) ?? null,
      error: row.error,
      createdAt: row.createdAt.toISOString(),
      finishedAt: row.finishedAt ? row.finishedAt.toISOString() : null,
    };
  }

  /**
   * The recording stopped: create the analysis and queue its job. Calling it
   * again for the same recording returns the existing analysis.
   */
  async finish(orgId: string, sessionId: string, dto: FinishAnalysisDto): Promise<LessonAnalysis> {
    await this.sessions.assertSessionInOrg(sessionId, orgId);
    const existing = await this.db.query.lessonAnalyses.findFirst({
      where: and(
        eq(lessonAnalyses.recordingId, dto.recordingId),
        eq(lessonAnalyses.organizationId, orgId),
      ),
    });
    if (existing) return this.toDto(existing);

    const meta = await this.readMeta(dto.recordingId);
    if (!meta || meta.sessionId !== sessionId || meta.orgId !== orgId) {
      throw new NotFoundException('recording_not_found');
    }
    if (meta.bytes === 0) {
      await this.removeAudio(dto.recordingId);
      throw new BadRequestException('no_audio');
    }
    meta.mimeType = dto.mimeType ?? 'audio/webm';
    await fs.writeFile(this.metaPath(dto.recordingId), JSON.stringify(meta)).catch(() => undefined);
    const session = await this.db.query.liveSessions.findFirst({
      where: eq(liveSessions.id, sessionId),
      columns: { lessonId: true },
    });
    const [row] = await this.db
      .insert(lessonAnalyses)
      .values({
        sessionId,
        lessonId: session?.lessonId ?? null,
        organizationId: orgId,
        recordingId: dto.recordingId,
        title: dto.title,
        locale: REPORT_LOCALE,
        durationSec: dto.durationSec ?? null,
        audioSource: 'browser',
      })
      .onConflictDoNothing()
      .returning();
    if (!row) {
      // Lost a race with a second `finish` for the same recording.
      const again = await this.db.query.lessonAnalyses.findFirst({
        where: eq(lessonAnalyses.recordingId, dto.recordingId),
      });
      if (!again || again.organizationId !== orgId) throw new NotFoundException('recording_not_found');
      return this.toDto(again);
    }
    this.enqueue(row.id);
    return this.toDto(row);
  }

  /**
   * Latest analysis of a session (or null) and whether a server recording of
   * it exists («Сформировать протокол»). Scoped to the caller's org.
   */
  async latestForSession(orgId: string, sessionId: string): Promise<SessionAnalysisState> {
    await this.sessions.assertSessionInOrg(sessionId, orgId);
    const row = await this.db.query.lessonAnalyses.findFirst({
      where: and(
        eq(lessonAnalyses.sessionId, sessionId),
        eq(lessonAnalyses.organizationId, orgId),
      ),
      orderBy: desc(lessonAnalyses.createdAt),
    });
    const files = await this.recordings.filesForSession(orgId, sessionId).catch(() => []);
    return {
      analysis: row ? this.toDto(row) : null,
      recordingAvailable: files.length > 0 && this.extractor.isAvailable(),
    };
  }

  private readonly generateTimes = new Map<string, number[]>();

  /**
   * «Сформировать протокол» after the lesson, from the call recording kept on
   * the server. One job per session: a running job is returned as is, and so
   * is a finished analysis that already has a protocol. Rate-limited per user
   * and per organisation.
   */
  async generateFromRecording(
    orgId: string,
    userId: string,
    sessionId: string,
    locale: LessonAnalysisLocale,
  ): Promise<LessonAnalysis> {
    await this.sessions.assertSessionInOrg(sessionId, orgId);
    const latest = await this.db.query.lessonAnalyses.findFirst({
      where: and(eq(lessonAnalyses.sessionId, sessionId), eq(lessonAnalyses.organizationId, orgId)),
      orderBy: desc(lessonAnalyses.createdAt),
    });
    if (latest && (latest.status === 'queued' || latest.status === 'processing')) {
      return this.toDto(latest);
    }
    if (latest?.status === 'done' && (latest.report as LessonAnalysisReport | null)?.protocol) {
      if (!(latest.report as LessonAnalysisReport).quality) void this.addQuality(latest.id).catch(() => undefined);
      return this.toDto(latest);
    }
    const now = Date.now();
    const recent = (this.generateTimes.get(userId) ?? []).filter((t) => now - t < GENERATE_LIMIT.windowMs);
    if (recent.length >= GENERATE_LIMIT.max) {
      throw new HttpException('too_many_requests', HttpStatus.TOO_MANY_REQUESTS);
    }
    const open = await this.db
      .select({ id: lessonAnalyses.id })
      .from(lessonAnalyses)
      .where(
        and(
          eq(lessonAnalyses.organizationId, orgId),
          inArray(lessonAnalyses.status, ['queued', 'processing']),
          gt(lessonAnalyses.createdAt, new Date(now - JOB_TIMEOUT_MS * MAX_ATTEMPTS)),
        ),
      );
    if (open.length >= MAX_OPEN_JOBS_PER_ORG) {
      throw new HttpException('too_many_jobs', HttpStatus.TOO_MANY_REQUESTS);
    }
    const files = await this.recordings.filesForSession(orgId, sessionId);
    if (files.length === 0) throw new NotFoundException('no_recording');
    if (this.llm.name !== 'mock' && aiBudget().remaining() <= 0) {
      throw new HttpException('ai_budget_exceeded', HttpStatus.TOO_MANY_REQUESTS);
    }
    if (!this.extractor.isAvailable()) throw new ConflictException('ffmpeg_missing');

    const session = await this.db.query.liveSessions.findFirst({
      where: and(eq(liveSessions.id, sessionId), eq(liveSessions.organizationId, orgId)),
      columns: { lessonId: true },
    });
    const lesson = session?.lessonId
      ? ((
          await this.db.query.lessons.findFirst({
            where: eq(lessons.id, session.lessonId),
            columns: { title: true },
          })
        )?.title ?? null)
      : null;
    // A retry after a failed job reuses its transcript (no second transcription bill).
    const reuse = latest?.transcript ? latest : null;
    recent.push(now);
    this.generateTimes.set(userId, recent);
    const [row] = await this.db
      .insert(lessonAnalyses)
      .values({
        sessionId,
        lessonId: session?.lessonId ?? null,
        organizationId: orgId,
        recordingId: `srv-${randomUUID()}`,
        title: (lesson ?? latest?.title ?? 'Урок').slice(0, 200),
        locale: REPORT_LOCALE,
        durationSec: reuse?.durationSec ?? null,
        transcript: reuse?.transcript ?? null,
        audioSource: 'recording',
      })
      .returning();
    this.enqueue(row!.id);
    return this.toDto(row!);
  }

  /** Every analysis of a lesson, newest first (without transcripts). */
  async listForLesson(orgId: string, lessonId: string): Promise<LessonAnalysis[]> {
    await this.lessonsService.assertLessonInOrg(lessonId, orgId);
    const rows = await this.db
      .select()
      .from(lessonAnalyses)
      .where(
        and(eq(lessonAnalyses.lessonId, lessonId), eq(lessonAnalyses.organizationId, orgId)),
      )
      .orderBy(desc(lessonAnalyses.createdAt))
      .limit(50);
    return rows.map((r) => this.toDto(r, false));
  }

  // ── job queue ────────────────────────────────────────────────────────────

  private enqueue(id: string): void {
    if (this.queue.includes(id)) return;
    this.queue.push(id);
    void this.pump();
  }

  private async pump(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      for (let id = this.queue.shift(); id; id = this.queue.shift()) {
        await this.runJob(id).catch((err) =>
          this.logger.error(`analysis ${id} crashed: ${err instanceof Error ? err.stack : String(err)}`),
        );
      }
    } finally {
      this.running = false;
    }
  }

  private async setProgress(
    id: string,
    progress: number,
    stage: LessonAnalysisStage,
    extra: Partial<typeof lessonAnalyses.$inferInsert> = {},
  ): Promise<void> {
    await this.db
      .update(lessonAnalyses)
      .set({ progress: Math.round(progress), stage, ...extra })
      .where(eq(lessonAnalyses.id, id));
  }

  private async fail(id: string, error: string): Promise<void> {
    this.logger.warn(`analysis ${id} failed: ${error}`);
    await this.db
      .update(lessonAnalyses)
      .set({ status: 'failed', error: error.slice(0, 300), finishedAt: new Date() })
      .where(eq(lessonAnalyses.id, id));
  }

  private jobDir(id: string): string {
    return join(JOBS_DIR, id);
  }

  /** `[mm:ss] text` lines back into segments (a resumed job reuses its transcript). */
  private parseTranscript(transcript: string): TranscriptSegment[] {
    const out: TranscriptSegment[] = [];
    for (const line of transcript.split('\n')) {
      const m = /^\[(?:(\d+):)?(\d+):(\d{2})\]\s*(?:(S\d+):\s*)?(.*)$/.exec(line.trim());
      if (!m || !m[5]?.trim()) continue;
      const start = Number(m[1] ?? 0) * 3600 + Number(m[2]) * 60 + Number(m[3]);
      out.push({ start, end: start, text: m[5].trim(), ...(m[4] ? { speaker: m[4] } : {}) });
    }
    for (let i = 0; i < out.length; i++) out[i]!.end = out[i + 1]?.start ?? out[i]!.start;
    return out;
  }

  /**
   * Speech → timed transcript. Browser audio copy first; the server's call
   * recording (extracted with ffmpeg, in chunks) when the copy is missing or
   * was cut at the size limit.
   */
  private async transcribeLesson(
    row: AnalysisRow,
    signal: AbortSignal,
  ): Promise<
    | { ok: true; segments: TranscriptSegment[]; durationSec: number | null; source: LessonAnalysisAudioSource; recordingStart: Date | null }
    | { ok: false; error: string }
  > {
    const meta = row.audioSource === 'recording' ? null : await this.readMeta(row.recordingId);
    const browser =
      meta && meta.sessionId === row.sessionId && meta.orgId === row.organizationId && meta.bytes > 0
        ? meta
        : null;
    const browserStart =
      row.durationSec != null ? new Date(row.createdAt.getTime() - row.durationSec * 1000) : null;

    const useBrowser = async () => {
      const audio = await fs.readFile(this.audioPath(row.recordingId)).catch(() => null);
      if (!audio || audio.length === 0) return null;
      if (audio.length > ANALYSIS_AUDIO_MAX_BYTES) return { ok: false as const, error: 'audio_too_large' };
      const mimeType = browser?.mimeType ?? 'audio/webm';
      const ext = /mp4|m4a|aac/.test(mimeType) ? 'm4a' : /ogg/.test(mimeType) ? 'ogg' : 'webm';
      const heard = await this.withRetry(
        () =>
          this.llm.transcribe({
            audio,
            fileName: `lesson.${ext}`,
            mimeType: mimeType.split(';')[0] || 'audio/webm',
            signal,
          }),
        signal,
      );
      return {
        ok: true as const,
        segments: this.cleanSegments(heard.segments, heard.text),
        durationSec: heard.durationSec,
        source: 'browser' as const,
        recordingStart: browserStart,
      };
    };

    if (browser && !browser.truncated) {
      const res = await useBrowser();
      if (res) return res;
    }

    const files = this.extractor.isAvailable()
      ? await this.recordings.filesForSession(row.organizationId ?? '', row.sessionId).catch(() => [])
      : [];
    if (files.length > 0) {
      const dir = join(this.jobDir(row.id), 'chunks');
      const { chunks, durationSec } = await this.extractor.extract(files, dir, signal);
      if (chunks.length > 0) {
        const segments: TranscriptSegment[] = [];
        for (let i = 0; i < chunks.length; i++) {
          const c = chunks[i]!;
          const audio = await fs.readFile(c.path);
          const heard = await this.withRetry(
            () => this.llm.transcribe({ audio, fileName: `lesson-${i}.ogg`, mimeType: 'audio/ogg', signal }),
            signal,
          );
          for (const seg of this.cleanSegments(heard.segments, heard.text)) {
            segments.push({ ...seg, start: seg.start + c.offset, end: seg.end + c.offset });
          }
          await this.setProgress(row.id, 5 + (33 * (i + 1)) / chunks.length, 'transcribing');
        }
        await this.db
          .update(lessonAnalyses)
          .set({ audioSource: 'recording' })
          .where(eq(lessonAnalyses.id, row.id));
        return {
          ok: true,
          segments,
          durationSec,
          source: 'recording',
          recordingStart: files[0] ? new Date(files[0].createdAt) : null,
        };
      }
    }

    // A truncated browser copy is still better than nothing.
    if (browser) {
      const res = await useBrowser();
      if (res) return res;
    }
    return { ok: false, error: row.audioSource === 'recording' ? 'no_recording' : 'no_audio' };
  }

  private async runJob(id: string): Promise<void> {
    const row = await this.db.query.lessonAnalyses.findFirst({
      where: eq(lessonAnalyses.id, id),
    });
    if (!row || row.status === 'done' || row.status === 'failed') return;
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), JOB_TIMEOUT_MS);
    let finished = false;
    try {
      await this.setProgress(id, 5, 'transcribing', {
        status: 'processing',
        attempts: row.attempts + 1,
      });

      // 1. Speech → timed transcript (reused when a resumed job already has it).
      let segments: TranscriptSegment[];
      let durationSec: number;
      let recordingStart: Date | null = null;
      if (row.transcript) {
        segments = this.parseTranscript(row.transcript);
        durationSec = row.durationSec ?? Math.round(segments.at(-1)?.end ?? 0);
        if (row.audioSource === 'recording') {
          const files = await this.recordings.filesForSession(row.organizationId ?? '', row.sessionId).catch(() => []);
          recordingStart = files[0] ? new Date(files[0].createdAt) : null;
        } else if (row.durationSec != null) {
          recordingStart = new Date(row.createdAt.getTime() - row.durationSec * 1000);
        }
      } else {
        const heard = await this.transcribeLesson(row, abort.signal);
        if (!heard.ok) {
          finished = true;
          return await this.fail(id, heard.error);
        }
        segments = heard.segments;
        recordingStart = heard.recordingStart;
        durationSec = heard.durationSec ?? row.durationSec ?? Math.round(segments.at(-1)?.end ?? 0);
      }
      const transcript = transcriptLines(segments).join('\n');
      if (transcript.replace(/\[[\d:]+\]/g, '').trim().length < 20) {
        finished = true;
        return await this.fail(id, 'no_speech');
      }
      await this.setProgress(id, 40, 'context', { transcript, durationSec });

      // 2. What the LMS knows about this session (anonymised signals digest).
      const digest = await buildSessionDigest({
        db: this.db,
        orgId: row.organizationId ?? '',
        sessionId: row.sessionId,
        events: await this.events.list(row.organizationId ?? '', row.sessionId).catch(() => []),
        recordingStart,
      }).catch((err) => {
        // Signals are a bonus — the transcript alone is enough for a review.
        this.logger.warn(`session signals unavailable: ${String(err)}`);
        return null;
      });
      await this.setProgress(id, 45, 'notes');

      // 3. Notes per part of the lesson (skipped for a short recording).
      let material = transcript;
      let materialKind: 'notes' | 'transcript' = 'transcript';
      if (transcript.length > DIRECT_TRANSCRIPT_CHARS) {
        const windows = splitIntoWindows(segments);
        const notes: string[] = [];
        for (let i = 0; i < windows.length; i++) {
          const w = windows[i]!;
          const raw = await this.withRetry(
            () =>
              this.llm.complete(notesMessages(w, row.title), {
                temperature: 0.1,
                maxTokens: 1_200,
                tier: 'fast',
                signal: abort.signal,
              }),
            abort.signal,
          );
          const parsed = this.extractJson(raw);
          notes.push(
            `PART ${i + 1} (${formatStamp(w.from)}–${formatStamp(w.to)}): ${
              parsed ? JSON.stringify(parsed) : raw.trim().slice(0, 1_500)
            }`,
          );
          await this.setProgress(id, 45 + (40 * (i + 1)) / windows.length, 'notes');
        }
        material = notes.join('\n\n');
        materialKind = 'notes';
      }
      await this.setProgress(id, 88, 'report');

      // 4. The review + protocol, as validated JSON (one repair attempt).
      const messages = reportMessages({
        locale: REPORT_LOCALE,
        lessonTitle: digest?.lessonTitle ?? row.title,
        durationSec,
        context: '',
        material,
        materialKind,
        agenda: digest?.agenda,
        signals: digest?.text,
      });
      const report = await this.askForReport(messages, abort.signal);
      if (!report) {
        finished = true;
        return await this.fail(id, 'bad_report');
      }
      const final = this.withNames(report, digest?.labels ?? new Map());
      // 5. Agent 2 — «Норма контроля» for the trainer (skipped if unusable).
      await this.setProgress(id, 95, 'report');
      const quality = await this.assessQuality(
        final,
        {
          locale: REPORT_LOCALE,
          lessonTitle: digest?.lessonTitle ?? row.title,
          durationSec,
          signals: digest?.text,
        },
        abort.signal,
      );
      if (quality) final.quality = quality;
      if (digest) final.signals = digest.facts;

      await this.db
        .update(lessonAnalyses)
        .set({
          status: 'done',
          progress: 100,
          stage: 'done',
          report: final,
          error: null,
          finishedAt: new Date(),
        })
        .where(eq(lessonAnalyses.id, id));
      finished = true;
    } catch (err) {
      finished = true;
      const status = (err as { status?: number })?.status;
      const code = (err as { code?: unknown })?.code;
      const reason =
        err instanceof LlmOutputError
          ? err.code
          : typeof code === 'string' && /^ffmpeg_/.test(code)
            ? code
            : abort.signal.aborted
              ? 'timeout'
              : status === 401 || status === 403
                ? 'llm_unauthorized'
                : status === 413
                  ? 'audio_too_large'
                  : status === 429
                    ? 'llm_rate_limited'
                    : status === 503 || status === 529
                      ? 'llm_unavailable'
                      : `llm_error${status ? `_${status}` : ''}`;
      this.logger.error(`analysis ${id}: ${err instanceof Error ? err.message : String(err)}`);
      await this.fail(id, reason);
    } finally {
      clearTimeout(timer);
      // A job cut by a shutdown keeps its audio for the resume; a finished
      // (or failed) one cleans up.
      if (finished) {
        await this.removeAudio(row.recordingId);
        await fs.rm(this.jobDir(id), { recursive: true, force: true }).catch(() => undefined);
      }
    }
  }

  /**
   * The model only saw «Участник N»: show the trainer the names. Labels the
   * model invented (not in the digest) are dropped.
   */
  private withNames(report: LessonAnalysisReport, labels: Map<string, string>): LessonAnalysisReport {
    const resolve = (raw: string): string | null => {
      const exact = labels.get(raw.trim());
      if (exact) return exact;
      const m = /(\d{1,4})/.exec(raw);
      if (m && /участник|participant|ishtirokchi|қатысушы|student/i.test(raw)) {
        return labels.get(`Участник ${Number(m[1])}`) ?? null;
      }
      return null;
    };
    const out: LessonAnalysisReport = { ...report };
    if (out.protocol) {
      const p = { ...out.protocol };
      if (p.struggled) {
        p.struggled = p.struggled
          .map((x) => ({ ...x, learner: resolve(x.learner) ?? '' }))
          .filter((x) => x.learner);
      }
      if (p.silent) {
        p.silent = [...new Set(p.silent.map((x) => resolve(x)).filter((x): x is string => !!x))];
      }
      out.protocol = p;
    }
    if (out.engagement.passive) {
      // Old prompts put names here; now labels — map what resolves, keep plain text otherwise.
      out.engagement = {
        ...out.engagement,
        passive: out.engagement.passive.map((x) => resolve(x) ?? x).filter((x) => !/^участник \d+$/i.test(x)),
      };
    }
    return out;
  }

  /** Retry rate limits and server errors, honouring `retry-after`. */
  private async withRetry<T>(run: () => Promise<T>, signal: AbortSignal): Promise<T> {
    let lastError: unknown;
    for (let attempt = 0; attempt < 6; attempt++) {
      if (signal.aborted) throw new Error('aborted');
      try {
        return await run();
      } catch (err) {
        lastError = err;
        // Our own provider saying "not configured" is final.
        if (err instanceof HttpException) throw err;
        const e = err as { status?: number; headers?: Record<string, string> | Headers };
        const status = e?.status;
        const network =
          status === undefined && /connection|network|fetch|socket|ECONN|timeout/i.test(String(err));
        if (!(status === 429 || (typeof status === 'number' && status >= 500) || network)) {
          throw err;
        }
        const header =
          e.headers instanceof Headers ? e.headers.get('retry-after') : e.headers?.['retry-after'];
        const wait = Number(header);
        const ms = Number.isFinite(wait) && wait > 0 ? Math.min(wait, 90) * 1000 : 2_000 * 2 ** attempt;
        await sleep(Math.min(ms, 90_000));
      }
    }
    throw lastError;
  }

  /** Fall back to one segment when the vendor returned text without timing. */
  private cleanSegments(segments: TranscriptSegment[], text: string): TranscriptSegment[] {
    const clean = segments.filter((s) => s.text.trim().length > 0);
    if (clean.length > 0) return clean;
    return text.trim() ? [{ start: 0, end: 0, text: text.trim() }] : [];
  }

  private extractJson(raw: string): unknown | null {
    const text = raw.replace(/```(?:json)?/gi, '').trim();
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start < 0 || end <= start) return null;
    try {
      return JSON.parse(text.slice(start, end + 1));
    } catch {
      return null;
    }
  }

  /**
   * Bring a model answer within the schema's hard limits before validating:
   * clamp scores, cut over-long lists, drop malformed timestamps. Missing or
   * wrong-typed fields are still rejected by zod.
   */
  private tidyReport(input: unknown): unknown {
    if (!input || typeof input !== 'object') return input;
    const r = { ...(input as Record<string, unknown>) };
    const stamp = (v: unknown) =>
      typeof v === 'string' && /^(\d{1,2}:)?\d{1,3}:\d{2}$/.test(v.trim()) ? v.trim() : undefined;
    const cut = (v: unknown, n: number) => (typeof v === 'string' ? v.trim().slice(0, n) : v);
    const list = (v: unknown, max: number) => (Array.isArray(v) ? v.slice(0, max) : []);

    if (r.score && typeof r.score === 'object') {
      const s = { ...(r.score as Record<string, unknown>) };
      for (const k of Object.keys(s)) {
        const n = Number(s[k]);
        if (Number.isFinite(n)) s[k] = Math.min(10, Math.max(1, Math.round(n * 10) / 10));
      }
      r.score = s;
    }
    r.summary = cut(r.summary, 2000);
    const items = (v: unknown, max: number) =>
      list(v, max)
        .filter((x): x is Record<string, unknown> => !!x && typeof x === 'object')
        .map((x) => {
          const o: Record<string, unknown> = {
            ...x,
            title: cut(x.title, 200),
            evidence: cut(x.evidence, 600),
          };
          if ('fix' in x) o.fix = cut(x.fix, 600);
          const at = stamp(x.at);
          if (at) o.at = at;
          else delete o.at;
          return o;
        });
    r.strengths = items(r.strengths, 8);
    r.weaknesses = items(r.weaknesses, 8);
    r.timeline = list(r.timeline, 24)
      .filter((x): x is Record<string, unknown> => !!x && typeof x === 'object')
      .filter((x) => stamp(x.from) && stamp(x.to))
      .map((x) => {
        const o: Record<string, unknown> = {
          from: stamp(x.from),
          to: stamp(x.to),
          topic: cut(x.topic, 200),
        };
        if (typeof x.note === 'string' && x.note.trim()) o.note = cut(x.note, 400);
        return o;
      });
    r.recommendations = list(r.recommendations, 5)
      .filter((x) => typeof x === 'string' && x.trim())
      .map((x) => cut(x, 400));
    if (Array.isArray(r.quotes)) {
      r.quotes = r.quotes
        .filter((x): x is Record<string, unknown> => !!x && typeof x === 'object')
        .filter((x) => stamp(x.at) && typeof x.text === 'string' && x.text.trim())
        .slice(0, 8)
        .map((x) => ({ at: stamp(x.at), text: cut(x.text, 400) }));
    } else {
      delete r.quotes;
    }
    if (r.engagement && typeof r.engagement === 'object') {
      const e = { ...(r.engagement as Record<string, unknown>) };
      const share = Number(e.teacherTalkShare);
      if (Number.isFinite(share)) e.teacherTalkShare = Math.min(100, Math.max(0, Math.round(share)));
      else delete e.teacherTalkShare;
      const q = Number(e.studentQuestions);
      e.studentQuestions = Number.isFinite(q) ? Math.max(0, Math.round(q)) : 0;
      if (typeof e.pulse === 'string' && e.pulse.trim()) e.pulse = cut(e.pulse, 400);
      else delete e.pulse;
      if (Array.isArray(e.passive)) {
        e.passive = e.passive
          .filter((x) => typeof x === 'string' && x.trim())
          .slice(0, 50)
          .map((x) => cut(x, 120));
      } else {
        delete e.passive;
      }
      r.engagement = e;
    }
    if (r.protocol && typeof r.protocol === 'object') {
      r.protocol = this.tidyProtocol(r.protocol as Record<string, unknown>, stamp, cut);
    } else {
      delete r.protocol;
    }
    delete r.signals; // facts come from the server, never from the model
    return r;
  }

  /** Same idea for «Протокол урока»: drop malformed items, cut lists and texts. */
  private tidyProtocol(
    p: Record<string, unknown>,
    stamp: (v: unknown) => string | undefined,
    cut: (v: unknown, n: number) => unknown,
  ): Record<string, unknown> {
    const objs = (v: unknown, max: number) =>
      (Array.isArray(v) ? v : [])
        .filter((x): x is Record<string, unknown> => !!x && typeof x === 'object')
        .slice(0, max);
    const strs = (v: unknown, max: number, n: number) =>
      (Array.isArray(v) ? v : [])
        .filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
        .slice(0, max)
        .map((x) => cut(x, n) as string);
    const text = (v: unknown, n: number) =>
      typeof v === 'string' && v.trim() ? (cut(v, n) as string) : undefined;
    const withAt = (o: Record<string, unknown>, at: unknown) => {
      const s = stamp(at);
      if (s) o.at = s;
      return o;
    };
    const num = (v: unknown) => {
      const n = Number(v);
      return Number.isFinite(n) && n >= 0 ? Math.min(600, Math.round(n * 10) / 10) : undefined;
    };
    const out: Record<string, unknown> = {};
    const statuses = ['covered', 'partly', 'skipped', 'extra'];
    out.agenda = objs(p.agenda, 30)
      .filter((x) => typeof x.title === 'string' && x.title.trim())
      .map((x) => {
        const o: Record<string, unknown> = {
          title: cut(x.title, 200),
          status: statuses.includes(String(x.status)) ? x.status : 'partly',
        };
        const note = text(x.note, 300);
        if (note) o.note = note;
        return withAt(o, x.at);
      });
    out.timeline = objs(p.timeline, 30)
      .filter((x) => stamp(x.at) && typeof x.topic === 'string' && x.topic.trim())
      .map((x) => {
        const o: Record<string, unknown> = { at: stamp(x.at), topic: cut(x.topic, 200) };
        const note = text(x.note, 300);
        if (note) o.note = note;
        return o;
      });
    out.decisions = strs(p.decisions, 10, 300);
    out.homework = strs(p.homework, 10, 300);
    out.openQuestions = objs(p.openQuestions, 15)
      .filter((x) => typeof x.question === 'string' && x.question.trim())
      .map((x) => {
        const o: Record<string, unknown> = { question: cut(x.question, 300) };
        if (['transcript', 'qa', 'chat'].includes(String(x.source))) o.source = x.source;
        return withAt(o, x.at);
      });
    out.struggled = objs(p.struggled, 20)
      .filter((x) => typeof x.learner === 'string' && x.learner.trim() && typeof x.reason === 'string' && x.reason.trim())
      .map((x) => ({ learner: cut(x.learner, 120), reason: cut(x.reason, 300) }));
    out.silent = strs(p.silent, 50, 120);
    out.techIssues = objs(p.techIssues, 10)
      .filter((x) => typeof x.problem === 'string' && x.problem.trim())
      .map((x) => {
        const o: Record<string, unknown> = { problem: cut(x.problem, 200) };
        const m = num(x.minutesLost);
        if (m != null) o.minutesLost = m;
        const note = text(x.note, 300);
        if (note) o.note = note;
        return o;
      });
    const total = num(p.techMinutesLost);
    if (total != null) out.techMinutesLost = total;
    out.keep = objs(p.keep, 7)
      .filter((x) => typeof x.title === 'string' && x.title.trim())
      .map((x) => {
        const o: Record<string, unknown> = { title: cut(x.title, 200) };
        const ev = text(x.evidence, 400);
        if (ev) o.evidence = ev;
        return o;
      });
    out.change = objs(p.change, 7)
      .filter((x) => typeof x.title === 'string' && x.title.trim() && typeof x.action === 'string' && x.action.trim())
      .map((x) =>
        withAt(
          {
            title: cut(x.title, 200),
            action: cut(x.action, 400),
            evidence: text(x.evidence, 400) ?? '—',
          },
          x.at,
        ),
      );
    const msg = text(p.studentMessage, 2000);
    if (msg) out.studentMessage = msg;
    out.nextLessonNote = strs(p.nextLessonNote, 3, 300);
    return out;
  }

  private async askForReport(
    messages: ChatMessage[],
    signal: AbortSignal,
  ): Promise<LessonAnalysisReport | null> {
    let current = messages;
    for (let attempt = 0; attempt < 2; attempt++) {
      const raw = await this.withRetry(
        () => this.llm.complete(current, { temperature: 0.2, maxTokens: 7_000, signal }),
        signal,
      );
      const json = this.extractJson(raw);
      const parsed = lessonAnalysisReportSchema.safeParse(this.tidyReport(json));
      if (parsed.success) return parsed.data;
      const problem = json
        ? parsed.error.issues
            .slice(0, 6)
            .map((i) => `${i.path.join('.')}: ${i.message}`)
            .join('; ')
        : 'it was not a JSON object';
      this.logger.warn(`analysis report rejected (attempt ${attempt + 1}): ${problem}`);
      current = repairMessages(messages, raw, problem);
    }
    return null;
  }
}
