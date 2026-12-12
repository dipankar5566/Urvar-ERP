// Phase 4a/4b (unification roadmap) — ledger core and sales-side read queries.
import { and, count, desc, eq, inArray, ne } from "drizzle-orm";
import { db } from "@/db";
import {
  crmAccountMappings,
  crmCreditNotes,
  crmCustomers,
  crmFinancialPeriods,
  crmJournalEntries,
  crmJournalLines,
  crmLedgerAccounts,
  crmOrderItems,
  crmOrders,
  crmReceiptAllocations,
  crmReceipts,
  crmSalesInvoiceItems,
  crmSalesInvoices,
  crmTaxRates,
  crmUsers,
} from "@/db/crm-schema";
import { batchDispatches, batches } from "@/db/schema";
import { validateAccountMappings } from "@/lib/accounting/account-map";
import { requireCompany } from "@/lib/accounting/company";
import { financialYearOf } from "@/lib/accounting/fiscal";
import { profitAndLoss } from "@/lib/accounting/financial-reports";
import { outstandingOnInvoice } from "@/lib/accounting/receipts";
import { money, toAmountString } from "@/lib/accounting/money";

export async function getChartOfAccounts() {
  const [accounts, lines, mappings, validation] = await Promise.all([
    db.select().from(crmLedgerAccounts).orderBy(crmLedgerAccounts.code),
    db.select({ accountId: crmJournalLines.accountId, debit: crmJournalLines.debit, credit: crmJournalLines.credit }).from(crmJournalLines),
    db.select({ key: crmAccountMappings.key, accountId: crmAccountMappings.accountId }).from(crmAccountMappings),
    validateAccountMappings(db),
  ]);

  // Net movement per account. Balances are always derived from posted lines
  // — no account carries a stored balance column (same "derived on read"
  // rule AGENTS.md already applies everywhere else in this repo).
  const movement = new Map<string, { debit: number; credit: number }>();
  for (const l of lines) {
    const existing = movement.get(l.accountId) ?? { debit: 0, credit: 0 };
    existing.debit += Number(l.debit);
    existing.credit += Number(l.credit);
    movement.set(l.accountId, existing);
  }

  const mappedKeys = new Map<string, string[]>();
  for (const m of mappings) {
    mappedKeys.set(m.accountId, [...(mappedKeys.get(m.accountId) ?? []), m.key]);
  }

  const depth = new Map<string, number>();
  const byId = new Map(accounts.map((a) => [a.id, a]));
  for (const a of accounts) {
    let d = 0;
    let cursor = a.parentId;
    const seen = new Set<string>();
    while (cursor && !seen.has(cursor)) {
      seen.add(cursor);
      d++;
      cursor = byId.get(cursor)?.parentId ?? null;
    }
    depth.set(a.id, d);
  }

  return { accounts, movement, mappedKeys, depth, validation, postableCount: accounts.filter((a) => a.isPostable).length };
}

const JOURNAL_PAGE_SIZE = 100;

