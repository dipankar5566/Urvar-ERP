"use server";

// Phase 4a (unification roadmap) — ledger core mutations. Manual journal
// entries/reversal ported from D:\urvar-crm's
// src\app\(dashboard)\accounting\journal\actions.ts; period management and
// tax-rate verification from src\app\(dashboard)\accounting\actions.ts.
import { randomUUID } from "crypto";
import { revalidatePath } from "next/cache";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { atomic, writeAudit } from "@/lib/ledger";
import { requireCapability } from "@/lib/session";
import type { Tx } from "@/db";
import { crmFinancialPeriods, crmJournalEntries, crmTaxRates } from "@/db/crm-schema";
import { postJournalEntry, reverseJournalEntry, PostingError, type PostingLine } from "@/lib/accounting/posting";
import { periodsForYear, financialYearLabel } from "@/lib/accounting/fiscal";
import { profitAndLoss } from "@/lib/accounting/financial-reports";
import { requireCompany } from "@/lib/accounting/company";
import { toAmountString } from "@/lib/accounting/money";
import { TaxRateError } from "@/lib/accounting/tax";
import { createInvoiceFromOrder, cancelInvoice, InvoicingError } from "@/lib/accounting/invoicing";
import { recordReceipt, cancelReceipt, ReceiptError } from "@/lib/accounting/receipts";
import { createCreditNote, cancelCreditNote, CreditNoteError } from "@/lib/accounting/credit-notes";
import { createPurchaseInvoice, postPurchaseInvoice, cancelPurchaseInvoice, PurchaseInvoicingError } from "@/lib/accounting/purchase-invoicing";
import { recordSupplierPayment, cancelSupplierPayment, SupplierPaymentError } from "@/lib/accounting/supplier-payments";
import { createExpense, approveExpense, rejectExpense, cancelExpense, ExpenseError } from "@/lib/accounting/expenses";
import { createLoan, recordLoanRepayment, cancelLoanRepayment, cancelLoan, recordLoanFee, recordLoanTopUp, cancelLoanTransaction, LoanError } from "@/lib/accounting/loans";
import { createFixedAsset, postDepreciation, disposeFixedAsset, cancelDepreciationEntry, cancelFixedAsset, FixedAssetError } from "@/lib/accounting/fixed-assets";
import { createStockValuation, deleteStockValuationDraft, postStockValuation, cancelStockValuation, StockValuationError } from "@/lib/accounting/stock-valuation";
import { saveCustomReportDefinition, deleteCustomReportDefinition, CustomReportError } from "@/lib/accounting/custom-report";
import { createOtherIncome, approveOtherIncome, rejectOtherIncome, cancelOtherIncome, OtherIncomeError } from "@/lib/accounting/other-income";
import { createBankAccount, updateBankAccountDetails, changeOpeningBalance, setBankAccountActive, BankAccountError } from "@/lib/accounting/bank-accounts";
import { transferCheque, reopenCheque, ChequeError } from "@/lib/accounting/cheques";
import { createCashBankTransaction, cancelCashBankTransaction, CashBankError } from "@/lib/accounting/cash-bank";
import {
  importBankStatement,
  matchStatementLine,
  unmatchStatementLine,
  ignoreStatementLine,
  restoreStatementLine,
  createTransactionFromStatementLine,
  ReconciliationError,
} from "@/lib/accounting/bank-reconciliation";
import { assertUploadAllowed, saveDocument, UploadRejected } from "@/lib/documents";
import { extractPurchaseInvoiceFromDocument, type ExtractedPurchaseInvoice } from "@/lib/purchase-invoice-extract";
import { SarvamVisionError } from "@/lib/sarvam-vision";
import { crmFiles } from "@/db/crm-schema";
import { vendors } from "@/db/schema";
import type { ActionResult } from "@/modules/masters/actions";

function fail(e: unknown): ActionResult {
  return { ok: false, error: e instanceof Error ? e.message : "Something went wrong" };
}

// Every crm-schema-writing action in this repo resolves both id spaces the
// same way (requireCapability + the session's own crmUserId) — see
// modules/sales/actions.ts's requireCrmIdentity() for the original pattern.
async function requireAccountingIdentity() {
  const user = await requireCapability("accounts");
  if (!user.crmUserId) {
    throw new Error("Your account isn't linked to a CRM identity yet — ask an admin to run the Phase 3a user migration");
  }
  return { ...user, crmUserId: user.crmUserId };
}

// ---------- Manual journal entries ----------

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const lineSchema = z
  .object({
    accountId: z.string().min(1),
    debit: z.coerce.number().min(0).optional(),
    credit: z.coerce.number().min(0).optional(),
    narration: z.string().optional(),
    partyType: z.enum(["CUSTOMER", "SUPPLIER"]).optional(),
    partyId: z.string().optional(),
  })
  .refine((l) => (l.debit ?? 0) > 0 !== (l.credit ?? 0) > 0, { message: "Each line needs exactly one of debit or credit." });

const createSchema = z.object({
  entryDate: z.string().min(1, "Date is required"),
  narration: z.string().min(1, "A narration is required"),
  lines: z.array(lineSchema).min(2, "A journal entry needs at least two lines"),
  // A manual entry has no source document, so this must be a real UUID from
  // the client (minted once when the form mounts) rather than free text —
  // otherwise a caller could compose an idempotencyKey that collides with a
  // document's own key space (e.g. "SALES_INVOICE:xyz:1").
  clientToken: z.string().regex(UUID_PATTERN, "Invalid submission token"),
});

export async function createManualJournalEntryAction(input: z.infer<typeof createSchema>): Promise<{ ok: true; entryId: string; alreadyPosted: boolean } | { ok: false; error: string }> {
  try {
    const user = await requireAccountingIdentity();
    const data = createSchema.parse(input);

    const lines: PostingLine[] = data.lines.map((l) => ({
      accountId: l.accountId,
      debit: l.debit,
      credit: l.credit,
      narration: l.narration || undefined,
      partyType: l.partyType,
      partyId: l.partyType ? l.partyId : undefined,
    }));

    const result = await postJournalEntry({
      entryDate: new Date(data.entryDate),
      narration: data.narration.trim(),
      sourceType: "MANUAL",
      idempotencyKey: `MANUAL:${data.clientToken}:1`,
      postedById: user.crmUserId,
      actorId: user.id,
      lines,
    });
    revalidatePath("/accounting/journal");
    return { ok: true, entryId: result.entryId, alreadyPosted: result.alreadyPosted };
  } catch (e) {
    if (e instanceof PostingError) return { ok: false, error: e.message };
    return { ok: false, error: e instanceof Error ? e.message : "Something went wrong" };
  }
}

const reverseSchema = z.object({
  entryId: z.string().min(1),
  reason: z.string().min(3, "Give a reason for the reversal."),
});

/**
 * `reverseJournalEntry()` will happily reverse ANY posted entry, including
 * one backing a live business document — and then the document would still
 * read POSTED while its ledger effect is gone. Every future document type
 * will need its own cancel path that reverses the entry AND updates the
 * document atomically (Phase 4b+). So this UI action refuses anything
 * except MANUAL and OPENING_BALANCE entries (the latter has no document
 * status to desync) and points elsewhere for everything else, same gate
 * CRM's own journal/actions.ts uses.
 */
export async function reverseManualEntryAction(input: z.infer<typeof reverseSchema>): Promise<ActionResult> {
  try {
    const user = await requireAccountingIdentity();
    const data = reverseSchema.parse(input);

    const entry = (await db.select({ sourceType: crmJournalEntries.sourceType, entryNumber: crmJournalEntries.entryNumber }).from(crmJournalEntries).where(eq(crmJournalEntries.id, data.entryId)))[0];
    if (!entry) return { ok: false, error: "That journal entry does not exist." };
    if (entry.sourceType !== "MANUAL" && entry.sourceType !== "OPENING_BALANCE") {
      return {
        ok: false,
        error: `${entry.entryNumber} was posted from a ${entry.sourceType.replaceAll("_", " ").toLowerCase()} document — cancel it there instead, once that document type exists. Reversing it here would leave the document's own status out of sync with the ledger.`,
      };
    }

    await reverseJournalEntry({ entryId: data.entryId, reason: data.reason, postedById: user.crmUserId, actorId: user.id });
    revalidatePath("/accounting/journal");
    return { ok: true };
  } catch (e) {
    if (e instanceof PostingError) return { ok: false, error: e.message };
    return fail(e);
  }
}

// ---------- Financial periods ----------

/**
 * Close a financial period. Postings dated inside it are refused afterwards
 * (enforced in the posting service, not here — hiding the button is not the
 * control). Closing is reversible; LOCKED is not.
 */
export async function closePeriod(periodId: string): Promise<ActionResult> {
  try {
    const user = await requireAccountingIdentity();

    const result = await atomic(async (tx: Tx) => {
      const period = (await tx.select().from(crmFinancialPeriods).where(eq(crmFinancialPeriods.id, periodId)))[0];
      if (!period) return { ok: false as const, error: "That period does not exist." };
      if (period.status !== "OPEN") return { ok: false as const, error: `${period.label} is already ${period.status.toLowerCase()}.` };

      const now = new Date().toISOString();
      await tx.update(crmFinancialPeriods).set({ status: "CLOSED", closedAt: now, closedById: user.crmUserId, updatedAt: now }).where(eq(crmFinancialPeriods.id, periodId));
      await writeAudit(tx, { actorId: user.id, action: "accounting.close_period", entity: "crm.FinancialPeriod", before: { status: period.status }, after: { status: "CLOSED", label: period.label } });
      return { ok: true as const };
    });
    if (result.ok) revalidatePath("/accounting/periods");
    return result;
  } catch (e) {
    return fail(e);
  }
}

