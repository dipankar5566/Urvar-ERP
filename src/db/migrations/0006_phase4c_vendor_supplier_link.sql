-- Unification roadmap Phase 4c: the vendor/supplier merge and the
-- purchase-invoice <-> PO/goods-receipt link.
--
-- Three purely additive changes, none of them touch an existing column on
-- any live table (crm."Supplier"/crm."PurchaseInvoice" are still actively
-- read/written by CRM's own separate running app, same constraint already
-- documented in crm-schema.ts for crm."Product".productId):
--
-- 1. ERP's own `vendors` table (public schema, ERP's, free to extend) gets
--    nullable `state`/`code` columns. `state` becomes the merged source of
--    truth purchase-invoicing.ts reads for GST interstate determination
--    (crm."Supplier".state still exists and is untouched, but ERP code
--    reads the vendor's state via the new link below instead). `code` is a
--    short display code, mirroring crm."Supplier".supplierCode, filled in
--    by hand per vendor as needed — left NULL (unknown) for every existing
--    vendor rather than guessed.
-- 2. `crm."Supplier"` gets a nullable `vendorId` integer, linking a CRM
--    supplier row to its ERP vendor counterpart — exactly the same
--    precedent as crm."Product".productId (scripts/phase3a-link-products.mjs):
--    additive, ignored by CRM's own Prisma client (which never declares
--    this column), FK added defensively.
-- 3. `crm."PurchaseInvoice"` gets nullable `purchaseOrderId` (-> ERP's own
--    purchase_orders.id) and `lotId` (-> ERP's own lots.id, since a "goods
--    receipt" in this app IS a lots row) — the roadmap's "let a purchase
--    invoice reference the PO / goods receipt that produced it." Same
--    additive-and-safe precedent.
--
-- Apply by splitting on statement-breakpoint and executing directly
-- (drizzle-kit migrate does not work in this environment, per AGENTS.md).
ALTER TABLE "vendors" ADD COLUMN IF NOT EXISTS "state" text;--> statement-breakpoint
ALTER TABLE "vendors" ADD COLUMN IF NOT EXISTS "code" text;--> statement-breakpoint
ALTER TABLE crm."Supplier" ADD COLUMN IF NOT EXISTS "vendorId" integer;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE crm."Supplier" ADD CONSTRAINT "Supplier_vendorId_fkey"
    FOREIGN KEY ("vendorId") REFERENCES public.vendors(id) ON UPDATE CASCADE ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
ALTER TABLE crm."PurchaseInvoice" ADD COLUMN IF NOT EXISTS "purchaseOrderId" integer;--> statement-breakpoint
ALTER TABLE crm."PurchaseInvoice" ADD COLUMN IF NOT EXISTS "lotId" integer;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE crm."PurchaseInvoice" ADD CONSTRAINT "PurchaseInvoice_purchaseOrderId_fkey"
    FOREIGN KEY ("purchaseOrderId") REFERENCES public.purchase_orders(id) ON UPDATE CASCADE ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE crm."PurchaseInvoice" ADD CONSTRAINT "PurchaseInvoice_lotId_fkey"
    FOREIGN KEY ("lotId") REFERENCES public.lots(id) ON UPDATE CASCADE ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
