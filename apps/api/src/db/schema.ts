// apps/api/src/db/schema.ts
import {
  pgTable,
  uuid,
  text,
  timestamp,
  integer,
  boolean,
  jsonb,
  pgEnum,
  uniqueIndex,
  index,
  primaryKey,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';

// ── enums ─────────────────────────────────────────────
export const userRole = pgEnum('user_role', [
  'student',
  'teacher',
  'admin',
  'team_lead',
  'methodist',
]);
export const lessonType = pgEnum('lesson_type', ['video', 'stream', 'text']);
// Curriculum position, independent of `lessonType` (delivery medium). Nullable
// on existing rows — only used to group/label lessons in the per-company
// timeline (docs/03 extension): intro (pre-course), workshop, qa, demo_day.
export const lessonKind = pgEnum('lesson_kind', [
  'intro',
  'workshop',
  'qa',
  'demo_day',
]);
export const sessionStatus = pgEnum('session_status', [
  'scheduled',
  'live',
  'ended',
]);
export const blockType = pgEnum('block_type', [
  'text',
  'image',
  'input_text',
  'input_select',
  'input_rating',
  'action_button',
  'input_file',
  'test',
  'checklist',
  'status_board',
]);
export const progressStatus = pgEnum('progress_status', [
  'started',
  'completed',
]);
// Kind of attachable material. We deliberately keep this minimal: a `file`
// lives in the private `course-materials/` S3 bucket (url = S3 key), a `link`
// is an external web URL (url = href) served as-is.
export const materialType = pgEnum('material_type', ['file', 'link']);
// Column/status of an internal task on the Задачи board (Trello-style).
export const taskStatus = pgEnum('task_status', ['todo', 'doing', 'done']);

// ── мультитенантность ─────────────────────────────────
export const organizations = pgTable('organizations', {
  id: uuid('id').defaultRandom().primaryKey(),
  name: text('name').notNull(),
  // Catalog metadata (TZ_LMS_roles_promocodes.md §4.1) — a company is a
  // directory entry, never a login. All nullable/optional: existing rows
  // (created before this field existed) are unaffected.
  slug: text('slug'),
  contactName: text('contact_name'),
  contactEmail: text('contact_email'),
  contactPhone: text('contact_phone'),
  notes: text('notes'),
  isActive: boolean('is_active').notNull().default(true),
  // No FK to `users.id` here on purpose: `users.organizationId` already
  // references `organizations.id`, and a reciprocal reference back would be
  // a circular type between the two tables that TypeScript can't infer
  // (Drizzle needs an explicit type break for that) — application code
  // still enforces that this points at a real user id.
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
});

export const users = pgTable(
  'users',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id').references(() => organizations.id, {
      onDelete: 'cascade',
    }),
    email: text('email').notNull(),
    passwordHash: text('password_hash'), // argon2; null если только OAuth
    fullName: text('full_name'),
    occupation: text('occupation'), // должность, собирается при регистрации
    avatarUrl: text('avatar_url'),
    role: userRole('role').notNull().default('student'),
    // Platform-wide operator: can see/issue promo codes across every
    // organization (not just their own). Not a `userRole` value — it's an
    // orthogonal flag so a platform admin keeps a normal per-org role
    // (teacher/admin/etc.) for everything else. Granted by direct DB write
    // only; there is no self-service or admin-panel path to set it.
    isPlatformAdmin: boolean('is_platform_admin').notNull().default(false),
    // First-login onboarding tour completion, one entry per role (the role
    // string itself is used as the tour id) — a role change makes the array
    // no longer contain the new role, which naturally re-triggers a fresh
    // tour. See `UsersService.completeTour`.
    toursCompleted: text('tours_completed').array(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  },
  (t) => ({
    emailIdx: uniqueIndex('users_email_idx').on(t.email),
    orgIdx: index('users_org_idx').on(t.organizationId),
  }),
);

/**
 * Company promo codes. An admin issues one or more codes for their
 * organization; a new user who enters a valid code at registration joins
 * that organization instead of creating a new one (see `AuthService.register`).
 * `active=false` revokes a code without freeing its string for reuse until
 * the row is deleted — the partial unique index only enforces uniqueness
 * among currently-active codes, mirroring `sessions_code_live_idx` below.
 */
