// Ported in spirit from D:\urvar-crm\src\lib\accounting\transaction-reports.ts
// (Phase 4f part 4). Read-only, same rule as every other report in this
// directory: derived from posted document rows, never an independent
// recomputation.
//
// Deliberately simplified from CRM's original in one way, documented here
// once rather than at every call site: CRM's "Payment Type" column resolves
// a cheque to the bank it eventually cleared into (Undeposited/Unwithdrawn
// Cheques -> the real bank ledger, once `cheques.status` flips to DEPOSITED/
// CLEARED) and breaks sale/purchase totals down per named bank account.
// This port shows the recorded `PaymentMethod` label only (Cash/Bank
// Transfer/UPI/Cheque/Card/Other) — correct for totals and for "how was this
// paid," just not re-attributed to a specific bank after a cheque clears,
// and with no per-bank column breakdown. A future pass can add that by
// reusing the same `cheques.ts`/`bank-accounts.ts` lookups part 1's
// `accountGroupBalances` already uses.
import { and, eq, gte, inArray, lte, ne } from "drizzle-orm";
import type { DbOrTx } from "@/db";
import {
  crmCustomers,
  crmExpenseItems,
  crmExpenses,
  crmLedgerAccounts,
  crmPaymentMethod,
  crmProducts,
  crmPurchaseInvoiceItems,
  crmPurchaseInvoices,
  crmReceiptAllocations,
  crmReceipts,
  crmSalesInvoiceItems,
  crmSalesInvoices,
  crmSupplierPaymentAllocations,
  crmSupplierPayments,
  crmSuppliers,
} from "@/db/crm-schema";
import { add, money, sub, sum, type Money } from "./money";

const NOT_CANCELLED_NOT_OPENING = and(ne(crmSalesInvoices.status, "CANCELLED"), eq(crmSalesInvoices.isOpeningItem, false));
const PURCHASE_POSTED = inArray(crmPurchaseInvoices.status, ["POSTED", "PARTIALLY_PAID", "PAID"]);

const METHOD_LABELS: Record<(typeof crmPaymentMethod.enumValues)[number], string> = {
  CASH: "Cash",
  BANK_TRANSFER: "Bank Transfer",
  UPI: "UPI",
  CHEQUE: "Cheque",
  CARD: "Card",
  OTHER: "Other",
};

// ------------------------------------------------------------ Sale Report

export type SaleReportRow = {
  invoiceId: string;
  date: string;
  invoiceNumber: string;
  partyName: string;
  gstin: string | null;
  partyPhone: string;
  totalAmount: Money;
  paymentType: string;
  receivedAmount: Money;
  balanceDue: Money;
  description: string | null;
};

