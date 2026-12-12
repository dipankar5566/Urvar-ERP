// Ported from D:\urvar-crm\src\lib\accounting\receipts.ts, adapted to
// Drizzle (unification roadmap Phase 4b). CRM's "hold a cheque in
// UNDEPOSITED_CHEQUES until it clears" workflow (cheques.ts:
// openChequeForReceipt/releaseChequeForCancellation) is now implemented
// (Phase 4d) — a CHEQUE receipt posts to UNDEPOSITED_CHEQUES instead of
// `depositAccountId` and opens a crm.Cheque row; the deposit-account
// validation below only runs for every other method.
import { randomUUID } from "crypto";
import { and, eq } from "drizzle-orm";
import { atomic, writeAudit } from "@/lib/ledger";
import type { DbOrTx, Tx } from "@/db";
import { crmCustomers, crmLedgerAccounts, crmOrders, crmReceiptAllocations, crmReceipts, crmSalesInvoices } from "@/db/crm-schema";
import { postJournalEntry, reverseJournalEntry, type PostingLine } from "./posting";
import { openChequeForReceipt, releaseChequeForCancellation, ChequeError } from "./cheques";
import { loadAccountMap, requireAccount } from "./account-map";
import { requireCompany } from "./company";
import { financialYearOf } from "./fiscal";
import { allocateDocumentNumber, DOCUMENT_TYPES } from "./numbering";
import { add, gt, isNegative, money, round, sub, sum, toAmountString, type Money, type MoneyInput } from "./money";

/**
 * Customer receipts and their allocation against invoices.
 *
 * A receipt is money received, not a payment against one invoice — a
 * customer pays an amount, and that amount is then allocated. Anything not
 * allocated to a specific invoice lands in ADVANCE_FROM_CUSTOMER rather than
 * being forced onto an invoice or dropped, which is what makes over-payment
 * safe: nothing here can ever allocate more to an invoice than it is owed.
 */

export class ReceiptError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ReceiptError";
  }
}

type PaymentMethod = (typeof crmReceipts.method)["enumValues"][number];

export type AllocationInput = {
  invoiceId: string;
  amount: MoneyInput;
};

export type RecordReceiptInput = {
  customerId: string;
  receiptDate: Date;
  amount: MoneyInput;
  method: PaymentMethod;
  reference?: string | null;
  depositAccountId: string;
  /** Omit to record the full amount as an on-account advance. */
  allocations?: AllocationInput[];
  notes?: string | null;
  /** crm."User" id — the Receipt.createdById column. */
  createdById: string;
  /** ERP's own numeric users.id — for writeAudit(), never stored on the receipt. */
  actorId: number;
  /**
   * Vyapar parity (D9, R17). What the customer withheld under Section 194Q
   * etc. before paying — recoverable (TDS_RECEIVABLE), so it settles an
   * allocation exactly like cash does: `amount + tdsDeducted` is the real
   * cap on `allocations`, not `amount` alone. Omit or 0 and nothing changes.
   */
  tdsDeducted?: MoneyInput;
};

export type RecordReceiptResult = {
  receiptId: string;
  receiptNumber: string;
  amount: string;
  allocated: string;
  advance: string;
  journalEntryId: string;
  journalEntryNumber: string;
};

/** How much of an invoice remains outstanding, from posted allocations. */
export async function outstandingOnInvoice(invoiceId: string, db: DbOrTx): Promise<Money> {
  const invoiceRows = await db.select({ totalAmount: crmSalesInvoices.totalAmount, status: crmSalesInvoices.status }).from(crmSalesInvoices).where(eq(crmSalesInvoices.id, invoiceId));
  const invoice = invoiceRows[0];
  if (!invoice) throw new ReceiptError("Invoice not found.");

  const allocations = await db
    .select({ amount: crmReceiptAllocations.amount })
    .from(crmReceiptAllocations)
    .innerJoin(crmReceipts, eq(crmReceipts.id, crmReceiptAllocations.receiptId))
    .where(and(eq(crmReceiptAllocations.invoiceId, invoiceId), eq(crmReceipts.status, "POSTED")));

  const paid = sum(allocations.map((a) => a.amount));
  return sub(invoice.totalAmount, paid);
}

/**
 * Recompute an order's payment status from its invoices.
 *
 * `crmOrders.paymentStatus` is set to PENDING at creation and never touched
 * again by anything but this — derived from invoice statuses rather than by
 * comparing money, because `Order.totalAmount` is CRM's own figure and the
 * tax engine's invoice totals can legitimately differ from it (GST,
 * rounding) — comparing the two would flag a fully paid order as short.
 *
 * PAID needs BOTH every live invoice paid AND every order line fully
 * invoiced: an order billed in two instalments, with only the first one
 * paid, is PARTIAL, not PAID. Cancelled and draft invoices don't count
 * either way.
 */