export const promoCodes = pgTable(
  'promo_codes',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    code: text('code').notNull(),
    createdBy: uuid('created_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    active: boolean('active').notNull().default(true),
    maxUses: integer('max_uses'), // null = unlimited
    useCount: integer('use_count').notNull().default(0),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    // Human-readable label for the staff list (TZ §4.2), e.g. "Kaizen, 2nd cohort".
    label: text('label'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  },
  (t) => ({
    codeActiveIdx: uniqueIndex('promo_codes_code_active_idx')
      .on(t.code)
      .where(sql`active = true`),
    orgIdx: index('promo_codes_org_idx').on(t.organizationId),
  }),
);

/**
 * Single-use password reset tokens.
 *
 * Only the SHA-256 hash of the token is stored, so a database leak cannot be
 * replayed to take over accounts — the raw value exists solely in the email we
 * send. Rows are consumed by setting `usedAt` rather than deleted, which keeps
 * a short audit trail and makes replay attempts detectable.
 */
export const passwordResetTokens = pgTable(
  'password_reset_tokens',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    usedAt: timestamp('used_at', { withTimezone: true }),
    requestedIp: text('requested_ip'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  },
  (t) => ({
    tokenHashIdx: uniqueIndex('password_reset_token_hash_idx').on(t.tokenHash),
    userIdx: index('password_reset_user_idx').on(t.userId),
    expiresIdx: index('password_reset_expires_idx').on(t.expiresAt),
  }),
);

// ── контент: курс → модуль → урок → блок ──────────────
export const courses = pgTable('courses', {
  id: uuid('id').defaultRandom().primaryKey(),
  organizationId: uuid('organization_id').references(() => organizations.id),
  title: text('title').notNull(),
  description: text('description'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
});

export const modules = pgTable('modules', {
  id: uuid('id').defaultRandom().primaryKey(),
  courseId: uuid('course_id').references(() => courses.id, {
    onDelete: 'cascade',
  }),
  title: text('title').notNull(),
  code: text('code'), // 'M1', 'M2', 'M3'
  order: integer('order').notNull().default(0),
});

export const lessons = pgTable(
  'lessons',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    // Direct tenant owner. A lesson belongs to an org regardless of whether it
    // is attached to a module yet (the editor creates module-less lessons), so
    // scoping goes through this column — never through module → course.
    organizationId: uuid('organization_id').references(() => organizations.id, {
      onDelete: 'cascade',
    }),
    moduleId: uuid('module_id').references(() => modules.id, {
      onDelete: 'set null',
    }),
    teacherId: uuid('teacher_id').references(() => users.id),
    title: text('title').notNull(),
    type: lessonType('type').notNull().default('stream'),
    kind: lessonKind('kind'),
    contentUrl: text('content_url'),
    order: integer('order').notNull().default(0),
    /** Teacher-set class time shown to students on the schedule; null until scheduled. */
    scheduledAt: timestamp('scheduled_at', { withTimezone: true }),
    // Hides a lesson from the default curriculum/past-lessons views without
    // deleting it — old draft/superseded lessons (e.g. an early "vibe coding"
    // lesson later replaced by a properly numbered one) can be tucked away
    // without losing their content or any student progress tied to them.
    archived: boolean('archived').notNull().default(false),
    /** Free-form group shown as a column in the staff lesson list — usually the
     * client company the lesson was made for ("Кайзен", "Orzu Medical"). */
    category: text('category'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  },
  (t) => ({
    orgIdx: index('lessons_org_idx').on(t.organizationId),
    moduleIdx: index('lessons_module_idx').on(t.moduleId),
    teacherIdx: index('lessons_teacher_idx').on(t.teacherId),
  }),
);

export const lessonOutcomes = pgTable('lesson_outcomes', {
  id: uuid('id').defaultRandom().primaryKey(),
  lessonId: uuid('lesson_id').references(() => lessons.id, {
    onDelete: 'cascade',
  }),
  title: text('title').notNull(),
});

export const lessonBlocks = pgTable(
  'lesson_blocks',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    lessonId: uuid('lesson_id').references(() => lessons.id, {
      onDelete: 'cascade',
    }),
    type: blockType('type').notNull(),
    content: text('content'),
    imageUrl: text('image_url'),
    options: jsonb('options'), // {items:[...], correct:[...]} для test/select
    orderIndex: integer('order_index').notNull().default(0),
    outcomeId: uuid('outcome_id').references(() => lessonOutcomes.id, {
      onDelete: 'set null',
    }),
    blockRole: text('block_role'), // 'system'|'agenda'|'intro'|'reflection'
    generatedBy: text('generated_by').default('manual'), // 'manual'|'ai'|'extracted'
  },
  (t) => ({
    lessonIdx: index('blocks_lesson_idx').on(t.lessonId, t.orderIndex),
  }),
);

// ── live-сессии и участники ───────────────────────────
export const liveSessions = pgTable(
  'live_sessions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    lessonId: uuid('lesson_id').references(() => lessons.id),
    organizationId: uuid('organization_id').references(() => organizations.id),
    code: text('code').notNull(), // 6-значный код входа
    status: sessionStatus('status').notNull().default('scheduled'),
    focusedBlockId: uuid('focused_block_id'), // что «фокусит» учитель
    // How many lesson sections («блоки тетради») the teacher has opened to
    // the class; students receive the content of these only.
    unlockedSections: integer('unlocked_sections').notNull().default(1),
    startTime: timestamp('start_time', { withTimezone: true }),
    endTime: timestamp('end_time', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  },
  (t) => ({
    // частичный уникальный индекс: код уникален только среди ЖИВЫХ сессий
    codeLiveIdx: uniqueIndex('sessions_code_live_idx')
      .on(t.code)
      .where(sql`status = 'live'`),
  }),
);

/**
 * «Пульс класса» — one closed understanding check of a live session: the
 * teacher asked "is everything clear?", people answered with an emoji.
 * Written once, when the check closes; the running check lives in memory in
 * the realtime gateway. `answers` / `pending` are snapshots of who answered
 * what and who stayed silent, for involvement reports.
 */
export const pulseChecks = pgTable(
  'pulse_checks',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => liveSessions.id, { onDelete: 'cascade' }),
    organizationId: uuid('organization_id').references(() => organizations.id),
    question: text('question').notNull(),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull(),
    closedAt: timestamp('closed_at', { withTimezone: true }).notNull().defaultNow(),
    eligible: integer('eligible').notNull().default(0),
    answered: integer('answered').notNull().default(0),
    understanding: integer('understanding').notNull().default(0),
    answers: jsonb('answers').notNull().default([]), // [{id, name, value}]
    pending: jsonb('pending').notNull().default([]), // [{id, name}]
  },
  (t) => ({
    sessionIdx: index('pulse_checks_session_idx').on(t.sessionId),
  }),
);