/** Reopen a closed period. A LOCKED period is permanently sealed. */
export async function reopenPeriod(periodId: string): Promise<ActionResult> {
  try {
    const user = await requireAccountingIdentity();
    if (user.role !== "admin") return { ok: false, error: "Only an admin can reopen a closed period." };

    const result = await atomic(async (tx: Tx) => {
      const period = (await tx.select().from(crmFinancialPeriods).where(eq(crmFinancialPeriods.id, periodId)))[0];
      if (!period) return { ok: false as const, error: "That period does not exist." };
      if (period.status === "LOCKED") return { ok: false as const, error: `${period.label} is locked — returns have been filed against it. It cannot be reopened.` };
      if (period.status === "OPEN") return { ok: false as const, error: `${period.label} is already open.` };

      await tx.update(crmFinancialPeriods).set({ status: "OPEN", closedAt: null, closedById: null, updatedAt: new Date().toISOString() }).where(eq(crmFinancialPeriods.id, periodId));
      await writeAudit(tx, { actorId: user.id, action: "accounting.reopen_period", entity: "crm.FinancialPeriod", before: { status: period.status }, after: { status: "OPEN", label: period.label } });
      return { ok: true as const };
    });
    if (result.ok) revalidatePath("/accounting/periods");
    return result;
  } catch (e) {
    return fail(e);
  }
}

/** Seal a period permanently. Separate from CLOSED because filing a return
 * is a one-way door: after this nothing can post into, or reopen, it. */
export async function lockPeriod(periodId: string): Promise<ActionResult> {
  try {
    const user = await requireAccountingIdentity();
    if (user.role !== "admin") return { ok: false, error: "Only an admin can lock a period." };

    const result = await atomic(async (tx: Tx) => {
      const period = (await tx.select().from(crmFinancialPeriods).where(eq(crmFinancialPeriods.id, periodId)))[0];
      if (!period) return { ok: false as const, error: "That period does not exist." };
      if (period.status === "LOCKED") return { ok: false as const, error: `${period.label} is already locked.` };

      const now = new Date().toISOString();
      await tx
        .update(crmFinancialPeriods)
        .set({ status: "LOCKED", closedAt: period.closedAt ?? now, closedById: period.closedById ?? user.crmUserId, updatedAt: now })
        .where(eq(crmFinancialPeriods.id, periodId));
      await writeAudit(tx, { actorId: user.id, action: "accounting.lock_period", entity: "crm.FinancialPeriod", before: { status: period.status }, after: { status: "LOCKED", label: period.label } });
      return { ok: true as const };
    });
    if (result.ok) revalidatePath("/accounting/periods");
    return result;
  } catch (e) {
    return fail(e);
  }
}

/**
 * Close Books — locks every one of a financial year's twelve periods in one
 * step. Deliberately does NOT post a journal entry moving net profit into
 * Retained Earnings — see financial-reports.ts's profitAndLoss() docstring
 * for why that's unnecessary here (it's always a correct derived number,
 * not a stored running balance). Requires every period in the FY to already
 * be CLOSED first.
 */