export async function refreshOrderPaymentStatus(tx: Tx, orderId: string): Promise<void> {
  const orderRows = await tx.select({ paymentStatus: crmOrders.paymentStatus }).from(crmOrders).where(eq(crmOrders.id, orderId));
  const order = orderRows[0];
  if (!order) return;

  const { crmOrderItems } = await import("@/db/crm-schema");
  const items = await tx.select({ quantity: crmOrderItems.quantity, quantityInvoiced: crmOrderItems.quantityInvoiced }).from(crmOrderItems).where(eq(crmOrderItems.orderId, orderId));
  const invoices = await tx.select({ status: crmSalesInvoices.status }).from(crmSalesInvoices).where(eq(crmSalesInvoices.orderId, orderId));
  const liveInvoices = invoices.filter((i) => i.status === "POSTED" || i.status === "PARTIALLY_PAID" || i.status === "PAID");

  const anyPaid = liveInvoices.some((i) => i.status === "PAID" || i.status === "PARTIALLY_PAID");
  const allInvoicesPaid = liveInvoices.length > 0 && liveInvoices.every((i) => i.status === "PAID");
  const fullyInvoiced = items.length > 0 && items.every((i) => money(i.quantityInvoiced).greaterThanOrEqualTo(money(i.quantity)));

  const next = allInvoicesPaid && fullyInvoiced ? "PAID" : anyPaid ? "PARTIAL" : "PENDING";
  if (next !== order.paymentStatus) {
    await tx.update(crmOrders).set({ paymentStatus: next, updatedAt: new Date().toISOString() }).where(eq(crmOrders.id, orderId));
  }
}

/** Recompute and persist an invoice's DRAFT/POSTED/PARTIALLY_PAID/PAID status, then its order's payment status. */
export async function refreshInvoiceStatus(tx: Tx, invoiceId: string): Promise<void> {
  const invoiceRows = await tx.select({ totalAmount: crmSalesInvoices.totalAmount, status: crmSalesInvoices.status, orderId: crmSalesInvoices.orderId }).from(crmSalesInvoices).where(eq(crmSalesInvoices.id, invoiceId));
  const invoice = invoiceRows[0];
  if (!invoice || invoice.status === "CANCELLED") return;

  const outstanding = await outstandingOnInvoice(invoiceId, tx);
  const status = outstanding.lessThanOrEqualTo(0) ? "PAID" : outstanding.lessThan(invoice.totalAmount) ? "PARTIALLY_PAID" : "POSTED";
  if (status !== invoice.status) {
    await tx.update(crmSalesInvoices).set({ status, updatedAt: new Date().toISOString() }).where(eq(crmSalesInvoices.id, invoiceId));
  }
  // Runs even when the invoice's own status didn't change — a second invoice
  // on the same order being paid can still move the order's status.
  if (invoice.orderId) await refreshOrderPaymentStatus(tx, invoice.orderId);
}

