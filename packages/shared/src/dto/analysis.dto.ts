import { z } from 'zod';

/**
 * «ИИ-разбор урока» — the AI analysis of a recorded lesson: its audio is
 * transcribed, then an LLM reports the lesson's strong and weak sides.
 * The report shape below is the single contract between the API (which asks
 * the model for exactly this JSON and validates it) and the web UI.
 */

/** A position in the recording, `mm:ss` (or `h:mm:ss` for long lessons). */
const timestamp = z
  .string()
  .trim()
  .regex(/^(\d{1,2}:)?\d{1,3}:\d{2}$/);
const score = z.number().min(1).max(10);

/**
 * «Протокол урока» — what the trainer takes away after the lesson: what was
 * actually covered against the plan, decisions and homework, open questions,
 * who struggled, technical losses, keep / change, a ready message to the
 * students and a short note for the next lesson. Written by the model from
 * the transcript plus a digest of the session's signals. Every field is
 * optional: analyses made before the protocol existed have none.
 */
const short = (max: number) => z.string().trim().min(1).max(max);

export const LESSON_PROTOCOL_AGENDA_STATUSES = ['covered', 'partly', 'skipped', 'extra'] as const;
export type LessonProtocolAgendaStatus = (typeof LESSON_PROTOCOL_AGENDA_STATUSES)[number];

export const lessonProtocolSchema = z.object({
  /** Planned items (lesson blocks) vs what the recording shows was covered. */
  agenda: z
    .array(
      z.object({
        title: short(200),
        status: z.enum(LESSON_PROTOCOL_AGENDA_STATUSES),
        at: timestamp.optional(),
        note: z.string().trim().max(300).optional(),
      }),
    )
    .max(30)
    .optional(),
  /** The lesson's course with time codes. */
  timeline: z
    .array(z.object({ at: timestamp, topic: short(200), note: z.string().trim().max(300).optional() }))
    .max(30)
    .optional(),
  /** Decisions / agreements made with the group. */
  decisions: z.array(short(300)).max(10).optional(),
  /** Homework announced during the lesson. */
  homework: z.array(short(300)).max(10).optional(),
  /** Questions left without an answer (from the transcript and Q&A). */
  openQuestions: z
    .array(
      z.object({
        question: short(300),
        source: z.enum(['transcript', 'qa', 'chat']).optional(),
        at: timestamp.optional(),
      }),
    )
    .max(15)
    .optional(),
  /** Learners who struggled (name for the trainer; the model only saw a label). */
  struggled: z
    .array(z.object({ learner: short(120), reason: short(300) }))
    .max(20)
    .optional(),
  /** Learners who stayed silent all lesson. */
  silent: z.array(short(120)).max(50).optional(),
  /** Technical problems and what they cost. */
  techIssues: z
    .array(
      z.object({
        problem: short(200),
        minutesLost: z.number().min(0).max(600).optional(),
        note: z.string().trim().max(300).optional(),
      }),
    )
    .max(10)
    .optional(),
  /** Minutes of the lesson lost to technical problems, in total (estimate). */
  techMinutesLost: z.number().min(0).max(600).optional(),
  /** What worked and should stay. */
  keep: z
    .array(z.object({ title: short(200), evidence: z.string().trim().max(400).optional() }))
    .max(7)
    .optional(),
  /** What to change next time — concrete, each with evidence. */
  change: z
    .array(
      z.object({
        title: short(200),
        action: short(400),
        evidence: short(400),
        at: timestamp.optional(),
      }),
    )
    .max(7)
    .optional(),
  /** Ready message for the students: short recap + homework. */
  studentMessage: z.string().trim().max(2000).optional(),
  /** Three lines for the trainer's preparation of the next lesson. */
  nextLessonNote: z.array(short(300)).max(3).optional(),
});
export type LessonProtocol = z.infer<typeof lessonProtocolSchema>;

/**
 * Facts the server collected about the session (not written by the model):
 * shown next to the protocol so the trainer sees the numbers it is based on.
 */
