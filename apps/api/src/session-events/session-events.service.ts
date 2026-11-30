import { Inject, Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { DRIZZLE, type Db } from '../db/db.module';
import { liveSessions, sessionEvents } from '../db/schema';

/** What the gateway records (see `session_events` in schema.ts). */
export type SessionEventKind =
  | 'call_join'
  | 'call_leave'
  | 'qa_ask'
  | 'qa_status'
  | 'qa_snapshot'
  | 'focus'
  | 'call_end'
  | 'diag_open'
  | 'diag_resolve';

export interface SessionEventRow {
  kind: SessionEventKind;
  actor: string | null;
  data: Record<string, unknown> | null;
  at: Date;
}

interface Pending {
  sessionId: string;
  kind: SessionEventKind;
  actor: string | null;
  data: Record<string, unknown> | null;
  at: Date;
}

/** Flush the buffer this often, or as soon as it holds this many events. */
const FLUSH_MS = 3_000;
const FLUSH_AT = 200;
/** Never keep more than this in memory if the database is down. */
const BUFFER_CAP = 5_000;

/**
 * Persists the live-session signals that the realtime gateway otherwise keeps
 * only in memory, so the «Протокол урока» job (which runs after the lesson,
 * possibly after a redeploy) can still see them.
 *
 * `record()` never throws and never awaits the database: events are buffered
 * and written in batches. Each event gets the session's organisation id; an
 * event of a session that does not exist is dropped.
 */
@Injectable()
export class SessionEventsService implements OnModuleDestroy {
  private readonly logger = new Logger(SessionEventsService.name);
  private buffer: Pending[] = [];
  private timer: NodeJS.Timeout | null = null;
  private flushing: Promise<void> | null = null;
  private readonly orgBySession = new Map<string, string | null>();

  constructor(@Inject(DRIZZLE) private readonly db: Db) {}

  record(
    sessionId: string,
    kind: SessionEventKind,
    actor?: string | null,
    data?: Record<string, unknown> | null,
  ): void {
    if (typeof sessionId !== 'string' || !/^[0-9a-f-]{36}$/i.test(sessionId)) return;
    if (this.buffer.length >= BUFFER_CAP) this.buffer.shift();
    this.buffer.push({ sessionId, kind, actor: actor ?? null, data: data ?? null, at: new Date() });
    if (this.buffer.length >= FLUSH_AT) void this.flush();
    else if (!this.timer) {
      this.timer = setTimeout(() => void this.flush(), FLUSH_MS);
      this.timer.unref?.();
    }
  }

  /** Write what is buffered (also called before reading a session's events). */
  async flush(): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.flushing) await this.flushing;
    if (this.buffer.length === 0) return;
    const batch = this.buffer;
    this.buffer = [];
    this.flushing = this.write(batch).finally(() => {
      this.flushing = null;
    });
    await this.flushing;
  }

  private async write(batch: Pending[]): Promise<void> {
    try {
      const unknown = [...new Set(batch.map((e) => e.sessionId))].filter(
        (id) => !this.orgBySession.has(id),
      );
      if (unknown.length) {
        const rows = await this.db
          .select({ id: liveSessions.id, orgId: liveSessions.organizationId })
          .from(liveSessions)
          .where(inArray(liveSessions.id, unknown));
        for (const r of rows) this.orgBySession.set(r.id, r.orgId ?? null);
        if (this.orgBySession.size > 5_000) this.orgBySession.clear();
      }
      const values = batch
        .filter((e) => this.orgBySession.has(e.sessionId))
        .map((e) => ({
          sessionId: e.sessionId,
          organizationId: this.orgBySession.get(e.sessionId) ?? null,
          kind: e.kind,
          actor: e.actor,
          data: e.data,
          at: e.at,
        }));
      for (let i = 0; i < values.length; i += 500) {
        await this.db.insert(sessionEvents).values(values.slice(i, i + 500));
      }
    } catch (err) {
      // Signals are a bonus for the protocol — never break the live lesson.
      this.logger.warn(`could not store ${batch.length} session events: ${String(err)}`);
    }
  }

  /** Every stored event of one session, oldest first. Caller checks the org. */
  async list(orgId: string, sessionId: string): Promise<SessionEventRow[]> {
    await this.flush();
    const rows = await this.db
      .select({
        kind: sessionEvents.kind,
        actor: sessionEvents.actor,
        data: sessionEvents.data,
        at: sessionEvents.at,
      })
      .from(sessionEvents)
      .where(and(eq(sessionEvents.sessionId, sessionId), eq(sessionEvents.organizationId, orgId)))
      .orderBy(asc(sessionEvents.at))
      .limit(50_000);
    return rows.map((r) => ({
      kind: r.kind as SessionEventKind,
      actor: r.actor,
      data: (r.data as Record<string, unknown> | null) ?? null,
      at: r.at,
    }));
  }

  async onModuleDestroy(): Promise<void> {
    await this.flush();
  }
}