/**
 * «ИИ-разбор урока» — one AI analysis of a recorded lesson. The browser
 * uploads the recording's audio in pieces during the lesson; when recording
 * stops a row is created (`queued`) and a background job transcribes the
 * audio and asks the LLM for a report on the lesson's strong and weak sides.
 * `report` follows `lessonAnalysisReportSchema` from `@lms/shared`.
 */
export const lessonAnalyses = pgTable(
  'lesson_analyses',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => liveSessions.id, { onDelete: 'cascade' }),
    lessonId: uuid('lesson_id').references(() => lessons.id, {
      onDelete: 'set null',
    }),
    organizationId: uuid('organization_id').references(() => organizations.id),
    /** Client-generated id of the recording — makes `finish` idempotent. */
    recordingId: text('recording_id').notNull(),
    status: text('status').notNull().default('queued'), // queued|processing|done|failed
    progress: integer('progress').notNull().default(0), // 0–100
    stage: text('stage').notNull().default('queued'),
    title: text('title').notNull(),
    locale: text('locale').notNull().default('ru'),
    durationSec: integer('duration_sec'),
    transcript: text('transcript'),
    report: jsonb('report'),
    error: text('error'),
    /** 'browser' (audio copy sent during the lesson) | 'recording' (server call recording). */
    audioSource: text('audio_source'),
    /** Times the job was started — a job cut by restarts is resumed at most a few times. */
    attempts: integer('attempts').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
  },
  (t) => ({
    recordingIdx: uniqueIndex('lesson_analyses_recording_idx').on(t.recordingId),
    sessionIdx: index('lesson_analyses_session_idx').on(t.sessionId, t.createdAt),
    lessonIdx: index('lesson_analyses_lesson_idx').on(t.lessonId, t.createdAt),
  }),
);

/**
 * Light log of what happened in a live session that otherwise lives only in
 * the realtime gateway's memory — call joins / leaves, Q&A questions and
 * their status, focus changes, «Помощник тренера» technical problems opening
 * and closing. Written in small batches; read by the «Протокол урока» job.
 * `actor` is an internal id (participant / user id or call peer id), never a
 * name, phone or e-mail.
 */