export const lessonSignalsSchema = z.object({
  attendance: z
    .object({
      joined: z.number().int().min(0),
      peak: z.number().int().min(0).optional(),
      leftEarly: z.number().int().min(0).optional(),
      removed: z.number().int().min(0).optional(),
    })
    .optional(),
  chat: z
    .object({ messages: z.number().int().min(0), questions: z.number().int().min(0) })
    .optional(),
  qa: z.object({ asked: z.number().int().min(0), answered: z.number().int().min(0) }).optional(),
  pulse: z
    .array(
      z.object({
        question: z.string().max(200),
        understanding: z.number().min(0).max(100),
        answered: z.number().int().min(0),
        eligible: z.number().int().min(0),
      }),
    )
    .max(30)
    .optional(),
  tech: z
    .array(
      z.object({
        kind: z.string().max(40),
        count: z.number().int().min(0),
        people: z.number().int().min(0),
        minutes: z.number().min(0),
      }),
    )
    .max(40)
    .optional(),
  tasks: z
    .array(
      z.object({
        title: z.string().max(200),
        answered: z.number().int().min(0),
        total: z.number().int().min(0),
      }),
    )
    .max(80)
    .optional(),
});
export type LessonSignals = z.infer<typeof lessonSignalsSchema>;

/**
 * «Норма контроля» — the second AI agent grades the trainer against these
 * criteria (0–10 each). The pass/fail verdict is computed on the server from
 * the scores, never taken from the model.
 */
export const LESSON_QUALITY_CRITERIA = [
  'structure',
  'clarity',
  'practice',
  'engagement',
  'pace',
  'problems',
  'closure',
] as const;
export type LessonQualityCriterion = (typeof LESSON_QUALITY_CRITERIA)[number];
/** Pass: total ≥ 70 of 100 and no criterion below 4 of 10. */
export const LESSON_QUALITY_PASS_TOTAL = 70;
export const LESSON_QUALITY_MIN_CRITERION = 4;

export const lessonQualitySchema = z.object({
  verdict: z.enum(['pass', 'fail']),
  /** 0–100: mean of the criteria × 10. */
  total: z.number().min(0).max(100),
  criteria: z
    .array(
      z.object({
        key: z.enum(LESSON_QUALITY_CRITERIA),
        score: z.number().min(0).max(10),
        /** Why this score: a concrete moment from the lesson. */
        comment: z.string().trim().min(1).max(500),
      }),
    )
    .min(1)
    .max(LESSON_QUALITY_CRITERIA.length),
  /** 2–4 sentences to the trainer, respectful and concrete. */
  forTrainer: z.string().trim().min(1).max(1200),
  /** What must change before the next lesson (empty when nothing is critical). */
  mustFix: z.array(z.string().trim().min(1).max(300)).max(5),
});
export type LessonQuality = z.infer<typeof lessonQualitySchema>;

export const lessonAnalysisReportSchema = z.object({
  /** 2–4 sentences: what the lesson was and how it went. */
  summary: z.string().trim().min(1).max(2000),
  score: z.object({
    overall: score,
    clarity: score,
    structure: score,
    engagement: score,
    pace: score,
    practice: score,
  }),
  strengths: z
    .array(
      z.object({
        title: z.string().trim().min(1).max(200),
        /** A quote or a concrete moment from the transcript. */
        evidence: z.string().trim().min(1).max(600),
        at: timestamp.optional(),
      }),
    )
    .max(8),
  weaknesses: z
    .array(
      z.object({
        title: z.string().trim().min(1).max(200),
        evidence: z.string().trim().min(1).max(600),
        at: timestamp.optional(),
        /** What to do differently next time. */
        fix: z.string().trim().min(1).max(600),
      }),
    )
    .max(8),
  timeline: z
    .array(
      z.object({
        from: timestamp,
        to: timestamp,
        topic: z.string().trim().min(1).max(200),
        note: z.string().trim().max(400).optional(),
      }),
    )
    .max(24),
  engagement: z.object({
    /** Share of the talking done by the teacher, 0–100. */
    teacherTalkShare: z.number().min(0).max(100).optional(),
    studentQuestions: z.number().int().min(0),
    /** One sentence about the «Пульс класса» checks, if there were any. */
    pulse: z.string().trim().max(400).optional(),
    /** Names of people who stayed passive. */
    passive: z.array(z.string().trim().min(1).max(120)).max(50).optional(),
  }),
  /** Concrete actions for the next lesson, most important first. */
  recommendations: z.array(z.string().trim().min(1).max(400)).max(5),
  quotes: z
    .array(z.object({ at: timestamp, text: z.string().trim().min(1).max(400) }))
    .max(8)
    .optional(),
  /** «Протокол урока» (absent in analyses made before it existed). */
  protocol: lessonProtocolSchema.optional(),
  /** Facts collected by the server (attached after validation, not by the model). */
  signals: lessonSignalsSchema.optional(),
  /** «Норма контроля» from the quality agent (absent in older analyses). */
  quality: lessonQualitySchema.optional(),
});
export type LessonAnalysisReport = z.infer<typeof lessonAnalysisReportSchema>;

