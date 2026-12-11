-- Unification roadmap: replace production_requests' denormalized
-- crm_quotation_id/crm_quotation_number/crm_customer_id/crm_customer_name/
-- crm_customer_number text columns with crm_order_id as the sole, real
-- link to crm."Order" (a real table in the same database from Phase 2
-- onward) — quotation number and customer name are now read through it
-- (production/queries.ts), not copied onto the row. Also drops
-- erp_outbox_events, the now-deleted integration-relay mechanism.
--
-- Confirmed directly against the live database before writing this file:
-- both production_requests and erp_outbox_events have zero rows, so this
-- is a safe breaking change, not a data migration. Not yet applied to the
-- live database — this branch is non-functional until the crm schema
-- itself is live (Phase 2 cutover); apply this alongside that cutover,
-- same as AGENTS.md's standing rule for every migration file here
-- (drizzle-kit migrate doesn't work in this environment — split on
-- statement-breakpoint and execute directly).
ALTER TABLE "production_requests" DROP COLUMN IF EXISTS "crm_quotation_id";--> statement-breakpoint
ALTER TABLE "production_requests" DROP COLUMN IF EXISTS "crm_quotation_number";--> statement-breakpoint
ALTER TABLE "production_requests" DROP COLUMN IF EXISTS "crm_customer_id";--> statement-breakpoint
ALTER TABLE "production_requests" DROP COLUMN IF EXISTS "crm_customer_name";--> statement-breakpoint
ALTER TABLE "production_requests" DROP COLUMN IF EXISTS "crm_customer_number";--> statement-breakpoint
ALTER TABLE "production_requests" ALTER COLUMN "crm_order_id" SET NOT NULL;--> statement-breakpoint
DROP TABLE IF EXISTS "erp_outbox_events";