export async function closeBooks(financialYear: number): Promise<ActionResult> {
  try {
    const user = await requireAccountingIdentity();
    if (user.role !== "admin") return { ok: false, error: "Only an admin can close the books for a financial year." };

    const company = await requireCompany(db);
    const periods = await db.select().from(crmFinancialPeriods).where(eq(crmFinancialPeriods.companyId, company.id));
    const yearPeriods = periods.filter((p) => p.financialYear === financialYear);
    const label = financialYearLabel(financialYear, company.fyStartMonth);
    if (yearPeriods.length === 0) return { ok: false, error: `FY ${label} has not been opened.` };
    if (yearPeriods.every((p) => p.status === "LOCKED")) return { ok: false, error: `FY ${label} is already closed.` };

    const stillOpen = yearPeriods.filter((p) => p.status === "OPEN");
    if (stillOpen.length > 0) {
      return { ok: false, error: `Close every period first: ${stillOpen.map((p) => p.label).join(", ")} ${stillOpen.length === 1 ? "is" : "are"} still open.` };
    }

    const fyStart = yearPeriods.reduce((min, p) => (p.startDate < min ? p.startDate : min), yearPeriods[0].startDate);
    const fyEnd = yearPeriods.reduce((max, p) => (p.endDate > max ? p.endDate : max), yearPeriods[0].endDate);
    const pnl = await profitAndLoss(new Date(fyStart), new Date(fyEnd), db);

    await atomic(async (tx: Tx) => {
      const now = new Date().toISOString();
      for (const p of yearPeriods) {
        await tx.update(crmFinancialPeriods).set({ status: "LOCKED", closedAt: p.closedAt ?? now, closedById: p.closedById ?? user.crmUserId, updatedAt: now }).where(eq(crmFinancialPeriods.id, p.id));
      }
      await writeAudit(tx, {
        actorId: user.id,
        action: "accounting.close_books",
        entity: "crm.FinancialPeriod",
        after: { financialYear: label, periodsLocked: yearPeriods.length, netProfit: toAmountString(pnl.netProfit) },
      });
    });

    revalidatePath("/accounting/periods");
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

/** Create the twelve periods of a financial year. Idempotent. */
export async function openFinancialYear(financialYear: number): Promise<ActionResult> {
  try {
    const user = await requireAccountingIdentity();

    if (!Number.isInteger(financialYear) || financialYear < 2000 || financialYear > 2100) {
      return { ok: false, error: "That is not a plausible financial year." };
    }

    const company = await requireCompany(db);
    const periods = periodsForYear(financialYear, company.fyStartMonth);

    const created = await atomic(async (tx: Tx) => {
      const existingYear = await tx.select({ periodNumber: crmFinancialPeriods.periodNumber }).from(crmFinancialPeriods).where(eq(crmFinancialPeriods.companyId, company.id));
      const alreadyThisYear = new Set(existingYear.map((p) => p.periodNumber));

      const toCreate = periods.filter((p) => !alreadyThisYear.has(p.periodNumber));
      if (toCreate.length === 0) return 0;

      const now = new Date().toISOString();
      await tx.insert(crmFinancialPeriods).values(
        toCreate.map((p) => ({
          id: randomUUID(),
          companyId: company.id,
          financialYear: p.financialYear,
          periodNumber: p.periodNumber,
          label: p.label,
          startDate: p.startDate.toISOString(),
          endDate: p.endDate.toISOString(),
          status: "OPEN" as const,
          closedAt: null,
          closedById: null,
          createdAt: now,
          updatedAt: now,
        }))
      );
      await writeAudit(tx, {
        actorId: user.id,
        action: "accounting.open_financial_year",
        entity: "crm.FinancialPeriod",
        after: { financialYear: financialYearLabel(financialYear, company.fyStartMonth), periodsCreated: toCreate.length },
      });
      return toCreate.length;
    });

    if (created === 0) {
      return { ok: false, error: `FY ${financialYearLabel(financialYear, company.fyStartMonth)} is already open.` };
    }

    revalidatePath("/accounting/periods");
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

// ---------- Tax rates ----------

/**
 * Sign off a TaxRate row so the tax engine will price invoices against it.
 * resolveTaxRate() (lib/accounting/tax.ts) refuses to price a line from any
 * row with isVerified: false — seeded rates start unverified on purpose.
 * This requires a note recording the basis for sign-off rather than
 * treating it as a formality.
 */
export async function verifyTaxRate(taxRateId: string, note: string): Promise<ActionResult> {
  try {
    const user = await requireAccountingIdentity();
    if (!note.trim()) return { ok: false, error: "A verification note is required." };

    const result = await atomic(async (tx: Tx) => {
      const rate = (await tx.select().from(crmTaxRates).where(eq(crmTaxRates.id, taxRateId)))[0];
      if (!rate) return { ok: false as const, error: "That tax rate does not exist." };
      if (rate.isVerified) return { ok: false as const, error: "Already verified." };

      await tx.update(crmTaxRates).set({ isVerified: true, verifiedNote: note.trim(), updatedAt: new Date().toISOString() }).where(eq(crmTaxRates.id, taxRateId));
      await writeAudit(tx, {
        actorId: user.id,
        action: "accounting.verify_tax_rate",
        entity: "crm.TaxRate",
        before: { isVerified: false },
        after: { isVerified: true, hsnCode: rate.hsnCode, ratePercent: rate.ratePercent, note: note.trim() },
      });
      return { ok: true as const };
    });
    if (result.ok) revalidatePath("/accounting/tax-rates");
    return result;
  } catch (e) {
    return fail(e);
  }
}

// ---------- Sales invoicing, receipts & credit notes (Phase 4b) ----------

const invoiceSchema = z.object({
  orderId: z.string().min(1),
  dueDate: z.string().optional(),
  freightAmount: z.coerce.number().min(0).optional(),
  discountAmount: z.coerce.number().min(0).optional(),
  notes: z.string().optional(),
  termsAndConditions: z.string().optional(),
});

/**
 * Invoices every order line's full remaining quantity — the Phase 4b UI
 * doesn't yet expose the partial-line-selection `createInvoiceFromOrder()`
 * itself supports (same scoping as Phase 4a's manual-entry form not
 * exposing every posting.ts capability); a future slice can add that.
 */
export async function createInvoiceFromOrderAction(input: z.infer<typeof invoiceSchema>): Promise<{ ok: true; invoiceId: string } | { ok: false; error: string }> {
  try {
    const user = await requireAccountingIdentity();
    const data = invoiceSchema.parse(input);

    const result = await createInvoiceFromOrder({
      orderId: data.orderId,
      invoiceDate: new Date(),
      dueDate: data.dueDate ? new Date(data.dueDate) : null,
      freightAmount: data.freightAmount,
      discountAmount: data.discountAmount,
      notes: data.notes || null,
      termsAndConditions: data.termsAndConditions || null,
      createdById: user.crmUserId,
      actorId: user.id,
    });
    revalidatePath("/accounting/invoices");
    revalidatePath("/orders");
    revalidatePath(`/orders/${data.orderId}`);
    return { ok: true, invoiceId: result.invoiceId };
  } catch (e) {
    if (e instanceof InvoicingError || e instanceof TaxRateError) return { ok: false, error: e.message };
    return { ok: false, error: e instanceof Error ? e.message : "Something went wrong" };
  }
}

const cancelInvoiceSchema = z.object({
  invoiceId: z.string().min(1),
  reason: z.string().min(3, "Give a reason for the cancellation."),
});

export async function cancelInvoiceAction(input: z.infer<typeof cancelInvoiceSchema>): Promise<ActionResult> {
  try {
    const user = await requireAccountingIdentity();
    const data = cancelInvoiceSchema.parse(input);
    await cancelInvoice({ invoiceId: data.invoiceId, reason: data.reason, cancelledById: user.crmUserId, actorId: user.id });
    revalidatePath("/accounting/invoices");
    revalidatePath(`/accounting/invoices/${data.invoiceId}`);
    return { ok: true };
  } catch (e) {
    if (e instanceof InvoicingError) return { ok: false, error: e.message };
    return fail(e);
  }
}

const allocationSchema = z.object({ invoiceId: z.string().min(1), amount: z.coerce.number().positive() });

const recordReceiptSchema = z.object({
  customerId: z.string().min(1),
  receiptDate: z.string().min(1),
  amount: z.coerce.number().positive(),
  method: z.enum(["CASH", "BANK_TRANSFER", "UPI", "CHEQUE", "CARD", "OTHER"]),
  reference: z.string().optional(),
  depositAccountId: z.string().min(1),
  allocations: z.array(allocationSchema).default([]),
  notes: z.string().optional(),
  tdsDeducted: z.coerce.number().min(0).optional(),
});

export async function recordReceiptAction(input: z.infer<typeof recordReceiptSchema>): Promise<ActionResult> {
  try {
    const user = await requireAccountingIdentity();
    const data = recordReceiptSchema.parse(input);

    await recordReceipt({
      customerId: data.customerId,
      receiptDate: new Date(data.receiptDate),
      amount: data.amount,
      method: data.method,
      reference: data.reference || null,
      depositAccountId: data.depositAccountId,
      allocations: data.allocations,
      notes: data.notes || null,
      tdsDeducted: data.tdsDeducted,
      createdById: user.crmUserId,
      actorId: user.id,
    });
    revalidatePath("/accounting/receipts");
    revalidatePath("/accounting/invoices");
    for (const a of data.allocations) revalidatePath(`/accounting/invoices/${a.invoiceId}`);
    return { ok: true };
  } catch (e) {
    if (e instanceof ReceiptError) return { ok: false, error: e.message };
    return fail(e);
  }
}

const cancelReceiptSchema = z.object({
  receiptId: z.string().min(1),
  reason: z.string().min(3, "Give a reason for the cancellation."),
});

export async function cancelReceiptAction(input: z.infer<typeof cancelReceiptSchema>): Promise<ActionResult> {
  try {
    const user = await requireAccountingIdentity();
    const data = cancelReceiptSchema.parse(input);
    await cancelReceipt({ receiptId: data.receiptId, reason: data.reason, cancelledById: user.crmUserId, actorId: user.id });
    revalidatePath("/accounting/receipts");
    revalidatePath("/accounting/invoices");
    return { ok: true };
  } catch (e) {
    if (e instanceof ReceiptError) return { ok: false, error: e.message };
    return fail(e);
  }
}

const creditNoteSchema = z.object({
  invoiceId: z.string().min(1),
  noteDate: z.string().min(1),
  reason: z.enum(["SALES_RETURN", "RATE_DIFFERENCE", "SHORTAGE", "POST_SALE_DISCOUNT", "CANCELLATION", "OTHER"]),
  narration: z.string().optional(),
});

/** Credits every invoice line's full remaining quantity — same MVP scoping as createInvoiceFromOrderAction. */
export async function createCreditNoteAction(input: z.infer<typeof creditNoteSchema>): Promise<{ ok: true; creditNoteId: string } | { ok: false; error: string }> {
  try {
    const user = await requireAccountingIdentity();
    const data = creditNoteSchema.parse(input);

    const result = await createCreditNote({
      invoiceId: data.invoiceId,
      noteDate: new Date(data.noteDate),
      reason: data.reason,
      narration: data.narration || null,
      createdById: user.crmUserId,
      actorId: user.id,
    });
    revalidatePath("/accounting/credit-notes");
    revalidatePath(`/accounting/invoices/${data.invoiceId}`);
    return { ok: true, creditNoteId: result.creditNoteId };
  } catch (e) {
    if (e instanceof CreditNoteError) return { ok: false, error: e.message };
    return { ok: false, error: e instanceof Error ? e.message : "Something went wrong" };
  }
}

const cancelCreditNoteSchema = z.object({
  creditNoteId: z.string().min(1),
  reason: z.string().min(3, "Give a reason for the cancellation."),
});

export async function cancelCreditNoteAction(input: z.infer<typeof cancelCreditNoteSchema>): Promise<ActionResult> {
  try {
    const user = await requireAccountingIdentity();
    const data = cancelCreditNoteSchema.parse(input);
    await cancelCreditNote({ creditNoteId: data.creditNoteId, reason: data.reason, cancelledById: user.crmUserId, actorId: user.id });
    revalidatePath("/accounting/credit-notes");
    return { ok: true };
  } catch (e) {
    if (e instanceof CreditNoteError) return { ok: false, error: e.message };
    return fail(e);
  }
}

// ---------- Purchase invoicing & supplier payments (Phase 4c) ----------

/** Reads a supplier invoice (OCR) and stores the file, recording nothing yet. */
export async function extractPurchaseInvoiceAction(formData: FormData): Promise<{ ok: true; invoice: ExtractedPurchaseInvoice; fileId: string } | { ok: false; error: string }> {
  try {
    const user = await requireAccountingIdentity();
    const file = formData.get("file");
    if (!(file instanceof File) || file.size === 0) return { ok: false, error: "No file uploaded." };

    try {
      assertUploadAllowed(file);
    } catch (e) {
      if (e instanceof UploadRejected) return { ok: false, error: e.message };
      throw e;
    }

    let extracted: ExtractedPurchaseInvoice;
    try {
      extracted = await extractPurchaseInvoiceFromDocument(file);
    } catch (e) {
      if (e instanceof SarvamVisionError) return { ok: false, error: e.message };
      return { ok: false, error: "Could not read that invoice. Try a clearer scan or a PDF." };
    }

    // Kept even if the user abandons the form — an unattached file is
    // unreachable through /api/documents, so it leaks nothing. Linked to
    // the real invoice row (relatedPurchaseInvoiceId) once one is created.
    const fileId = randomUUID();
    const filePath = await saveDocument(fileId, file.type, Buffer.from(await file.arrayBuffer()));
    const now = new Date().toISOString();
    await db.insert(crmFiles).values({
      id: fileId,
      fileName: file.name,
      filePath,
      mimeType: file.type,
      sizeBytes: file.size,
      category: "ATTACHMENT",
      relatedLeadId: null,
      relatedCustomerId: null,
      relatedQuotationId: null,
      relatedPurchaseInvoiceId: null,
      relatedFieldVisitId: null,
      relatedExpenseId: null,
      uploadedById: user.crmUserId,
      createdAt: now,
    });

    return { ok: true, invoice: extracted, fileId };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Something went wrong" };
  }
}

const purchaseInvoiceLineSchema = z.object({
  description: z.string().min(1),
  quantity: z.coerce.number().positive(),
  unitPrice: z.coerce.number().min(0),
  hsnCode: z.string().optional(),
});

const createPurchaseInvoiceSchema = z.object({
  supplierName: z.string().min(1),
  supplierGstin: z.string().optional(),
  supplierPhone: z.string().optional(),
  invoiceNumber: z.string().min(1),
  invoiceDate: z.string().min(1),
  subtotal: z.coerce.number().min(0),
  taxAmount: z.coerce.number().min(0),
  totalAmount: z.coerce.number().min(0),
  lines: z.array(purchaseInvoiceLineSchema).min(1, "Add at least one line item."),
  purchaseOrderId: z.coerce.number().int().positive().optional(),
  lotId: z.coerce.number().int().positive().optional(),
  itcEligibility: z.enum(["INPUTS", "CAPITAL_GOODS", "INPUT_SERVICES", "INELIGIBLE"]).optional(),
  isReverseCharge: z.boolean().optional(),
  notes: z.string().optional(),
  fileId: z.string().optional(),
});

export async function createPurchaseInvoiceAction(input: z.infer<typeof createPurchaseInvoiceSchema>): Promise<{ ok: true; invoiceId: string } | { ok: false; error: string }> {
  try {
    const user = await requireAccountingIdentity();
    const data = createPurchaseInvoiceSchema.parse(input);

    const result = await createPurchaseInvoice({
      supplierName: data.supplierName,
      supplierGstin: data.supplierGstin || null,
      supplierPhone: data.supplierPhone || null,
      invoiceNumber: data.invoiceNumber,
      invoiceDate: new Date(data.invoiceDate),
      subtotal: data.subtotal,
      taxAmount: data.taxAmount,
      totalAmount: data.totalAmount,
      lines: data.lines,
      purchaseOrderId: data.purchaseOrderId,
      lotId: data.lotId,
      itcEligibility: data.itcEligibility,
      isReverseCharge: data.isReverseCharge,
      notes: data.notes || null,
      createdById: user.crmUserId,
      actorId: user.id,
    });

    if (data.fileId) {
      await db.update(crmFiles).set({ relatedPurchaseInvoiceId: result.invoiceId }).where(eq(crmFiles.id, data.fileId));
    }

    revalidatePath("/accounting/purchase-invoices");
    return { ok: true, invoiceId: result.invoiceId };
  } catch (e) {
    if (e instanceof PurchaseInvoicingError) return { ok: false, error: e.message };
    return { ok: false, error: e instanceof Error ? e.message : "Something went wrong" };
  }
}

const postPurchaseInvoiceSchema = z.object({ invoiceId: z.string().min(1) });

export async function postPurchaseInvoiceAction(input: z.infer<typeof postPurchaseInvoiceSchema>): Promise<ActionResult> {
  try {
    const user = await requireAccountingIdentity();
    const data = postPurchaseInvoiceSchema.parse(input);
    await postPurchaseInvoice({ invoiceId: data.invoiceId, postedById: user.crmUserId, actorId: user.id });
    revalidatePath("/accounting/purchase-invoices");
    revalidatePath(`/accounting/purchase-invoices/${data.invoiceId}`);
    revalidatePath("/accounting/journal");
    return { ok: true };
  } catch (e) {
    if (e instanceof PurchaseInvoicingError) return { ok: false, error: e.message };
    return fail(e);
  }
}

const cancelPurchaseInvoiceSchema = z.object({
  invoiceId: z.string().min(1),
  reason: z.string().min(3, "Give a reason for the cancellation."),
});

export async function cancelPurchaseInvoiceAction(input: z.infer<typeof cancelPurchaseInvoiceSchema>): Promise<ActionResult> {
  try {
    const user = await requireAccountingIdentity();
    const data = cancelPurchaseInvoiceSchema.parse(input);
    await cancelPurchaseInvoice({ invoiceId: data.invoiceId, reason: data.reason, cancelledById: user.crmUserId, actorId: user.id });
    revalidatePath("/accounting/purchase-invoices");
    revalidatePath(`/accounting/purchase-invoices/${data.invoiceId}`);
    return { ok: true };
  } catch (e) {
    if (e instanceof PurchaseInvoicingError) return { ok: false, error: e.message };
    return fail(e);
  }
}

const supplierAllocationSchema = z.object({ invoiceId: z.string().min(1), amount: z.coerce.number().positive() });

const recordSupplierPaymentSchema = z.object({
  supplierId: z.string().min(1),
  paymentDate: z.string().min(1),
  amount: z.coerce.number().positive(),
  method: z.enum(["CASH", "BANK_TRANSFER", "UPI", "CHEQUE", "CARD", "OTHER"]),
  reference: z.string().optional(),
  paymentAccountId: z.string().min(1),
  allocations: z.array(supplierAllocationSchema).default([]),
  notes: z.string().optional(),
  tdsDeducted: z.coerce.number().min(0).optional(),
});

export async function recordSupplierPaymentAction(input: z.infer<typeof recordSupplierPaymentSchema>): Promise<ActionResult> {
  try {
    const user = await requireAccountingIdentity();
    const data = recordSupplierPaymentSchema.parse(input);

    await recordSupplierPayment({
      supplierId: data.supplierId,
      paymentDate: new Date(data.paymentDate),
      amount: data.amount,
      method: data.method,
      reference: data.reference || null,
      paymentAccountId: data.paymentAccountId,
      allocations: data.allocations,
      notes: data.notes || null,
      tdsDeducted: data.tdsDeducted,
      createdById: user.crmUserId,
      actorId: user.id,
    });
    revalidatePath("/accounting/supplier-payments");
    revalidatePath("/accounting/purchase-invoices");
    for (const a of data.allocations) revalidatePath(`/accounting/purchase-invoices/${a.invoiceId}`);
    return { ok: true };
  } catch (e) {
    if (e instanceof SupplierPaymentError) return { ok: false, error: e.message };
    return fail(e);
  }
}

const cancelSupplierPaymentSchema = z.object({
  paymentId: z.string().min(1),
  reason: z.string().min(3, "Give a reason for the cancellation."),
});

export async function cancelSupplierPaymentAction(input: z.infer<typeof cancelSupplierPaymentSchema>): Promise<ActionResult> {
  try {
    const user = await requireAccountingIdentity();
    const data = cancelSupplierPaymentSchema.parse(input);
    await cancelSupplierPayment({ paymentId: data.paymentId, reason: data.reason, cancelledById: user.crmUserId, actorId: user.id });
    revalidatePath("/accounting/supplier-payments");
    revalidatePath("/accounting/purchase-invoices");
    return { ok: true };
  } catch (e) {
    if (e instanceof SupplierPaymentError) return { ok: false, error: e.message };
    return fail(e);
  }
}

const setVendorStateSchema = z.object({
  vendorId: z.number().int().positive(),
  state: z.string().min(1, "State is required."),
});

/**
 * The one gap that blocks posting a newly-captured purchase invoice: a
 * brand-new vendor (auto-created by purchase-invoicing.ts's resolveSupplier)
 * has no `state` on file, and there is no vendor edit screen. Mirrors CRM's
 * own setSupplierStateAction exactly — fills the single field
 * postPurchaseInvoice() actually needs rather than building a full vendor
 * CRUD screen for one field.
 */
export async function setVendorStateAction(input: z.infer<typeof setVendorStateSchema>): Promise<ActionResult> {
  try {
    await requireAccountingIdentity();
    const data = setVendorStateSchema.parse(input);
    await db.update(vendors).set({ state: data.state.trim() }).where(eq(vendors.id, data.vendorId));
    revalidatePath("/accounting/purchase-invoices");
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

// ---------- Expenses (Phase 4d) ----------

const expenseItemSchema = z.object({ description: z.string().min(1), quantity: z.coerce.number().positive(), unitPrice: z.coerce.number().min(0), taxRatePercent: z.coerce.number().min(0).optional() });

const createExpenseSchema = z.object({
  expenseDate: z.string().min(1),
  categoryAccountId: z.string().min(1),
  payeeName: z.string().min(1),
  description: z.string().optional(),
  method: z.enum(["CASH", "BANK_TRANSFER", "UPI", "CHEQUE", "CARD", "OTHER"]),
  paymentAccountId: z.string().min(1),
  amount: z.coerce.number().positive().optional(),
  items: z.array(expenseItemSchema).optional(),
  isGstApplicable: z.boolean().optional(),
  claimInputCredit: z.boolean().optional(),
  transportAmount: z.coerce.number().min(0).optional(),
});

export async function createExpenseAction(input: z.infer<typeof createExpenseSchema>): Promise<{ ok: true; expenseId: string } | { ok: false; error: string }> {
  try {
    const user = await requireAccountingIdentity();
    const data = createExpenseSchema.parse(input);
    const result = await createExpense({
      expenseDate: new Date(data.expenseDate),
      categoryAccountId: data.categoryAccountId,
      payeeName: data.payeeName,
      description: data.description || null,
      method: data.method,
      paymentAccountId: data.paymentAccountId,
      amount: data.amount,
      items: data.items,
      isGstApplicable: data.isGstApplicable,
      claimInputCredit: data.claimInputCredit,
      transportAmount: data.transportAmount,
      createdById: user.crmUserId,
      actorId: user.id,
    });
    revalidatePath("/accounting/expenses");
    return { ok: true, expenseId: result.expenseId };
  } catch (e) {
    if (e instanceof ExpenseError) return { ok: false, error: e.message };
    return { ok: false, error: e instanceof Error ? e.message : "Something went wrong" };
  }
}

const expenseIdSchema = z.object({ expenseId: z.string().min(1) });

export async function approveExpenseAction(input: z.infer<typeof expenseIdSchema>): Promise<ActionResult> {
  try {
    const user = await requireAccountingIdentity();
    const data = expenseIdSchema.parse(input);
    await approveExpense({ expenseId: data.expenseId, approvedById: user.crmUserId, actorId: user.id });
    revalidatePath("/accounting/expenses");
    revalidatePath(`/accounting/expenses/${data.expenseId}`);
    revalidatePath("/accounting/journal");
    return { ok: true };
  } catch (e) {
    if (e instanceof ExpenseError) return { ok: false, error: e.message };
    return fail(e);
  }
}

const rejectExpenseSchema = z.object({ expenseId: z.string().min(1), reason: z.string().min(3, "Give a reason.") });

export async function rejectExpenseAction(input: z.infer<typeof rejectExpenseSchema>): Promise<ActionResult> {
  try {
    const user = await requireAccountingIdentity();
    const data = rejectExpenseSchema.parse(input);
    await rejectExpense({ expenseId: data.expenseId, reason: data.reason, rejectedById: user.crmUserId, actorId: user.id });
    revalidatePath("/accounting/expenses");
    revalidatePath(`/accounting/expenses/${data.expenseId}`);
    return { ok: true };
  } catch (e) {
    if (e instanceof ExpenseError) return { ok: false, error: e.message };
    return fail(e);
  }
}

const cancelExpenseSchema = z.object({ expenseId: z.string().min(1), reason: z.string().min(3, "Give a reason for the cancellation.") });

export async function cancelExpenseAction(input: z.infer<typeof cancelExpenseSchema>): Promise<ActionResult> {
  try {
    const user = await requireAccountingIdentity();
    const data = cancelExpenseSchema.parse(input);
    await cancelExpense({ expenseId: data.expenseId, reason: data.reason, cancelledById: user.crmUserId, actorId: user.id });
    revalidatePath("/accounting/expenses");
    revalidatePath(`/accounting/expenses/${data.expenseId}`);
    return { ok: true };
  } catch (e) {
    if (e instanceof ExpenseError) return { ok: false, error: e.message };
    return fail(e);
  }
}

// ---------- Other income (Phase 4d) ----------

const otherIncomeItemSchema = z.object({ description: z.string().min(1), quantity: z.coerce.number().positive(), unitPrice: z.coerce.number().min(0), taxRatePercent: z.coerce.number().min(0).optional() });

const createOtherIncomeSchema = z.object({
  incomeDate: z.string().min(1),
  categoryAccountId: z.string().min(1),
  payerName: z.string().min(1),
  description: z.string().optional(),
  method: z.enum(["CASH", "BANK_TRANSFER", "UPI", "CHEQUE", "CARD", "OTHER"]),
  depositAccountId: z.string().min(1),
  amount: z.coerce.number().positive().optional(),
  items: z.array(otherIncomeItemSchema).optional(),
  isGstApplicable: z.boolean().optional(),
});

export async function createOtherIncomeAction(input: z.infer<typeof createOtherIncomeSchema>): Promise<{ ok: true; otherIncomeId: string } | { ok: false; error: string }> {
  try {
    const user = await requireAccountingIdentity();
    const data = createOtherIncomeSchema.parse(input);
    const result = await createOtherIncome({
      incomeDate: new Date(data.incomeDate),
      categoryAccountId: data.categoryAccountId,
      payerName: data.payerName,
      description: data.description || null,
      method: data.method,
      depositAccountId: data.depositAccountId,
      amount: data.amount,
      items: data.items,
      isGstApplicable: data.isGstApplicable,
      createdById: user.crmUserId,
      actorId: user.id,
    });
    revalidatePath("/accounting/other-income");
    return { ok: true, otherIncomeId: result.otherIncomeId };
  } catch (e) {
    if (e instanceof OtherIncomeError) return { ok: false, error: e.message };
    return { ok: false, error: e instanceof Error ? e.message : "Something went wrong" };
  }
}

const otherIncomeIdSchema = z.object({ otherIncomeId: z.string().min(1) });

export async function approveOtherIncomeAction(input: z.infer<typeof otherIncomeIdSchema>): Promise<ActionResult> {
  try {
    const user = await requireAccountingIdentity();
    const data = otherIncomeIdSchema.parse(input);
    await approveOtherIncome({ otherIncomeId: data.otherIncomeId, approvedById: user.crmUserId, actorId: user.id });
    revalidatePath("/accounting/other-income");
    revalidatePath(`/accounting/other-income/${data.otherIncomeId}`);
    revalidatePath("/accounting/journal");
    return { ok: true };
  } catch (e) {
    if (e instanceof OtherIncomeError) return { ok: false, error: e.message };
    return fail(e);
  }
}

const rejectOtherIncomeSchema = z.object({ otherIncomeId: z.string().min(1), reason: z.string().min(3, "Give a reason.") });

export async function rejectOtherIncomeAction(input: z.infer<typeof rejectOtherIncomeSchema>): Promise<ActionResult> {
  try {
    const user = await requireAccountingIdentity();
    const data = rejectOtherIncomeSchema.parse(input);
    await rejectOtherIncome({ otherIncomeId: data.otherIncomeId, reason: data.reason, rejectedById: user.crmUserId, actorId: user.id });
    revalidatePath("/accounting/other-income");
    revalidatePath(`/accounting/other-income/${data.otherIncomeId}`);
    return { ok: true };
  } catch (e) {
    if (e instanceof OtherIncomeError) return { ok: false, error: e.message };
    return fail(e);
  }
}

const cancelOtherIncomeSchema = z.object({ otherIncomeId: z.string().min(1), reason: z.string().min(3, "Give a reason for the cancellation.") });

export async function cancelOtherIncomeAction(input: z.infer<typeof cancelOtherIncomeSchema>): Promise<ActionResult> {
  try {
    const user = await requireAccountingIdentity();
    const data = cancelOtherIncomeSchema.parse(input);
    await cancelOtherIncome({ otherIncomeId: data.otherIncomeId, reason: data.reason, cancelledById: user.crmUserId, actorId: user.id });
    revalidatePath("/accounting/other-income");
    revalidatePath(`/accounting/other-income/${data.otherIncomeId}`);
    return { ok: true };
  } catch (e) {
    if (e instanceof OtherIncomeError) return { ok: false, error: e.message };
    return fail(e);
  }
}

// ---------- Bank accounts (Phase 4d) ----------

const createBankAccountSchema = z.object({
  displayName: z.string().min(1),
  bankName: z.string().optional(),
  branch: z.string().optional(),
  accountNumber: z.string().optional(),
  ifsc: z.string().optional(),
  accountHolderName: z.string().optional(),
  upiId: z.string().optional(),
  isOverdraft: z.boolean().optional(),
  printOnInvoice: z.boolean().optional(),
  openingBalance: z.coerce.number().optional(),
  openingDate: z.string().optional(),
  existingLedgerAccountId: z.string().optional(),
});

export async function createBankAccountAction(input: z.infer<typeof createBankAccountSchema>): Promise<{ ok: true; bankAccountId: string } | { ok: false; error: string }> {
  try {
    const user = await requireAccountingIdentity();
    const data = createBankAccountSchema.parse(input);
    const result = await createBankAccount({
      displayName: data.displayName,
      bankName: data.bankName || null,
      branch: data.branch || null,
      accountNumber: data.accountNumber || null,
      ifsc: data.ifsc || null,
      accountHolderName: data.accountHolderName || null,
      upiId: data.upiId || null,
      isOverdraft: data.isOverdraft,
      printOnInvoice: data.printOnInvoice,
      openingBalance: data.openingBalance,
      openingDate: data.openingDate ? new Date(data.openingDate) : null,
      existingLedgerAccountId: data.existingLedgerAccountId || null,
      createdById: user.crmUserId,
      actorId: user.id,
    });
    revalidatePath("/accounting/bank-accounts");
    return { ok: true, bankAccountId: result.bankAccountId };
  } catch (e) {
    if (e instanceof BankAccountError) return { ok: false, error: e.message };
    return { ok: false, error: e instanceof Error ? e.message : "Something went wrong" };
  }
}

const updateBankAccountDetailsSchema = z.object({
  bankAccountId: z.string().min(1),
  displayName: z.string().min(1),
  bankName: z.string().optional(),
  branch: z.string().optional(),
  accountNumber: z.string().optional(),
  ifsc: z.string().optional(),
  accountHolderName: z.string().optional(),
  upiId: z.string().optional(),
  isOverdraft: z.boolean().optional(),
  printOnInvoice: z.boolean().optional(),
});

export async function updateBankAccountDetailsAction(input: z.infer<typeof updateBankAccountDetailsSchema>): Promise<ActionResult> {
  try {
    const user = await requireAccountingIdentity();
    const data = updateBankAccountDetailsSchema.parse(input);
    await updateBankAccountDetails({ ...data, updatedById: user.crmUserId, actorId: user.id });
    revalidatePath("/accounting/bank-accounts");
    return { ok: true };
  } catch (e) {
    if (e instanceof BankAccountError) return { ok: false, error: e.message };
    return fail(e);
  }
}

const changeOpeningBalanceSchema = z.object({
  bankAccountId: z.string().min(1),
  openingBalance: z.coerce.number(),
  openingDate: z.string().min(1),
  reason: z.string().min(3, "Give a reason."),
});

export async function changeOpeningBalanceAction(input: z.infer<typeof changeOpeningBalanceSchema>): Promise<ActionResult> {
  try {
    const user = await requireAccountingIdentity();
    const data = changeOpeningBalanceSchema.parse(input);
    await changeOpeningBalance({ bankAccountId: data.bankAccountId, openingBalance: data.openingBalance, openingDate: new Date(data.openingDate), reason: data.reason, changedById: user.crmUserId, actorId: user.id });
    revalidatePath("/accounting/bank-accounts");
    return { ok: true };
  } catch (e) {
    if (e instanceof BankAccountError) return { ok: false, error: e.message };
    return fail(e);
  }
}

const setBankAccountActiveSchema = z.object({ bankAccountId: z.string().min(1), isActive: z.boolean() });

export async function setBankAccountActiveAction(input: z.infer<typeof setBankAccountActiveSchema>): Promise<ActionResult> {
  try {
    const user = await requireAccountingIdentity();
    const data = setBankAccountActiveSchema.parse(input);
    await setBankAccountActive({ ...data, changedById: user.crmUserId, actorId: user.id });
    revalidatePath("/accounting/bank-accounts");
    return { ok: true };
  } catch (e) {
    if (e instanceof BankAccountError) return { ok: false, error: e.message };
    return fail(e);
  }
}

// ---------- Cheques (Phase 4d) ----------

const transferChequeSchema = z.object({ chequeId: z.string().min(1), bankLedgerAccountId: z.string().min(1), transferDate: z.string().min(1) });

export async function transferChequeAction(input: z.infer<typeof transferChequeSchema>): Promise<ActionResult> {
  try {
    const user = await requireAccountingIdentity();
    const data = transferChequeSchema.parse(input);
    await transferCheque({ chequeId: data.chequeId, bankLedgerAccountId: data.bankLedgerAccountId, transferDate: new Date(data.transferDate), postedById: user.crmUserId, actorId: user.id });
    revalidatePath("/accounting/cheques");
    revalidatePath("/accounting/journal");
    return { ok: true };
  } catch (e) {
    if (e instanceof ChequeError) return { ok: false, error: e.message };
    return fail(e);
  }
}

const reopenChequeSchema = z.object({ chequeId: z.string().min(1), reason: z.string().min(3, "Give a reason.") });

export async function reopenChequeAction(input: z.infer<typeof reopenChequeSchema>): Promise<ActionResult> {
  try {
    const user = await requireAccountingIdentity();
    const data = reopenChequeSchema.parse(input);
    await reopenCheque({ chequeId: data.chequeId, reason: data.reason, postedById: user.crmUserId, actorId: user.id });
    revalidatePath("/accounting/cheques");
    return { ok: true };
  } catch (e) {
    if (e instanceof ChequeError) return { ok: false, error: e.message };
    return fail(e);
  }
}

// ---------- Cash/bank catch-all (Phase 4d) ----------

const createCashBankTransactionSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("DEPOSIT"), txnDate: z.string().min(1), amount: z.coerce.number().positive(), bankAccountId: z.string().min(1), reference: z.string().optional(), notes: z.string().optional() }),
  z.object({ type: z.literal("WITHDRAWAL"), txnDate: z.string().min(1), amount: z.coerce.number().positive(), bankAccountId: z.string().min(1), reference: z.string().optional(), notes: z.string().optional() }),
  z.object({ type: z.literal("TRANSFER"), txnDate: z.string().min(1), amount: z.coerce.number().positive(), fromAccountId: z.string().min(1), toAccountId: z.string().min(1), reference: z.string().optional(), notes: z.string().optional() }),
  z.object({ type: z.literal("BANK_CHARGE"), txnDate: z.string().min(1), amount: z.coerce.number().positive(), bankAccountId: z.string().min(1), expenseAccountId: z.string().min(1), reference: z.string().optional(), notes: z.string().optional() }),
  z.object({ type: z.literal("INTEREST_INCOME"), txnDate: z.string().min(1), amount: z.coerce.number().positive(), bankAccountId: z.string().min(1), incomeAccountId: z.string().min(1), reference: z.string().optional(), notes: z.string().optional() }),
  z.object({ type: z.literal("CASH_ADJUSTMENT"), txnDate: z.string().min(1), amount: z.coerce.number().positive(), direction: z.enum(["SHORTAGE", "OVERAGE"]), adjustmentAccountId: z.string().optional(), reference: z.string().optional(), notes: z.string().optional() }),
  z.object({ type: z.literal("BANK_ADJ_INCREASE"), txnDate: z.string().min(1), amount: z.coerce.number().positive(), bankAccountId: z.string().min(1), reference: z.string().optional(), notes: z.string().optional() }),
  z.object({ type: z.literal("BANK_ADJ_DECREASE"), txnDate: z.string().min(1), amount: z.coerce.number().positive(), bankAccountId: z.string().min(1), reference: z.string().optional(), notes: z.string().optional() }),
]);

export async function createCashBankTransactionAction(input: z.infer<typeof createCashBankTransactionSchema>): Promise<{ ok: true; transactionId: string } | { ok: false; error: string }> {
  try {
    const user = await requireAccountingIdentity();
    const data = createCashBankTransactionSchema.parse(input);
    const base = { txnDate: new Date(data.txnDate), amount: data.amount, reference: data.reference || null, notes: data.notes || null, createdById: user.crmUserId, actorId: user.id };

    let result: { transactionId: string };
    switch (data.type) {
      case "DEPOSIT":
      case "WITHDRAWAL":
        result = await createCashBankTransaction({ ...base, type: data.type, bankAccountId: data.bankAccountId });
        break;
      case "TRANSFER":
        result = await createCashBankTransaction({ ...base, type: "TRANSFER", fromAccountId: data.fromAccountId, toAccountId: data.toAccountId });
        break;
      case "BANK_CHARGE":
        result = await createCashBankTransaction({ ...base, type: "BANK_CHARGE", bankAccountId: data.bankAccountId, expenseAccountId: data.expenseAccountId });
        break;
      case "INTEREST_INCOME":
        result = await createCashBankTransaction({ ...base, type: "INTEREST_INCOME", bankAccountId: data.bankAccountId, incomeAccountId: data.incomeAccountId });
        break;
      case "CASH_ADJUSTMENT":
        result = await createCashBankTransaction({ ...base, type: "CASH_ADJUSTMENT", direction: data.direction, adjustmentAccountId: data.adjustmentAccountId || null });
        break;
      case "BANK_ADJ_INCREASE":
      case "BANK_ADJ_DECREASE":
        result = await createCashBankTransaction({ ...base, type: data.type, bankAccountId: data.bankAccountId });
        break;
    }

    revalidatePath("/accounting/cash-bank");
    return { ok: true, transactionId: result.transactionId };
  } catch (e) {
    if (e instanceof CashBankError) return { ok: false, error: e.message };
    return { ok: false, error: e instanceof Error ? e.message : "Something went wrong" };
  }
}

const cancelCashBankTransactionSchema = z.object({ transactionId: z.string().min(1), reason: z.string().min(3, "Give a reason for the cancellation.") });

export async function cancelCashBankTransactionAction(input: z.infer<typeof cancelCashBankTransactionSchema>): Promise<ActionResult> {
  try {
    const user = await requireAccountingIdentity();
    const data = cancelCashBankTransactionSchema.parse(input);
    await cancelCashBankTransaction({ ...data, cancelledById: user.crmUserId, actorId: user.id });
    revalidatePath("/accounting/cash-bank");
    return { ok: true };
  } catch (e) {
    if (e instanceof CashBankError) return { ok: false, error: e.message };
    return fail(e);
  }
}

// ---------- Bank reconciliation (Phase 4d) ----------

const statementRowSchema = z.object({ txnDate: z.string().min(1), description: z.string().min(1), reference: z.string().optional(), withdrawal: z.coerce.number().min(0), deposit: z.coerce.number().min(0) });

const importBankStatementSchema = z.object({ bankAccountId: z.string().min(1), rows: z.array(statementRowSchema).min(1) });

export async function importBankStatementAction(input: z.infer<typeof importBankStatementSchema>): Promise<{ ok: true; importBatch: string; imported: number; autoMatched: number } | { ok: false; error: string }> {
  try {
    const user = await requireAccountingIdentity();
    const data = importBankStatementSchema.parse(input);
    const result = await importBankStatement({
      bankAccountId: data.bankAccountId,
      rows: data.rows.map((r) => ({ txnDate: new Date(r.txnDate), description: r.description, reference: r.reference || null, withdrawal: r.withdrawal, deposit: r.deposit })),
      createdById: user.crmUserId,
      actorId: user.id,
    });
    revalidatePath("/accounting/bank-reconciliation");
    return { ok: true, ...result };
  } catch (e) {
    if (e instanceof ReconciliationError) return { ok: false, error: e.message };
    return { ok: false, error: e instanceof Error ? e.message : "Something went wrong" };
  }
}

const statementLineIdSchema = z.object({ statementLineId: z.string().min(1) });

export async function matchStatementLineAction(input: z.infer<typeof statementLineIdSchema> & { journalLineId: string }): Promise<ActionResult> {
  try {
    const user = await requireAccountingIdentity();
    const data = z.object({ statementLineId: z.string().min(1), journalLineId: z.string().min(1) }).parse(input);
    await matchStatementLine({ ...data, matchedById: user.crmUserId, actorId: user.id });
    revalidatePath("/accounting/bank-reconciliation");
    return { ok: true };
  } catch (e) {
    if (e instanceof ReconciliationError) return { ok: false, error: e.message };
    return fail(e);
  }
}

export async function unmatchStatementLineAction(input: z.infer<typeof statementLineIdSchema>): Promise<ActionResult> {
  try {
    const user = await requireAccountingIdentity();
    const data = statementLineIdSchema.parse(input);
    await unmatchStatementLine({ statementLineId: data.statementLineId, unmatchedById: user.crmUserId, actorId: user.id });
    revalidatePath("/accounting/bank-reconciliation");
    return { ok: true };
  } catch (e) {
    if (e instanceof ReconciliationError) return { ok: false, error: e.message };
    return fail(e);
  }
}

export async function ignoreStatementLineAction(input: z.infer<typeof statementLineIdSchema>): Promise<ActionResult> {
  try {
    const user = await requireAccountingIdentity();
    const data = statementLineIdSchema.parse(input);
    await ignoreStatementLine({ statementLineId: data.statementLineId, ignoredById: user.crmUserId, actorId: user.id });
    revalidatePath("/accounting/bank-reconciliation");
    return { ok: true };
  } catch (e) {
    if (e instanceof ReconciliationError) return { ok: false, error: e.message };
    return fail(e);
  }
}

export async function restoreStatementLineAction(input: z.infer<typeof statementLineIdSchema>): Promise<ActionResult> {
  try {
    const user = await requireAccountingIdentity();
    const data = statementLineIdSchema.parse(input);
    await restoreStatementLine({ statementLineId: data.statementLineId, restoredById: user.crmUserId, actorId: user.id });
    revalidatePath("/accounting/bank-reconciliation");
    return { ok: true };
  } catch (e) {
    if (e instanceof ReconciliationError) return { ok: false, error: e.message };
    return fail(e);
  }
}

const createTxnFromStatementLineSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("BANK_CHARGE"), statementLineId: z.string().min(1), expenseAccountId: z.string().min(1) }),
  z.object({ type: z.literal("INTEREST_INCOME"), statementLineId: z.string().min(1), incomeAccountId: z.string().min(1) }),
]);