export async function getJournalEntries(page: number) {
  const offset = (Math.max(1, page) - 1) * JOURNAL_PAGE_SIZE;

  const [entries, totalRow] = await Promise.all([
    db
      .select({
        id: crmJournalEntries.id,
        entryNumber: crmJournalEntries.entryNumber,
        entryDate: crmJournalEntries.entryDate,
        narration: crmJournalEntries.narration,
        status: crmJournalEntries.status,
        sourceType: crmJournalEntries.sourceType,
        periodLabel: crmFinancialPeriods.label,
        postedByName: crmUsers.name,
      })
      .from(crmJournalEntries)
      .innerJoin(crmFinancialPeriods, eq(crmFinancialPeriods.id, crmJournalEntries.periodId))
      .innerJoin(crmUsers, eq(crmUsers.id, crmJournalEntries.postedById))
      .orderBy(desc(crmJournalEntries.entryDate), desc(crmJournalEntries.entryNumber))
      .limit(JOURNAL_PAGE_SIZE)
      .offset(offset),
    db.select({ count: count() }).from(crmJournalEntries),
  ]);

  const entryIds = entries.map((e) => e.id);
  const lines = entryIds.length
    ? await db
        .select({
          entryId: crmJournalLines.entryId,
          lineNumber: crmJournalLines.lineNumber,
          debit: crmJournalLines.debit,
          credit: crmJournalLines.credit,
          narration: crmJournalLines.narration,
          accountCode: crmLedgerAccounts.code,
          accountName: crmLedgerAccounts.name,
        })
        .from(crmJournalLines)
        .innerJoin(crmLedgerAccounts, eq(crmLedgerAccounts.id, crmJournalLines.accountId))
        .where(inArray(crmJournalLines.entryId, entryIds))
        .orderBy(crmJournalLines.lineNumber)
    : [];
  const linesByEntry = new Map<string, typeof lines>();
  for (const l of lines) {
    linesByEntry.set(l.entryId, [...(linesByEntry.get(l.entryId) ?? []), l]);
  }

  return {
    entries: entries.map((e) => ({ ...e, lines: linesByEntry.get(e.id) ?? [] })),
    total: totalRow[0]?.count ?? 0,
    pageSize: JOURNAL_PAGE_SIZE,
  };
}

export async function getFinancialPeriodsOverview() {
  const company = await requireCompany(db);
  const periods = await db
    .select({
      id: crmFinancialPeriods.id,
      financialYear: crmFinancialPeriods.financialYear,
      periodNumber: crmFinancialPeriods.periodNumber,
      label: crmFinancialPeriods.label,
      startDate: crmFinancialPeriods.startDate,
      endDate: crmFinancialPeriods.endDate,
      status: crmFinancialPeriods.status,
      closedAt: crmFinancialPeriods.closedAt,
      closedByName: crmUsers.name,
    })
    .from(crmFinancialPeriods)
    .leftJoin(crmUsers, eq(crmUsers.id, crmFinancialPeriods.closedById))
    .where(eq(crmFinancialPeriods.companyId, company.id))
    .orderBy(desc(crmFinancialPeriods.financialYear), crmFinancialPeriods.periodNumber);

  const entryCounts = await db.select({ periodId: crmJournalEntries.periodId }).from(crmJournalEntries);
  const countByPeriod = new Map<string, number>();
  for (const e of entryCounts) {
    countByPeriod.set(e.periodId, (countByPeriod.get(e.periodId) ?? 0) + 1);
  }

  const years = [...new Set(periods.map((p) => p.financialYear))].sort((a, b) => b - a);
  const currentFy = financialYearOf(new Date(), company.fyStartMonth);

  const yearCards = await Promise.all(
    years.map(async (year) => {
      const rows = periods.filter((p) => p.financialYear === year).map((p) => ({ ...p, entryCount: countByPeriod.get(p.id) ?? 0 }));
      const postings = rows.reduce((n, p) => n + p.entryCount, 0);
      const fyStart = rows.reduce((min, p) => (p.startDate < min ? p.startDate : min), rows[0].startDate);
      const fyEnd = rows.reduce((max, p) => (p.endDate > max ? p.endDate : max), rows[0].endDate);
      const netProfit = postings > 0 ? (await profitAndLoss(new Date(fyStart), new Date(fyEnd), db)).netProfit : null;
      const allLocked = rows.every((p) => p.status === "LOCKED");
      return { year, rows, postings, netProfit, allLocked };
    })
  );

  return { company, years, yearCards, currentFy, nextFyOpen: years.includes(currentFy + 1) };
}

/** Accounts a manual entry can post to — leaf, active accounts only. */
export async function getPostableAccounts() {
  return db
    .select({ id: crmLedgerAccounts.id, code: crmLedgerAccounts.code, name: crmLedgerAccounts.name, type: crmLedgerAccounts.type })
    .from(crmLedgerAccounts)
    .where(and(eq(crmLedgerAccounts.isPostable, true), eq(crmLedgerAccounts.isActive, true)))
    .orderBy(crmLedgerAccounts.code);
}

