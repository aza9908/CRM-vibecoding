import { and, asc, eq, inArray } from 'drizzle-orm';
import { isSectionHeader, sectionTitle, type LessonSignals } from '@lms/shared';
import type { Db } from '../db/db.module';
import {
  lessonBlocks,
  lessons,
  liveSessions,
  participants,
  pulseChecks,
  responses,
  sessionChatMessages,
} from '../db/schema';
import type { SessionEventRow } from '../session-events/session-events.service';
import { formatStamp } from './analysis.prompts';

/**
 * «Протокол урока» — a compact, anonymised digest of what the LMS recorded
 * about a live session, for the final report prompt, plus the same facts as
 * numbers for the UI.
 *
 * Privacy: students appear ONLY as «Участник N» (by join order). Names stay
 * in `labels` (this process) so the model's labels can be mapped back for
 * the trainer; phones, e-mails and companies are never read. Free text
 * (chat / Q&A) is scrubbed of e-mail addresses and phone numbers.
 */
export interface SessionDigest {
  /** Text for the prompt (bounded). */
  text: string;
  /** Planned agenda: lesson sections or headings / tasks, in order. */
  agenda: string[];
  facts: LessonSignals;
  /** «Участник N» → display name (never sent to the model). */
  labels: Map<string, string>;
  lessonTitle: string | null;
}

/** Minutes a technical problem left open is counted at most. */
const OPEN_ISSUE_CAP_MS = 30 * 60_000;
/** Leaving the call this long before its end counts as «left early». */
const LEFT_EARLY_MS = 10 * 60_000;
const PROMPT_MAX_CHARS = 12_000;

export const participantLabel = (n: number) => `Участник ${n}`;

/** Remove e-mail addresses and phone-like numbers from free text. */
export function scrub(text: string, max: number): string {
  const clean = text
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '[email]')
    .replace(/\+?\d[\d\s().-]{7,}\d/g, '[phone]')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