export const sessionEvents = pgTable(
  'session_events',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => liveSessions.id, { onDelete: 'cascade' }),
    organizationId: uuid('organization_id').references(() => organizations.id, {
      onDelete: 'cascade',
    }),
    kind: text('kind').notNull(),
    actor: text('actor'),
    data: jsonb('data'),
    at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    sessionIdx: index('session_events_session_idx').on(t.sessionId, t.at),
  }),
);

/**
 * Reports of the two AI agents that work on what the LMS already knows (no
 * recording): «ИИ-анализ ответов» (`kind='answers'`, per live session) and
 * «ИИ-куратор» (`kind='curator'`, per company = lesson category). Same job
 * life cycle as `lesson_analyses` (status / progress / stage).
 */
export const aiReports = pgTable(
  'ai_reports',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull(), // answers|curator
    sessionId: uuid('session_id').references(() => liveSessions.id, {
      onDelete: 'cascade',
    }),
    category: text('category'),
    status: text('status').notNull().default('queued'), // queued|processing|done|failed
    progress: integer('progress').notNull().default(0), // 0–100
    stage: text('stage').notNull().default('queued'),
    locale: text('locale').notNull().default('ru'),
    /** `{ report, stats }` — see `ai-report.dto.ts` in @lms/shared. */
    result: jsonb('result'),
    error: text('error'),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
  },
  (t) => ({
    sessionIdx: index('ai_reports_session_idx').on(t.sessionId, t.createdAt),
    categoryIdx: index('ai_reports_org_category_idx').on(
      t.organizationId,
      t.kind,
      t.category,
      t.createdAt,
    ),
  }),
);

export const participants = pgTable(
  'participants',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    sessionId: uuid('session_id').references(() => liveSessions.id, {
      onDelete: 'cascade',
    }),
    userId: uuid('user_id').references(() => users.id), // null если гость по коду
    name: text('name').notNull(),
    attendance: boolean('attendance').default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
    // Set when the teacher removes the person from the session: their token
    // stops working and they drop out of rosters. Answers are kept.
    removedAt: timestamp('removed_at', { withTimezone: true }),
    // Random key the browser keeps for this device: entering the same code
    // again from the same device (or retrying after a dropped response)
    // returns the same participant instead of adding a duplicate.
    clientKey: text('client_key'),
    // Contacts asked on the join form (guests have no account profile).
    phone: text('phone'),
    company: text('company'),
    position: text('position'),
  },
  (t) => ({
    sessionIdx: index('participants_session_idx').on(t.sessionId),
    clientKeyIdx: index('participants_session_client_key_idx').on(t.sessionId, t.clientKey),
  }),
);

/**
 * Ticks of a status board block (e.g. «стадия каждого проекта»): row index →
 * column index. Kept per lesson block, not per session, so next week's
 * lesson continues from where the group stopped.
 */
export const blockBoards = pgTable('block_boards', {
  blockId: uuid('block_id')
    .primaryKey()
    .references(() => lessonBlocks.id, { onDelete: 'cascade' }),
  state: jsonb('state').notNull().default({}),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow(),
  updatedBy: uuid('updated_by'),
});

export const responses = pgTable(
  'responses',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    participantId: uuid('participant_id').references(() => participants.id, {
      onDelete: 'cascade',
    }),
    blockId: uuid('block_id').references(() => lessonBlocks.id, {
      onDelete: 'cascade',
    }),
    answerText: text('answer_text'),
    isCompleted: boolean('is_completed').default(false),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow(),
  },
  (t) => ({
    uniq: uniqueIndex('responses_participant_block_idx').on(
      t.participantId,
      t.blockId,
    ),
  }),
);

/** Live session group chat — REST source of truth (WS is optional fanout). */
export const sessionChatMessages = pgTable(
  'session_chat_messages',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    sessionId: uuid('session_id')
      .references(() => liveSessions.id, { onDelete: 'cascade' })
      .notNull(),
    senderId: uuid('sender_id').notNull(),
    senderName: text('sender_name').notNull(),
    role: text('role').notNull(), // teacher | participant
    text: text('text').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  },
  (t) => ({
    sessionIdx: index('session_chat_session_idx').on(t.sessionId),
  }),
);

