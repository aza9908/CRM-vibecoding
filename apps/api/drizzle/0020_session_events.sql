-- «Протокол урока»: a light log of live-session signals that otherwise live
-- only in the realtime gateway's memory (call joins/leaves, Q&A, focus
-- changes, technical problems), plus the audio source / attempt counter of
-- the lesson-analysis job (jobs cut by a redeploy are resumed).
-- Idempotent (the deploy workflow may apply it more than once).
CREATE TABLE IF NOT EXISTS "session_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"session_id" uuid NOT NULL,
	"organization_id" uuid,
	"kind" text NOT NULL,
	"actor" text,
	"data" jsonb,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "lesson_analyses" ADD COLUMN IF NOT EXISTS "audio_source" text;--> statement-breakpoint
ALTER TABLE "lesson_analyses" ADD COLUMN IF NOT EXISTS "attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "session_events" ADD CONSTRAINT "session_events_session_id_live_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."live_sessions"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "session_events" ADD CONSTRAINT "session_events_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "session_events_session_idx" ON "session_events" USING btree ("session_id","at");
