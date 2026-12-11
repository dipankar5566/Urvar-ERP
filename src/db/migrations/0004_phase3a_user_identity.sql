-- Phase 3a (unification roadmap) groundwork: columns on ERP's own "users"
-- table so a single ERP login can be identified as a CRM user and carry that
-- user's Plivo SIP credentials. Additive, nullable, safe to apply any time —
-- does not depend on the crm schema existing yet. Apply directly (drizzle-kit
-- migrate doesn't work here — see AGENTS.md).
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "crm_user_id" text;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "users" ADD CONSTRAINT "users_crm_user_id_unique" UNIQUE ("crm_user_id");
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "plivo_endpoint_id" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "plivo_username" text;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "users" ADD CONSTRAINT "users_plivo_username_unique" UNIQUE ("plivo_username");
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "plivo_password_enc" text;
