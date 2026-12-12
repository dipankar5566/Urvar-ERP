// Ported from D:\urvar-crm\src\lib\accounting\credit-notes.ts, adapted to
// Drizzle (unification roadmap Phase 4b).
import { randomUUID } from "crypto";
import { eq } from "drizzle-orm";
import { atomic, writeAudit } from "@/lib/ledger";
import type { Tx } from "@/db";
import { crmCreditNoteItems, crmCreditNotes, crmSalesInvoiceItems, crmSalesInvoices } from "@/db/crm-schema";
import { postJournalEntry, reverseJournalEntry, type PostingLine } from "./posting";
import { requireCompany } from "./company";
import { financialYearOf } from "./fiscal";
import { allocateDocumentNumber, DOCUMENT_TYPES } from "./numbering";
import { add, money, mul, round, roundToRupee, sub, sum, toAmountString, type MoneyInput } from "./money";
import { syncCustomerOutstanding } from "./receivables";

/**
 * Credit notes against a posted sales invoice.
 *
 * Pricing is proportional to the ORIGINAL invoice line's own priced amounts
 * — never re-resolved from the current `TaxRate` — because a credit note
 * must reference the rate the original supply was actually taxed at, not
 * whatever rate happens to be in effect on the day it's issued.
 */

export class CreditNoteError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CreditNoteError";
  }
}

type CreditNoteReason = (typeof crmCreditNotes.reason)["enumValues"][number];

export type CreditNoteLineInput = {
  invoiceItemId: string;
  /** Defaults to the invoice item's remaining creditable quantity. */
  quantity?: MoneyInput;
};

export type CreateCreditNoteInput = {
  invoiceId: string;
  noteDate: Date;
  reason: CreditNoteReason;
  narration?: string | null;
  /** Omit to credit every line's full remaining quantity. */
  lines?: CreditNoteLineInput[];
  /** crm."User" id — the CreditNote.createdById column. */
  createdById: string;
  /** ERP's own numeric users.id — for writeAudit(), never stored on the note. */
  actorId: number;
};

export type CreateCreditNoteResult = {
  creditNoteId: string;
  creditNoteNumber: string;
  totalAmount: string;
  journalEntryId: string;
  journalEntryNumber: string;
};

/**
 * Create a CreditNote against a posted invoice and post it — one
 * transaction, one function, mirroring `createInvoiceFromOrder`'s shape.
 */
