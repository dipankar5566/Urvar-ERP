// Dashboard-facing ageing summaries (unification roadmap Phase 5, Release 3).
//
// `accountsReceivableAgeing()`/`accountsPayableAgeing()` in financial-reports.ts
// are bill-wise and run one `outstandingOnInvoice()` query per open invoice —
// fine for a report page, too slow to run on every dashboard load. These two
// functions compute the same buckets with one grouped SQL query each (the
// allocation sum per invoice is itself a grouped subquery, joined once), and
// copy `outstandingOnInvoice`'s behaviour exactly:
//   - only POSTED allocations count, never filtered by date;
//   - a null due date (receivables only — PurchaseInvoice has no due date
//     field, so payables always age from invoiceDate) is treated as current;
//   - an invoice in POSTED/PARTIALLY_PAID status always has a nonzero
//     outstanding balance (refreshInvoiceStatus() moves it to PAID once it
//     hits zero), so there is no need to filter zero rows out here.
// Bucket boundaries use calendar-day truncation (::date) rather than exact
// millisecond floors, a difference from accountsReceivableAgeing that only
// matters if a due date carries a non-midnight time component — acceptable
// for a dashboard KPI; parity is asserted on totals, not bucket-by-bucket.
import { and, eq, inArray, lte, sql } from "drizzle-orm";
import type { DbOrTx } from "@/db";
import {
  crmCustomers,
  crmPurchaseInvoices,
  crmReceiptAllocations,
  crmReceipts,
  crmSalesInvoices,
  crmSupplierPaymentAllocations,
  crmSupplierPayments,
  crmSuppliers,
} from "@/db/crm-schema";
import { AGEING_BUCKET_KEYS, type AgeingBucketKey } from "./financial-reports";
import { add, money, sub, sum, type Money } from "./money";

export type AgeingTotals = {
  buckets: Record<AgeingBucketKey, Money>;
  total: Money;
  /** total minus the current bucket */
  overdue: Money;
  /** distinct parties with any overdue (non-current) balance */
  overdueCount: number;
  /** top 5 parties by total outstanding, descending */
  top5: { partyId: string; partyName: string; outstanding: Money; overdue: Money }[];
};

function emptyBuckets(): Record<AgeingBucketKey, Money> {
  return { current: money(0), d1_30: money(0), d31_60: money(0), d61_90: money(0), d90_plus: money(0) };
}

type BucketRow = { partyId: string; partyName: string; bucket: AgeingBucketKey; amount: string };

function totalsFromRows(rows: BucketRow[]): AgeingTotals {
  const buckets = emptyBuckets();
  const byParty = new Map<string, { name: string; total: Money; overdue: Money }>();
  for (const r of rows) {
    const amt = money(r.amount);
    buckets[r.bucket] = add(buckets[r.bucket], amt);
    const entry = byParty.get(r.partyId) ?? { name: r.partyName, total: money(0), overdue: money(0) };
    entry.total = add(entry.total, amt);
    if (r.bucket !== "current") entry.overdue = add(entry.overdue, amt);
    byParty.set(r.partyId, entry);
  }
  const total = sum(AGEING_BUCKET_KEYS.map((k) => buckets[k]));
  const overdue = sub(total, buckets.current);
  const parties = [...byParty.entries()].map(([partyId, v]) => ({ partyId, partyName: v.name, outstanding: v.total, overdue: v.overdue }));
  const overdueCount = parties.filter((p) => p.overdue.greaterThan(0)).length;
  const top5 = [...parties].sort((a, b) => b.outstanding.comparedTo(a.outstanding)).slice(0, 5);
  return { buckets, total, overdue, overdueCount, top5 };
}

function bucketCase(daysOverdue: ReturnType<typeof sql>) {
  return sql<AgeingBucketKey>`case
    when ${daysOverdue} <= 0 then 'current'
    when ${daysOverdue} <= 30 then 'd1_30'
    when ${daysOverdue} <= 60 then 'd31_60'
    when ${daysOverdue} <= 90 then 'd61_90'
    else 'd90_plus'
  end`;
}

/**
 * Every open (POSTED/PARTIALLY_PAID) sales invoice, bucketed by days past
 * due. Computed as two query levels rather than one: a per-invoice inner
 * subquery evaluates the bucket expression once per row, then the outer
 * query groups by that subquery's own output column. Postgres's GROUP BY
 * validation treats each textual occurrence of a parameterized expression as
 * a distinct, unprovably-equal expression (its bound values are opaque at
 * parse time) — repeating the same `CASE … $1 … END` text in both SELECT and
 * GROUP BY of one query therefore fails with "must appear in the GROUP BY
 * clause" even though the two occurrences are identical at execution time.
 */
