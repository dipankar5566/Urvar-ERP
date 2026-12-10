-- HR module (unification roadmap Phase 1 — ported from D:\urvar-hr).
-- Additive; apply directly (drizzle-kit migrate doesn't work here — see AGENTS.md).
CREATE SEQUENCE IF NOT EXISTS employee_id_seq;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "employees" (
	"id" text PRIMARY KEY DEFAULT 'EMP' || lpad(nextval('employee_id_seq')::text, 3, '0'),
	"user_id" integer,
	"name" text NOT NULL,
	"role" text DEFAULT '' NOT NULL,
	"weekly_off" text,
	"basic_salary" double precision DEFAULT 0 NOT NULL,
	"phone" text DEFAULT '' NOT NULL,
	"join_date" text NOT NULL,
	"address" text DEFAULT '' NOT NULL,
	"aadhaar_enc" text,
	"pan_enc" text,
	"bank_account_enc" text,
	"bank_ifsc_enc" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "employees" ADD CONSTRAINT "employees_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "attendance" (
	"id" serial PRIMARY KEY NOT NULL,
	"employee_id" text NOT NULL,
	"date" text NOT NULL,
	"status" text NOT NULL,
	"shift" text,
	"leave_type" text,
	"notes" text DEFAULT '' NOT NULL,
	"marked_at" timestamp with time zone DEFAULT now() NOT NULL,
	"marked_by" integer NOT NULL
);--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "attendance" ADD CONSTRAINT "attendance_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."employees"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "attendance" ADD CONSTRAINT "attendance_marked_by_users_id_fk" FOREIGN KEY ("marked_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "attendance_employee_date" ON "attendance" USING btree ("employee_id","date");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "leaves" (
	"id" serial PRIMARY KEY NOT NULL,
	"employee_id" text NOT NULL,
	"start_date" text NOT NULL,
	"end_date" text NOT NULL,
	"leave_type" text NOT NULL,
	"days" double precision NOT NULL,
	"notes" text DEFAULT '' NOT NULL,
	"status" text DEFAULT 'approved' NOT NULL,
	"created_by" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "leaves" ADD CONSTRAINT "leaves_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."employees"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "leaves" ADD CONSTRAINT "leaves_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "holidays" (
	"id" serial PRIMARY KEY NOT NULL,
	"date" text NOT NULL,
	"name" text NOT NULL
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "salary_payments" (
	"id" serial PRIMARY KEY NOT NULL,
	"employee_id" text NOT NULL,
	"work_month" text NOT NULL,
	"paid_date" text NOT NULL,
	"basic_salary" double precision DEFAULT 0 NOT NULL,
	"leave_days" double precision DEFAULT 0 NOT NULL,
	"deductions" double precision DEFAULT 0 NOT NULL,
	"phone_recharge" double precision DEFAULT 0 NOT NULL,
	"gross_salary" double precision DEFAULT 0 NOT NULL,
	"net_salary" double precision DEFAULT 0 NOT NULL,
	"amount_paid" double precision DEFAULT 0 NOT NULL,
	"balance" double precision DEFAULT 0 NOT NULL,
	"due_date" text,
	"payment_type" text NOT NULL,
	"notes" text DEFAULT '' NOT NULL,
	"created_by" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "salary_payments" ADD CONSTRAINT "salary_payments_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."employees"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "salary_payments" ADD CONSTRAINT "salary_payments_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "salary_payments_employee_month" ON "salary_payments" USING btree ("employee_id","work_month");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "hr_settings" (
	"id" boolean PRIMARY KEY DEFAULT true,
	"company_name" text DEFAULT 'Urvar Natural Pvt Ltd' NOT NULL,
	"company_address" text DEFAULT '' NOT NULL,
	"signatory_name" text DEFAULT '' NOT NULL,
	"signatory_title" text DEFAULT '' NOT NULL,
	"per_day_denominator" integer DEFAULT 26 NOT NULL,
	"shifts" jsonb DEFAULT '{"morning":{"start":"08:30","end":"12:00","hours":3.5},"afternoon":{"start":"14:30","end":"17:00","hours":2.5},"full":{"start":"08:30","end":"17:00","hours":6}}'::jsonb NOT NULL
);--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "hr_settings" ADD CONSTRAINT "hr_settings_id_check" CHECK ("id" IS TRUE);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
INSERT INTO "hr_settings" ("id") VALUES (true) ON CONFLICT DO NOTHING;
