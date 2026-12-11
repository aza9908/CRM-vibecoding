# AGENTS.md

AIRL LMS: a B2B learning platform built around live lessons. A teacher starts a lesson, students join by a 6-character session code, work in a workbook (text, inputs, tests, status boards), the teacher focuses blocks in real time and sees answers. Also: video room, Q&A, class pulse, AI assistant and AI reports. UI locales: ru, uz, kk, en.

## Stack and layout

npm workspaces (not pnpm: `.gitignore` bans `pnpm-lock.yaml` because it breaks the Firebase App Hosting build). Node 22 in CI, `engines` says >=20.

- `apps/api` (`@lms/api`): NestJS 11, Drizzle ORM on PostgreSQL 16, Socket.IO gateway (`src/realtime/session.gateway.ts`, namespace `/live`), mediasoup video, JWT auth (Passport, argon2), S3/MinIO storage.
  - `src/db/schema.ts`: the Drizzle schema. `drizzle/`: committed SQL migrations.
  - `src/ai/providers/`: the only place that talks to an LLM (Claude, Groq or offline mock, picked in `select-provider.ts` by `LLM_PROVIDER` / API keys).
  - `test/`: node:test suites (`*.test.ts` via ts-node, `*.test.cjs` against `dist/`).
- `apps/web` (`@lms/web`): Next.js 16 App Router, React 19, TanStack Query, Zustand, Tailwind + shadcn/ui, next-intl (`src/messages/*.json`).
- `packages/shared` (`@lms/shared`): DTOs, enums, zod schemas, WS event contract (`src/ws-events.ts`). Build it before api/web can typecheck.
- `docs/00..11`: subsystem specs (architecture, schema, auth, lessons, live sessions, AI, materials, reports, video room).
- Deploy: production runs on a VPS with `docker-compose.prod.yml` (workflow `deploy-vps.yml`). Firebase App Hosting (`apphosting.yaml`, `apphosting.web.yaml`) is kept as a scaled-to-zero fallback.

## Commands

```bash
npm ci                                   # install (uses package-lock.json)
docker compose up -d                     # local postgres:5432, redis:6379, minio:9000/9001
cp apps/api/.env.example apps/api/.env   # then fill secrets
cp apps/web/.env.local.example apps/web/.env.local
npm run build --workspace=@lms/shared    # needed before api/web typecheck or dev
npm run clean --workspace=@lms/shared    # if dist/ was deleted: composite build skips emit while tsbuildinfo exists
npm run dev:api                          # NestJS on :3001
npm run dev:web                          # Next.js on :3000
npm run db:generate                      # drizzle-kit migration from schema.ts changes
npm run db:migrate                       # apply migrations to DATABASE_URL
npm run build                            # shared + api + web
npm run lint                             # eslint (api, web) + tsc (shared)
npm run typecheck                        # tsc in every workspace
npm test                                 # api: nest build + node:test (PGlite, no DB needed)
```

Before committing, run **`npm run check`** (build shared, lint, typecheck, test). CI runs the same in `.github/workflows/checks.yml`. Lint warnings are allowed; errors fail.

## Rules

1. `packages/shared` is the single source of truth for DTOs, enums, zod schemas and WS events. Import from `@lms/shared`; never duplicate types in api or web.
2. Tenant isolation is application-level (no RLS). Every service method that touches tenant data filters by the caller's `orgId` from the JWT. Answer another org's ids with 404 (`assertSessionInOrg` uses 403), never with data. Any id taken from the request (participant, block, material) must be checked against the session/lesson/org it is used with, not just looked up by id. In the WS gateway, room membership is trusted, so every path that joins a room must check the org first.
3. Two token audiences: `aud=user` (staff and students, `JwtAuthGuard` + `RolesGuard`) and `aud=participant` (joined by code, bound to one session). Participant tokens never reach user endpoints.
4. When you add or change a protected endpoint or WS handler, add a case to `apps/api/test/tenant-isolation.test.ts` (org B must not read or change org A's data).
5. Secrets stay in the API. The web app only sees `NEXT_PUBLIC_*` values (URLs).
6. LLM calls only through `apps/api/src/ai/providers/` (`LlmProvider` interface).
7. DB changes: edit `src/db/schema.ts`, run `npm run db:generate`, commit the new file in `apps/api/drizzle/`. Never edit an applied migration.
8. TypeScript strict. Validate external input with zod (`ZodBody`) or class-validator.
9. REST resources are plural (`/lessons`, `/sessions`). WS rooms are `session:{id}`; student answers go to the teachers room, debounced on the client.

## Do not

- Run, trigger or edit `.github/workflows/deploy-vps.yml`, `lms-domain.yml` or `landing-vps.yml` unless the task is explicitly about them: they act on the production VPS and domains. Never `firebase deploy`, ssh to the server, or run `scripts/day1-critical.spec.ts` against production URLs.
- Set `buildCommand` in `apphosting.yaml` (the buildpack then drops the `workspaces` field). The build lives in the root `apphosting:build` script.
- Add `pnpm-lock.yaml` or switch package managers.
- Delete or rewrite files in `apps/api/drizzle/` (they are applied in order in production).
- Commit `.env` files, keys or tokens. Do not point `DATABASE_URL` at a shared or production database.
- Disable or skip tests to get `npm run check` green.
