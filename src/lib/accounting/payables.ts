// Ported from D:\urvar-crm\src\lib\accounting\payables.ts, adapted to
// Drizzle (unification roadmap Phase 4c).
import { and, eq, ne } from "drizzle-orm";
import type { DbOrTx } from "@/db";
import { crmJournalEntries, crmJournalLines, crmSuppliers } from "@/db/crm-schema";
import { vendors } from "@/db/schema";
import { loadAccountMap, requireAccount } from "./account-map";
import { money, sub, sum, type Money } from "./money";

/**
 * Derives a vendor's true payable balance from posted JournalLines.
 *
 * Mirrors receivables.ts's customerReceivable() exactly, direction
 * reversed: AP_TRADE is a CREDIT-normal account, so a purchase invoice
 * (credit) increases what's owed and a supplier payment (debit) reduces
 * it. Same `ne(status, "DRAFT")` filter for the same reason documented
 * there (nets a cancelled invoice's reversal to zero instead of leaving a
 * phantom balance).
 *
 * AP_TRADE JournalLines are keyed by `partyId = crm.Supplier.id` (the
 * already-live posting convention, never a vendor id — see
 * purchase-invoicing.ts's header comment), so this resolves every
 * crm.Supplier linked to the given vendor and sums across all of them —
 * in practice always 0 or 1 today, but a vendor is the merge's unit of
 * identity, not a single Supplier row.
 */
export async function vendorPayable(vendorId: number, db: DbOrTx): Promise<Money> {
  const map = await loadAccountMap(db);
  const apAccountId = requireAccount(map, "AP_TRADE");

  const supplierRows = await db.select({ id: crmSuppliers.id }).from(crmSuppliers).where(eq(crmSuppliers.vendorId, vendorId));
  if (supplierRows.length === 0) return money(0);

  let credit = money(0);
  let debit = money(0);
  for (const s of supplierRows) {
    const lines = await db
      .select({ debit: crmJournalLines.debit, credit: crmJournalLines.credit })
      .from(crmJournalLines)
      .innerJoin(crmJournalEntries, eq(crmJournalEntries.id, crmJournalLines.entryId))
      .where(and(eq(crmJournalLines.accountId, apAccountId), eq(crmJournalLines.partyType, "SUPPLIER"), eq(crmJournalLines.partyId, s.id), ne(crmJournalEntries.status, "DRAFT")));
    credit = credit.plus(sum(lines.map((l) => l.credit)));
    debit = debit.plus(sum(lines.map((l) => l.debit)));
  }
  return sub(credit, debit);
}

export type PayablesReconciliationRow = {
  vendorId: number;
  vendorName: string;
  ledgerPayable: string;
};

/** Every active vendor's true payable, derived from the ledger. */
export async function allVendorPayables(db: DbOrTx): Promise<PayablesReconciliationRow[]> {
  const rows = await db.select({ id: vendors.id, name: vendors.name }).from(vendors).where(eq(vendors.active, true));

  const out: PayablesReconciliationRow[] = [];
  for (const v of rows) {
    const payable = await vendorPayable(v.id, db);
    if (payable.isZero()) continue;
    out.push({ vendorId: v.id, vendorName: v.name, ledgerPayable: payable.toFixed(2) });
  }
  return out;
}
