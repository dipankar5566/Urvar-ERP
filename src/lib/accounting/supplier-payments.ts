// Ported from D:\urvar-crm\src\lib\accounting\supplier-payments.ts, adapted
// to Drizzle (unification roadmap Phase 4c). CRM's cheque-hold/
// UNWITHDRAWN_CHEQUES workflow (cheques.ts) is now implemented (Phase 4d),
// identical to receipts.ts's retrofit: paymentAccountId may be the
// UNWITHDRAWN_CHEQUES holding account, and a crm.Cheque row opens only
// when that is paired with method CHEQUE — a cheque issued straight from a
// real bank account opens no Cheque row at all.
import { randomUUID } from "crypto";
import { and, eq } from "drizzle-orm";
import { atomic, writeAudit } from "@/lib/ledger";
import type { DbOrTx, Tx } from "@/db";
import { crmLedgerAccounts, crmPurchaseInvoices, crmSuppliers, crmSupplierPaymentAllocations, crmSupplierPayments } from "@/db/crm-schema";
import { postJournalEntry, reverseJournalEntry, type PostingLine } from "./posting";
import { openChequeForSupplierPayment, releaseChequeForCancellation, ChequeError } from "./cheques";
import { loadAccountMap, requireAccount } from "./account-map";
import { requireCompany } from "./company";
import { financialYearOf } from "./fiscal";
import { allocateDocumentNumber, DOCUMENT_TYPES } from "./numbering";
import { add, gt, isNegative, money, round, sub, sum, toAmountString, type Money, type MoneyInput } from "./money";

/**
 * Supplier payments and their allocation against purchase invoices.
 * Mirrors receipts.ts exactly, direction reversed: money leaves a cash/bank
 * account, reduces AP_TRADE for what's allocated, and anything unallocated
 * becomes an advance sitting in ADVANCE_TO_SUPPLIER — never forced onto an
 * invoice, never dropped.
 */

export class SupplierPaymentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SupplierPaymentError";
  }
}

type PaymentMethod = (typeof crmSupplierPayments.method)["enumValues"][number];

export type SupplierAllocationInput = {
  invoiceId: string;
  amount: MoneyInput;
};

export type RecordSupplierPaymentInput = {
  supplierId: string;
  paymentDate: Date;
  amount: MoneyInput;
  method: PaymentMethod;
  reference?: string | null;
  paymentAccountId: string;
  allocations?: SupplierAllocationInput[];
  notes?: string | null;
  /** crm."User" id — the SupplierPayment.createdById column. */
  createdById: string;
  /** ERP's own numeric users.id — for writeAudit(), never stored on the payment. */
  actorId: number;
  /** Vyapar parity (D9, R17). Withheld before paying — owed to the
   * government (TDS_PAYABLE), so it settles an allocation exactly like
   * cash does: `amount + tdsDeducted` is the real cap, not `amount` alone. */
  tdsDeducted?: MoneyInput;
};

export type RecordSupplierPaymentResult = {
  paymentId: string;
  paymentNumber: string;
  amount: string;
  allocated: string;
  advance: string;
  journalEntryId: string;
  journalEntryNumber: string;
};

/** How much of a purchase invoice remains outstanding, from posted allocations. */
export async function outstandingOnPurchaseInvoice(invoiceId: string, db: DbOrTx): Promise<Money> {
  const invoiceRows = await db.select({ totalAmount: crmPurchaseInvoices.totalAmount, status: crmPurchaseInvoices.status }).from(crmPurchaseInvoices).where(eq(crmPurchaseInvoices.id, invoiceId));
  const invoice = invoiceRows[0];
  if (!invoice) throw new SupplierPaymentError("Purchase invoice not found.");

  const allocations = await db
    .select({ amount: crmSupplierPaymentAllocations.amount })
    .from(crmSupplierPaymentAllocations)
    .innerJoin(crmSupplierPayments, eq(crmSupplierPayments.id, crmSupplierPaymentAllocations.paymentId))
    .where(and(eq(crmSupplierPaymentAllocations.invoiceId, invoiceId), eq(crmSupplierPayments.status, "POSTED")));

  const paid = sum(allocations.map((a) => a.amount));
  return sub(invoice.totalAmount, paid);
}

async function refreshPurchaseInvoiceStatus(tx: Tx, invoiceId: string): Promise<void> {
  const invoiceRows = await tx.select({ totalAmount: crmPurchaseInvoices.totalAmount, status: crmPurchaseInvoices.status }).from(crmPurchaseInvoices).where(eq(crmPurchaseInvoices.id, invoiceId));
  const invoice = invoiceRows[0];
  if (!invoice || invoice.status === "CANCELLED" || invoice.status === "DRAFT") return;

  const outstanding = await outstandingOnPurchaseInvoice(invoiceId, tx);
  const status = outstanding.lessThanOrEqualTo(0) ? "PAID" : outstanding.lessThan(invoice.totalAmount) ? "PARTIALLY_PAID" : "POSTED";
  if (status !== invoice.status) {
    await tx.update(crmPurchaseInvoices).set({ status, updatedAt: new Date().toISOString() }).where(eq(crmPurchaseInvoices.id, invoiceId));
  }
}

