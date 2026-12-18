-- HR redesign Release 1: instalment history for salary payments, so a partial
-- balance can actually be paid off (before this, salary_payments held one
-- frozen amount_paid per employee-month and no UI could ever raise it).
-- salary_payments stays the month's frozen salary snapshot; its amount_paid /
-- balance / payment_type become cached totals of the non-voided rows here,
-- recomputed by refreshPaymentTotals() (src/modules/hr/actions.ts) inside the
-- same atomic() as every instalment write. Instalments are voided, never
-- deleted (AGENTS.md's reversal rule).
--
-- Additive only. Existing rows are backfilled by
-- scripts/hr-backfill-instalments.mjs — a separate file on purpose (AGENTS.md:
-- don't mix ALTERs with DML that reads the new objects). Apply directly
-- (drizzle-kit migrate doesn't work here).
CREATE TABLE IF NOT EXISTS "salary_payment_instalments" (
	"id" serial PRIMARY KEY NOT NULL,
	"payment_id" integer NOT NULL,
	"paid_date" text NOT NULL,
	"amount" double precision NOT NULL,
	"mode" text DEFAULT 'cash' NOT NULL,
	"reference" text DEFAULT '' NOT NULL,
	"notes" text DEFAULT '' NOT NULL,
	"voided_at" timestamp with time zone,
	"void_reason" text,
	"created_by" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "salary_payment_instalments" ADD CONSTRAINT "salary_payment_instalments_payment_id_salary_payments_id_fk" FOREIGN KEY ("payment_id") REFERENCES "public"."salary_payments"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "salary_payment_instalments" ADD CONSTRAINT "salary_payment_instalments_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "spi_payment" ON "salary_payment_instalments" USING btree ("payment_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "spi_paid_date" ON "salary_payment_instalments" USING btree ("paid_date");--> statement-breakpoint
ALTER TABLE "hr_settings" ADD COLUMN IF NOT EXISTS "balance_due_days" integer DEFAULT 3 NOT NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "attendance_date" ON "attendance" USING btree ("date");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "leaves_employee" ON "leaves" USING btree ("employee_id");
