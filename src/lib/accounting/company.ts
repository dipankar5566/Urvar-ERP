// Ported from D:\urvar-crm\src\lib\accounting\company.ts, adapted to Drizzle.
import { eq } from "drizzle-orm";
import type { DbOrTx } from "@/db";
import { crmCompany } from "@/db/crm-schema";

/**
 * The selling legal entity.
 *
 * Single-entity by design (see the schema comment on crmCompany), so this
 * returns the one active row. It throws rather than returning null: every
 * caller is mid-posting and has no sensible fallback, and a silent null here
 * would surface as a confusing FK error three frames later.
 */
export async function requireCompany(db: DbOrTx) {
  const rows = await db.select().from(crmCompany).where(eq(crmCompany.isActive, true)).orderBy(crmCompany.createdAt).limit(1);
  const company = rows[0];
  if (!company) {
    throw new Error("No crm.Company record exists. The Phase 2 cutover should have moved CRM's own Company row over.");
  }
  return company;
}
