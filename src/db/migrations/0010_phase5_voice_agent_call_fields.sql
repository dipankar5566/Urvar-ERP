-- Unification roadmap Phase 5: voice agent port.
--
-- Documentation only, same convention as 0006-0009: crm."Call" ALREADY HAS
-- every column below live (confirmed via direct information_schema
-- introspection, 2026-12-17 — 66 real rows; CRM's own voice agent has been
-- writing these columns in production all along). Nothing here is applied
-- anywhere; it exists as the upgrade record AGENTS.md asks every migration
-- file to be, and is defensive (IF NOT EXISTS / duplicate_object guards) in
-- case it is ever run against an environment that genuinely lacks them.
DO $$ BEGIN
  CREATE TYPE crm."CallMode" AS ENUM ('HUMAN', 'AI_ASSISTED', 'AI_AUTONOMOUS');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
DO $$ BEGIN
  CREATE TYPE crm."CallSentiment" AS ENUM ('POSITIVE', 'NEUTRAL', 'NEGATIVE', 'ESCALATED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
ALTER TABLE crm."Call"
  ADD COLUMN IF NOT EXISTS "callMode" crm."CallMode" NOT NULL DEFAULT 'HUMAN',
  ADD COLUMN IF NOT EXISTS "transcript" jsonb,
  ADD COLUMN IF NOT EXISTS "aiStructured" jsonb,
  ADD COLUMN IF NOT EXISTS "aiMetrics" jsonb,
  ADD COLUMN IF NOT EXISTS "aiSummary" text,
  ADD COLUMN IF NOT EXISTS "aiSentiment" crm."CallSentiment",
  ADD COLUMN IF NOT EXISTS "aiIntentTags" text[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS "aiAgentVersion" text,
  ADD COLUMN IF NOT EXISTS "transferredToUserId" text,
  ADD COLUMN IF NOT EXISTS "followUpId" text;--> statement-breakpoint
-- Same "already live" situation for crm."Product"'s agronomy fields, which
-- the voice agent's product-catalogue preload (server.ts) reads.
ALTER TABLE crm."Product"
  ADD COLUMN IF NOT EXISTS "description" text,
  ADD COLUMN IF NOT EXISTS "packSize" text,
  ADD COLUMN IF NOT EXISTS "targetCrops" text,
  ADD COLUMN IF NOT EXISTS "problemSolved" text,
  ADD COLUMN IF NOT EXISTS "dosage" text,
  ADD COLUMN IF NOT EXISTS "applicationMethod" text,
  ADD COLUMN IF NOT EXISTS "nutrientContent" text,
  ADD COLUMN IF NOT EXISTS "benefits" text,
  ADD COLUMN IF NOT EXISTS "objectionNotes" text,
  ADD COLUMN IF NOT EXISTS "availability" text;--> statement-breakpoint
-- Same for crm."Lead"/"Customer".preferredLanguage, read by the voice
-- agent's TTS language resolution.
ALTER TABLE crm."Lead" ADD COLUMN IF NOT EXISTS "preferredLanguage" text;--> statement-breakpoint
ALTER TABLE crm."Customer" ADD COLUMN IF NOT EXISTS "preferredLanguage" text;