/** Every sales invoice in range, with how much has been received and through what method. */
export async function saleReport(fromDate: Date, toDate: Date, db: DbOrTx): Promise<{ rows: SaleReportRow[]; totals: { totalAmount: Money; receivedAmount: Money } }> {
  const fromIso = fromDate.toISOString();
  const toIso = toDate.toISOString();
  const invoices = await db
    .select({ id: crmSalesInvoices.id, invoiceDate: crmSalesInvoices.invoiceDate, invoiceNumber: crmSalesInvoices.invoiceNumber, totalAmount: crmSalesInvoices.totalAmount, customerGstin: crmSalesInvoices.customerGstin, notes: crmSalesInvoices.notes, customerName: crmCustomers.name, customerPhone: crmCustomers.phone })
    .from(crmSalesInvoices)
    .innerJoin(crmCustomers, eq(crmCustomers.id, crmSalesInvoices.customerId))
    .where(and(NOT_CANCELLED_NOT_OPENING, gte(crmSalesInvoices.invoiceDate, fromIso), lte(crmSalesInvoices.invoiceDate, toIso)))
    .orderBy(crmSalesInvoices.invoiceDate);
  if (invoices.length === 0) return { rows: [], totals: { totalAmount: money(0), receivedAmount: money(0) } };

  const allocations = await db
    .select({ invoiceId: crmReceiptAllocations.invoiceId, amount: crmReceiptAllocations.amount, method: crmReceipts.method })
    .from(crmReceiptAllocations)
    .innerJoin(crmReceipts, eq(crmReceipts.id, crmReceiptAllocations.receiptId))
    .where(and(inArray(crmReceiptAllocations.invoiceId, invoices.map((i) => i.id)), eq(crmReceipts.status, "POSTED")));
  const byInvoice = new Map<string, { received: Money; methods: Set<string> }>();
  for (const a of allocations) {
    const entry = byInvoice.get(a.invoiceId) ?? { received: money(0), methods: new Set<string>() };
    entry.received = add(entry.received, a.amount);
    entry.methods.add(METHOD_LABELS[a.method]);
    byInvoice.set(a.invoiceId, entry);
  }

  const rows: SaleReportRow[] = invoices.map((inv) => {
    const entry = byInvoice.get(inv.id);
    const received = entry?.received ?? money(0);
    return {
      invoiceId: inv.id,
      date: inv.invoiceDate,
      invoiceNumber: inv.invoiceNumber,
      partyName: inv.customerName,
      gstin: inv.customerGstin,
      partyPhone: inv.customerPhone,
      totalAmount: money(inv.totalAmount),
      paymentType: entry && entry.methods.size > 0 ? [...entry.methods].join(" + ") : "\u2014",
      receivedAmount: received,
      balanceDue: sub(inv.totalAmount, received),
      description: inv.notes,
    };
  });
  return { rows, totals: { totalAmount: sum(rows.map((r) => r.totalAmount)), receivedAmount: sum(rows.map((r) => r.receivedAmount)) } };
}

// ------------------------------------------------------------ Purchase Report

export type PurchaseReportRow = {
  invoiceId: string;
  date: string;
  invoiceNumber: string;
  partyName: string;
  gstin: string | null;
  partyPhone: string | null;
  totalAmount: Money;
  paymentType: string;
  paidAmount: Money;
  balanceDue: Money;
  description: string | null;
};

/** Every POSTED purchase invoice in range, with how much has been paid and through what method. */
export async function purchaseReport(fromDate: Date, toDate: Date, db: DbOrTx): Promise<{ rows: PurchaseReportRow[]; totals: { totalAmount: Money; paidAmount: Money } }> {
  const fromIso = fromDate.toISOString();
  const toIso = toDate.toISOString();
  const invoices = await db
    .select({ id: crmPurchaseInvoices.id, invoiceDate: crmPurchaseInvoices.invoiceDate, invoiceNumber: crmPurchaseInvoices.invoiceNumber, totalAmount: crmPurchaseInvoices.totalAmount, notes: crmPurchaseInvoices.notes, supplierName: crmSuppliers.name, supplierGstin: crmSuppliers.gstNumber, supplierPhone: crmSuppliers.phone })
    .from(crmPurchaseInvoices)
    .innerJoin(crmSuppliers, eq(crmSuppliers.id, crmPurchaseInvoices.supplierId))
    .where(and(ne(crmPurchaseInvoices.status, "CANCELLED"), eq(crmPurchaseInvoices.isOpeningItem, false), PURCHASE_POSTED, gte(crmPurchaseInvoices.invoiceDate, fromIso), lte(crmPurchaseInvoices.invoiceDate, toIso)))
    .orderBy(crmPurchaseInvoices.invoiceDate);
  if (invoices.length === 0) return { rows: [], totals: { totalAmount: money(0), paidAmount: money(0) } };

  const allocations = await db
    .select({ invoiceId: crmSupplierPaymentAllocations.invoiceId, amount: crmSupplierPaymentAllocations.amount, method: crmSupplierPayments.method })
    .from(crmSupplierPaymentAllocations)
    .innerJoin(crmSupplierPayments, eq(crmSupplierPayments.id, crmSupplierPaymentAllocations.paymentId))
    .where(and(inArray(crmSupplierPaymentAllocations.invoiceId, invoices.map((i) => i.id)), eq(crmSupplierPayments.status, "POSTED")));
  const byInvoice = new Map<string, { paid: Money; methods: Set<string> }>();
  for (const a of allocations) {
    const entry = byInvoice.get(a.invoiceId) ?? { paid: money(0), methods: new Set<string>() };
    entry.paid = add(entry.paid, a.amount);
    entry.methods.add(METHOD_LABELS[a.method]);
    byInvoice.set(a.invoiceId, entry);
  }

  const rows: PurchaseReportRow[] = invoices.map((inv) => {
    const entry = byInvoice.get(inv.id);
    const paid = entry?.paid ?? money(0);
    return {
      invoiceId: inv.id,
      date: inv.invoiceDate,
      invoiceNumber: inv.invoiceNumber,
      partyName: inv.supplierName,
      gstin: inv.supplierGstin,
      partyPhone: inv.supplierPhone,
      totalAmount: money(inv.totalAmount),
      paymentType: entry && entry.methods.size > 0 ? [...entry.methods].join(" + ") : "\u2014",
      paidAmount: paid,
      balanceDue: sub(inv.totalAmount, paid),
      description: inv.notes,
    };
  });
  return { rows, totals: { totalAmount: sum(rows.map((r) => r.totalAmount)), paidAmount: sum(rows.map((r) => r.paidAmount)) } };
}

