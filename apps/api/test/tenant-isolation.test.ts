/**
 * Tenant isolation: a user of org B must never read or change org A's data.
 *
 * Runs the real services against an in-process Postgres (PGlite) with every
 * drizzle migration applied, so the org filters are exercised as real SQL.
 * Each test seeds org A, then calls the service as org B and asserts a 404/403
 * (or an empty result) and that A's rows are untouched.
 */
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import type { Request } from 'express';

import { createTestDb, type TestDb } from './helpers/test-db';
import type { Db } from '../src/db/db.module';
import {
  courseMaterials,
  courses,
  lessonBlocks,
  lessons,
  liveSessions,
  modules,
  organizations,
  participants,
  promoCodes,
  responses,
  tasks,
  users,
} from '../src/db/schema';
import { LessonsService } from '../src/lessons/lessons.service';
import { BlocksService } from '../src/lessons/blocks.service';
import { ProgramService } from '../src/program/program.service';
import { TasksService } from '../src/tasks/tasks.service';
import { PromoCodesService } from '../src/promo-codes/promo-codes.service';
import { MaterialsService } from '../src/materials/materials.service';
import { SessionsService } from '../src/sessions/sessions.service';
import { ResponsesService } from '../src/responses/responses.service';
import { UsersService } from '../src/users/users.service';
import { AdminService } from '../src/admin/admin.service';
import { SessionsController } from '../src/sessions/sessions.controller';
import { SessionGateway } from '../src/realtime/session.gateway';
import type { TelegramService } from '../src/common/telegram.service';
import type { StorageService } from '../src/storage/storage.service';

/** Ids of everything seeded for the two orgs. */
interface Seed {
  orgA: string;
  orgB: string;
  teacherA: string;
  teacherB: string;
  studentA: string;
  moduleA: string;
  lessonA: string;
  lessonB: string;
  blockA: string;
  sessionA: string;
  sessionB: string;
  participantA: string;
  taskA: string;
  promoA: string;
  materialA: string;
}

async function seed(db: Db): Promise<Seed> {
  const [orgA] = await db.insert(organizations).values({ name: 'Org A' }).returning();
  const [orgB] = await db.insert(organizations).values({ name: 'Org B' }).returning();
  const [teacherA] = await db
    .insert(users)
    .values({ organizationId: orgA.id, email: 'teacher@a.test', role: 'teacher' })
    .returning();
  const [teacherB] = await db
    .insert(users)
    .values({ organizationId: orgB.id, email: 'teacher@b.test', role: 'teacher' })
    .returning();
  const [studentA] = await db
    .insert(users)
    .values({ organizationId: orgA.id, email: 'student@a.test', role: 'student' })
    .returning();
  const [courseA] = await db
    .insert(courses)
    .values({ organizationId: orgA.id, title: 'Course A' })
    .returning();
  const [moduleA] = await db
    .insert(modules)
    .values({ courseId: courseA.id, title: 'Module A' })
    .returning();
  const [lessonA] = await db
    .insert(lessons)
    .values({ organizationId: orgA.id, moduleId: moduleA.id, title: 'Lesson A', teacherId: teacherA.id })
    .returning();
  const [lessonB] = await db
    .insert(lessons)
    .values({ organizationId: orgB.id, title: 'Lesson B', teacherId: teacherB.id })
    .returning();
  const [blockA] = await db
    .insert(lessonBlocks)
    .values({ lessonId: lessonA.id, type: 'input_file', content: 'Upload your work' })
    .returning();
  const [sessionA] = await db
    .insert(liveSessions)
    .values({ organizationId: orgA.id, lessonId: lessonA.id, code: 'AAAAAA', status: 'live' })
    .returning();
  const [sessionB] = await db
    .insert(liveSessions)
    .values({ organizationId: orgB.id, lessonId: lessonB.id, code: 'BBBBBB', status: 'live' })
    .returning();
  const [participantA] = await db
    .insert(participants)
    .values({ sessionId: sessionA.id, name: 'Student A' })
    .returning();
  await db.insert(responses).values({
    participantId: participantA.id,
    blockId: blockA.id,
    answerText: 'file:session-responses/a/secret.pdf',
    isCompleted: true,
  });
  const [taskA] = await db
    .insert(tasks)
    .values({ organizationId: orgA.id, title: 'Task A', createdBy: teacherA.id })
    .returning();
  const [promoA] = await db
    .insert(promoCodes)
    .values({ organizationId: orgA.id, code: 'ORGA-CODE', createdBy: teacherA.id })
    .returning();
  const [materialA] = await db
    .insert(courseMaterials)
    .values({ organizationId: orgA.id, title: 'Material A', type: 'link', url: 'https://example.com/a', createdBy: teacherA.id })
    .returning();

  return {
    orgA: orgA.id,
    orgB: orgB.id,
    teacherA: teacherA.id,
    teacherB: teacherB.id,
    studentA: studentA.id,
    moduleA: moduleA.id,
    lessonA: lessonA.id,
    lessonB: lessonB.id,
    blockA: blockA.id,
    sessionA: sessionA.id,
    sessionB: sessionB.id,
    participantA: participantA.id,
    taskA: taskA.id,
    promoA: promoA.id,
    materialA: materialA.id,
  };
}