export async function receivablesAgeingTotals(asOfDate: Date, db: DbOrTx): Promise<AgeingTotals> {
  const asOfIso = asOfDate.toISOString();

  const allocSq = db
    .select({
      invoiceId: crmReceiptAllocations.invoiceId,
      paid: sql<string>`sum(${crmReceiptAllocations.amount})`.as("paid"),
    })
    .from(crmReceiptAllocations)
    .innerJoin(crmReceipts, eq(crmReceipts.id, crmReceiptAllocations.receiptId))
    .where(eq(crmReceipts.status, "POSTED"))
    .groupBy(crmReceiptAllocations.invoiceId)
    .as("alloc");

  const daysOverdue = sql`(${asOfIso}::date - coalesce(${crmSalesInvoices.dueDate}::date, ${asOfIso}::date))`;

  const perInvoice = db
    .select({
      partyId: crmSalesInvoices.customerId,
      partyName: crmCustomers.name,
      bucket: bucketCase(daysOverdue).as("bucket"),
      outstanding: sql<string>`(${crmSalesInvoices.totalAmount} - coalesce(${allocSq.paid}, 0))`.as("outstanding"),
    })
    .from(crmSalesInvoices)
    .innerJoin(crmCustomers, eq(crmCustomers.id, crmSalesInvoices.customerId))
    .leftJoin(allocSq, eq(allocSq.invoiceId, crmSalesInvoices.id))
    .where(and(inArray(crmSalesInvoices.status, ["POSTED", "PARTIALLY_PAID"]), lte(crmSalesInvoices.invoiceDate, asOfIso)))
    .as("per_invoice");

  const rows = await db
    .select({
      partyId: perInvoice.partyId,
      partyName: perInvoice.partyName,
      bucket: perInvoice.bucket,
      amount: sql<string>`sum(${perInvoice.outstanding})`,
    })
    .from(perInvoice)
    .groupBy(perInvoice.partyId, perInvoice.partyName, perInvoice.bucket);

  return totalsFromRows(rows as BucketRow[]);
}

/** Every open (POSTED/PARTIALLY_PAID) purchase invoice, bucketed by days since invoiceDate (PurchaseInvoice has no due-date field). Same two-level shape as receivablesAgeingTotals, for the same reason. */
export async function payablesAgeingTotals(asOfDate: Date, db: DbOrTx): Promise<AgeingTotals> {
  const asOfIso = asOfDate.toISOString();

  const allocSq = db
    .select({
      invoiceId: crmSupplierPaymentAllocations.invoiceId,
      paid: sql<string>`sum(${crmSupplierPaymentAllocations.amount})`.as("paid"),
    })
    .from(crmSupplierPaymentAllocations)
    .innerJoin(crmSupplierPayments, eq(crmSupplierPayments.id, crmSupplierPaymentAllocations.paymentId))
    .where(eq(crmSupplierPayments.status, "POSTED"))
    .groupBy(crmSupplierPaymentAllocations.invoiceId)
    .as("alloc");

  const daysOverdue = sql`(${asOfIso}::date - ${crmPurchaseInvoices.invoiceDate}::date)`;

  const perInvoice = db
    .select({
      partyId: crmPurchaseInvoices.supplierId,
      partyName: crmSuppliers.name,
      bucket: bucketCase(daysOverdue).as("bucket"),
      outstanding: sql<string>`(${crmPurchaseInvoices.totalAmount} - coalesce(${allocSq.paid}, 0))`.as("outstanding"),
    })
    .from(crmPurchaseInvoices)
    .innerJoin(crmSuppliers, eq(crmSuppliers.id, crmPurchaseInvoices.supplierId))
    .leftJoin(allocSq, eq(allocSq.invoiceId, crmPurchaseInvoices.id))
    .where(and(inArray(crmPurchaseInvoices.status, ["POSTED", "PARTIALLY_PAID"]), lte(crmPurchaseInvoices.invoiceDate, asOfIso)))
    .as("per_invoice");

  const rows = await db
    .select({
      partyId: perInvoice.partyId,
      partyName: perInvoice.partyName,
      bucket: perInvoice.bucket,
      amount: sql<string>`sum(${perInvoice.outstanding})`,
    })
    .from(perInvoice)
    .groupBy(perInvoice.partyId, perInvoice.partyName, perInvoice.bucket);

  return totalsFromRows(rows as BucketRow[]);
}
