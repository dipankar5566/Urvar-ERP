-- HR redesign Release 2: salary advances. Additive only (new table + one defaulted column),
-- no backfill needed. Applied by hand (drizzle-kit migrate doesn't work here): split the
-- file on its breakpoint markers and execute each statement against DATABASE_URL.
CREATE TABLE IF NOT EXISTS "salary_advances" (
	"id" serial PRIMARY KEY NOT NULL,
	"employee_id" text NOT NULL,
	"given_date" text NOT NULL,
	"amount" double precision NOT NULL,
	"mode" text DEFAULT 'cash' NOT NULL,
	"reference" text DEFAULT '' NOT NULL,
	"notes" text DEFAULT '' NOT NULL,
	"recovered_payment_id" integer,
	"voided_at" timestamp with time zone,
	"void_reason" text,
	"created_by" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "salary_advances" ADD CONSTRAINT "salary_advances_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."employees"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "salary_advances" ADD CONSTRAINT "salary_advances_recovered_payment_id_salary_payments_id_fk" FOREIGN KEY ("recovered_payment_id") REFERENCES "public"."salary_payments"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "salary_advances" ADD CONSTRAINT "salary_advances_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "sa_employee" ON "salary_advances" USING btree ("employee_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "sa_recovered_payment" ON "salary_advances" USING btree ("recovered_payment_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "sa_given_date" ON "salary_advances" USING btree ("given_date");
--> statement-breakpoint
ALTER TABLE "salary_payments" ADD COLUMN IF NOT EXISTS "advance_recovered" double precision DEFAULT 0 NOT NULL;