// ------------------------------------------------------------ All Transactions Report

export type AllTransactionsRow = {
  date: string;
  referenceNo: string | null;
  partyName: string | null;
  categoryName: string | null;
  transactionType: "Sale" | "Purchase" | "Payment-In" | "Payment-Out" | "Expense";
  total: Money;
  paymentType: string | null;
  paid: Money | null;
  received: Money | null;
  balance: Money | null;
  description: string | null;
};

/**
 * Every party/business-event document in range. Scoped like CRM's own: pure
 * cash/bank housekeeping (deposits, withdrawals, cheque clearing) does not
 * appear here — that's what the Day Book is for. Loan events (disbursement,
 * repayment, fee, top-up) are also excluded — they already have their own
 * dedicated reports (Loan Statement, Loan Account Summary, Phase 4f part 2),
 * and adding a third view of the same numbers isn't worth the complexity
 * this report would need to stay in sync with `loans.ts`.
 */
export async function allTransactionsReport(fromDate: Date, toDate: Date, db: DbOrTx): Promise<AllTransactionsRow[]> {
  const fromIso = fromDate.toISOString();
  const toIso = toDate.toISOString();

  const [sales, receipts, purchases, payments, expenses] = await Promise.all([
    db
      .select({ invoiceDate: crmSalesInvoices.invoiceDate, invoiceNumber: crmSalesInvoices.invoiceNumber, totalAmount: crmSalesInvoices.totalAmount, notes: crmSalesInvoices.notes, customerName: crmCustomers.name })
      .from(crmSalesInvoices)
      .innerJoin(crmCustomers, eq(crmCustomers.id, crmSalesInvoices.customerId))
      .where(and(NOT_CANCELLED_NOT_OPENING, gte(crmSalesInvoices.invoiceDate, fromIso), lte(crmSalesInvoices.invoiceDate, toIso))),
    db
      .select({ receiptDate: crmReceipts.receiptDate, receiptNumber: crmReceipts.receiptNumber, amount: crmReceipts.amount, notes: crmReceipts.notes, method: crmReceipts.method, customerName: crmCustomers.name })
      .from(crmReceipts)
      .innerJoin(crmCustomers, eq(crmCustomers.id, crmReceipts.customerId))
      .where(and(eq(crmReceipts.status, "POSTED"), gte(crmReceipts.receiptDate, fromIso), lte(crmReceipts.receiptDate, toIso))),
    db
      .select({ invoiceDate: crmPurchaseInvoices.invoiceDate, invoiceNumber: crmPurchaseInvoices.invoiceNumber, totalAmount: crmPurchaseInvoices.totalAmount, notes: crmPurchaseInvoices.notes, supplierName: crmSuppliers.name })
      .from(crmPurchaseInvoices)
      .innerJoin(crmSuppliers, eq(crmSuppliers.id, crmPurchaseInvoices.supplierId))
      .where(and(ne(crmPurchaseInvoices.status, "CANCELLED"), eq(crmPurchaseInvoices.isOpeningItem, false), PURCHASE_POSTED, gte(crmPurchaseInvoices.invoiceDate, fromIso), lte(crmPurchaseInvoices.invoiceDate, toIso))),
    db
      .select({ paymentDate: crmSupplierPayments.paymentDate, paymentNumber: crmSupplierPayments.paymentNumber, amount: crmSupplierPayments.amount, notes: crmSupplierPayments.notes, method: crmSupplierPayments.method, supplierName: crmSuppliers.name })
      .from(crmSupplierPayments)
      .innerJoin(crmSuppliers, eq(crmSuppliers.id, crmSupplierPayments.supplierId))
      .where(and(eq(crmSupplierPayments.status, "POSTED"), gte(crmSupplierPayments.paymentDate, fromIso), lte(crmSupplierPayments.paymentDate, toIso))),
    db
      .select({ expenseDate: crmExpenses.expenseDate, expenseNumber: crmExpenses.expenseNumber, amount: crmExpenses.amount, payeeName: crmExpenses.payeeName, description: crmExpenses.description, method: crmExpenses.method, categoryName: crmLedgerAccounts.name })
      .from(crmExpenses)
      .innerJoin(crmLedgerAccounts, eq(crmLedgerAccounts.id, crmExpenses.categoryAccountId))
      .where(and(eq(crmExpenses.status, "APPROVED"), gte(crmExpenses.expenseDate, fromIso), lte(crmExpenses.expenseDate, toIso))),
  ]);

  const rows: AllTransactionsRow[] = [];
  for (const inv of sales) {
    rows.push({ date: inv.invoiceDate, referenceNo: inv.invoiceNumber, partyName: inv.customerName, categoryName: null, transactionType: "Sale", total: money(inv.totalAmount), paymentType: null, paid: null, received: null, balance: null, description: inv.notes });
  }
  for (const r of receipts) {
    rows.push({ date: r.receiptDate, referenceNo: r.receiptNumber, partyName: r.customerName, categoryName: null, transactionType: "Payment-In", total: money(r.amount), paymentType: METHOD_LABELS[r.method], paid: null, received: money(r.amount), balance: null, description: r.notes });
  }
  for (const inv of purchases) {
    rows.push({ date: inv.invoiceDate, referenceNo: inv.invoiceNumber, partyName: inv.supplierName, categoryName: null, transactionType: "Purchase", total: money(inv.totalAmount), paymentType: null, paid: null, received: null, balance: null, description: inv.notes });
  }
  for (const p of payments) {
    rows.push({ date: p.paymentDate, referenceNo: p.paymentNumber, partyName: p.supplierName, categoryName: null, transactionType: "Payment-Out", total: money(p.amount), paymentType: METHOD_LABELS[p.method], paid: money(p.amount), received: null, balance: null, description: p.notes });
  }
  for (const e of expenses) {
    rows.push({ date: e.expenseDate, referenceNo: e.expenseNumber, partyName: e.payeeName, categoryName: e.categoryName, transactionType: "Expense", total: money(e.amount), paymentType: METHOD_LABELS[e.method], paid: money(e.amount), received: null, balance: null, description: e.description });
  }

  return rows.sort((a, b) => a.date.localeCompare(b.date));
}