export async function createTransactionFromStatementLineAction(input: z.infer<typeof createTxnFromStatementLineSchema>): Promise<ActionResult> {
  try {
    const user = await requireAccountingIdentity();
    const data = createTxnFromStatementLineSchema.parse(input);
    await createTransactionFromStatementLine({ ...data, createdById: user.crmUserId, actorId: user.id });
    revalidatePath("/accounting/bank-reconciliation");
    return { ok: true };
  } catch (e) {
    if (e instanceof ReconciliationError) return { ok: false, error: e.message };
    return fail(e);
  }
}

// ---------- Loans (Phase 4e) ----------

const createLoanSchema = z.object({
  lenderName: z.string().min(1),
  lenderReference: z.string().optional(),
  disbursedToAccountId: z.string().min(1),
  principal: z.coerce.number().positive(),
  annualRatePercent: z.coerce.number().min(0),
  tenureMonths: z.coerce.number().int().positive(),
  startDate: z.string().min(1),
  emiAmount: z.coerce.number().positive(),
  notes: z.string().optional(),
});

export async function createLoanAction(input: z.infer<typeof createLoanSchema>): Promise<{ ok: true; loanId: string } | { ok: false; error: string }> {
  try {
    const user = await requireAccountingIdentity();
    const data = createLoanSchema.parse(input);
    const result = await createLoan({
      lenderName: data.lenderName,
      lenderReference: data.lenderReference || null,
      disbursedToAccountId: data.disbursedToAccountId,
      principal: data.principal,
      annualRatePercent: data.annualRatePercent,
      tenureMonths: data.tenureMonths,
      startDate: new Date(data.startDate),
      emiAmount: data.emiAmount,
      notes: data.notes || null,
      createdById: user.crmUserId,
      actorId: user.id,
    });
    revalidatePath("/accounting/loans");
    return { ok: true, loanId: result.loanId };
  } catch (e) {
    if (e instanceof LoanError) return { ok: false, error: e.message };
    return { ok: false, error: e instanceof Error ? e.message : "Something went wrong" };
  }
}