/** Customers for the AR_TRADE party-linkage dropdown on a manual entry.
 * Suppliers are deferred to Phase 4c (vendors merge), so AP_TRADE has no
 * party dropdown yet — the posting service itself accepts either. */
export async function getCustomerPartyOptions() {
  return db.select({ id: crmCustomers.id, name: crmCustomers.name }).from(crmCustomers).orderBy(crmCustomers.name);
}

export async function getTaxRates() {
  return db.select().from(crmTaxRates).orderBy(crmTaxRates.hsnCode, desc(crmTaxRates.effectiveFrom));
}

// ============================================================
// SALES INVOICING, RECEIPTS & CREDIT NOTES (Phase 4b)
// ============================================================

/** Orders with at least one line not yet fully invoiced, for the "Create Invoice" picker. */
export async function getInvoiceableOrders() {
  const orders = await db
    .select({ id: crmOrders.id, orderNumber: crmOrders.orderNumber, status: crmOrders.status, totalAmount: crmOrders.totalAmount, orderedAt: crmOrders.orderedAt, customerName: crmCustomers.name })
    .from(crmOrders)
    .innerJoin(crmCustomers, eq(crmCustomers.id, crmOrders.customerId))
    .where(ne(crmOrders.status, "CANCELLED"))
    .orderBy(desc(crmOrders.orderedAt));

  const items = await db.select({ orderId: crmOrderItems.orderId, quantity: crmOrderItems.quantity, quantityInvoiced: crmOrderItems.quantityInvoiced }).from(crmOrderItems);
  const remainingByOrder = new Map<string, boolean>();
  for (const i of items) {
    if (money(i.quantity).greaterThan(money(i.quantityInvoiced))) remainingByOrder.set(i.orderId, true);
  }

  return orders.filter((o) => remainingByOrder.get(o.id));
}

/** Invoices raised against one order — the Order detail page's read-only link to its invoices. */
export async function getInvoicesForOrder(orderId: string) {
  return db
    .select({ id: crmSalesInvoices.id, invoiceNumber: crmSalesInvoices.invoiceNumber, status: crmSalesInvoices.status, totalAmount: crmSalesInvoices.totalAmount, invoiceDate: crmSalesInvoices.invoiceDate })
    .from(crmSalesInvoices)
    .where(eq(crmSalesInvoices.orderId, orderId))
    .orderBy(desc(crmSalesInvoices.invoiceDate));
}

const INVOICE_PAGE_SIZE = 50;

export async function getSalesInvoices(page: number) {
  const offset = (Math.max(1, page) - 1) * INVOICE_PAGE_SIZE;
  const [rows, totalRow] = await Promise.all([
    db
      .select({
        id: crmSalesInvoices.id,
        invoiceNumber: crmSalesInvoices.invoiceNumber,
        invoiceDate: crmSalesInvoices.invoiceDate,
        status: crmSalesInvoices.status,
        totalAmount: crmSalesInvoices.totalAmount,
        customerName: crmCustomers.name,
        orderNumber: crmOrders.orderNumber,
      })
      .from(crmSalesInvoices)
      .innerJoin(crmCustomers, eq(crmCustomers.id, crmSalesInvoices.customerId))
      .leftJoin(crmOrders, eq(crmOrders.id, crmSalesInvoices.orderId))
      .orderBy(desc(crmSalesInvoices.invoiceDate), desc(crmSalesInvoices.invoiceNumber))
      .limit(INVOICE_PAGE_SIZE)
      .offset(offset),
    db.select({ count: count() }).from(crmSalesInvoices),
  ]);
  return { invoices: rows, total: totalRow[0]?.count ?? 0, pageSize: INVOICE_PAGE_SIZE };
}