// ── прогресс и ИИ ─────────────────────────────────────
export const userProgress = pgTable(
  'user_progress',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id').references(() => users.id, {
      onDelete: 'cascade',
    }),
    lessonId: uuid('lesson_id').references(() => lessons.id, {
      onDelete: 'cascade',
    }),
    status: progressStatus('status').notNull().default('started'),
    // Persisted lesson-summary fields (docs/08). The DB enum stays 2-valued
    // ('started'|'completed'); the API maps no-row → not_started,
    // 'started' → in_progress, 'completed' → completed for the view layer.
    progressPercent: integer('progress_percent').notNull().default(0),
    lastAccessedAt: timestamp('last_accessed_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
  },
  (t) => ({
    uniq: uniqueIndex('progress_user_lesson_idx').on(t.userId, t.lessonId),
  }),
);

export const aiChats = pgTable('ai_chats', {
  id: uuid('id').defaultRandom().primaryKey(),
  userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }),
  lessonId: uuid('lesson_id').references(() => lessons.id, {
    onDelete: 'set null',
  }),
  messages: jsonb('messages').notNull().default('[]'), // [{role, content}]
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow(),
});

// ── материалы (docs/07) ───────────────────────────────
// Один материал может быть привязан к нескольким урокам (many-to-many через
// lesson_materials). Скоуп тенанта — прямой organization_id.
export const courseMaterials = pgTable(
  'course_materials',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    createdBy: uuid('created_by').references(() => users.id),
    title: text('title').notNull(),
    type: materialType('type').notNull(),
    url: text('url').notNull(), // S3-ключ (file) или web-URL (link)
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  },
  (t) => ({
    orgIdx: index('materials_org_idx').on(t.organizationId),
  }),
);

export const lessonMaterials = pgTable(
  'lesson_materials',
  {
    lessonId: uuid('lesson_id')
      .references(() => lessons.id, { onDelete: 'cascade' })
      .notNull(),
    materialId: uuid('material_id')
      .references(() => courseMaterials.id, { onDelete: 'cascade' })
      .notNull(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.lessonId, t.materialId] }),
  }),
);

// ── заметки ученика по уроку (docs/08) ────────────────
export const lessonNotes = pgTable(
  'lesson_notes',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    lessonId: uuid('lesson_id')
      .references(() => lessons.id, { onDelete: 'cascade' })
      .notNull(),
    content: text('content').notNull().default(''),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow(),
  },
  (t) => ({
    uniq: uniqueIndex('notes_user_lesson_idx').on(t.userId, t.lessonId),
  }),
);

// ── журнал активности (docs/09 — аналитика) ───────────
export const activityLogs = pgTable(
  'activity_logs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    userId: uuid('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    action: text('action').notNull(), // 'lesson_started' | 'lesson_completed' | 'session_joined' | ...
    lessonId: uuid('lesson_id').references(() => lessons.id, {
      onDelete: 'set null',
    }),
    metadata: jsonb('metadata'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  },
  (t) => ({
    orgCreatedIdx: index('activity_org_created_idx').on(
      t.organizationId,
      t.createdAt,
    ),
  }),
);

// ── внутренние задачи команды (Trello/Jira-style, docs/10) ───
export const tasks = pgTable(
  'tasks',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    title: text('title').notNull(),
    description: text('description'),
    status: taskStatus('status').notNull().default('todo'),
    assigneeId: uuid('assignee_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    deadline: text('deadline'), // 'YYYY-MM-DD', nullable — matches the old tool
    createdBy: uuid('created_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow(),
  },
  (t) => ({
    orgIdx: index('tasks_org_idx').on(t.organizationId),
  }),
);

// ── barrel для drizzle query API ──────────────────────
export const schema = {
  // enums
  userRole,
  lessonType,
  lessonKind,
  sessionStatus,
  blockType,
  progressStatus,
  materialType,
  taskStatus,
  // tables
  organizations,
  users,
  promoCodes,
  passwordResetTokens,
  courses,
  modules,
  lessons,
  lessonOutcomes,
  lessonBlocks,
  liveSessions,
  participants,
  lessonAnalyses,
  aiReports,
  blockBoards,
  responses,
  sessionChatMessages,
  userProgress,
  aiChats,
  courseMaterials,
  lessonMaterials,
  lessonNotes,
  activityLogs,
  tasks,
};
