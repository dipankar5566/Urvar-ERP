-- Goods Receipt void: nullable markers on lots (additive; existing lots unaffected).
-- Apply directly (drizzle-kit migrate doesn't work here — see AGENTS.md).
ALTER TABLE "lots" ADD COLUMN IF NOT EXISTS "voided_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "lots" ADD COLUMN IF NOT EXISTS "voided_by" integer;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "lots" ADD CONSTRAINT "lots_voided_by_users_id_fk" FOREIGN KEY ("voided_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
ALTER TABLE "lots" ADD COLUMN IF NOT EXISTS "void_reason" text;