const recordLoanRepaymentSchema = z.object({
  loanId: z.string().min(1),
  installmentNumber: z.coerce.number().int().positive(),
  paidDate: z.string().min(1),
  paidFromAccountId: z.string().min(1),
});

export async function recordLoanRepaymentAction(input: z.infer<typeof recordLoanRepaymentSchema>): Promise<ActionResult> {
  try {
    const user = await requireAccountingIdentity();
    const data = recordLoanRepaymentSchema.parse(input);
    await recordLoanRepayment({
      loanId: data.loanId,
      installmentNumber: data.installmentNumber,
      paidDate: new Date(data.paidDate),
      paidFromAccountId: data.paidFromAccountId,
      createdById: user.crmUserId,
      actorId: user.id,
    });
    revalidatePath(`/accounting/loans/${data.loanId}`);
    revalidatePath("/accounting/journal");
    return { ok: true };
  } catch (e) {
    if (e instanceof LoanError) return { ok: false, error: e.message };
    return fail(e);
  }
}

const cancelLoanRepaymentSchema = z.object({ repaymentId: z.string().min(1), loanId: z.string().min(1), reason: z.string().min(3, "Give a reason.") });

export async function cancelLoanRepaymentAction(input: z.infer<typeof cancelLoanRepaymentSchema>): Promise<ActionResult> {
  try {
    const user = await requireAccountingIdentity();
    const data = cancelLoanRepaymentSchema.parse(input);
    await cancelLoanRepayment({ repaymentId: data.repaymentId, reason: data.reason, cancelledById: user.crmUserId, actorId: user.id });
    revalidatePath(`/accounting/loans/${data.loanId}`);
    return { ok: true };
  } catch (e) {
    if (e instanceof LoanError) return { ok: false, error: e.message };
    return fail(e);
  }
}