export async function createCreditNote(input: CreateCreditNoteInput, existingTx?: Tx): Promise<CreateCreditNoteResult> {
  const run = async (tx: Tx): Promise<CreateCreditNoteResult> => {
    const invoiceRows = await tx.select().from(crmSalesInvoices).where(eq(crmSalesInvoices.id, input.invoiceId));
    const invoice = invoiceRows[0];
    if (!invoice) throw new CreditNoteError("Invoice not found.");
    if (invoice.status === "CANCELLED") throw new CreditNoteError("Cannot credit a cancelled invoice.");

    const items = await tx.select().from(crmSalesInvoiceItems).where(eq(crmSalesInvoiceItems.invoiceId, invoice.id)).orderBy(crmSalesInvoiceItems.lineNumber);
    if (items.length === 0) throw new CreditNoteError("This invoice has no line items to credit.");

    const requested = new Map((input.lines ?? []).map((l) => [l.invoiceItemId, l]));
    const toCredit = input.lines ? items.filter((i) => requested.has(i.id)) : items;
    if (toCredit.length === 0) throw new CreditNoteError("No matching invoice lines to credit.");

    const prepared = toCredit.map((item) => {
      const req = requested.get(item.id);
      const remaining = sub(item.quantity, item.quantityCredited);
      const qty = req?.quantity !== undefined ? money(req.quantity) : remaining;

      if (qty.lessThanOrEqualTo(0)) {
        throw new CreditNoteError(`Line "${item.description}" has nothing left to credit.`);
      }
      if (qty.greaterThan(remaining)) {
        throw new CreditNoteError(`Cannot credit ${toAmountString(qty)} of "${item.description}" — only ${toAmountString(remaining)} remains creditable.`);
      }

      const proportion = qty.dividedBy(item.quantity);
      const taxableValue = round(mul(item.taxableValue, proportion));
      const cgstAmount = round(mul(item.cgstAmount, proportion));
      const sgstAmount = round(mul(item.sgstAmount, proportion));
      const igstAmount = round(mul(item.igstAmount, proportion));
      const cessAmount = round(mul(item.cessAmount, proportion));
      const lineTotal = round(add(taxableValue, add(add(cgstAmount, sgstAmount), add(igstAmount, cessAmount))));

      return { item, qty, taxableValue, cgstAmount, sgstAmount, igstAmount, cessAmount, lineTotal };
    });

    const subtotal = round(sum(prepared.map((p) => p.taxableValue)));
    const cgst = round(sum(prepared.map((p) => p.cgstAmount)));
    const sgst = round(sum(prepared.map((p) => p.sgstAmount)));
    const igst = round(sum(prepared.map((p) => p.igstAmount)));
    const cess = round(sum(prepared.map((p) => p.cessAmount)));

    const beforeRounding = add(subtotal, add(add(cgst, sgst), add(igst, cess)));
    const { rounded: totalAmount, adjustment: roundOff } = roundToRupee(beforeRounding);

    const company = await requireCompany(tx);
    const financialYear = financialYearOf(input.noteDate, company.fyStartMonth);
    const creditNoteNumber = await allocateDocumentNumber(tx, {
      companyId: company.id,
      documentType: DOCUMENT_TYPES.CREDIT_NOTE,
      financialYear,
      fyStartMonth: company.fyStartMonth,
    });

    const creditNoteId = randomUUID();
    const now = new Date().toISOString();
    await tx.insert(crmCreditNotes).values({
      id: creditNoteId,
      creditNoteNumber,
      companyId: company.id,
      customerId: invoice.customerId,
      invoiceId: invoice.id,
      noteDate: input.noteDate.toISOString(),
      reason: input.reason,
      narration: input.narration ?? null,
      placeOfSupply: invoice.placeOfSupply,
      isInterState: invoice.isInterState,
      subtotal: toAmountString(subtotal),
      cgstAmount: toAmountString(cgst),
      sgstAmount: toAmountString(sgst),
      igstAmount: toAmountString(igst),
      cessAmount: toAmountString(cess),
      roundOff: toAmountString(roundOff),
      totalAmount: toAmountString(totalAmount),
      createdById: input.createdById,
      createdAt: now,
      updatedAt: now,
    });

    await tx.insert(crmCreditNoteItems).values(
      prepared.map((p, i) => ({
        id: randomUUID(),
        creditNoteId,
        productId: p.item.productId,
        description: p.item.description,
        hsnCode: p.item.hsnCode,
        unit: p.item.unit,
        quantity: toAmountString(p.qty),
        unitPrice: toAmountString(p.item.unitPrice),
        taxableValue: toAmountString(p.taxableValue),
        taxRatePercent: toAmountString(p.item.taxRatePercent),
        cgstAmount: toAmountString(p.cgstAmount),
        sgstAmount: toAmountString(p.sgstAmount),
        igstAmount: toAmountString(p.igstAmount),
        cessAmount: toAmountString(p.cessAmount),
        lineTotal: toAmountString(p.lineTotal),
        lineNumber: i + 1,
      }))
    );

    for (const p of prepared) {
      await tx.update(crmSalesInvoiceItems).set({ quantityCredited: toAmountString(add(p.item.quantityCredited, p.qty)) }).where(eq(crmSalesInvoiceItems.id, p.item.id));
    }

    const lines: PostingLine[] = [];
    if (subtotal.greaterThan(0)) lines.push({ accountKey: "SALES_RETURNS", debit: subtotal });
    if (cgst.greaterThan(0)) lines.push({ accountKey: "GST_OUTPUT_CGST", debit: cgst });
    if (sgst.greaterThan(0)) lines.push({ accountKey: "GST_OUTPUT_SGST", debit: sgst });
    if (igst.greaterThan(0)) lines.push({ accountKey: "GST_OUTPUT_IGST", debit: igst });
    if (cess.greaterThan(0)) lines.push({ accountKey: "GST_OUTPUT_CESS", debit: cess });
    if (!roundOff.isZero()) {
      // AR_TRADE is CREDITED the rounded total below, while the debit lines
      // above only sum to the exact pre-rounding amount — the mirror image
      // of the sales-invoice polarity, since AR moves the opposite direction
      // here.
      lines.push(roundOff.isPositive() ? { accountKey: "ROUND_OFF", debit: roundOff } : { accountKey: "ROUND_OFF", credit: roundOff.abs() });
    }
    lines.push({ accountKey: "AR_TRADE", credit: totalAmount, partyType: "CUSTOMER", partyId: invoice.customerId });

    const posted = await postJournalEntry(
      {
        entryDate: input.noteDate,
        narration: `Credit note ${creditNoteNumber} against invoice ${invoice.invoiceNumber}`,
        sourceType: "CREDIT_NOTE",
        sourceId: creditNoteId,
        idempotencyKey: `CREDIT_NOTE:${creditNoteId}:1`,
        postedById: input.createdById,
        actorId: input.actorId,
        lines,
      },
      tx
    );

    await tx.update(crmCreditNotes).set({ postedEntryId: posted.entryId, postedAt: new Date().toISOString() }).where(eq(crmCreditNotes.id, creditNoteId));

    await writeAudit(tx, {
      actorId: input.actorId,
      action: "accounting.create_credit_note",
      entity: "crm.CreditNote",
      after: { creditNoteId, creditNoteNumber, invoiceId: invoice.id, totalAmount: toAmountString(totalAmount) },
    });

    await syncCustomerOutstanding(invoice.customerId, tx);

    return {
      creditNoteId,
      creditNoteNumber,
      totalAmount: toAmountString(totalAmount),
      journalEntryId: posted.entryId,
      journalEntryNumber: posted.entryNumber,
    };
  };

  if (existingTx) return run(existingTx);
  return atomic(run);
}

