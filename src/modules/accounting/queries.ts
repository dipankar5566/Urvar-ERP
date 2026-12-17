// Phase 4a/4b (unification roadmap) — ledger core and sales-side read queries.
import { and, count, desc, eq, gte, inArray, isNotNull, isNull, lt, lte, ne } from "drizzle-orm";
import { db } from "@/db";
import {
  crmAccountMappings,
  crmBankAccounts,
  crmCashBankTransactions,
  crmCheques,
  crmCreditNotes,
  crmCustomers,
  crmDepreciationEntries,
  crmExpenseItems,
  crmExpenses,
  crmFinancialPeriods,
  crmFixedAssets,
  crmJournalEntries,
  crmJournalLines,
  crmLedgerAccounts,
  crmLoanRepayments,
  crmLoans,
  crmLoanTransactions,
  crmOrderItems,
  crmOrders,
  crmOtherIncome,
  crmOtherIncomeItems,
  crmProducts,
  crmPurchaseInvoiceItems,
  crmPurchaseInvoices,
  crmReceiptAllocations,
  crmReceipts,
  crmSalesInvoiceItems,
  crmSalesInvoices,
  crmStockValuationLines,
  crmStockValuations,
  crmSuppliers,
  crmSupplierPaymentAllocations,
  crmSupplierPayments,
  crmTaxRates,
  crmUsers,
} from "@/db/crm-schema";
import { batchDispatches, batches, lots, purchaseOrders, vendors } from "@/db/schema";
import { validateAccountMappings } from "@/lib/accounting/account-map";
import { requireCompany } from "@/lib/accounting/company";
import { financialYearOf } from "@/lib/accounting/fiscal";
export { AGEING_BUCKET_KEYS, AGEING_BUCKET_LABELS } from "@/lib/accounting/financial-reports";
import {
  accountGroupBalances,
  accountsPayableAgeing,
  accountsReceivableAgeing,
  allPartiesSummary,
  balanceSheet,
  billWiseProfit,
  cashFlowSummary,
  cashOnHandBalance,
  dayBookMoneyFlow,
  discountReport,
  expenseCategoryReport,
  expenseItemReport,
  generalLedger,
  gstOutwardSupplyRegister,
  gstTaxSummary,
  hsnSummary,
  itemCategoryWiseProfitAndLoss,
  itemWiseDiscount,
  itemWiseProfitAndLoss,
  journalEntryReport,
  otherIncomeCategoryReport,
  otherIncomeItemReport,
  partyReportByItem,
  partyStatement,
  partyWiseProfitAndLoss,
  profitAndLoss,
  salesAgeingByInvoice,
  tdsTcsReport,
  trialBalance,
} from "@/lib/accounting/financial-reports";
import { gstr1Report, gstr2Report, gstr3bReport, gstTaxRateReport } from "@/lib/accounting/gstr-reports";
import { allTransactionsReport, itemwiseTransactionReport, purchaseReport, saleReport, salePurchaseByParty } from "@/lib/accounting/transaction-reports";
import { listCustomReportDefinitions, runCustomReport } from "@/lib/accounting/custom-report";
import { outstandingOnInvoice } from "@/lib/accounting/receipts";
import { outstandingOnPurchaseInvoice } from "@/lib/accounting/supplier-payments";
import { loanAccountSummary, loanStatement, outstandingPrincipal } from "@/lib/accounting/loans";
import { accumulatedDepreciation } from "@/lib/accounting/fixed-assets";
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

/** Customers for the AR_TRADE party-linkage dropdown on a manual entry. */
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

export async function getSalesInvoices(
  page: number,
  filter?: { status?: string; from?: string; to?: string; overdue?: boolean }
) {
  const offset = (Math.max(1, page) - 1) * INVOICE_PAGE_SIZE;
  const conditions = [];
  if (filter?.status) conditions.push(eq(crmSalesInvoices.status, filter.status as (typeof crmSalesInvoices.status)["_"]["data"]));
  if (filter?.from) conditions.push(gte(crmSalesInvoices.invoiceDate, filter.from));
  if (filter?.to) conditions.push(lte(crmSalesInvoices.invoiceDate, filter.to));
  if (filter?.overdue) {
    conditions.push(
      inArray(crmSalesInvoices.status, ["POSTED", "PARTIALLY_PAID"]),
      isNotNull(crmSalesInvoices.dueDate),
      lt(crmSalesInvoices.dueDate, new Date().toISOString())
    );
  }
  const where = conditions.length > 0 ? and(...conditions) : undefined;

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
      .where(where)
      .orderBy(desc(crmSalesInvoices.invoiceDate), desc(crmSalesInvoices.invoiceNumber))
      .limit(INVOICE_PAGE_SIZE)
      .offset(offset),
    db.select({ count: count() }).from(crmSalesInvoices).where(where),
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

export async function getReceipts(page: number, filter?: { from?: string; to?: string }) {
  const offset = (Math.max(1, page) - 1) * RECEIPT_PAGE_SIZE;
  const conditions = [];
  if (filter?.from) conditions.push(gte(crmReceipts.receiptDate, filter.from));
  if (filter?.to) conditions.push(lte(crmReceipts.receiptDate, filter.to));
  const where = conditions.length > 0 ? and(...conditions) : undefined;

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
      .where(where)
      .orderBy(desc(crmReceipts.receiptDate), desc(crmReceipts.receiptNumber))
      .limit(RECEIPT_PAGE_SIZE)
      .offset(offset),
    db.select({ count: count() }).from(crmReceipts).where(where),
  ]);
  return { receipts: rows, total: totalRow[0]?.count ?? 0, pageSize: RECEIPT_PAGE_SIZE };
}

