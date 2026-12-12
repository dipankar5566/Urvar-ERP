// Ported from D:\urvar-crm\src\lib\accounting\receivables.ts, adapted to
// Drizzle (unification roadmap Phase 4b).
import { and, desc, eq, inArray, ne } from "drizzle-orm";
import type { DbOrTx } from "@/db";
import { crmCustomers, crmJournalEntries, crmJournalLines, crmReceipts, crmSalesInvoices } from "@/db/crm-schema";
import { loadAccountMap, requireAccount } from "./account-map";
import { money, sub, sum, type Money } from "./money";

/**
 * Derives a customer's true receivable balance from posted JournalLines.
 *
 * `crmCustomers.outstandingAmount` is a plain column a rep types into a form
 * and nothing in CRM ever reconciled — this computes the number the column
 * *should* hold, for `syncCustomerOutstanding` and anything else that wants
 * the true balance without waiting for a sync.
 *
 * Filters `entry.status` to exclude only `DRAFT` (never actually written by
 * `postJournalEntry`, which always writes `POSTED`) — not `status =
 * "POSTED"`, which was a real bug in CRM until its own Phase 6: when an
 * invoice is cancelled, `reverseJournalEntry` flips the ORIGINAL entry's
 * status to `REVERSED` and posts a new mirror entry. A `status: "POSTED"`
 * filter then excludes the original's real debit while still counting the
 * reversal's credit, leaving every cancelled invoice's effect as a phantom
 * negative balance instead of netting to zero (see
 * `cancellation regression` in receivables.test.ts).
 */
export async function customerReceivable(customerId: string, db: DbOrTx): Promise<Money> {
  const map = await loadAccountMap(db);
  const arAccountId = requireAccount(map, "AR_TRADE");

  const lines = await db
    .select({ debit: crmJournalLines.debit, credit: crmJournalLines.credit })
    .from(crmJournalLines)
    .innerJoin(crmJournalEntries, eq(crmJournalEntries.id, crmJournalLines.entryId))
    .where(
      and(
        eq(crmJournalLines.accountId, arAccountId),
        eq(crmJournalLines.partyType, "CUSTOMER"),
        eq(crmJournalLines.partyId, customerId),
        ne(crmJournalEntries.status, "DRAFT")
      )
    );

  // AR is a DEBIT-normal account: debits (invoices) increase the receivable,
  // credits (receipts) decrease it.
  return sub(sum(lines.map((l) => l.debit)), sum(lines.map((l) => l.credit)));
}

export type OverdueInvoiceSummary = {
  invoiceNumber: string;
  dueDate: Date;
  daysOverdue: number;
  outstanding: Money;
};

export type CustomerAccountStatus = {
  customerId: string;
  outstanding: Money;
  creditLimit: Money | null;
  overdueInvoices: OverdueInvoiceSummary[];
  overdueAmount: Money;
  lastPaymentDate: Date | null;
  lastPaymentAmount: Money | null;
};

/**
 * A customer's account at a glance — outstanding balance, credit limit,
 * which invoices are overdue and by how much, and the last payment on file.
 * Everything here is derived from posted ledger and document data — nothing
 * is a stored, unreconciled column.
 */