export const LESSON_ANALYSIS_STATUSES = [
  'queued',
  'processing',
  'done',
  'failed',
] as const;
export type LessonAnalysisStatus = (typeof LESSON_ANALYSIS_STATUSES)[number];

/** What the job is doing right now (drives the progress label in the UI). */
export const LESSON_ANALYSIS_STAGES = [
  'queued',
  'transcribing',
  'context',
  'notes',
  'report',
  'done',
] as const;
export type LessonAnalysisStage = (typeof LESSON_ANALYSIS_STAGES)[number];

/** Languages a report can be written in (the teacher's UI locale). */
export const LESSON_ANALYSIS_LOCALES = ['ru', 'uz', 'kk', 'en'] as const;
export type LessonAnalysisLocale = (typeof LESSON_ANALYSIS_LOCALES)[number];

/** Client-generated id of one recording: ties the audio pieces together. */
export const analysisRecordingIdSchema = z.string().regex(/^[\w-]{8,64}$/);

/** Max size of one uploaded audio piece. */
export const ANALYSIS_AUDIO_PIECE_MAX_BYTES = 1024 * 1024;
/** Where the job took the lesson's sound from. */
export const LESSON_ANALYSIS_AUDIO_SOURCES = ['browser', 'recording'] as const;
export type LessonAnalysisAudioSource = (typeof LESSON_ANALYSIS_AUDIO_SOURCES)[number];

/** Whisper's file limit — at 24 kbps this is about 2 h 15 min of audio. */
export const ANALYSIS_AUDIO_MAX_BYTES = 25 * 1024 * 1024;

/** Fields of `POST /sessions/:id/analysis/audio` (multipart, next to `file`). */
export const uploadAnalysisAudioSchema = z.object({
  recordingId: analysisRecordingIdSchema,
  seq: z.coerce.number().int().min(0).max(100_000),
});
export type UploadAnalysisAudioDto = z.infer<typeof uploadAnalysisAudioSchema>;

/** Body of `POST /sessions/:id/analysis/finish`. */
export const finishAnalysisSchema = z.object({
  recordingId: analysisRecordingIdSchema,
  title: z.string().trim().min(1).max(200),
  locale: z.enum(LESSON_ANALYSIS_LOCALES).catch('ru'),
  mimeType: z.string().trim().max(100).optional(),
  durationSec: z.number().int().min(0).max(6 * 3600).optional(),
});
export type FinishAnalysisDto = z.infer<typeof finishAnalysisSchema>;

/**
 * Body of `POST /sessions/:id/analysis/protocol` — build the protocol after
 * the lesson from the call recording kept on the server.
 */
export const generateProtocolSchema = z.object({
  locale: z.enum(LESSON_ANALYSIS_LOCALES).catch('ru'),
});
export type GenerateProtocolDto = z.infer<typeof generateProtocolSchema>;

/** `GET /sessions/:id/analysis`. */
export interface SessionAnalysisState {
  analysis: LessonAnalysis | null;
  /** A call recording of this session is on the server: «Сформировать протокол» works. */
  recordingAvailable: boolean;
}

/**
 * One recorded lesson on the «ИИ-контроль» page: the session, whether its call
 * recording is still on the server, the latest analysis and whether the
 * quality agent is working on it right now.
 */
export interface AiControlItem {
  sessionId: string;
  lessonId: string | null;
  title: string;
  /** Company / group the lesson is filed under. */
  category: string | null;
  /** When the lesson took place (session start), ISO. */
  date: string;
  /** The server copy of the call recording exists: «Сформировать протокол» works. */
  hasRecording: boolean;
  analysis: LessonAnalysis | null;
  /** The quality agent («Норма контроля») is running for this session. */
  qualityRunning: boolean;
}

/** One analysis as the API returns it. */
export interface LessonAnalysis {
  id: string;
  sessionId: string;
  lessonId: string | null;
  status: LessonAnalysisStatus;
  /** 0–100. */
  progress: number;
  stage: LessonAnalysisStage;
  title: string;
  locale: LessonAnalysisLocale;
  durationSec: number | null;
  /** Browser audio copy or the server's call recording (null for old rows). */
  audioSource: LessonAnalysisAudioSource | null;
  /** Timestamped transcript (`[mm:ss] text` per line); null until ready. */
  transcript: string | null;
  report: LessonAnalysisReport | null;
  /** Machine-readable failure reason (e.g. `audio_too_large`). */
  error: string | null;
  createdAt: string;
  finishedAt: string | null;
}