/** Accounts a receipt may be deposited to: Cash on Hand (1110) or any account under Bank Accounts (1120). */
export async function getDepositAccountOptions() {
  // Same bug class as `getUnlinkedBankLedgers()`'s original version: the
  // parent lookup must see EVERY account, not just postable/active ones —
  // 1120 "Bank Accounts" is itself a non-postable grouping account, so
  // building `byId` from a query that already excludes non-postable rows
  // drops 1120 itself, making every child's `parent?.code === "1120"` check
  // silently fail. This real bug predates Phase 4d (present since Phase 4b)
  // and meant this picker never actually offered any real bank account,
  // only Cash on Hand — caught here because Phase 4d's cash/bank-transfer
  // verification was the first to actually pick a second account from it.
  const allAccounts = await db.select({ id: crmLedgerAccounts.id, code: crmLedgerAccounts.code, name: crmLedgerAccounts.name, parentId: crmLedgerAccounts.parentId, isPostable: crmLedgerAccounts.isPostable, isActive: crmLedgerAccounts.isActive }).from(crmLedgerAccounts);
  const byId = new Map(allAccounts.map((a) => [a.id, a]));
  return allAccounts
    .filter((a) => a.isPostable && a.isActive && (a.code === "1110" || (a.parentId && byId.get(a.parentId)?.code === "1120")))
    .sort((a, b) => a.code.localeCompare(b.code));
}

/**
 * Same as `getDepositAccountOptions()`, plus UNDEPOSITED_CHEQUES (1115) — the
 * one extra choice a receipt (not an expense, not a plain cash/bank
 * transaction) may be deposited to, which holds a CHEQUE receipt via the
 * Phase 4d retrofit in `receipts.ts` instead of posting straight to a real
 * account. Without this option in the picker, that retrofit's holding-
 * account branch is unreachable through the UI — a real gap, not a
 * hypothetical one.
 */
