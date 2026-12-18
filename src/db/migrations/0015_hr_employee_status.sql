-- HR redesign Release 4: employee status and exit date.
-- Additive only: every existing employee stays 'active' with no exit date, so
-- attendance, payroll and the dashboard behave exactly as before until an exit
-- is recorded. An exited employee drops out of attendance marking, the payroll
-- sheet and dashboard headcount after exit_date; the exit month is prorated.
ALTER TABLE "employees" ADD COLUMN "status" text DEFAULT 'active' NOT NULL;--> statement-breakpoint
ALTER TABLE "employees" ADD COLUMN "exit_date" text;
