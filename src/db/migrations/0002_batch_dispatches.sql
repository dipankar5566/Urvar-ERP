-- Dispatch record per "Mark Dispatched": vehicle + reference doc for traceability
-- (the stock movement itself stays in inventory_transactions as dispatch_out).
-- Additive; apply directly (drizzle-kit migrate doesn't work here — see AGENTS.md).
CREATE TABLE IF NOT EXISTS "batch_dispatches" (
	"id" serial PRIMARY KEY NOT NULL,
	"batch_id" integer NOT NULL,
	"qty" double precision NOT NULL,
	"uom" text NOT NULL,
	"vehicle_no" text,
	"reference_no" text,
	"remarks" text,
	"created_by" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "batch_dispatches" ADD CONSTRAINT "batch_dispatches_batch_id_batches_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."batches"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "batch_dispatches" ADD CONSTRAINT "batch_dispatches_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "bd_batch" ON "batch_dispatches" USING btree ("batch_id");