/**
 * One invoice's full detail: items, the customer, the order it came from,
 * receipts allocated against it, and any `batch_dispatches` rows whose
 * `referenceNo` names this invoice — the roadmap's "optionally link
 * invoices to batch_dispatches", done the same way the dispatch form
 * already records a challan/invoice number: a loose text cross-reference,
 * not a new FK (AGENTS.md's "schema changes are additive by default" — no
 * reason to add one when the matching field already exists).
 */
export async function getSalesInvoiceDetail(invoiceId: string) {
  const rows = await db
    .select({ invoice: crmSalesInvoices, customerName: crmCustomers.name, customerNumber: crmCustomers.customerNumber, orderNumber: crmOrders.orderNumber })
    .from(crmSalesInvoices)
    .innerJoin(crmCustomers, eq(crmCustomers.id, crmSalesInvoices.customerId))
    .leftJoin(crmOrders, eq(crmOrders.id, crmSalesInvoices.orderId))
    .where(eq(crmSalesInvoices.id, invoiceId));
  const row = rows[0];
  if (!row) return null;

  const items = await db.select().from(crmSalesInvoiceItems).where(eq(crmSalesInvoiceItems.invoiceId, invoiceId)).orderBy(crmSalesInvoiceItems.lineNumber);

  const allocations = await db
    .select({ id: crmReceiptAllocations.id, amount: crmReceiptAllocations.amount, receiptNumber: crmReceipts.receiptNumber, receiptDate: crmReceipts.receiptDate, receiptStatus: crmReceipts.status })
    .from(crmReceiptAllocations)
    .innerJoin(crmReceipts, eq(crmReceipts.id, crmReceiptAllocations.receiptId))
    .where(eq(crmReceiptAllocations.invoiceId, invoiceId));

  const creditNotes = await db.select({ id: crmCreditNotes.id, creditNoteNumber: crmCreditNotes.creditNoteNumber, noteDate: crmCreditNotes.noteDate, totalAmount: crmCreditNotes.totalAmount, cancelledAt: crmCreditNotes.cancelledAt }).from(crmCreditNotes).where(eq(crmCreditNotes.invoiceId, invoiceId));

  const dispatches = await db
    .select({ id: batchDispatches.id, batchNo: batches.batchNo, qty: batchDispatches.qty, uom: batchDispatches.uom, vehicleNo: batchDispatches.vehicleNo, createdAt: batchDispatches.createdAt })
    .from(batchDispatches)
    .innerJoin(batches, eq(batches.id, batchDispatches.batchId))
    .where(eq(batchDispatches.referenceNo, row.invoice.invoiceNumber));

  const outstanding = row.invoice.status === "CANCELLED" ? money(0) : await outstandingOnInvoice(invoiceId, db);

  return {
    invoice: row.invoice,
    customerName: row.customerName,
    customerNumber: row.customerNumber,
    orderNumber: row.orderNumber,
    items,
    allocations,
    creditNotes,
    dispatches,
    outstanding: toAmountString(outstanding),
  };
}

export type SalesInvoiceDetail = NonNullable<Awaited<ReturnType<typeof getSalesInvoiceDetail>>>;

/**
 * A customer's open (unpaid or part-paid) invoices, oldest first, with each
 * one's real outstanding balance — what the Record Receipt dialog offers to
 * `autoAllocate()` against. Excludes the invoice the dialog was opened from
 * when given, since that invoice is handled as the primary allocation.
 */
export async function getOpenInvoicesForCustomer(customerId: string) {
  const rows = await db
    .select({ id: crmSalesInvoices.id, invoiceNumber: crmSalesInvoices.invoiceNumber, invoiceDate: crmSalesInvoices.invoiceDate, totalAmount: crmSalesInvoices.totalAmount })
    .from(crmSalesInvoices)
    .where(and(eq(crmSalesInvoices.customerId, customerId), inArray(crmSalesInvoices.status, ["POSTED", "PARTIALLY_PAID"])))
    .orderBy(crmSalesInvoices.invoiceDate);

  const withOutstanding = await Promise.all(
    rows.map(async (r) => ({ id: r.id, invoiceNumber: r.invoiceNumber, invoiceDate: r.invoiceDate, outstanding: toAmountString(await outstandingOnInvoice(r.id, db)) }))
  );
  return withOutstanding.filter((r) => Number(r.outstanding) > 0);
}