/** Record a receipt, allocate it, and post the ledger entry. One transaction. */
export async function recordReceipt(input: RecordReceiptInput, existingTx?: Tx): Promise<RecordReceiptResult> {
  const { syncCustomerOutstanding } = await import("./receivables");

  const run = async (tx: Tx): Promise<RecordReceiptResult> => {
    const customerRows = await tx.select().from(crmCustomers).where(eq(crmCustomers.id, input.customerId));
    const customer = customerRows[0];
    if (!customer) throw new ReceiptError("Customer not found.");

    const amount = round(input.amount);
    if (!gt(amount, 0)) throw new ReceiptError("Receipt amount must be greater than zero.");
    const tdsDeducted = round(input.tdsDeducted ?? 0);
    if (isNegative(tdsDeducted)) throw new ReceiptError("TDS deducted cannot be negative.");

    // A cheque not yet deposited can be held in UNDEPOSITED_CHEQUES — that
    // holding account is a valid depositAccountId ONLY for a CHEQUE
    // receipt; a cheque deposited straight to a bank (depositAccountId is
    // a real bank account) opens no Cheque row at all, exactly as if it
    // were cash.
    const accountMap = await loadAccountMap(tx);
    const undepositedChequesId = requireAccount(accountMap, "UNDEPOSITED_CHEQUES");
    const isHeldAsCheque = input.depositAccountId === undepositedChequesId;
    if (isHeldAsCheque && input.method !== "CHEQUE") {
      throw new ReceiptError("Only a cheque receipt may be held in Undeposited Cheques.");
    }

    if (!isHeldAsCheque) {
      // postJournalEntry only checks that an account is active and
      // postable, not what kind it is — without this, a crafted
      // depositAccountId could post a customer receipt as a debit to an
      // expense or liability account. Money received is deposited to Cash
      // on Hand (1110) or any account under Bank Accounts (1120) — the
      // same set the receipt form offers.
      const depositRows = await tx.select({ id: crmLedgerAccounts.id, code: crmLedgerAccounts.code, parentId: crmLedgerAccounts.parentId }).from(crmLedgerAccounts).where(eq(crmLedgerAccounts.id, input.depositAccountId));
      const deposit = depositRows[0];
      if (!deposit) throw new ReceiptError("Deposit account not found.");
      let parentCode: string | null = null;
      if (deposit.parentId) {
        const parentRows = await tx.select({ code: crmLedgerAccounts.code }).from(crmLedgerAccounts).where(eq(crmLedgerAccounts.id, deposit.parentId));
        parentCode = parentRows[0]?.code ?? null;
      }
      if (deposit.code !== "1110" && parentCode !== "1120") {
        throw new ReceiptError("Money received must be deposited to Cash on Hand or a bank account.");
      }
    }

    const allocationInputs = input.allocations ?? [];
    let allocatedTotal = money(0);
    const allocationRows: { invoiceId: string; amount: Money }[] = [];

    for (const alloc of allocationInputs) {
      const amt = round(alloc.amount);
      if (!gt(amt, 0)) throw new ReceiptError("Each allocation must be greater than zero.");

      const invoiceRows = await tx
        .select({ id: crmSalesInvoices.id, customerId: crmSalesInvoices.customerId, status: crmSalesInvoices.status })
        .from(crmSalesInvoices)
        .where(eq(crmSalesInvoices.id, alloc.invoiceId));
      const invoice = invoiceRows[0];
      if (!invoice) throw new ReceiptError(`Invoice ${alloc.invoiceId} not found.`);
      if (invoice.customerId !== input.customerId) {
        throw new ReceiptError("An allocation must be against an invoice for the same customer.");
      }
      if (invoice.status === "CANCELLED") {
        throw new ReceiptError("Invoice is cancelled and cannot receive a payment.");
      }

      const outstanding = await outstandingOnInvoice(alloc.invoiceId, tx);
      if (amt.greaterThan(outstanding)) {
        throw new ReceiptError(`Cannot allocate ${toAmountString(amt)} to an invoice with only ${toAmountString(outstanding)} outstanding.`);
      }

      allocatedTotal = add(allocatedTotal, amt);
      allocationRows.push({ invoiceId: alloc.invoiceId, amount: amt });
    }

    // TDS withheld settles an allocation exactly like cash does — the real
    // cap is amount + tdsDeducted, not amount alone.
    const settled = add(amount, tdsDeducted);
    if (allocatedTotal.greaterThan(settled)) {
      throw new ReceiptError(`Allocations (${toAmountString(allocatedTotal)}) exceed the receipt amount plus TDS deducted (${toAmountString(settled)}).`);
    }
    const advance = sub(settled, allocatedTotal);

    const company = await requireCompany(tx);
    const receiptNumber = await allocateDocumentNumber(tx, {
      companyId: company.id,
      documentType: DOCUMENT_TYPES.RECEIPT,
      financialYear: financialYearOf(input.receiptDate, company.fyStartMonth),
      fyStartMonth: company.fyStartMonth,
    });

    const receiptId = randomUUID();
    const now = new Date().toISOString();
    await tx.insert(crmReceipts).values({
      id: receiptId,
      receiptNumber,
      companyId: company.id,
      customerId: input.customerId,
      receiptDate: input.receiptDate.toISOString(),
      amount: toAmountString(amount),
      method: input.method,
      reference: input.reference ?? null,
      depositAccountId: input.depositAccountId,
      status: "POSTED",
      notes: input.notes ?? null,
      createdById: input.createdById,
      createdAt: now,
      updatedAt: now,
      tdsDeducted: toAmountString(tdsDeducted),
    });

    if (allocationRows.length > 0) {
      await tx.insert(crmReceiptAllocations).values(allocationRows.map((a) => ({ id: randomUUID(), receiptId, invoiceId: a.invoiceId, amount: toAmountString(a.amount), createdAt: now })));
    }

    const lines: PostingLine[] = [{ accountId: input.depositAccountId, debit: amount }];
    if (gt(tdsDeducted, 0)) lines.push({ accountKey: "TDS_RECEIVABLE", debit: tdsDeducted });
    if (allocatedTotal.greaterThan(0)) {
      lines.push({ accountKey: "AR_TRADE", credit: allocatedTotal, partyType: "CUSTOMER", partyId: input.customerId });
    }
    if (advance.greaterThan(0)) {
      lines.push({ accountKey: "ADVANCE_FROM_CUSTOMER", credit: advance, partyType: "CUSTOMER", partyId: input.customerId });
    }

    const posted = await postJournalEntry(
      {
        entryDate: input.receiptDate,
        narration: `Receipt ${receiptNumber} from ${customer.name}`,
        sourceType: "RECEIPT",
        sourceId: receiptId,
        idempotencyKey: `RECEIPT:${receiptId}:1`,
        postedById: input.createdById,
        actorId: input.actorId,
        lines,
      },
      tx
    );

    await tx.update(crmReceipts).set({ postedEntryId: posted.entryId }).where(eq(crmReceipts.id, receiptId));

    if (isHeldAsCheque) {
      await openChequeForReceipt(tx, { receiptId, amount, chequeDate: input.receiptDate, chequeNumber: input.reference ?? null });
    }

    for (const a of allocationRows) {
      await refreshInvoiceStatus(tx, a.invoiceId);
    }

    await writeAudit(tx, {
      actorId: input.actorId,
      action: "accounting.record_receipt",
      entity: "crm.Receipt",
      after: { receiptId, receiptNumber, customerId: input.customerId, amount: toAmountString(amount), allocated: toAmountString(allocatedTotal), advance: toAmountString(advance) },
    });

    await syncCustomerOutstanding(input.customerId, tx);

    return {
      receiptId,
      receiptNumber,
      amount: toAmountString(amount),
      allocated: toAmountString(allocatedTotal),
      advance: toAmountString(advance),
      journalEntryId: posted.entryId,
      journalEntryNumber: posted.entryNumber,
    };
  };

  if (existingTx) return run(existingTx);
  return atomic(run);
}