export type CancelCreditNoteInput = {
  creditNoteId: string;
  reason: string;
  cancelledById: string;
  actorId: number;
};

/**
 * Cancel a posted credit note by reversing its journal entry and releasing
 * the credited quantity back onto the invoice lines it came from — the same
 * shape as `cancelInvoice`.
 */
export async function cancelCreditNote(input: CancelCreditNoteInput, existingTx?: Tx): Promise<void> {
  const run = async (tx: Tx): Promise<void> => {
    const creditNoteRows = await tx.select().from(crmCreditNotes).where(eq(crmCreditNotes.id, input.creditNoteId));
    const creditNote = creditNoteRows[0];
    if (!creditNote) throw new CreditNoteError("Credit note not found.");
    if (creditNote.cancelledAt) throw new CreditNoteError("Credit note is already cancelled.");
    if (!creditNote.postedEntryId) throw new CreditNoteError("This credit note was never posted.");

    const items = await tx.select().from(crmCreditNoteItems).where(eq(crmCreditNoteItems.creditNoteId, creditNote.id));

    await reverseJournalEntry({ entryId: creditNote.postedEntryId, reason: input.reason, postedById: input.cancelledById, actorId: input.actorId }, tx);

    await tx.update(crmCreditNotes).set({ cancelledAt: new Date().toISOString() }).where(eq(crmCreditNotes.id, creditNote.id));

    if (creditNote.invoiceId) {
      const invoiceItems = await tx.select().from(crmSalesInvoiceItems).where(eq(crmSalesInvoiceItems.invoiceId, creditNote.invoiceId));
      for (const ci of items) {
        const matched = invoiceItems.find((ii) => ii.productId === ci.productId && ii.description === ci.description);
        if (matched) {
          await tx.update(crmSalesInvoiceItems).set({ quantityCredited: toAmountString(sub(matched.quantityCredited, ci.quantity)) }).where(eq(crmSalesInvoiceItems.id, matched.id));
        }
      }
    }

    await writeAudit(tx, {
      actorId: input.actorId,
      action: "accounting.cancel_credit_note",
      entity: "crm.CreditNote",
      after: { reason: input.reason },
    });

    await syncCustomerOutstanding(creditNote.customerId, tx);
  };

  if (existingTx) return run(existingTx);
  return atomic(run);
}