const RECEIPT_PAGE_SIZE = 50;

export async function getReceipts(page: number) {
  const offset = (Math.max(1, page) - 1) * RECEIPT_PAGE_SIZE;
  const [rows, totalRow] = await Promise.all([
    db
      .select({
        id: crmReceipts.id,
        receiptNumber: crmReceipts.receiptNumber,
        receiptDate: crmReceipts.receiptDate,
        amount: crmReceipts.amount,
        method: crmReceipts.method,
        status: crmReceipts.status,
        customerName: crmCustomers.name,
        depositAccountCode: crmLedgerAccounts.code,
        depositAccountName: crmLedgerAccounts.name,
      })
      .from(crmReceipts)
      .innerJoin(crmCustomers, eq(crmCustomers.id, crmReceipts.customerId))
      .innerJoin(crmLedgerAccounts, eq(crmLedgerAccounts.id, crmReceipts.depositAccountId))
      .orderBy(desc(crmReceipts.receiptDate), desc(crmReceipts.receiptNumber))
      .limit(RECEIPT_PAGE_SIZE)
      .offset(offset),
    db.select({ count: count() }).from(crmReceipts),
  ]);
  return { receipts: rows, total: totalRow[0]?.count ?? 0, pageSize: RECEIPT_PAGE_SIZE };
}

/** Accounts a receipt may be deposited to: Cash on Hand (1110) or any account under Bank Accounts (1120). */
export async function getDepositAccountOptions() {
  const accounts = await db
    .select({ id: crmLedgerAccounts.id, code: crmLedgerAccounts.code, name: crmLedgerAccounts.name, parentId: crmLedgerAccounts.parentId })
    .from(crmLedgerAccounts)
    .where(and(eq(crmLedgerAccounts.isPostable, true), eq(crmLedgerAccounts.isActive, true)));
  const byId = new Map(accounts.map((a) => [a.id, a]));
  return accounts.filter((a) => a.code === "1110" || (a.parentId && byId.get(a.parentId)?.code === "1120")).sort((a, b) => a.code.localeCompare(b.code));
}

const CREDIT_NOTE_PAGE_SIZE = 50;

export async function getCreditNotes(page: number) {
  const offset = (Math.max(1, page) - 1) * CREDIT_NOTE_PAGE_SIZE;
  const [rows, totalRow] = await Promise.all([
    db
      .select({
        id: crmCreditNotes.id,
        creditNoteNumber: crmCreditNotes.creditNoteNumber,
        noteDate: crmCreditNotes.noteDate,
        reason: crmCreditNotes.reason,
        totalAmount: crmCreditNotes.totalAmount,
        cancelledAt: crmCreditNotes.cancelledAt,
        customerName: crmCustomers.name,
        invoiceNumber: crmSalesInvoices.invoiceNumber,
      })
      .from(crmCreditNotes)
      .innerJoin(crmCustomers, eq(crmCustomers.id, crmCreditNotes.customerId))
      .leftJoin(crmSalesInvoices, eq(crmSalesInvoices.id, crmCreditNotes.invoiceId))
      .orderBy(desc(crmCreditNotes.noteDate), desc(crmCreditNotes.creditNoteNumber))
      .limit(CREDIT_NOTE_PAGE_SIZE)
      .offset(offset),
    db.select({ count: count() }).from(crmCreditNotes),
  ]);
  return { creditNotes: rows, total: totalRow[0]?.count ?? 0, pageSize: CREDIT_NOTE_PAGE_SIZE };
}
