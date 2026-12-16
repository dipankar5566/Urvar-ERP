-- Unification roadmap Phase 4f part 4: the custom-report builder.
--
-- Documentation only, same convention as 0006/0007/0008:
-- crm."CustomReportDefinition" ALREADY EXISTS live (confirmed via direct
-- information_schema introspection, 2026-12-17 — 0 rows, a clean slate;
-- CRM's own app created it via Prisma migrate before the Phase 2 schema
-- move). Nothing here is applied anywhere; it exists as the upgrade record
-- AGENTS.md asks every migration file to be, and is defensive
-- (IF NOT EXISTS) in case it is ever run against an environment that
-- genuinely lacks this table.
CREATE TABLE IF NOT EXISTS crm."CustomReportDefinition" (
  "id" text PRIMARY KEY,
  "name" text NOT NULL,
  "columns" text[] NOT NULL,
  "transactionTypes" text[] NOT NULL DEFAULT '{}',
  "partyContains" text,
  "minAmount" numeric(14, 2),
  "maxAmount" numeric(14, 2),
  "createdById" text NOT NULL REFERENCES crm."User"("id"),
  "createdAt" timestamp NOT NULL DEFAULT now(),
  "updatedAt" timestamp NOT NULL DEFAULT now()
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "CustomReportDefinition_createdById_idx" ON crm."CustomReportDefinition" ("createdById");