export async function customerAccountStatus(customerId: string, asOfDate: Date, db: DbOrTx): Promise<CustomerAccountStatus> {
  const { outstandingOnInvoice } = await import("./receipts");

  const customerRows = await db.select({ creditLimit: crmCustomers.creditLimit }).from(crmCustomers).where(eq(crmCustomers.id, customerId));
  const customer = customerRows[0];
  if (!customer) throw new Error("Customer not found.");

  const outstanding = await customerReceivable(customerId, db);

  const asOfIso = asOfDate.toISOString();
  const candidates = await db
    .select({ id: crmSalesInvoices.id, invoiceNumber: crmSalesInvoices.invoiceNumber, dueDate: crmSalesInvoices.dueDate })
    .from(crmSalesInvoices)
    .where(and(eq(crmSalesInvoices.customerId, customerId), inArray(crmSalesInvoices.status, ["POSTED", "PARTIALLY_PAID"])));

  const overdueInvoices: OverdueInvoiceSummary[] = [];
  for (const inv of candidates) {
    if (!inv.dueDate) continue;
    const dueDate = new Date(inv.dueDate);
    if (dueDate.toISOString() >= asOfIso) continue;
    const due = await outstandingOnInvoice(inv.id, db);
    if (due.isZero()) continue;
    const daysOverdue = Math.floor((asOfDate.getTime() - dueDate.getTime()) / (24 * 60 * 60 * 1000));
    overdueInvoices.push({ invoiceNumber: inv.invoiceNumber, dueDate, daysOverdue, outstanding: due });
  }
  overdueInvoices.sort((a, b) => b.daysOverdue - a.daysOverdue);

  const lastReceiptRows = await db
    .select({ receiptDate: crmReceipts.receiptDate, amount: crmReceipts.amount })
    .from(crmReceipts)
    .where(and(eq(crmReceipts.customerId, customerId), eq(crmReceipts.status, "POSTED")))
    .orderBy(desc(crmReceipts.receiptDate))
    .limit(1);
  const lastReceipt = lastReceiptRows[0];

  return {
    customerId,
    outstanding,
    creditLimit: customer.creditLimit ? money(customer.creditLimit) : null,
    overdueInvoices,
    overdueAmount: sum(overdueInvoices.map((i) => i.outstanding)),
    lastPaymentDate: lastReceipt ? new Date(lastReceipt.receiptDate) : null,
    lastPaymentAmount: lastReceipt ? money(lastReceipt.amount) : null,
  };
}

/**
 * Recompute one customer's `outstandingAmount` from the ledger and persist
 * it. A write, not a read — kept separate from `customerReceivable()` so a
 * report can ask for the true balance without triggering a write, and a
 * caller that just posted an invoice or a receipt can call this once to
 * bring the denormalized column back in step.
 */
export async function syncCustomerOutstanding(customerId: string, db: DbOrTx): Promise<Money> {
  const balance = await customerReceivable(customerId, db);
  await db.update(crmCustomers).set({ outstandingAmount: balance.toFixed(2), updatedAt: new Date().toISOString() }).where(eq(crmCustomers.id, customerId));
  return balance;
}

export type ReconciliationRow = {
  customerId: string;
  customerName: string;
  storedOutstanding: string;
  ledgerOutstanding: string;
  matches: boolean;
};

/**
 * Compares every customer's stored `outstandingAmount` against the ledger.
 * Read-only — the report the accounting dashboard shows before anyone
 * trusts the derived figure.
 */
export async function reconcileOutstandingAmounts(db: DbOrTx): Promise<ReconciliationRow[]> {
  const customers = await db.select({ id: crmCustomers.id, name: crmCustomers.name, outstandingAmount: crmCustomers.outstandingAmount }).from(crmCustomers);

  const map = await loadAccountMap(db);
  const arAccountId = requireAccount(map, "AR_TRADE");
  const lines = await db
    .select({ partyId: crmJournalLines.partyId, debit: crmJournalLines.debit, credit: crmJournalLines.credit })
    .from(crmJournalLines)
    .innerJoin(crmJournalEntries, eq(crmJournalEntries.id, crmJournalLines.entryId))
    .where(and(eq(crmJournalLines.accountId, arAccountId), eq(crmJournalLines.partyType, "CUSTOMER"), ne(crmJournalEntries.status, "DRAFT")));

  const byCustomer = new Map<string, { debit: Money; credit: Money }>();
  for (const l of lines) {
    if (!l.partyId) continue;
    const existing = byCustomer.get(l.partyId) ?? { debit: money(0), credit: money(0) };
    byCustomer.set(l.partyId, { debit: existing.debit.plus(money(l.debit)), credit: existing.credit.plus(money(l.credit)) });
  }

  return customers.map((c) => {
    const movement = byCustomer.get(c.id);
    const ledger = movement ? sub(movement.debit, movement.credit) : money(0);
    const stored = money(c.outstandingAmount);
    return {
      customerId: c.id,
      customerName: c.name,
      storedOutstanding: stored.toFixed(2),
      ledgerOutstanding: ledger.toFixed(2),
      matches: stored.equals(ledger),
    };
  });
}