export type CancelReceiptInput = {
  receiptId: string;
  reason: string;
  cancelledById: string;
  actorId: number;
};

/** Reverse a receipt's posting and mark it cancelled. Allocations are removed. */
export async function cancelReceipt(input: CancelReceiptInput, existingTx?: Tx): Promise<void> {
  const { syncCustomerOutstanding } = await import("./receivables");

  const run = async (tx: Tx): Promise<void> => {
    const receiptRows = await tx.select().from(crmReceipts).where(eq(crmReceipts.id, input.receiptId));
    const receipt = receiptRows[0];
    if (!receipt) throw new ReceiptError("Receipt not found.");
    if (receipt.status === "CANCELLED") throw new ReceiptError("Receipt is already cancelled.");
    if (!receipt.postedEntryId) throw new ReceiptError("This receipt was never posted.");

    const allocations = await tx.select({ invoiceId: crmReceiptAllocations.invoiceId }).from(crmReceiptAllocations).where(eq(crmReceiptAllocations.receiptId, receipt.id));

    // A cheque still OPEN when its receipt is cancelled is released
    // (CANCELLED) in the same transaction — a no-op when this receipt
    // never opened one. If the cheque has already been deposited/cleared,
    // this throws, telling the caller to reopen it first (a bounced
    // cheque is "reopen, then cancel the receipt").
    try {
      await releaseChequeForCancellation(tx, { receiptId: receipt.id });
    } catch (e) {
      throw e instanceof ChequeError ? new ReceiptError(e.message) : e;
    }

    await reverseJournalEntry({ entryId: receipt.postedEntryId, reason: input.reason, postedById: input.cancelledById, actorId: input.actorId }, tx);

    const invoiceIds = allocations.map((a) => a.invoiceId);
    await tx.delete(crmReceiptAllocations).where(eq(crmReceiptAllocations.receiptId, receipt.id));
    await tx.update(crmReceipts).set({ status: "CANCELLED", cancelledAt: new Date().toISOString() }).where(eq(crmReceipts.id, receipt.id));

    for (const invoiceId of invoiceIds) {
      await refreshInvoiceStatus(tx, invoiceId);
    }

    await writeAudit(tx, {
      actorId: input.actorId,
      action: "accounting.cancel_receipt",
      entity: "crm.Receipt",
      before: { status: receipt.status },
      after: { status: "CANCELLED", reason: input.reason },
    });

    await syncCustomerOutstanding(receipt.customerId, tx);
  };

  if (existingTx) return run(existingTx);
  return atomic(run);
}