const notFound = (err: unknown) => err instanceof NotFoundException;
const notFoundOrForbidden = (err: unknown) =>
  err instanceof NotFoundException || err instanceof ForbiddenException;

describe('tenant isolation (org B vs org A data)', () => {
  let t: TestDb;
  let db: Db;
  let s: Seed;

  before(async () => {
    t = await createTestDb();
    db = t.db;
    s = await seed(db);
  });

  after(async () => {
    await t.close();
  });

  test('lessons: B cannot list, read, update, delete or save blocks of A lessons', async () => {
    const blocks = new BlocksService(db);
    const svc = new LessonsService(db, blocks);

    const listB = await svc.list(s.orgB);
    assert.ok(!listB.some((l) => l.id === s.lessonA));
    await assert.rejects(svc.getWithContent(s.orgB, s.lessonA), notFound);
    await assert.rejects(svc.update(s.orgB, s.lessonA, { title: 'pwned' }), notFound);
    await assert.rejects(svc.remove(s.orgB, s.lessonA), notFound);
    await assert.rejects(blocks.saveBlocks(s.orgB, s.lessonA, []), notFound);
    // Moving B's own lesson into A's module is refused too.
    await assert.rejects(svc.update(s.orgB, s.lessonB, { moduleId: s.moduleA }), notFound);

    const [row] = await db.select().from(lessons).where(eq(lessons.id, s.lessonA));
    assert.equal(row.title, 'Lesson A');
    const kept = await db.select().from(lessonBlocks).where(eq(lessonBlocks.lessonId, s.lessonA));
    assert.equal(kept.length, 1);
    // Sanity: org A itself can read it.
    const own = await svc.getWithContent(s.orgA, s.lessonA);
    assert.equal(own.id, s.lessonA);
  });

  test('program: B cannot change A modules or their lessons', async () => {
    const svc = new ProgramService(db);
    await assert.rejects(svc.updateModule(s.orgB, s.moduleA, { title: 'pwned' }), notFound);
    await assert.rejects(svc.deleteModule(s.orgB, s.moduleA), notFound);
    await assert.rejects(svc.reorderLessons(s.orgB, s.moduleA, [s.lessonA]), notFound);
    const [row] = await db.select().from(modules).where(eq(modules.id, s.moduleA));
    assert.equal(row.title, 'Module A');
  });

  test('tasks: B cannot see, update or delete A tasks', async () => {
    const telegram = { notify: async () => undefined } as unknown as TelegramService;
    const svc = new TasksService(db, telegram);
    const listB = await svc.list(s.orgB);
    assert.ok(!listB.some((x) => x.id === s.taskA));
    await assert.rejects(svc.update(s.orgB, s.taskA, { title: 'pwned' }), notFound);
    await assert.rejects(svc.remove(s.orgB, s.taskA), notFound);
    const [row] = await db.select().from(tasks).where(eq(tasks.id, s.taskA));
    assert.equal(row.title, 'Task A');
  });

  test('promo codes: B cannot see, revoke or delete A codes', async () => {
    const svc = new PromoCodesService(db);
    const listB = await svc.listForOrg(s.orgB);
    assert.ok(!listB.some((x) => x.id === s.promoA));
    await assert.rejects(svc.revoke(s.orgB, s.promoA), notFound);
    await assert.rejects(svc.remove(s.orgB, s.promoA), notFound);
    const [row] = await db.select().from(promoCodes).where(eq(promoCodes.id, s.promoA));
    assert.equal(row.active, true);
  });

  test('materials: B cannot see, update, delete A materials or attach to A lessons', async () => {
    const svc = new MaterialsService(db);
    const listB = await svc.list(s.orgB);
    assert.ok(!listB.some((x) => x.id === s.materialA));
    await assert.rejects(svc.update(s.orgB, s.materialA, { title: 'pwned' }), notFound);
    await assert.rejects(svc.remove(s.orgB, s.materialA), notFound);
    await assert.rejects(
      svc.create(s.orgB, s.teacherB, { title: 'B link', type: 'link', url: 'https://example.com/b', lessonIds: [s.lessonA] }),
      notFound,
    );
    const [row] = await db.select().from(courseMaterials).where(eq(courseMaterials.id, s.materialA));
    assert.equal(row.title, 'Material A');
  });

  test('admin: B cannot change role or reset password of an A user', async () => {
    const svc = new AdminService(new UsersService(db));
    const listB = await svc.listUsers(s.orgB);
    assert.ok(!listB.some((u) => u.id === s.studentA));
    await assert.rejects(svc.changeRole(s.orgB, s.studentA, s.teacherB, 'admin', 'teacher'), notFound);
    await assert.rejects(svc.resetPassword(s.orgB, s.studentA, 'admin'), notFound);
    const [row] = await db.select().from(users).where(eq(users.id, s.studentA));
    assert.equal(row.role, 'student');
    assert.equal(row.passwordHash, null);
  });

  test('sessions: B cannot use A sessions; live list and answers stay per org', async () => {
    const sessions = new SessionsService(db);
    const resp = new ResponsesService(db);
    await assert.rejects(sessions.assertSessionInOrg(s.sessionA, s.orgB), notFoundOrForbidden);
    await assert.rejects(sessions.endSession(s.orgB, s.sessionA), notFoundOrForbidden);
    await assert.rejects(sessions.startSession(s.orgB, s.teacherB, s.lessonA), notFound);
    const liveB = await sessions.listLiveForOrg(s.orgB);
    assert.ok(!liveB.some((x) => x.id === s.sessionA));
    // B's own session reports only B's participants' answers.
    assert.deepEqual(await resp.listForSession(s.sessionB), []);
    const [row] = await db.select().from(liveSessions).where(eq(liveSessions.id, s.sessionA));
    assert.equal(row.status, 'live');
  });

  test('response file download: a B teacher cannot fetch an A student file via their own session', async () => {
    const storage = {
      getSignedGetUrl: async (key: string) => `https://files.test/${key}`,
    } as unknown as StorageService;
    const controller = new SessionsController(
      new SessionsService(db),
      new ResponsesService(db),
      {} as never, // chat
      {} as never, // auth
      {} as never, // gateway
      db,
      {} as never, // activity
      storage,
    );
    const reqAs = (user: Record<string, unknown>) =>
      ({ user, headers: { host: 'api.test' }, protocol: 'https' }) as unknown as Request;
    const teacherB = { aud: 'user', sub: s.teacherB, orgId: s.orgB, role: 'teacher' };
    const teacherA = { aud: 'user', sub: s.teacherA, orgId: s.orgA, role: 'teacher' };

    // B's teacher passes their OWN session id (so the org check passes) with
    // A's participant and block ids. This must not resolve A's file.
    await assert.rejects(
      controller.downloadResponseFile(reqAs(teacherB), s.sessionB, s.participantA, s.blockA),
      notFound,
    );
    // B's teacher on A's session is refused by the org check.
    await assert.rejects(
      controller.downloadResponseFile(reqAs(teacherB), s.sessionA, s.participantA, s.blockA),
      notFoundOrForbidden,
    );
    // A's own teacher still gets the file.
    const ok = await controller.downloadResponseFile(reqAs(teacherA), s.sessionA, s.participantA, s.blockA);
    assert.match(ok.url, /secret\.pdf$/);
  });
});