// ------------------------------------------------------------ Itemwise Transaction Report

export type ItemwiseTransactionRow = {
  date: string;
  txnNumber: string;
  partyName: string | null;
  itemName: string;
  itemCode: string | null;
  hsnCode: string | null;
  category: string | null;
  quantity: Money;
  unitPrice: Money;
  transactionType: "Sale" | "Purchase" | "Expense";
  amount: Money;
};

/** Every invoice/purchase/expense line in range — the "Item Details" sheet promoted to its own report. Purchase lines have no per-line HSN (OCR intake gap, documented in the schema). */
export async function itemwiseTransactionReport(fromDate: Date, toDate: Date, db: DbOrTx): Promise<ItemwiseTransactionRow[]> {
  const fromIso = fromDate.toISOString();
  const toIso = toDate.toISOString();

  const [saleItems, purchaseItems, expenseItems] = await Promise.all([
    db
      .select({ invoiceDate: crmSalesInvoices.invoiceDate, invoiceNumber: crmSalesInvoices.invoiceNumber, customerName: crmCustomers.name, description: crmSalesInvoiceItems.description, hsnCode: crmSalesInvoiceItems.hsnCode, category: crmProducts.category, quantity: crmSalesInvoiceItems.quantity, unitPrice: crmSalesInvoiceItems.unitPrice, lineTotal: crmSalesInvoiceItems.lineTotal })
      .from(crmSalesInvoiceItems)
      .innerJoin(crmSalesInvoices, eq(crmSalesInvoices.id, crmSalesInvoiceItems.invoiceId))
      .innerJoin(crmCustomers, eq(crmCustomers.id, crmSalesInvoices.customerId))
      .leftJoin(crmProducts, eq(crmProducts.id, crmSalesInvoiceItems.productId))
      .where(and(NOT_CANCELLED_NOT_OPENING, gte(crmSalesInvoices.invoiceDate, fromIso), lte(crmSalesInvoices.invoiceDate, toIso))),
    db
      .select({ invoiceDate: crmPurchaseInvoices.invoiceDate, invoiceNumber: crmPurchaseInvoices.invoiceNumber, supplierName: crmSuppliers.name, description: crmPurchaseInvoiceItems.description, quantity: crmPurchaseInvoiceItems.quantity, unitPrice: crmPurchaseInvoiceItems.unitPrice, lineTotal: crmPurchaseInvoiceItems.lineTotal })
      .from(crmPurchaseInvoiceItems)
      .innerJoin(crmPurchaseInvoices, eq(crmPurchaseInvoices.id, crmPurchaseInvoiceItems.invoiceId))
      .innerJoin(crmSuppliers, eq(crmSuppliers.id, crmPurchaseInvoices.supplierId))
      .where(and(ne(crmPurchaseInvoices.status, "CANCELLED"), eq(crmPurchaseInvoices.isOpeningItem, false), PURCHASE_POSTED, gte(crmPurchaseInvoices.invoiceDate, fromIso), lte(crmPurchaseInvoices.invoiceDate, toIso))),
    db
      .select({ expenseDate: crmExpenses.expenseDate, expenseNumber: crmExpenses.expenseNumber, payeeName: crmExpenses.payeeName, description: crmExpenseItems.description, quantity: crmExpenseItems.quantity, unitPrice: crmExpenseItems.unitPrice, lineTotal: crmExpenseItems.lineTotal })
      .from(crmExpenseItems)
      .innerJoin(crmExpenses, eq(crmExpenses.id, crmExpenseItems.expenseId))
      .where(and(eq(crmExpenses.status, "APPROVED"), gte(crmExpenses.expenseDate, fromIso), lte(crmExpenses.expenseDate, toIso))),
  ]);

  const rows: ItemwiseTransactionRow[] = [];
  for (const i of saleItems) {
    rows.push({ date: i.invoiceDate, txnNumber: i.invoiceNumber, partyName: i.customerName, itemName: i.description, itemCode: null, hsnCode: i.hsnCode, category: i.category, quantity: money(i.quantity), unitPrice: money(i.unitPrice), transactionType: "Sale", amount: money(i.lineTotal) });
  }
  for (const i of purchaseItems) {
    rows.push({ date: i.invoiceDate, txnNumber: i.invoiceNumber, partyName: i.supplierName, itemName: i.description, itemCode: null, hsnCode: null, category: null, quantity: money(i.quantity), unitPrice: money(i.unitPrice), transactionType: "Purchase", amount: money(i.lineTotal) });
  }
  for (const i of expenseItems) {
    rows.push({ date: i.expenseDate, txnNumber: i.expenseNumber, partyName: i.payeeName, itemName: i.description, itemCode: null, hsnCode: null, category: null, quantity: money(i.quantity), unitPrice: money(i.unitPrice), transactionType: "Expense", amount: money(i.lineTotal) });
  }
  return rows.sort((a, b) => a.date.localeCompare(b.date));
}