/** First non-empty line of a block, markdown stripped. */
function firstLine(content: string | null | undefined, max = 90): string {
  const line =
    (content ?? '')
      .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      .split('\n')
      .map((l) => l.replace(/[#*_`>|]/g, ' ').replace(/\s+/g, ' ').trim())
      .find((l) => l.length > 0) ?? '';
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

const TASK_TYPES_EXCLUDED = new Set(['text', 'image']);

export async function buildSessionDigest(input: {
  db: Db;
  orgId: string;
  sessionId: string;
  events: SessionEventRow[];
  /** Wall-clock moment the recording (transcript 00:00) started, if known. */
  recordingStart: Date | null;
}): Promise<SessionDigest> {
  const { db, sessionId, events, recordingStart } = input;
  const lines: string[] = [];
  const facts: LessonSignals = {};

  const session = await db.query.liveSessions.findFirst({
    where: and(eq(liveSessions.id, sessionId), eq(liveSessions.organizationId, input.orgId)),
    columns: { lessonId: true, startTime: true, endTime: true, createdAt: true },
  });

  // ── people and labels ─────────────────────────────────────────────────
  const people = await db
    .select({
      id: participants.id,
      name: participants.name,
      createdAt: participants.createdAt,
      removedAt: participants.removedAt,
    })
    .from(participants)
    .where(eq(participants.sessionId, sessionId))
    .orderBy(asc(participants.createdAt));
  const labelOf = new Map<string, string>();
  const labels = new Map<string, string>();
  for (const p of people) {
    const label = participantLabel(labelOf.size + 1);
    labelOf.set(p.id, label);
    labels.set(label, p.name);
  }
  const active = people.filter((p) => !p.removedAt);

  /** Position of a wall-clock moment on the recording (`[mm:ss]`), or `hh:mm`. */
  const when = (at: Date | null | undefined): string => {
    if (!at) return '?';
    if (recordingStart) {
      const sec = (at.getTime() - recordingStart.getTime()) / 1000;
      if (sec >= -60) return `[${formatStamp(Math.max(0, sec))}]`;
    }
    return at.toISOString().slice(11, 16) + ' UTC';
  };

  const start = session?.startTime ?? session?.createdAt ?? people[0]?.createdAt ?? null;
  const callEnd = [...events].reverse().find((e) => e.kind === 'call_end')?.at ?? null;
  const lastEvent = events.at(-1)?.at ?? null;
  const end = session?.endTime ?? callEnd ?? lastEvent;
  if (start && end) {
    lines.push(
      `Session: started ${start.toISOString().slice(11, 16)} UTC, ended ${end.toISOString().slice(11, 16)} UTC (${Math.max(0, Math.round((end.getTime() - start.getTime()) / 60_000))} min).${recordingStart ? ` Recording (transcript 00:00) started ${recordingStart.toISOString().slice(11, 16)} UTC; signal times below are given as [mm:ss] on the recording when possible.` : ''}`,
    );
  }

  // ── attendance: joins, peak in the call, left early ───────────────────
  const peerRole = new Map<string, string>();
  const peerActor = new Map<string, string>();
  const present = new Set<string>();
  let peak = 0;
  const lastLeave = new Map<string, Date>();
  for (const e of events) {
    const role = typeof e.data?.role === 'string' ? e.data.role : undefined;
    const peer = typeof e.data?.peer === 'string' ? e.data.peer : undefined;
    if (e.kind === 'call_join' && e.actor) {
      if (peer) {
        peerActor.set(peer, e.actor);
        if (role) peerRole.set(peer, role);
      }
      if (role !== 'host') {
        present.add(e.actor);
        peak = Math.max(peak, present.size);
        lastLeave.delete(e.actor);
      }
    } else if (e.kind === 'call_leave' && e.actor) {
      if (present.delete(e.actor)) lastLeave.set(e.actor, e.at);
    } else if (e.kind === 'call_end') {
      present.clear();
    }
  }
  const leftEarly = end
    ? [...lastLeave].filter(([, at]) => end.getTime() - at.getTime() > LEFT_EARLY_MS)
    : [];
  const lateJoiners = start
    ? active.filter((p) => p.createdAt && p.createdAt.getTime() - start.getTime() > LEFT_EARLY_MS)
    : [];
  facts.attendance = {
    joined: active.length,
    ...(peak > 0 ? { peak } : {}),
    ...(lastLeave.size || peak ? { leftEarly: leftEarly.length } : {}),
    removed: people.length - active.length,
  };
  lines.push(
    `Attendance: ${active.length} joined by code${people.length - active.length ? ` (+${people.length - active.length} removed by the teacher)` : ''}` +
      (peak ? `, peak ${peak} at the same time in the video call` : '') +
      (lateJoiners.length ? `, ${lateJoiners.length} joined >10 min late (${lateJoiners.map((p) => labelOf.get(p.id)).slice(0, 12).join(', ')})` : '') +
      (leftEarly.length
        ? `, ${leftEarly.length} left the call >10 min before the end (${leftEarly
            .map(([who, at]) => `${labelOf.get(who) ?? 'staff'} ${when(at)}`)
            .slice(0, 12)
            .join(', ')})`
        : '') +
      '.',
  );

  // ── agenda and task completion ────────────────────────────────────────
  let lessonTitle: string | null = null;
  const agenda: string[] = [];
  const perLearnerDone = new Map<string, number>();
  let taskCount = 0;
  const blockTitle = new Map<string, string>();
  if (session?.lessonId) {
    const lesson = await db.query.lessons.findFirst({
      where: eq(lessons.id, session.lessonId),
      columns: { title: true },
    });
    lessonTitle = lesson?.title ?? null;
    const blocks = await db
      .select({
        id: lessonBlocks.id,
        type: lessonBlocks.type,
        content: lessonBlocks.content,
        blockRole: lessonBlocks.blockRole,
      })
      .from(lessonBlocks)
      .where(eq(lessonBlocks.lessonId, session.lessonId))
      .orderBy(asc(lessonBlocks.orderIndex))
      .limit(200);
    for (const b of blocks) blockTitle.set(b.id, firstLine(b.content));

    // Planned agenda: the lesson's sections when it has them; otherwise the
    // titles of its text blocks — just the «ШАГ N / STEP N / 1.» ones when
    // the lesson is built that way — without prompt / file snippets.
    const headers = blocks.filter((b) => isSectionHeader(b));
    if (headers.length) {
      agenda.push(...headers.map((h) => sectionTitle(h)).filter(Boolean));
    } else {
      const titles = blocks
        .filter((b) => b.type === 'text' && b.blockRole !== 'agenda')
        .map((b) => firstLine(b.content))
        .filter((t) => t && !/^(промпт|prompt|файл|file|fayl|совет|tips?)\b/i.test(t));
      const steps = titles.filter((t) => /^(шаг|step|qadam|қадам|модуль|module|часть|part)\s*\d+|^\d+[.)]\s/i.test(t));
      agenda.push(...(steps.length >= 3 ? steps : titles));
      if (agenda.length < 2) {
        for (const b of blocks) {
          if (!TASK_TYPES_EXCLUDED.has(b.type) && blockTitle.get(b.id)) agenda.push(blockTitle.get(b.id)!);
        }
      }
    }

    const tasks = blocks.filter((b) => !TASK_TYPES_EXCLUDED.has(b.type));
    taskCount = tasks.length;
    const done =
      active.length && tasks.length
        ? await db
            .select({ participantId: responses.participantId, blockId: responses.blockId })
            .from(responses)
            .where(
              and(
                inArray(
                  responses.participantId,
                  active.map((p) => p.id),
                ),
                inArray(
                  responses.blockId,
                  tasks.map((t) => t.id),
                ),
                eq(responses.isCompleted, true),
              ),
            )
        : [];
    const doneBy = new Map<string, number>();
    for (const d of done) {
      if (!d.blockId || !d.participantId) continue;
      doneBy.set(d.blockId, (doneBy.get(d.blockId) ?? 0) + 1);
      perLearnerDone.set(d.participantId, (perLearnerDone.get(d.participantId) ?? 0) + 1);
    }
    facts.tasks = tasks.slice(0, 80).map((t) => ({
      title: (blockTitle.get(t.id) ?? '').slice(0, 200) || t.type,
      answered: doneBy.get(t.id) ?? 0,
      total: active.length,
    }));
    if (tasks.length) {
      lines.push(`Workbook tasks (answered / joined):`);
      for (const t of tasks.slice(0, 40)) {
        lines.push(`- [${t.type}]${blockTitle.get(t.id) ? ` ${blockTitle.get(t.id)}` : ''} — ${doneBy.get(t.id) ?? 0}/${active.length}`);
      }
    }
  }
  const agendaClean = [...new Set(agenda.map((a) => a.trim()).filter(Boolean))].slice(0, 25);

  // ── focus timeline (what the teacher put on everyone's screen) ─────────
  const focus: string[] = [];
  let lastFocus = '';
  for (const e of events) {
    if (e.kind !== 'focus') continue;
    const id = typeof e.data?.blockId === 'string' ? e.data.blockId : '';
    if (!id || id === lastFocus) continue;
    lastFocus = id;
    focus.push(`${when(e.at)} ${blockTitle.get(id) || 'block'}`);
  }
  if (focus.length) {
    lines.push('Teacher focused these workbook blocks (in order):', ...focus.slice(0, 40).map((f) => `- ${f}`));
  }

  // ── chat ──────────────────────────────────────────────────────────────
  const chat = await db
    .select({
      senderId: sessionChatMessages.senderId,
      role: sessionChatMessages.role,
      text: sessionChatMessages.text,
      createdAt: sessionChatMessages.createdAt,
    })
    .from(sessionChatMessages)
    .where(eq(sessionChatMessages.sessionId, sessionId))
    .orderBy(asc(sessionChatMessages.createdAt))
    .limit(2_000);
  const chatBy = new Map<string, number>();
  const studentChat = chat.filter((m) => m.role !== 'teacher');
  for (const m of studentChat) chatBy.set(m.senderId, (chatBy.get(m.senderId) ?? 0) + 1);
  const chatQuestions = studentChat.filter((m) => m.text.includes('?'));
  facts.chat = { messages: chat.length, questions: chatQuestions.length };
  if (chat.length) {
    lines.push(
      `Group chat: ${chat.length} messages (${studentChat.length} from students, ${chatQuestions.length} student questions).`,
    );
    for (const m of chatQuestions.slice(-8)) {
      lines.push(`- ${when(m.createdAt)} ${labelOf.get(m.senderId) ?? 'student'}: ${scrub(m.text, 140)}`);
    }
  }

  // ── Q&A ───────────────────────────────────────────────────────────────
  interface Qa {
    id: string;
    text: string;
    author: string | null;
    staff: boolean;
    at: Date | null;
    status: string;
    votes: number | null;
  }
  const qa = new Map<string, Qa>();
  for (const e of events) {
    const id = typeof e.data?.id === 'string' ? e.data.id : '';
    if (e.kind === 'qa_ask' && id) {
      qa.set(id, {
        id,
        text: String(e.data?.text ?? ''),
        author: e.actor,
        staff: e.data?.staff === true,
        at: e.at,
        status: 'open',
        votes: null,
      });
    } else if (e.kind === 'qa_status' && id && qa.has(id)) {
      qa.get(id)!.status = String(e.data?.status ?? 'open');
    } else if (e.kind === 'qa_snapshot' && Array.isArray(e.data?.questions)) {
      for (const raw of e.data.questions as Record<string, unknown>[]) {
        const qid = typeof raw?.id === 'string' ? raw.id : '';
        if (!qid) continue;
        const cur = qa.get(qid);
        qa.set(qid, {
          id: qid,
          text: String(raw.text ?? cur?.text ?? ''),
          author: typeof raw.authorId === 'string' ? raw.authorId : (cur?.author ?? null),
          staff: cur?.staff ?? false,
          at: cur?.at ?? null,
          status: String(raw.status ?? cur?.status ?? 'open'),
          votes: typeof raw.votes === 'number' ? raw.votes : null,
        });
      }
    }
  }
  const questions = [...qa.values()].filter((q) => !q.staff && q.text.trim());
  const answered = questions.filter((q) => q.status === 'answered').length;
  facts.qa = { asked: questions.length, answered };
  if (questions.length) {
    lines.push(`Q&A board: ${questions.length} questions, ${answered} marked answered by the teacher:`);
    for (const q of questions.slice(0, 15)) {
      lines.push(
        `- [${q.status === 'answered' ? 'answered' : 'open'}] ${scrub(q.text, 160)} (votes ${q.votes ?? 0}, ${q.author ? (labelOf.get(q.author) ?? 'staff') : 'student'}, ${when(q.at)})`,
      );
    }
  }

  // ── «Пульс класса» ────────────────────────────────────────────────────
  const pulses = await db
    .select()
    .from(pulseChecks)
    .where(eq(pulseChecks.sessionId, sessionId))
    .orderBy(asc(pulseChecks.startedAt))
    .limit(30);
  const pulseNo = new Map<string, number>();
  const pulseSilent = new Map<string, number>();
  if (pulses.length) {
    facts.pulse = pulses.map((p) => ({
      question: p.question.slice(0, 200),
      understanding: p.understanding,
      answered: p.answered,
      eligible: p.eligible,
    }));
    lines.push('«Пульс класса» checks (is everything clear?):');
    for (const p of pulses) {
      const answers = (Array.isArray(p.answers) ? p.answers : []) as { id?: string; value?: string }[];
      const pending = (Array.isArray(p.pending) ? p.pending : []) as { id?: string }[];
      const no = answers.filter((a) => a.value === 'no' && a.id && labelOf.has(a.id));
      for (const a of no) pulseNo.set(a.id!, (pulseNo.get(a.id!) ?? 0) + 1);
      for (const x of pending) {
        if (x.id && labelOf.has(x.id)) pulseSilent.set(x.id, (pulseSilent.get(x.id) ?? 0) + 1);
      }
      lines.push(
        `- ${when(p.startedAt)} "${scrub(p.question, 100)}": understanding ${p.understanding}%, answered ${p.answered}/${p.eligible}` +
          (no.length ? `, «not clear»: ${no.map((a) => labelOf.get(a.id!)).join(', ')}` : ''),
      );
    }
  }

  // ── technical problems («Помощник тренера») ───────────────────────────
  const openSince = new Map<string, Date>();
  const tech = new Map<string, { count: number; peers: Set<string>; ms: number; hostMs: number }>();
  const techByLearner = new Map<string, number>();
  const closeIssue = (peer: string, kind: string, at: Date) => {
    const key = `${peer}|${kind}`;
    const since = openSince.get(key);
    if (!since) return;
    openSince.delete(key);
    const ms = Math.min(OPEN_ISSUE_CAP_MS, Math.max(0, at.getTime() - since.getTime()));
    const t = tech.get(kind)!;
    t.ms += ms;
    if (peerRole.get(peer) === 'host') t.hostMs += ms;
    const who = peerActor.get(peer);
    if (who && labelOf.has(who)) techByLearner.set(who, (techByLearner.get(who) ?? 0) + ms);
  };
  for (const e of events) {
    const kind = typeof e.data?.kind === 'string' ? e.data.kind : '';
    if (!e.actor || !kind) {
      if (e.kind === 'call_end') {
        for (const key of [...openSince.keys()]) {
          const [peer, k] = key.split('|');
          closeIssue(peer!, k!, e.at);
        }
      }
      continue;
    }
    if (e.kind === 'diag_open') {
      const key = `${e.actor}|${kind}`;
      if (openSince.has(key)) continue;
      openSince.set(key, e.at);
      const t = tech.get(kind) ?? { count: 0, peers: new Set<string>(), ms: 0, hostMs: 0 };
      t.count += 1;
      t.peers.add(e.actor);
      tech.set(kind, t);
    } else if (e.kind === 'diag_resolve') {
      closeIssue(e.actor, kind, e.at);
    }
  }
  const closeAt = end ?? new Date();
  for (const key of [...openSince.keys()]) {
    const [peer, k] = key.split('|');
    closeIssue(peer!, k!, closeAt);
  }
  if (tech.size) {
    const sorted = [...tech].sort((a, b) => b[1].ms - a[1].ms);
    facts.tech = sorted.slice(0, 40).map(([kind, t]) => ({
      kind,
      count: t.count,
      people: t.peers.size,
      minutes: Math.round(t.ms / 6_000) / 10,
    }));
    lines.push('Technical problems detected in the call (kind: times, people, person-minutes open):');
    for (const [kind, t] of sorted.slice(0, 17)) {
      lines.push(
        `- ${kind}: ${t.count}×, ${t.peers.size} people, ${Math.round(t.ms / 60_000)} person-min` +
          (t.hostMs > 30_000 ? ` (the TEACHER had it for ${Math.round(t.hostMs / 60_000)} min — the whole class waited)` : ''),
      );
    }
  }

  // ── per learner (anonymised) ──────────────────────────────────────────
  if (active.length) {
    lines.push(
      'Per student (label: tasks done / tasks, chat messages, pulse «not clear», pulse unanswered, tech-min, flags):',
    );
    const leftSet = new Set(leftEarly.map(([who]) => who));
    const lateSet = new Set(lateJoiners.map((p) => p.id));
    for (const p of active.slice(0, 80)) {
      const flags = [leftSet.has(p.id) ? 'left early' : '', lateSet.has(p.id) ? 'late' : '']
        .filter(Boolean)
        .join(', ');
      lines.push(
        `- ${labelOf.get(p.id)}: ${perLearnerDone.get(p.id) ?? 0}/${taskCount}, chat ${chatBy.get(p.id) ?? 0}, not-clear ${pulseNo.get(p.id) ?? 0}, silent ${pulseSilent.get(p.id) ?? 0}, tech ${Math.round((techByLearner.get(p.id) ?? 0) / 60_000)}${flags ? `, ${flags}` : ''}`,
      );
    }
  }

  let text = lines.join('\n');
  if (text.length > PROMPT_MAX_CHARS) text = `${text.slice(0, PROMPT_MAX_CHARS - 20)}\n…(cut)`;
  return { text, agenda: agendaClean, facts, labels, lessonTitle };
}
