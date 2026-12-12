// Phase 4c (unification roadmap) supplier/vendor merge: add the nullable
// vendorId column on crm."Supplier" pointing at ERP's own `vendors` (one
// CRM Supplier -> one ERP vendor), per the plan ("Merge suppliers into ERP
// vendors... CRM has 1 supplier against ERP's 4 vendors, so map them by
// hand"). Mirrors scripts/phase3a-link-products.mjs's exact shape.
// Re-runnable: the ALTERs are idempotent and the INSERT/UPDATE are keyed on
// crm."Supplier".id.
//
// THE_MAP is a reviewed, explicit decision, not a name-matching algorithm.
// CRM's one real Supplier, "Mahashakti Vermicompost" (phone 7003029347,
// Madanpur/Kalyani, Nadia, West Bengal, supplierCode SUP-0001), does not
// name-match any of ERP's 4 existing vendors (Cow Dung Supplier, Liner Bag,
// HDPE Packaging, Sewing Machine & Threads) — the user explicitly decided
// 2026-12-12 this is a genuinely new, 5th vendor, not a merge into any
// existing one. This script therefore creates ONE new `vendors` row for it
// rather than matching an id.
import "dotenv/config";
import { Client } from "pg";

const NEW_VENDOR = {
  supplierId: "cmu9s3aaq0000hcvl10bat9g9", // crm."Supplier".id for Mahashakti Vermicompost
  name: "Mahashakti Vermicompost",
  phone: "7003029347",
  address: "Madanpur, Kalyani, Nadia",
  state: "West Bengal",
  code: "SUP-0001", // reused from crm.Supplier.supplierCode, for traceability
};

const db = new Client({ connectionString: process.env.DATABASE_URL });
await db.connect();

try {
  await db.query(`ALTER TABLE "vendors" ADD COLUMN IF NOT EXISTS "state" text`);
  await db.query(`ALTER TABLE "vendors" ADD COLUMN IF NOT EXISTS "code" text`);
  await db.query(`ALTER TABLE crm."Supplier" ADD COLUMN IF NOT EXISTS "vendorId" integer`);
  await db.query(`
    DO $$ BEGIN
      ALTER TABLE crm."Supplier" ADD CONSTRAINT "Supplier_vendorId_fkey"
        FOREIGN KEY ("vendorId") REFERENCES public.vendors(id) ON UPDATE CASCADE ON DELETE SET NULL;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `);

  const supplier = (await db.query(`SELECT id, name, "vendorId" FROM crm."Supplier" WHERE id = $1`, [NEW_VENDOR.supplierId])).rows[0];
  if (!supplier) {
    console.log(`Supplier ${NEW_VENDOR.supplierId} not found — nothing to link. (Expected if the live id ever changes; re-check THE_MAP.)`);
  } else if (supplier.vendorId) {
    console.log(`Already linked: ${supplier.name} -> ERP vendor id ${supplier.vendorId}. Nothing to do.`);
  } else {
    const existingVendor = (await db.query(`SELECT id FROM vendors WHERE name = $1`, [NEW_VENDOR.name])).rows[0];
    const vendorId =
      existingVendor?.id ??
      (
        await db.query(
          `INSERT INTO vendors (name, phone, email, gstin, address, active, state, code)
           VALUES ($1, $2, '', '', $3, true, $4, $5) RETURNING id`,
          [NEW_VENDOR.name, NEW_VENDOR.phone, NEW_VENDOR.address, NEW_VENDOR.state, NEW_VENDOR.code]
        )
      ).rows[0].id;

    await db.query(`UPDATE crm."Supplier" SET "vendorId" = $1 WHERE id = $2`, [vendorId, NEW_VENDOR.supplierId]);
    console.log(`LINKED: ${supplier.name} -> new ERP vendor id ${vendorId} (state=${NEW_VENDOR.state}, code=${NEW_VENDOR.code})`);
  }

  console.log("\nFinal state:");
  const final = (await db.query(`
    SELECT cs."supplierCode", cs.name AS crm_name, v.name AS erp_vendor_name, v.state, v.code
    FROM crm."Supplier" cs LEFT JOIN vendors v ON v.id = cs."vendorId"
    ORDER BY cs.name
  `)).rows;
  for (const r of final) console.log(`  ${r.supplierCode}  ${r.crm_name}  ->  ${r.erp_vendor_name ?? "(unlinked)"} ${r.state ? `[${r.state}]` : ""}`);
} finally {
  await db.end();
}