const recordLoanFeeSchema = z.object({
  loanId: z.string().min(1),
  type: z.enum(["PROCESSING_FEE", "CHARGES"]),
  txnDate: z.string().min(1),
  amount: z.coerce.number().positive(),
  paymentAccountId: z.string().min(1),
  notes: z.string().optional(),
});

export async function recordLoanFeeAction(input: z.infer<typeof recordLoanFeeSchema>): Promise<ActionResult> {
  try {
    const user = await requireAccountingIdentity();
    const data = recordLoanFeeSchema.parse(input);
    await recordLoanFee({
      loanId: data.loanId,
      type: data.type,
      txnDate: new Date(data.txnDate),
      amount: data.amount,
      paymentAccountId: data.paymentAccountId,
      notes: data.notes || null,
      createdById: user.crmUserId,
      actorId: user.id,
    });
    revalidatePath(`/accounting/loans/${data.loanId}`);
    revalidatePath("/accounting/journal");
    return { ok: true };
  } catch (e) {
    if (e instanceof LoanError) return { ok: false, error: e.message };
    return fail(e);
  }
}

const recordLoanTopUpSchema = z.object({
  loanId: z.string().min(1),
  txnDate: z.string().min(1),
  amount: z.coerce.number().positive(),
  receivingAccountId: z.string().min(1),
  notes: z.string().optional(),
});