describe('tenant isolation over WebSocket (session gateway)', () => {
  let t: TestDb;
  let s: Seed;
  let gateway: SessionGateway;
  const emitted: Array<{ room: string; event: string }> = [];

  before(async () => {
    t = await createTestDb();
    s = await seed(t.db);
    gateway = new SessionGateway(
      {} as never, // auth
      new SessionsService(t.db),
      new ResponsesService(t.db),
      { state: () => ({ count: 0 }), peer: () => undefined } as never, // video room
      { record: () => undefined } as never, // session events
    );
    gateway.io = {
      to: (r: string) => ({ emit: (event: string) => emitted.push({ room: r, event }) }),
    } as never;
  });

  after(async () => {
    await t.close();
  });

  /** Minimal stand-in for a connected Socket.IO client. */
  function fakeSocket(identity: Record<string, unknown>) {
    const rooms = new Set<string>();
    return {
      data: { identity },
      rooms,
      join: async (r: string) => {
        rooms.add(r);
      },
      emit: () => true,
      to: () => ({ emit: () => true }),
      disconnect: () => undefined,
    } as never as LiveSocketLike;
  }
  type LiveSocketLike = { rooms: Set<string> } & Parameters<SessionGateway['onJoin']>[0];

  const teacherB = () => ({ aud: 'user', sub: s.teacherB, orgId: s.orgB, role: 'teacher' });

  test('session:join: a B teacher cannot join an A session or its teachers room', async () => {
    const socket = fakeSocket(teacherB());
    const res = await gateway.onJoin(socket, { sessionId: s.sessionA } as never);
    assert.equal(res.ok, false);
    assert.equal(socket.rooms.size, 0);
  });

  test('focus:set: a B teacher cannot move the focus of an A session', async () => {
    const socket = fakeSocket(teacherB());
    const res = await gateway.onFocus(socket, { sessionId: s.sessionA, blockId: s.blockA } as never);
    assert.equal(res.ok, false);
    assert.equal(socket.rooms.size, 0);
    const [row] = await t.db.select().from(liveSessions).where(eq(liveSessions.id, s.sessionA));
    assert.equal(row.focusedBlockId, null);
  });

  test('chat:send: a B user cannot post into an A session chat', async () => {
    emitted.length = 0;
    const socket = fakeSocket(teacherB());
    const res = await gateway.onChat(socket, { sessionId: s.sessionA, text: 'hello from B' } as never);
    assert.equal(res.ok, false);
    assert.equal(emitted.length, 0);
  });

  test('an A teacher can still join, focus and chat in their own session', async () => {
    const socket = fakeSocket({ aud: 'user', sub: s.teacherA, orgId: s.orgA, role: 'teacher' });
    assert.equal((await gateway.onJoin(socket, { sessionId: s.sessionA } as never)).ok, true);
    assert.equal((await gateway.onFocus(socket, { sessionId: s.sessionA, blockId: s.blockA } as never)).ok, true);
    assert.equal((await gateway.onChat(socket, { sessionId: s.sessionA, text: 'hi class' } as never)).ok, true);
  });
});