// ------------------------------------------------------------ Sale/Purchase by Party

export type SalePurchaseByPartyRow = { partyId: string; partyName: string; partyType: "CUSTOMER" | "SUPPLIER"; saleTotal: Money; purchaseTotal: Money };

/** Sale and purchase totals per party — Customer and Supplier are different tables, so a row is always all-sale or all-purchase, never both. */
export async function salePurchaseByParty(fromDate: Date, toDate: Date, db: DbOrTx): Promise<SalePurchaseByPartyRow[]> {
  const fromIso = fromDate.toISOString();
  const toIso = toDate.toISOString();

  const salesByCustomer = await db
    .select({ customerId: crmSalesInvoices.customerId, customerName: crmCustomers.name, total: crmSalesInvoices.totalAmount })
    .from(crmSalesInvoices)
    .innerJoin(crmCustomers, eq(crmCustomers.id, crmSalesInvoices.customerId))
    .where(and(NOT_CANCELLED_NOT_OPENING, gte(crmSalesInvoices.invoiceDate, fromIso), lte(crmSalesInvoices.invoiceDate, toIso)));
  const purchasesBySupplier = await db
    .select({ supplierId: crmPurchaseInvoices.supplierId, supplierName: crmSuppliers.name, total: crmPurchaseInvoices.totalAmount })
    .from(crmPurchaseInvoices)
    .innerJoin(crmSuppliers, eq(crmSuppliers.id, crmPurchaseInvoices.supplierId))
    .where(and(ne(crmPurchaseInvoices.status, "CANCELLED"), eq(crmPurchaseInvoices.isOpeningItem, false), PURCHASE_POSTED, gte(crmPurchaseInvoices.invoiceDate, fromIso), lte(crmPurchaseInvoices.invoiceDate, toIso)));

  const byCustomer = new Map<string, { name: string; total: Money }>();
  for (const s of salesByCustomer) {
    const row = byCustomer.get(s.customerId) ?? { name: s.customerName, total: money(0) };
    row.total = add(row.total, s.total);
    byCustomer.set(s.customerId, row);
  }
  const bySupplier = new Map<string, { name: string; total: Money }>();
  for (const p of purchasesBySupplier) {
    const row = bySupplier.get(p.supplierId) ?? { name: p.supplierName, total: money(0) };
    row.total = add(row.total, p.total);
    bySupplier.set(p.supplierId, row);
  }

  const rows: SalePurchaseByPartyRow[] = [
    ...[...byCustomer.entries()].map(([partyId, r]) => ({ partyId, partyName: r.name, partyType: "CUSTOMER" as const, saleTotal: r.total, purchaseTotal: money(0) })),
    ...[...bySupplier.entries()].map(([partyId, r]) => ({ partyId, partyName: r.name, partyType: "SUPPLIER" as const, saleTotal: money(0), purchaseTotal: r.total })),
  ];
  return rows.sort((a, b) => b.saleTotal.plus(b.purchaseTotal).comparedTo(a.saleTotal.plus(a.purchaseTotal)));
}