export async function recordLoanTopUpAction(input: z.infer<typeof recordLoanTopUpSchema>): Promise<ActionResult> {
  try {
    const user = await requireAccountingIdentity();
    const data = recordLoanTopUpSchema.parse(input);
    await recordLoanTopUp({
      loanId: data.loanId,
      txnDate: new Date(data.txnDate),
      amount: data.amount,
      receivingAccountId: data.receivingAccountId,
      notes: data.notes || null,
      createdById: user.crmUserId,
      actorId: user.id,
    });
    revalidatePath(`/accounting/loans/${data.loanId}`);
    revalidatePath("/accounting/journal");
    return { ok: true };
  } catch (e) {
    if (e instanceof LoanError) return { ok: false, error: e.message };
    return fail(e);
  }
}

const cancelLoanTransactionSchema = z.object({ loanTransactionId: z.string().min(1), loanId: z.string().min(1), reason: z.string().min(3, "Give a reason.") });

export async function cancelLoanTransactionAction(input: z.infer<typeof cancelLoanTransactionSchema>): Promise<ActionResult> {
  try {
    const user = await requireAccountingIdentity();
    const data = cancelLoanTransactionSchema.parse(input);
    await cancelLoanTransaction({ loanTransactionId: data.loanTransactionId, reason: data.reason, cancelledById: user.crmUserId, actorId: user.id });
    revalidatePath(`/accounting/loans/${data.loanId}`);
    return { ok: true };
  } catch (e) {
    if (e instanceof LoanError) return { ok: false, error: e.message };
    return fail(e);
  }
}

const cancelLoanSchema = z.object({ loanId: z.string().min(1), reason: z.string().min(3, "Give a reason for the cancellation.") });

export async function cancelLoanAction(input: z.infer<typeof cancelLoanSchema>): Promise<ActionResult> {
  try {
    const user = await requireAccountingIdentity();
    const data = cancelLoanSchema.parse(input);
    await cancelLoan({ loanId: data.loanId, reason: data.reason, cancelledById: user.crmUserId, actorId: user.id });
    revalidatePath("/accounting/loans");
    revalidatePath(`/accounting/loans/${data.loanId}`);
    return { ok: true };
  } catch (e) {
    if (e instanceof LoanError) return { ok: false, error: e.message };
    return fail(e);
  }
}

// ---------- Fixed assets (Phase 4e) ----------

const createFixedAssetSchema = z
  .object({
    name: z.string().min(1),
    assetAccountId: z.string().min(1),
    purchaseDate: z.string().min(1),
    cost: z.coerce.number().positive(),
    depreciationRatePercent: z.coerce.number().min(0).max(100),
    salvageValue: z.coerce.number().min(0).optional(),
    paidFromAccountId: z.string().optional(),
    sourcePurchaseInvoiceId: z.string().optional(),
  })
  .refine((d) => !!d.paidFromAccountId !== !!d.sourcePurchaseInvoiceId, { message: "Provide exactly one of a payment account or a source purchase invoice." });

