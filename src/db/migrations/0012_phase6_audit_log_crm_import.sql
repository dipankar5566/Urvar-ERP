-- Phase 6 (unification roadmap) prep: additive columns on ERP's own
-- audit_log so CRM's crm."AuditLog" rows (482 as of 2026-12-17) can be
-- copied in by scripts/phase6-copy-auditlog.mjs before crm."AuditLog" is
-- dropped by migration 0011. Apply this BEFORE running that script; apply
-- directly (drizzle-kit migrate doesn't work here — see AGENTS.md).
--
-- actor_id loosened to nullable: CRM's AuditLog.userId is a CRM-only text
-- cuid: all 5 CRM users already map onto an ERP user via users.crm_user_id
-- (scripts/phase3a-migrate-users.mjs), so in practice every copied row will
-- resolve to a real actor_id, but the column stays nullable rather than
-- assuming a future CRM user will always have a matching ERP login.
-- crm_audit_log_id makes the copy idempotent (unique, so a re-run upserts
-- rather than duplicating) and is NULL for every pre-existing ERP-native row.
ALTER TABLE audit_log ALTER COLUMN actor_id DROP NOT NULL;--> statement-breakpoint
ALTER TABLE audit_log ADD COLUMN IF NOT EXISTS crm_audit_log_id text;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE audit_log ADD CONSTRAINT audit_log_crm_audit_log_id_unique UNIQUE (crm_audit_log_id);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