export async function getReceiptDepositAccountOptions() {
  const [options, { loadAccountMap, requireAccount }] = await Promise.all([getDepositAccountOptions(), import("@/lib/accounting/account-map")]);
  const map = await loadAccountMap(db);
  const undepositedId = requireAccount(map, "UNDEPOSITED_CHEQUES");
  const rows = await db.select({ id: crmLedgerAccounts.id, code: crmLedgerAccounts.code, name: crmLedgerAccounts.name }).from(crmLedgerAccounts).where(eq(crmLedgerAccounts.id, undepositedId));
  return [...options, ...rows].sort((a, b) => a.code.localeCompare(b.code));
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

// ============================================================
// PURCHASE INVOICING & SUPPLIER PAYMENTS (Phase 4c)
// ============================================================

/** Active ERP vendors for the purchase-invoice form's supplier picker. */
export async function getVendorOptions() {
  return db.select({ id: vendors.id, name: vendors.name, state: vendors.state, gstin: vendors.gstin }).from(vendors).where(eq(vendors.active, true)).orderBy(vendors.name);
}

const PURCHASE_INVOICE_PAGE_SIZE = 50;

export async function getPurchaseInvoices(page: number) {
  const offset = (Math.max(1, page) - 1) * PURCHASE_INVOICE_PAGE_SIZE;
  const [rows, totalRow] = await Promise.all([
    db
      .select({
        id: crmPurchaseInvoices.id,
        invoiceNumber: crmPurchaseInvoices.invoiceNumber,
        invoiceDate: crmPurchaseInvoices.invoiceDate,
        status: crmPurchaseInvoices.status,
        totalAmount: crmPurchaseInvoices.totalAmount,
        supplierName: crmSuppliers.name,
      })
      .from(crmPurchaseInvoices)
      .innerJoin(crmSuppliers, eq(crmSuppliers.id, crmPurchaseInvoices.supplierId))
      .orderBy(desc(crmPurchaseInvoices.invoiceDate), desc(crmPurchaseInvoices.invoiceNumber))
      .limit(PURCHASE_INVOICE_PAGE_SIZE)
      .offset(offset),
    db.select({ count: count() }).from(crmPurchaseInvoices),
  ]);
  return { invoices: rows, total: totalRow[0]?.count ?? 0, pageSize: PURCHASE_INVOICE_PAGE_SIZE };
}

/** One purchase invoice's full detail: items, supplier/vendor, payments allocated, and its linked PO/lot if any. */
export async function getPurchaseInvoiceDetail(invoiceId: string) {
  const rows = await db
    .select({ invoice: crmPurchaseInvoices, supplierName: crmSuppliers.name, supplierCode: crmSuppliers.supplierCode, vendorId: crmSuppliers.vendorId, vendorState: vendors.state })
    .from(crmPurchaseInvoices)
    .innerJoin(crmSuppliers, eq(crmSuppliers.id, crmPurchaseInvoices.supplierId))
    .leftJoin(vendors, eq(vendors.id, crmSuppliers.vendorId))
    .where(eq(crmPurchaseInvoices.id, invoiceId));
  const row = rows[0];
  if (!row) return null;

  const items = await db.select().from(crmPurchaseInvoiceItems).where(eq(crmPurchaseInvoiceItems.invoiceId, invoiceId));

  const allocations = await db
    .select({ id: crmSupplierPaymentAllocations.id, amount: crmSupplierPaymentAllocations.amount, paymentNumber: crmSupplierPayments.paymentNumber, paymentDate: crmSupplierPayments.paymentDate, paymentStatus: crmSupplierPayments.status })
    .from(crmSupplierPaymentAllocations)
    .innerJoin(crmSupplierPayments, eq(crmSupplierPayments.id, crmSupplierPaymentAllocations.paymentId))
    .where(eq(crmSupplierPaymentAllocations.invoiceId, invoiceId));

  const poRows = row.invoice.purchaseOrderId ? await db.select({ id: purchaseOrders.id, poNo: purchaseOrders.poNo }).from(purchaseOrders).where(eq(purchaseOrders.id, row.invoice.purchaseOrderId)) : [];
  const lotRows = row.invoice.lotId ? await db.select({ id: lots.id, lotNo: lots.lotNo }).from(lots).where(eq(lots.id, row.invoice.lotId)) : [];

  const outstanding = row.invoice.status === "CANCELLED" || row.invoice.status === "DRAFT" ? money(0) : await outstandingOnPurchaseInvoice(invoiceId, db);

  return {
    invoice: row.invoice,
    supplierName: row.supplierName,
    supplierCode: row.supplierCode,
    vendorId: row.vendorId,
    vendorState: row.vendorState,
    items,
    allocations,
    purchaseOrder: poRows[0] ?? null,
    lot: lotRows[0] ?? null,
    outstanding: toAmountString(outstanding),
  };
}

export type PurchaseInvoiceDetail = NonNullable<Awaited<ReturnType<typeof getPurchaseInvoiceDetail>>>;

/** A supplier's open (unpaid or part-paid) purchase invoices, oldest first, with each one's real outstanding balance. */
export async function getOpenPurchaseInvoicesForSupplier(supplierId: string) {
  const rows = await db
    .select({ id: crmPurchaseInvoices.id, invoiceNumber: crmPurchaseInvoices.invoiceNumber, invoiceDate: crmPurchaseInvoices.invoiceDate, totalAmount: crmPurchaseInvoices.totalAmount })
    .from(crmPurchaseInvoices)
    .where(and(eq(crmPurchaseInvoices.supplierId, supplierId), inArray(crmPurchaseInvoices.status, ["POSTED", "PARTIALLY_PAID"])))
    .orderBy(crmPurchaseInvoices.invoiceDate);

  const withOutstanding = await Promise.all(rows.map(async (r) => ({ id: r.id, invoiceNumber: r.invoiceNumber, invoiceDate: r.invoiceDate, outstanding: toAmountString(await outstandingOnPurchaseInvoice(r.id, db)) })));
  return withOutstanding.filter((r) => Number(r.outstanding) > 0);
}

/** The crm.Supplier id linked to a vendor, if any — the Record Payment dialog resolves this before allocating. */
export async function getSupplierIdForVendor(vendorId: number) {
  const rows = await db.select({ id: crmSuppliers.id, name: crmSuppliers.name }).from(crmSuppliers).where(eq(crmSuppliers.vendorId, vendorId));
  return rows[0] ?? null;
}

const SUPPLIER_PAYMENT_PAGE_SIZE = 50;

export async function getSupplierPayments(page: number) {
  const offset = (Math.max(1, page) - 1) * SUPPLIER_PAYMENT_PAGE_SIZE;
  const [rows, totalRow] = await Promise.all([
    db
      .select({
        id: crmSupplierPayments.id,
        paymentNumber: crmSupplierPayments.paymentNumber,
        paymentDate: crmSupplierPayments.paymentDate,
        amount: crmSupplierPayments.amount,
        method: crmSupplierPayments.method,
        status: crmSupplierPayments.status,
        supplierName: crmSuppliers.name,
        paymentAccountCode: crmLedgerAccounts.code,
        paymentAccountName: crmLedgerAccounts.name,
      })
      .from(crmSupplierPayments)
      .innerJoin(crmSuppliers, eq(crmSuppliers.id, crmSupplierPayments.supplierId))
      .innerJoin(crmLedgerAccounts, eq(crmLedgerAccounts.id, crmSupplierPayments.paymentAccountId))
      .orderBy(desc(crmSupplierPayments.paymentDate), desc(crmSupplierPayments.paymentNumber))
      .limit(SUPPLIER_PAYMENT_PAGE_SIZE)
      .offset(offset),
    db.select({ count: count() }).from(crmSupplierPayments),
  ]);
  return { payments: rows, total: totalRow[0]?.count ?? 0, pageSize: SUPPLIER_PAYMENT_PAGE_SIZE };
}

/** Accounts a supplier payment may be paid from: Cash on Hand (1110) or any account under Bank Accounts (1120). Same set as getDepositAccountOptions. */
export async function getPaymentAccountOptions() {
  return getDepositAccountOptions();
}

/** Same as `getPaymentAccountOptions()`, plus UNWITHDRAWN_CHEQUES (2165) — the cheque-hold counterpart for a supplier payment, same reasoning as `getReceiptDepositAccountOptions()`. */
export async function getSupplierPaymentAccountOptions() {
  const [options, { loadAccountMap, requireAccount }] = await Promise.all([getPaymentAccountOptions(), import("@/lib/accounting/account-map")]);
  const map = await loadAccountMap(db);
  const unwithdrawnId = requireAccount(map, "UNWITHDRAWN_CHEQUES");
  const rows = await db.select({ id: crmLedgerAccounts.id, code: crmLedgerAccounts.code, name: crmLedgerAccounts.name }).from(crmLedgerAccounts).where(eq(crmLedgerAccounts.id, unwithdrawnId));
  return [...options, ...rows].sort((a, b) => a.code.localeCompare(b.code));
}

/**
 * Every purchase invoice that references a PO, for the Procurement module's
 * read-only cross-link — fetched once and filtered per-PO client-side, the
 * same pattern `getAllPurchaseOrderLines()` already uses for `lines`.
 */
export async function getPurchaseInvoicesByPO() {
  return db
    .select({ id: crmPurchaseInvoices.id, purchaseOrderId: crmPurchaseInvoices.purchaseOrderId, invoiceNumber: crmPurchaseInvoices.invoiceNumber, status: crmPurchaseInvoices.status, totalAmount: crmPurchaseInvoices.totalAmount })
    .from(crmPurchaseInvoices)
    .where(isNotNull(crmPurchaseInvoices.purchaseOrderId));
}

/**
 * Non-cancelled purchase orders, for the capture form's optional "link to a
 * PO" picker — the roadmap's "let a purchase invoice reference the PO /
 * goods receipt that produced it." Same fetch-once-filter-client-side
 * pattern as getPurchaseInvoicesByPO/getAllPurchaseOrderLines.
 */
export async function getLinkablePurchaseOrders() {
  return db
    .select({ id: purchaseOrders.id, poNo: purchaseOrders.poNo, vendorName: vendors.name })
    .from(purchaseOrders)
    .innerJoin(vendors, eq(vendors.id, purchaseOrders.vendorId))
    .where(ne(purchaseOrders.status, "cancelled"))
    .orderBy(desc(purchaseOrders.id));
}

/**
 * Every non-voided lot (a "goods receipt" in this app, per `lots`' own
 * schema comment), for the capture form's dependent "link to the goods
 * receipt" picker once a PO is chosen — a lot optionally carries its own
 * `poId`.
 */
export async function getLinkableLots() {
  return db
    .select({ id: lots.id, lotNo: lots.lotNo, poId: lots.poId, receivedDate: lots.receivedDate })
    .from(lots)
    .where(isNull(lots.voidedAt))
    .orderBy(desc(lots.id));
}

// ============================================================
// EXPENSES, OTHER INCOME, BANK ACCOUNTS & CHEQUES (Phase 4d)
// ============================================================

/** Postable EXPENSE accounts, for the expense-category picker. */
export async function getExpenseCategoryAccounts() {
  return db
    .select({ id: crmLedgerAccounts.id, code: crmLedgerAccounts.code, name: crmLedgerAccounts.name })
    .from(crmLedgerAccounts)
    .where(and(eq(crmLedgerAccounts.type, "EXPENSE"), eq(crmLedgerAccounts.isPostable, true), eq(crmLedgerAccounts.isActive, true)))
    .orderBy(crmLedgerAccounts.code);
}

/** Postable INCOME accounts, for the other-income-category picker. */
export async function getIncomeCategoryAccounts() {
  return db
    .select({ id: crmLedgerAccounts.id, code: crmLedgerAccounts.code, name: crmLedgerAccounts.name })
    .from(crmLedgerAccounts)
    .where(and(eq(crmLedgerAccounts.type, "INCOME"), eq(crmLedgerAccounts.isPostable, true), eq(crmLedgerAccounts.isActive, true)))
    .orderBy(crmLedgerAccounts.code);
}

const EXPENSE_PAGE_SIZE = 50;

export async function getExpenses(page: number) {
  const offset = (Math.max(1, page) - 1) * EXPENSE_PAGE_SIZE;
  const [rows, totalRow] = await Promise.all([
    db
      .select({
        id: crmExpenses.id,
        expenseNumber: crmExpenses.expenseNumber,
        expenseDate: crmExpenses.expenseDate,
        payeeName: crmExpenses.payeeName,
        amount: crmExpenses.amount,
        method: crmExpenses.method,
        status: crmExpenses.status,
        categoryCode: crmLedgerAccounts.code,
        categoryName: crmLedgerAccounts.name,
        createdById: crmExpenses.createdById,
      })
      .from(crmExpenses)
      .innerJoin(crmLedgerAccounts, eq(crmLedgerAccounts.id, crmExpenses.categoryAccountId))
      .orderBy(desc(crmExpenses.expenseDate), desc(crmExpenses.expenseNumber))
      .limit(EXPENSE_PAGE_SIZE)
      .offset(offset),
    db.select({ count: count() }).from(crmExpenses),
  ]);
  return { expenses: rows, total: totalRow[0]?.count ?? 0, pageSize: EXPENSE_PAGE_SIZE };
}

export async function getExpenseDetail(expenseId: string) {
  const rows = await db
    .select({ expense: crmExpenses, categoryCode: crmLedgerAccounts.code, categoryName: crmLedgerAccounts.name })
    .from(crmExpenses)
    .innerJoin(crmLedgerAccounts, eq(crmLedgerAccounts.id, crmExpenses.categoryAccountId))
    .where(eq(crmExpenses.id, expenseId));
  const row = rows[0];
  if (!row) return null;
  const items = await db.select().from(crmExpenseItems).where(eq(crmExpenseItems.expenseId, expenseId)).orderBy(crmExpenseItems.lineNumber);
  return { expense: row.expense, categoryCode: row.categoryCode, categoryName: row.categoryName, items };
}

export type ExpenseDetail = NonNullable<Awaited<ReturnType<typeof getExpenseDetail>>>;

const OTHER_INCOME_PAGE_SIZE = 50;

export async function getOtherIncomeEntries(page: number) {
  const offset = (Math.max(1, page) - 1) * OTHER_INCOME_PAGE_SIZE;
  const [rows, totalRow] = await Promise.all([
    db
      .select({
        id: crmOtherIncome.id,
        incomeNumber: crmOtherIncome.incomeNumber,
        incomeDate: crmOtherIncome.incomeDate,
        payerName: crmOtherIncome.payerName,
        amount: crmOtherIncome.amount,
        method: crmOtherIncome.method,
        status: crmOtherIncome.status,
        categoryCode: crmLedgerAccounts.code,
        categoryName: crmLedgerAccounts.name,
        createdById: crmOtherIncome.createdById,
      })
      .from(crmOtherIncome)
      .innerJoin(crmLedgerAccounts, eq(crmLedgerAccounts.id, crmOtherIncome.categoryAccountId))
      .orderBy(desc(crmOtherIncome.incomeDate), desc(crmOtherIncome.incomeNumber))
      .limit(OTHER_INCOME_PAGE_SIZE)
      .offset(offset),
    db.select({ count: count() }).from(crmOtherIncome),
  ]);
  return { entries: rows, total: totalRow[0]?.count ?? 0, pageSize: OTHER_INCOME_PAGE_SIZE };
}

export async function getOtherIncomeDetail(otherIncomeId: string) {
  const rows = await db
    .select({ income: crmOtherIncome, categoryCode: crmLedgerAccounts.code, categoryName: crmLedgerAccounts.name })
    .from(crmOtherIncome)
    .innerJoin(crmLedgerAccounts, eq(crmLedgerAccounts.id, crmOtherIncome.categoryAccountId))
    .where(eq(crmOtherIncome.id, otherIncomeId));
  const row = rows[0];
  if (!row) return null;
  const items = await db.select().from(crmOtherIncomeItems).where(eq(crmOtherIncomeItems.otherIncomeId, otherIncomeId)).orderBy(crmOtherIncomeItems.lineNumber);
  return { income: row.income, categoryCode: row.categoryCode, categoryName: row.categoryName, items };
}

export type OtherIncomeDetail = NonNullable<Awaited<ReturnType<typeof getOtherIncomeDetail>>>;

export async function getBankAccounts() {
  return db
    .select({ bank: crmBankAccounts, ledgerCode: crmLedgerAccounts.code, ledgerName: crmLedgerAccounts.name })
    .from(crmBankAccounts)
    .innerJoin(crmLedgerAccounts, eq(crmLedgerAccounts.id, crmBankAccounts.ledgerAccountId))
    .orderBy(crmLedgerAccounts.code);
}

/** Bank ledgers (children of 1120) not yet linked to a crm.BankAccount — for "attach details to an existing ledger" on the new-bank-account form. */
export async function getUnlinkedBankLedgers() {
  // The parent lookup needs EVERY account, not just postable/active ones —
  // 1120 "Bank Accounts" is itself a non-postable grouping account, so
  // filtering it out of `byId` before resolving `parentId` would make every
  // child's `parent?.code === "1120"` check silently fail (a real bug this
  // comment replaces: the original query applied the isPostable/isActive
  // filter to the SAME select used to build the parent-lookup map, which
  // excluded 1120 itself and made this function always return []).
  const allAccounts = await db.select({ id: crmLedgerAccounts.id, code: crmLedgerAccounts.code, name: crmLedgerAccounts.name, parentId: crmLedgerAccounts.parentId, isPostable: crmLedgerAccounts.isPostable, isActive: crmLedgerAccounts.isActive }).from(crmLedgerAccounts);
  const byId = new Map(allAccounts.map((a) => [a.id, a]));
  const bankLedgers = allAccounts.filter((a) => a.isPostable && a.isActive && a.parentId && byId.get(a.parentId)?.code === "1120");
  const linked = new Set((await db.select({ ledgerAccountId: crmBankAccounts.ledgerAccountId }).from(crmBankAccounts)).map((b) => b.ledgerAccountId));
  return bankLedgers.filter((a) => !linked.has(a.id)).sort((a, b) => a.code.localeCompare(b.code));
}

const CHEQUE_PAGE_SIZE = 50;

export async function getCheques(page: number) {
  const offset = (Math.max(1, page) - 1) * CHEQUE_PAGE_SIZE;
  const [rows, totalRow] = await Promise.all([
    db.select().from(crmCheques).orderBy(desc(crmCheques.chequeDate), desc(crmCheques.createdAt)).limit(CHEQUE_PAGE_SIZE).offset(offset),
    db.select({ count: count() }).from(crmCheques),
  ]);
  return { cheques: rows, total: totalRow[0]?.count ?? 0, pageSize: CHEQUE_PAGE_SIZE };
}

const CASH_BANK_PAGE_SIZE = 50;

/** Statement lines for one bank account, newest first. */
export async function getStatementLines(bankAccountId: string) {
  const { crmBankStatementLines } = await import("@/db/crm-schema");
  return db.select().from(crmBankStatementLines).where(eq(crmBankStatementLines.bankAccountId, bankAccountId)).orderBy(desc(crmBankStatementLines.txnDate));
}

/** Thin re-export so a page can call reconciliationSummary without importing the lib module directly. */
export async function getReconciliationSummary(bankAccountId: string, asOfDate: Date) {
  const { reconciliationSummary } = await import("@/lib/accounting/bank-reconciliation");
  return reconciliationSummary({ bankAccountId, asOfDate }, db);
}

export async function getCashBankTransactions(page: number) {
  const offset = (Math.max(1, page) - 1) * CASH_BANK_PAGE_SIZE;
  const [rows, totalRow] = await Promise.all([
    db
      .select({ txn: crmCashBankTransactions, debitCode: crmLedgerAccounts.code, debitName: crmLedgerAccounts.name })
      .from(crmCashBankTransactions)
      .innerJoin(crmLedgerAccounts, eq(crmLedgerAccounts.id, crmCashBankTransactions.debitAccountId))
      .orderBy(desc(crmCashBankTransactions.txnDate), desc(crmCashBankTransactions.createdAt))
      .limit(CASH_BANK_PAGE_SIZE)
      .offset(offset),
    db.select({ count: count() }).from(crmCashBankTransactions),
  ]);
  return { transactions: rows, total: totalRow[0]?.count ?? 0, pageSize: CASH_BANK_PAGE_SIZE };
}

// ---------- Loans (Phase 4e) ----------

export async function getLoans() {
  const rows = await db
    .select({ loan: crmLoans, loanAccountCode: crmLedgerAccounts.code, loanAccountName: crmLedgerAccounts.name })
    .from(crmLoans)
    .innerJoin(crmLedgerAccounts, eq(crmLedgerAccounts.id, crmLoans.loanAccountId))
    .orderBy(desc(crmLoans.startDate));

  const withBalances = await Promise.all(
    rows.map(async (r) => ({ ...r, outstanding: toAmountString(await outstandingPrincipal(r.loan.id, db)) })),
  );
  return withBalances;
}

export async function getLoanDetail(loanId: string) {
  const rows = await db
    .select({ loan: crmLoans, loanAccountCode: crmLedgerAccounts.code, loanAccountName: crmLedgerAccounts.name })
    .from(crmLoans)
    .innerJoin(crmLedgerAccounts, eq(crmLedgerAccounts.id, crmLoans.loanAccountId))
    .where(eq(crmLoans.id, loanId));
  const row = rows[0];
  if (!row) return null;

  const [repayments, transactions, outstanding] = await Promise.all([
    db.select().from(crmLoanRepayments).where(eq(crmLoanRepayments.loanId, loanId)).orderBy(crmLoanRepayments.installmentNumber),
    db.select().from(crmLoanTransactions).where(eq(crmLoanTransactions.loanId, loanId)).orderBy(desc(crmLoanTransactions.txnDate)),
    outstandingPrincipal(loanId, db),
  ]);

  return { ...row, repayments, transactions, outstanding: toAmountString(outstanding) };
}

export type LoanDetail = NonNullable<Awaited<ReturnType<typeof getLoanDetail>>>;

// A new loan's "disbursed to" / repayment "paid from" pickers reuse the
// existing getDepositAccountOptions()/getPaymentAccountOptions() — a loan
// always moves cash/bank, never a purpose-built picker of its own.

// ---------- Fixed assets (Phase 4e) ----------

/**
 * Postable ASSET accounts for the fixed-asset category picker: 1210/1220/1230
 * themselves (the live chart's real category accounts — confirmed by direct
 * introspection, each is already postable with no children of its own) plus
 * any postable child a site later adds under one of them, for the same
 * "schema changes are additive" reason subcategories could appear someday.
 */
export async function getFixedAssetCategoryAccounts() {
  const allAccounts = await db.select({ id: crmLedgerAccounts.id, code: crmLedgerAccounts.code, name: crmLedgerAccounts.name, parentId: crmLedgerAccounts.parentId, isPostable: crmLedgerAccounts.isPostable, isActive: crmLedgerAccounts.isActive }).from(crmLedgerAccounts);
  const byId = new Map(allAccounts.map((a) => [a.id, a]));
  const categoryCodes = new Set(["1210", "1220", "1230"]);
  return allAccounts
    .filter((a) => a.isPostable && a.isActive && (categoryCodes.has(a.code) || (a.parentId && categoryCodes.has(byId.get(a.parentId)?.code ?? ""))))
    .sort((a, b) => a.code.localeCompare(b.code));
}

export async function getFixedAssets() {
  const rows = await db
    .select({ asset: crmFixedAssets, categoryCode: crmLedgerAccounts.code, categoryName: crmLedgerAccounts.name })
    .from(crmFixedAssets)
    .innerJoin(crmLedgerAccounts, eq(crmLedgerAccounts.id, crmFixedAssets.assetAccountId))
    .orderBy(desc(crmFixedAssets.purchaseDate));

  return Promise.all(
    rows.map(async (r) => ({
      ...r,
      accumulatedDepreciation: toAmountString(await accumulatedDepreciation(r.asset.id, db)),
    })),
  );
}

export async function getFixedAssetDetail(fixedAssetId: string) {
  const rows = await db
    .select({ asset: crmFixedAssets, categoryCode: crmLedgerAccounts.code, categoryName: crmLedgerAccounts.name })
    .from(crmFixedAssets)
    .innerJoin(crmLedgerAccounts, eq(crmLedgerAccounts.id, crmFixedAssets.assetAccountId))
    .where(eq(crmFixedAssets.id, fixedAssetId));
  const row = rows[0];
  if (!row) return null;

  const [depreciationEntries, accumulated] = await Promise.all([
    db.select().from(crmDepreciationEntries).where(eq(crmDepreciationEntries.fixedAssetId, fixedAssetId)).orderBy(crmDepreciationEntries.financialYear),
    accumulatedDepreciation(fixedAssetId, db),
  ]);

  return { ...row, depreciationEntries, accumulatedDepreciation: toAmountString(accumulated) };
}

export type FixedAssetDetail = NonNullable<Awaited<ReturnType<typeof getFixedAssetDetail>>>;

/** Purchase invoices eligible to back a new fixed asset (posted, not already linked to one). */
export async function getCapitalizablePurchaseInvoices() {
  const [invoices, links] = await Promise.all([
    db
      .select({ id: crmPurchaseInvoices.id, invoiceNumber: crmPurchaseInvoices.invoiceNumber, subtotal: crmPurchaseInvoices.subtotal, status: crmPurchaseInvoices.status })
      .from(crmPurchaseInvoices)
      .where(inArray(crmPurchaseInvoices.status, ["POSTED", "PARTIALLY_PAID", "PAID"])),
    db.select({ sourcePurchaseInvoiceId: crmFixedAssets.sourcePurchaseInvoiceId }).from(crmFixedAssets),
  ]);
  const linkedIds = new Set(links.map((l) => l.sourcePurchaseInvoiceId).filter((id): id is string => id !== null));
  return invoices.filter((i) => !linkedIds.has(i.id));
}

// ---------- Stock valuation (Phase 4e) ----------

/** Financial periods with no stock valuation yet — for the "create a valuation" form. */
export async function getLinkableFinancialPeriods() {
  const [periods, valuations] = await Promise.all([
    db.select({ id: crmFinancialPeriods.id, label: crmFinancialPeriods.label, startDate: crmFinancialPeriods.startDate, endDate: crmFinancialPeriods.endDate }).from(crmFinancialPeriods).orderBy(desc(crmFinancialPeriods.startDate)),
    db.select({ periodId: crmStockValuations.periodId }).from(crmStockValuations),
  ]);
  const taken = new Set(valuations.map((v) => v.periodId));
  return periods.filter((p) => !taken.has(p.id));
}

/** Every crm.Product, with whether it's linked to an ERP item (quantity will auto-derive) — for the stock-valuation line picker. */
export async function getValuableProducts() {
  return db.select({ id: crmProducts.id, sku: crmProducts.sku, name: crmProducts.name, linkedToErp: crmProducts.productId }).from(crmProducts).where(eq(crmProducts.isActive, true)).orderBy(crmProducts.name);
}

export async function getStockValuations() {
  return db
    .select({ valuation: crmStockValuations, periodLabel: crmFinancialPeriods.label })
    .from(crmStockValuations)
    .innerJoin(crmFinancialPeriods, eq(crmFinancialPeriods.id, crmStockValuations.periodId))
    .orderBy(desc(crmFinancialPeriods.startDate));
}

export async function getStockValuationDetail(valuationId: string) {
  const rows = await db
    .select({ valuation: crmStockValuations, periodLabel: crmFinancialPeriods.label })
    .from(crmStockValuations)
    .innerJoin(crmFinancialPeriods, eq(crmFinancialPeriods.id, crmStockValuations.periodId))
    .where(eq(crmStockValuations.id, valuationId));
  const row = rows[0];
  if (!row) return null;

  const lineRows = await db
    .select({ line: crmStockValuationLines, productSku: crmProducts.sku, productName: crmProducts.name })
    .from(crmStockValuationLines)
    .innerJoin(crmProducts, eq(crmProducts.id, crmStockValuationLines.productId))
    .where(eq(crmStockValuationLines.valuationId, valuationId));

  return { ...row, lines: lineRows };
}

export type StockValuationDetail = NonNullable<Awaited<ReturnType<typeof getStockValuationDetail>>>;

// ---------------------------------------------------------------- Reports (Phase 4f — core statements, party/item/business reports)

export const CORE_REPORTS = [
  { id: "trial-balance", title: "Trial Balance", needs: "asOf" },
  { id: "balance-sheet", title: "Balance Sheet", needs: "asOf" },
  { id: "profit-and-loss", title: "Profit and Loss", needs: "range" },
  { id: "general-ledger", title: "Account Statement", needs: "accountRange" },
  { id: "day-book", title: "Day Book", needs: "range" },
  { id: "cash-flow", title: "Cash Flow Summary", needs: "range" },
  { id: "journal-entry", title: "Journal Entry Report", needs: "range" },
] as const;
export type CoreReportId = (typeof CORE_REPORTS)[number]["id"];

/** Phase 4f part 2 — party, item and business reports. */
export const PARTY_ITEM_REPORTS = [
  { id: "ar-ageing", title: "AR Ageing", needs: "asOf" },
  { id: "ap-ageing", title: "AP Ageing", needs: "asOf" },
  { id: "sales-aging", title: "Sales Aging (by invoice)", needs: "asOf" },
  { id: "all-parties", title: "All Parties", needs: "asOf" },
  { id: "party-statement", title: "Party Statement", needs: "partyRange" },
  { id: "party-profit-loss", title: "Party wise Profit and Loss", needs: "range" },
  { id: "party-item-report", title: "Party Report By Item", needs: "customerRange" },
  { id: "bill-wise-profit", title: "Bill Wise Profit", needs: "range" },
  { id: "item-profit-loss", title: "Item Wise Profit and Loss", needs: "range" },
  { id: "item-category-profit-loss", title: "Item Category Wise Profit and Loss", needs: "range" },
  { id: "item-wise-discount", title: "Item Wise Discount", needs: "range" },
  { id: "discount-report", title: "Discount Report", needs: "range" },
  { id: "expense-category-report", title: "Expense Category Report", needs: "range" },
  { id: "expense-item-report", title: "Expense Item Report", needs: "range" },
  { id: "other-income-category-report", title: "Other Income Category Report", needs: "range" },
  { id: "other-income-item-report", title: "Other Income Item Report", needs: "range" },
  { id: "tds-tcs-report", title: "TDS/TCS Report", needs: "asOf" },
  { id: "loan-statement", title: "Loan Statement", needs: "loanRange" },
  { id: "loan-account-summary", title: "Loan Account Summary", needs: "asOf" },
] as const;
export type PartyItemReportId = (typeof PARTY_ITEM_REPORTS)[number]["id"];

/** Phase 4f part 3 — GST registers and returns. "for review, not for filing" — see gstr-reports.ts. */
export const GST_REPORTS = [
  { id: "gst-summary", title: "GST Summary", needs: "range" },
  { id: "gst-outward-register", title: "Outward Supply Register", needs: "range" },
  { id: "hsn-summary", title: "Sale Summary By HSN", needs: "range" },
  { id: "gst-tax-rate", title: "GST Tax Rate Report", needs: "none" },
  { id: "gstr1", title: "GSTR-1", needs: "range" },
  { id: "gstr2", title: "GSTR-2", needs: "range" },
  { id: "gstr3b", title: "GSTR-3B", needs: "range" },
] as const;
export type GstReportId = (typeof GST_REPORTS)[number]["id"];

/** Phase 4f part 4 — the transaction-feed reports and the custom-report builder. */
export const TRANSACTION_REPORTS = [
  { id: "sale-report", title: "Sale Report", needs: "range" },
  { id: "purchase-report", title: "Purchase Report", needs: "range" },
  { id: "all-transactions", title: "All Transactions Report", needs: "range" },
  { id: "itemwise-transaction", title: "Itemwise Transaction Report", needs: "range" },
  { id: "sale-purchase-by-party", title: "Sale Purchase By Party", needs: "range" },
  { id: "bank-report", title: "Bank Report", needs: "asOf" },
  { id: "cash-bank-assets", title: "Cash, Bank and Assets", needs: "asOf" },
  { id: "custom-report", title: "Custom Report", needs: "custom" },
] as const;
export type TransactionReportId = (typeof TRANSACTION_REPORTS)[number]["id"];

export type AnyReportId = CoreReportId | PartyItemReportId | GstReportId | TransactionReportId;

export type ReportParams = {
  from?: Date;
  to?: Date;
  asOf?: Date;
  accountId?: string;
  partyId?: string;
  partyType?: "CUSTOMER" | "SUPPLIER";
  loanId?: string;
  custom?: { columns: string[]; transactionTypes?: string[]; partyContains?: string; minAmount?: string; maxAmount?: string };
};

/** Customer/supplier id+name options for the Party Statement / Party Report By Item pickers. */
export async function getSupplierPartyOptions() {
  return db.select({ id: crmSuppliers.id, name: crmSuppliers.name }).from(crmSuppliers).orderBy(crmSuppliers.name);
}

/** One dispatcher per report id, matching CRM's report-registry.ts pattern — each entry is a thin adapter over an existing financial-reports.ts function. */
export async function getReportData(reportId: AnyReportId, params: ReportParams) {
  switch (reportId) {
    case "trial-balance":
      return { kind: "trial-balance" as const, rows: await trialBalance(params.asOf!, db) };
    case "balance-sheet":
      return { kind: "balance-sheet" as const, result: await balanceSheet(params.asOf!, db) };
    case "profit-and-loss":
      return { kind: "profit-and-loss" as const, result: await profitAndLoss(params.from!, params.to!, db) };
    case "general-ledger":
      return params.accountId ? { kind: "general-ledger" as const, result: await generalLedger(params.accountId, params.from!, params.to!, db) } : { kind: "general-ledger" as const, result: null };
    case "day-book":
      return { kind: "day-book" as const, result: await dayBookMoneyFlow(params.from!, params.to!, db) };
    case "cash-flow":
      return { kind: "cash-flow" as const, result: await cashFlowSummary(params.from!, params.to!, db) };
    case "journal-entry":
      return { kind: "journal-entry" as const, rows: await journalEntryReport(params.from!, params.to!, db) };
    case "ar-ageing":
      return { kind: "ageing" as const, rows: await accountsReceivableAgeing(params.asOf!, db) };
    case "ap-ageing":
      return { kind: "ageing" as const, rows: await accountsPayableAgeing(params.asOf!, db) };
    case "sales-aging":
      return { kind: "sales-aging" as const, rows: await salesAgeingByInvoice(params.asOf!, db) };
    case "all-parties":
      return { kind: "all-parties" as const, rows: await allPartiesSummary(params.asOf!, db) };
    case "party-statement":
      return params.partyId && params.partyType
        ? { kind: "party-statement" as const, result: await partyStatement(params.partyId, params.partyType, params.from!, params.to!, db) }
        : { kind: "party-statement" as const, result: null };
    case "party-profit-loss":
      return { kind: "party-profit-loss" as const, rows: await partyWiseProfitAndLoss(params.from!, params.to!, db) };
    case "party-item-report":
      return params.partyId
        ? { kind: "party-item-report" as const, rows: await partyReportByItem(params.partyId, params.from!, params.to!, db) }
        : { kind: "party-item-report" as const, rows: null };
    case "bill-wise-profit":
      return { kind: "bill-wise-profit" as const, rows: await billWiseProfit(params.from!, params.to!, db) };
    case "item-profit-loss":
      return { kind: "item-profit-loss" as const, rows: await itemWiseProfitAndLoss(params.from!, params.to!, db) };
    case "item-category-profit-loss":
      return { kind: "item-category-profit-loss" as const, rows: await itemCategoryWiseProfitAndLoss(params.from!, params.to!, db) };
    case "item-wise-discount":
      return { kind: "discount" as const, rows: await itemWiseDiscount(params.from!, params.to!, db) };
    case "discount-report":
      return { kind: "discount" as const, rows: await discountReport(params.from!, params.to!, db) };
    case "expense-category-report":
      return { kind: "category-count" as const, rows: await expenseCategoryReport(params.from!, params.to!, db) };
    case "expense-item-report":
      return { kind: "item-value" as const, rows: await expenseItemReport(params.from!, params.to!, db) };
    case "other-income-category-report":
      return { kind: "category-count" as const, rows: await otherIncomeCategoryReport(params.from!, params.to!, db) };
    case "other-income-item-report":
      return { kind: "item-value" as const, rows: await otherIncomeItemReport(params.from!, params.to!, db) };
    case "tds-tcs-report":
      return { kind: "tds-tcs" as const, rows: await tdsTcsReport(params.asOf!, db) };
    case "loan-statement":
      return params.loanId ? { kind: "loan-statement" as const, result: await loanStatement(params.loanId, params.from!, params.to!, db) } : { kind: "loan-statement" as const, result: null };
    case "loan-account-summary":
      return { kind: "loan-account-summary" as const, rows: await loanAccountSummary(params.asOf!, db) };
    case "gst-summary":
      return { kind: "gst-summary" as const, result: await gstTaxSummary(params.from!, params.to!, db) };
    case "gst-outward-register":
      return { kind: "gst-outward-register" as const, rows: await gstOutwardSupplyRegister(params.from!, params.to!, db) };
    case "hsn-summary":
      return { kind: "hsn-summary" as const, rows: await hsnSummary(params.from!, params.to!, db) };
    case "gst-tax-rate":
      return { kind: "sheets" as const, sheets: await gstTaxRateReport(db) };
    case "gstr1":
      return { kind: "sheets" as const, sheets: await gstr1Report(params.from!, params.to!, db) };
    case "gstr2":
      return { kind: "sheets" as const, sheets: await gstr2Report(params.from!, params.to!, db) };
    case "gstr3b":
      return { kind: "sheets" as const, sheets: await gstr3bReport(params.from!, params.to!, db) };
    case "sale-report":
      return { kind: "sale-report" as const, result: await saleReport(params.from!, params.to!, db) };
    case "purchase-report":
      return { kind: "purchase-report" as const, result: await purchaseReport(params.from!, params.to!, db) };
    case "all-transactions":
      return { kind: "all-transactions" as const, rows: await allTransactionsReport(params.from!, params.to!, db) };
    case "itemwise-transaction":
      return { kind: "itemwise-transaction" as const, rows: await itemwiseTransactionReport(params.from!, params.to!, db) };
    case "sale-purchase-by-party":
      return { kind: "sale-purchase-by-party" as const, rows: await salePurchaseByParty(params.from!, params.to!, db) };
    case "bank-report": {
      const result = await accountGroupBalances("1120", params.asOf!, db);
      return { kind: "account-group" as const, result };
    }
    case "cash-bank-assets": {
      const [cash, bank, fixedAssets, loans] = await Promise.all([
        cashOnHandBalance(params.asOf!, db),
        accountGroupBalances("1120", params.asOf!, db),
        accountGroupBalances("1200", params.asOf!, db),
        accountGroupBalances("2220", params.asOf!, db),
      ]);
      return { kind: "cash-bank-assets" as const, result: { cash, bank, fixedAssets, loans } };
    }
    case "custom-report":
      return params.custom
        ? { kind: "custom-report" as const, result: await runCustomReport(params.from!, params.to!, params.custom.columns, params.custom, db) }
        : { kind: "custom-report" as const, result: null };
  }
}

export async function getSavedCustomReports(createdById: string) {
  return listCustomReportDefinitions(createdById, db);
}
