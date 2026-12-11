// Phase 3a (unification roadmap) product linking: add a nullable productId
// column on crm."Product" pointing at ERP's own `products` (one ERP product
// -> many CRM SKUs), per the plan ("Add a nullable productId linking each SKU
// to ERP products... set by hand for the 4 SKUs"). Requires the crm schema
// already present (run scripts/phase2-cutover.mjs first). Re-runnable: the
// ALTER is idempotent and the UPDATEs are keyed on crm."Product".id.
//
// THE_MAP is a reviewed, explicit decision, not a name-matching algorithm.
// All four SKUs are now confirmed: three matched an ERP product by name;
// "Liquid Humic Acid" (CRM) didn't match any ERP product name exactly but
// was confirmed by the user 2026-12-11 to be the same product as ERP's
// "Liquid Fertilizer".
import "dotenv/config";
import { Client } from "pg";

const THE_MAP = {
  cmtvvpzbq008mugvlz4duapjs: { erpProductId: 2, note: "Enriched Vermicompost — exact name match" },
  cmu72a6or0000f4vl55w05blj: { erpProductId: 5, note: "Phosphate Rich Organic Manure -> PROM — acronym match" },
  cmu72d4zp0004f4vlwgysuzst: { erpProductId: 4, note: "Cow Dung Manure [FYM]/(FYM) — exact match (bracket style only)" },
  cmu72bpox0002f4vludtwtsk3: { erpProductId: 7, note: "Liquid Humic Acid -> Liquid Fertilizer — confirmed by user 2026-12-11" },
};

const db = new Client({ connectionString: process.env.DATABASE_URL });
await db.connect();

try {
  await db.query(`ALTER TABLE crm."Product" ADD COLUMN IF NOT EXISTS "productId" integer`);
  await db.query(`
    DO $$ BEGIN
      ALTER TABLE crm."Product" ADD CONSTRAINT "Product_productId_fkey"
        FOREIGN KEY ("productId") REFERENCES public.products(id) ON UPDATE CASCADE ON DELETE SET NULL;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `);

  const products = (await db.query(`SELECT id, name, sku FROM crm."Product" ORDER BY name`)).rows;
  for (const p of products) {
    const mapping = THE_MAP[p.id];
    if (!mapping) {
      console.log(`UNMAPPED (needs a human decision): ${p.name} (${p.sku})`);
      continue;
    }
    await db.query(`UPDATE crm."Product" SET "productId" = $1 WHERE id = $2`, [mapping.erpProductId, p.id]);
    console.log(`LINKED: ${p.name} (${p.sku}) -> ERP product id ${mapping.erpProductId} [${mapping.note}]`);
  }

  console.log("\nFinal state:");
  const final = (await db.query(`
    SELECT cp.sku, cp.name AS crm_name, ep.name AS erp_name
    FROM crm."Product" cp LEFT JOIN public.products ep ON ep.id = cp."productId"
    ORDER BY cp.name
  `)).rows;
  for (const r of final) console.log(`  ${r.sku}  ${r.crm_name}  ->  ${r.erp_name ?? "(unlinked)"}`);
} finally {
  await db.end();
}