export async function createFixedAssetAction(input: z.infer<typeof createFixedAssetSchema>): Promise<{ ok: true; fixedAssetId: string } | { ok: false; error: string }> {
  try {
    const user = await requireAccountingIdentity();
    const data = createFixedAssetSchema.parse(input);
    const result = await createFixedAsset({
      name: data.name,
      assetAccountId: data.assetAccountId,
      purchaseDate: new Date(data.purchaseDate),
      cost: data.cost,
      depreciationRatePercent: data.depreciationRatePercent,
      salvageValue: data.salvageValue,
      paidFromAccountId: data.paidFromAccountId,
      sourcePurchaseInvoiceId: data.sourcePurchaseInvoiceId,
      createdById: user.crmUserId,
      actorId: user.id,
    });
    revalidatePath("/accounting/fixed-assets");
    return { ok: true, fixedAssetId: result.fixedAssetId };
  } catch (e) {
    if (e instanceof FixedAssetError) return { ok: false, error: e.message };
    return { ok: false, error: e instanceof Error ? e.message : "Something went wrong" };
  }
}

const postDepreciationSchema = z.object({ fixedAssetId: z.string().min(1), financialYear: z.coerce.number().int(), runDate: z.string().min(1) });

export async function postDepreciationAction(input: z.infer<typeof postDepreciationSchema>): Promise<ActionResult> {
  try {
    const user = await requireAccountingIdentity();
    const data = postDepreciationSchema.parse(input);
    await postDepreciation({ fixedAssetId: data.fixedAssetId, financialYear: data.financialYear, runDate: new Date(data.runDate), createdById: user.crmUserId, actorId: user.id });
    revalidatePath(`/accounting/fixed-assets/${data.fixedAssetId}`);
    revalidatePath("/accounting/journal");
    return { ok: true };
  } catch (e) {
    if (e instanceof FixedAssetError) return { ok: false, error: e.message };
    return fail(e);
  }
}

const disposeFixedAssetSchema = z.object({
  fixedAssetId: z.string().min(1),
  disposalDate: z.string().min(1),
  proceeds: z.coerce.number().min(0),
  proceedsAccountId: z.string().optional(),
  notes: z.string().optional(),
});

export async function disposeFixedAssetAction(input: z.infer<typeof disposeFixedAssetSchema>): Promise<ActionResult> {
  try {
    const user = await requireAccountingIdentity();
    const data = disposeFixedAssetSchema.parse(input);
    await disposeFixedAsset({
      fixedAssetId: data.fixedAssetId,
      disposalDate: new Date(data.disposalDate),
      proceeds: data.proceeds,
      proceedsAccountId: data.proceedsAccountId,
      notes: data.notes || null,
      createdById: user.crmUserId,
      actorId: user.id,
    });
    revalidatePath("/accounting/fixed-assets");
    revalidatePath(`/accounting/fixed-assets/${data.fixedAssetId}`);
    return { ok: true };
  } catch (e) {
    if (e instanceof FixedAssetError) return { ok: false, error: e.message };
    return fail(e);
  }
}

const cancelDepreciationEntrySchema = z.object({ depreciationEntryId: z.string().min(1), fixedAssetId: z.string().min(1), reason: z.string().min(3, "Give a reason.") });

export async function cancelDepreciationEntryAction(input: z.infer<typeof cancelDepreciationEntrySchema>): Promise<ActionResult> {
  try {
    const user = await requireAccountingIdentity();
    const data = cancelDepreciationEntrySchema.parse(input);
    await cancelDepreciationEntry({ depreciationEntryId: data.depreciationEntryId, reason: data.reason, cancelledById: user.crmUserId, actorId: user.id });
    revalidatePath(`/accounting/fixed-assets/${data.fixedAssetId}`);
    return { ok: true };
  } catch (e) {
    if (e instanceof FixedAssetError) return { ok: false, error: e.message };
    return fail(e);
  }
}

const cancelFixedAssetSchema = z.object({ fixedAssetId: z.string().min(1), reason: z.string().min(3, "Give a reason for the cancellation.") });

export async function cancelFixedAssetAction(input: z.infer<typeof cancelFixedAssetSchema>): Promise<ActionResult> {
  try {
    const user = await requireAccountingIdentity();
    const data = cancelFixedAssetSchema.parse(input);
    await cancelFixedAsset({ fixedAssetId: data.fixedAssetId, reason: data.reason, cancelledById: user.crmUserId, actorId: user.id });
    revalidatePath("/accounting/fixed-assets");
    revalidatePath(`/accounting/fixed-assets/${data.fixedAssetId}`);
    return { ok: true };
  } catch (e) {
    if (e instanceof FixedAssetError) return { ok: false, error: e.message };
    return fail(e);
  }
}

// ---------- Stock valuation (Phase 4e) ----------

const stockValuationLineSchema = z.object({
  productId: z.string().min(1),
  quantityOnHand: z.coerce.number().min(0).optional(),
  unitCost: z.coerce.number().min(0).optional(),
});

const createStockValuationSchema = z.object({
  periodId: z.string().min(1),
  valuationDate: z.string().min(1),
  lines: z.array(stockValuationLineSchema).min(1, "Add at least one product line."),
  notes: z.string().optional(),
});

export async function createStockValuationAction(input: z.infer<typeof createStockValuationSchema>): Promise<{ ok: true; valuationId: string } | { ok: false; error: string }> {
  try {
    const user = await requireAccountingIdentity();
    const data = createStockValuationSchema.parse(input);
    const result = await createStockValuation({
      periodId: data.periodId,
      valuationDate: new Date(data.valuationDate),
      lines: data.lines.map((l) => ({ productId: l.productId, quantityOnHand: l.quantityOnHand, unitCost: l.unitCost })),
      notes: data.notes || null,
      createdById: user.crmUserId,
      actorId: user.id,
    });
    revalidatePath("/accounting/stock-valuation");
    return { ok: true, valuationId: result.valuationId };
  } catch (e) {
    if (e instanceof StockValuationError) return { ok: false, error: e.message };
    return { ok: false, error: e instanceof Error ? e.message : "Something went wrong" };
  }
}

const valuationIdSchema = z.object({ valuationId: z.string().min(1) });

export async function deleteStockValuationDraftAction(input: z.infer<typeof valuationIdSchema>): Promise<ActionResult> {
  try {
    const user = await requireAccountingIdentity();
    const data = valuationIdSchema.parse(input);
    await deleteStockValuationDraft({ valuationId: data.valuationId, deletedById: user.crmUserId, actorId: user.id });
    revalidatePath("/accounting/stock-valuation");
    return { ok: true };
  } catch (e) {
    if (e instanceof StockValuationError) return { ok: false, error: e.message };
    return fail(e);
  }
}

export async function postStockValuationAction(input: z.infer<typeof valuationIdSchema>): Promise<ActionResult> {
  try {
    const user = await requireAccountingIdentity();
    const data = valuationIdSchema.parse(input);
    await postStockValuation({ valuationId: data.valuationId, postedById: user.crmUserId, actorId: user.id });
    revalidatePath("/accounting/stock-valuation");
    revalidatePath(`/accounting/stock-valuation/${data.valuationId}`);
    revalidatePath("/accounting/journal");
    return { ok: true };
  } catch (e) {
    if (e instanceof StockValuationError) return { ok: false, error: e.message };
    return fail(e);
  }
}

const cancelStockValuationSchema = z.object({ valuationId: z.string().min(1), reason: z.string().min(3, "Give a reason for the cancellation.") });

export async function cancelStockValuationAction(input: z.infer<typeof cancelStockValuationSchema>): Promise<ActionResult> {
  try {
    const user = await requireAccountingIdentity();
    const data = cancelStockValuationSchema.parse(input);
    await cancelStockValuation({ valuationId: data.valuationId, reason: data.reason, cancelledById: user.crmUserId, actorId: user.id });
    revalidatePath("/accounting/stock-valuation");
    revalidatePath(`/accounting/stock-valuation/${data.valuationId}`);
    return { ok: true };
  } catch (e) {
    if (e instanceof StockValuationError) return { ok: false, error: e.message };
    return fail(e);
  }
}

// ---------- Custom Report (Phase 4f part 4) ----------

const saveCustomReportSchema = z.object({
  name: z.string().min(1, "Give this report a name."),
  columns: z.array(z.string()).min(1, "Pick at least one column."),
  transactionTypes: z.array(z.string()).optional(),
  partyContains: z.string().optional(),
  minAmount: z.string().optional(),
  maxAmount: z.string().optional(),
});

export async function saveCustomReportAction(input: z.infer<typeof saveCustomReportSchema>): Promise<ActionResult> {
  try {
    const user = await requireAccountingIdentity();
    const data = saveCustomReportSchema.parse(input);
    await saveCustomReportDefinition({
      name: data.name,
      columns: data.columns,
      transactionTypes: data.transactionTypes ?? [],
      partyContains: data.partyContains || null,
      minAmount: data.minAmount || null,
      maxAmount: data.maxAmount || null,
      createdById: user.crmUserId,
      actorId: user.id,
    });
    revalidatePath("/accounting/reports");
    return { ok: true };
  } catch (e) {
    if (e instanceof CustomReportError) return { ok: false, error: e.message };
    return fail(e);
  }
}

const deleteCustomReportSchema = z.object({ id: z.string().min(1) });

export async function deleteCustomReportAction(input: z.infer<typeof deleteCustomReportSchema>): Promise<ActionResult> {
  try {
    const user = await requireAccountingIdentity();
    const data = deleteCustomReportSchema.parse(input);
    await deleteCustomReportDefinition({ id: data.id, deletedById: user.crmUserId, actorId: user.id });
    revalidatePath("/accounting/reports");
    return { ok: true };
  } catch (e) {
    if (e instanceof CustomReportError) return { ok: false, error: e.message };
    return fail(e);
  }
}