/** Record a payment, allocate it, and post the ledger entry. One transaction. */
export async function recordSupplierPayment(input: RecordSupplierPaymentInput, existingTx?: Tx): Promise<RecordSupplierPaymentResult> {
  const run = async (tx: Tx): Promise<RecordSupplierPaymentResult> => {
    const supplierRows = await tx.select().from(crmSuppliers).where(eq(crmSuppliers.id, input.supplierId));
    const supplier = supplierRows[0];
    if (!supplier) throw new SupplierPaymentError("Supplier not found.");

    const amount = round(input.amount);
    if (!gt(amount, 0)) throw new SupplierPaymentError("Payment amount must be greater than zero.");
    const tdsDeducted = round(input.tdsDeducted ?? 0);
    if (isNegative(tdsDeducted)) throw new SupplierPaymentError("TDS deducted cannot be negative.");

    // A cheque not yet withdrawn can be held in UNWITHDRAWN_CHEQUES — that
    // holding account is a valid paymentAccountId ONLY for a CHEQUE
    // payment; a cheque issued straight from a real bank account opens no
    // Cheque row at all, exactly as if it were cash.
    const accountMap = await loadAccountMap(tx);
    const unwithdrawnChequesId = requireAccount(accountMap, "UNWITHDRAWN_CHEQUES");
    const isHeldAsCheque = input.paymentAccountId === unwithdrawnChequesId;
    if (isHeldAsCheque && input.method !== "CHEQUE") {
      throw new SupplierPaymentError("Only a cheque payment may be held in Unwithdrawn Cheques.");
    }

    if (!isHeldAsCheque) {
      // postJournalEntry only checks that an account is active and
      // postable, not what kind it is — the same gap recordReceipt()
      // closes. Without this, a crafted paymentAccountId could debit a
      // customer receipt's deposit logic in reverse onto an expense or
      // income account.
      const sourceRows = await tx.select({ id: crmLedgerAccounts.id, code: crmLedgerAccounts.code, parentId: crmLedgerAccounts.parentId }).from(crmLedgerAccounts).where(eq(crmLedgerAccounts.id, input.paymentAccountId));
      const source = sourceRows[0];
      if (!source) throw new SupplierPaymentError("Payment account not found.");
      let parentCode: string | null = null;
      if (source.parentId) {
        const parentRows = await tx.select({ code: crmLedgerAccounts.code }).from(crmLedgerAccounts).where(eq(crmLedgerAccounts.id, source.parentId));
        parentCode = parentRows[0]?.code ?? null;
      }
      if (source.code !== "1110" && parentCode !== "1120") {
        throw new SupplierPaymentError("A supplier must be paid from Cash on Hand or a bank account.");
      }
    }

    const allocationInputs = input.allocations ?? [];
    let allocatedTotal = money(0);
    const allocationRows: { invoiceId: string; amount: Money }[] = [];

    for (const alloc of allocationInputs) {
      const amt = round(alloc.amount);
      if (!gt(amt, 0)) throw new SupplierPaymentError("Each allocation must be greater than zero.");

      const invoiceRows = await tx
        .select({ id: crmPurchaseInvoices.id, supplierId: crmPurchaseInvoices.supplierId, status: crmPurchaseInvoices.status })
        .from(crmPurchaseInvoices)
        .where(eq(crmPurchaseInvoices.id, alloc.invoiceId));
      const invoice = invoiceRows[0];
      if (!invoice) throw new SupplierPaymentError(`Invoice ${alloc.invoiceId} not found.`);
      if (invoice.supplierId !== input.supplierId) {
        throw new SupplierPaymentError("An allocation must be against an invoice for the same supplier.");
      }
      if (invoice.status === "CANCELLED" || invoice.status === "DRAFT") {
        throw new SupplierPaymentError(`Invoice is ${invoice.status.toLowerCase()} and cannot receive a payment. Post it first.`);
      }

      const outstanding = await outstandingOnPurchaseInvoice(alloc.invoiceId, tx);
      if (amt.greaterThan(outstanding)) {
        throw new SupplierPaymentError(`Cannot allocate ${toAmountString(amt)} to an invoice with only ${toAmountString(outstanding)} outstanding.`);
      }

      allocatedTotal = add(allocatedTotal, amt);
      allocationRows.push({ invoiceId: alloc.invoiceId, amount: amt });
    }

    const settled = add(amount, tdsDeducted);
    if (allocatedTotal.greaterThan(settled)) {
      throw new SupplierPaymentError(`Allocations (${toAmountString(allocatedTotal)}) exceed the payment amount plus TDS deducted (${toAmountString(settled)}).`);
    }
    const advance = sub(settled, allocatedTotal);

    const company = await requireCompany(tx);
    const paymentNumber = await allocateDocumentNumber(tx, {
      companyId: company.id,
      documentType: DOCUMENT_TYPES.SUPPLIER_PAYMENT,
      financialYear: financialYearOf(input.paymentDate, company.fyStartMonth),
      fyStartMonth: company.fyStartMonth,
    });

    const paymentId = randomUUID();
    const now = new Date().toISOString();
    await tx.insert(crmSupplierPayments).values({
      id: paymentId,
      paymentNumber,
      companyId: company.id,
      supplierId: input.supplierId,
      paymentDate: input.paymentDate.toISOString(),
      amount: toAmountString(amount),
      method: input.method,
      reference: input.reference ?? null,
      paymentAccountId: input.paymentAccountId,
      status: "POSTED",
      notes: input.notes ?? null,
      createdById: input.createdById,
      createdAt: now,
      updatedAt: now,
      tdsDeducted: toAmountString(tdsDeducted),
    });

    if (allocationRows.length > 0) {
      await tx.insert(crmSupplierPaymentAllocations).values(allocationRows.map((a) => ({ id: randomUUID(), paymentId, invoiceId: a.invoiceId, amount: toAmountString(a.amount), createdAt: now })));
    }

    const lines: PostingLine[] = [{ accountId: input.paymentAccountId, credit: amount }];
    if (gt(tdsDeducted, 0)) lines.push({ accountKey: "TDS_PAYABLE", credit: tdsDeducted });
    if (allocatedTotal.greaterThan(0)) {
      lines.push({ accountKey: "AP_TRADE", debit: allocatedTotal, partyType: "SUPPLIER", partyId: input.supplierId });
    }
    if (advance.greaterThan(0)) {
      lines.push({ accountKey: "ADVANCE_TO_SUPPLIER", debit: advance, partyType: "SUPPLIER", partyId: input.supplierId });
    }

    const posted = await postJournalEntry(
      {
        entryDate: input.paymentDate,
        narration: `Payment ${paymentNumber} to ${supplier.name}`,
        sourceType: "SUPPLIER_PAYMENT",
        sourceId: paymentId,
        idempotencyKey: `SUPPLIER_PAYMENT:${paymentId}:1`,
        postedById: input.createdById,
        actorId: input.actorId,
        lines,
      },
      tx
    );

    await tx.update(crmSupplierPayments).set({ postedEntryId: posted.entryId }).where(eq(crmSupplierPayments.id, paymentId));

    if (isHeldAsCheque) {
      await openChequeForSupplierPayment(tx, { supplierPaymentId: paymentId, amount, chequeDate: input.paymentDate, chequeNumber: input.reference ?? null });
    }

    for (const a of allocationRows) {
      await refreshPurchaseInvoiceStatus(tx, a.invoiceId);
    }

    await writeAudit(tx, {
      actorId: input.actorId,
      action: "accounting.record_supplier_payment",
      entity: "crm.SupplierPayment",
      after: { paymentId, paymentNumber, supplierId: input.supplierId, amount: toAmountString(amount), allocated: toAmountString(allocatedTotal), advance: toAmountString(advance) },
    });

    return {
      paymentId,
      paymentNumber,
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

export type CancelSupplierPaymentInput = {
  paymentId: string;
  reason: string;
  cancelledById: string;
  actorId: number;
};

/** Reverse a payment's posting and mark it cancelled. Allocations are removed. */
export async function cancelSupplierPayment(input: CancelSupplierPaymentInput, existingTx?: Tx): Promise<void> {
  const run = async (tx: Tx): Promise<void> => {
    const paymentRows = await tx.select().from(crmSupplierPayments).where(eq(crmSupplierPayments.id, input.paymentId));
    const payment = paymentRows[0];
    if (!payment) throw new SupplierPaymentError("Payment not found.");
    if (payment.status === "CANCELLED") throw new SupplierPaymentError("Payment is already cancelled.");
    if (!payment.postedEntryId) throw new SupplierPaymentError("This payment was never posted.");

    const allocations = await tx.select({ invoiceId: crmSupplierPaymentAllocations.invoiceId }).from(crmSupplierPaymentAllocations).where(eq(crmSupplierPaymentAllocations.paymentId, payment.id));

    try {
      await releaseChequeForCancellation(tx, { supplierPaymentId: payment.id });
    } catch (e) {
      throw e instanceof ChequeError ? new SupplierPaymentError(e.message) : e;
    }

    await reverseJournalEntry({ entryId: payment.postedEntryId, reason: input.reason, postedById: input.cancelledById, actorId: input.actorId }, tx);

    const invoiceIds = allocations.map((a) => a.invoiceId);
    await tx.delete(crmSupplierPaymentAllocations).where(eq(crmSupplierPaymentAllocations.paymentId, payment.id));
    await tx.update(crmSupplierPayments).set({ status: "CANCELLED", cancelledAt: new Date().toISOString() }).where(eq(crmSupplierPayments.id, payment.id));

    for (const invoiceId of invoiceIds) {
      await refreshPurchaseInvoiceStatus(tx, invoiceId);
    }

    await writeAudit(tx, {
      actorId: input.actorId,
      action: "accounting.cancel_supplier_payment",
      entity: "crm.SupplierPayment",
      before: { status: payment.status },
      after: { status: "CANCELLED", reason: input.reason },
    });
  };

  if (existingTx) return run(existingTx);
  return atomic(run);
}
