// Ported from D:\urvar-crm\src\lib\accounting\other-income.ts, adapted to
// Drizzle (unification roadmap Phase 4d).
import { randomUUID } from "crypto";
import { eq } from "drizzle-orm";
import { atomic, writeAudit } from "@/lib/ledger";
import type { Tx } from "@/db";
import { crmLedgerAccounts, crmOtherIncome, crmOtherIncomeItems } from "@/db/crm-schema";
import { postJournalEntry, reverseJournalEntry, type PostingLine } from "./posting";
import { requireCompany } from "./company";
import { financialYearOf } from "./fiscal";
import { allocateDocumentNumber, DOCUMENT_TYPES } from "./numbering";
import { add, div, gt, money, mul, percentOf, round, roundToRupee, sub, sum, toAmountString, type Money, type MoneyInput } from "./money";

/**
 * Miscellaneous income that isn't a sale: scrap sold, bank interest, a
 * one-off service charge. Mirrors expenses.ts deliberately closely — same
 * DRAFT -> SUBMITTED -> APPROVED (posts) / REJECTED lifecycle, same legacy
 * flat-amount-or-itemised-lines duality — with every Dr/Cr reversed: money
 * comes IN (`depositAccountId`, not `paymentAccountId`), and any GST it
 * carries is always output tax Urvar now owes, never a claimable credit —
 * there is no claimInputCredit-style toggle, a seller never gets to choose
 * not to recognise tax it collected.
 */

export class OtherIncomeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OtherIncomeError";
  }
}

type PaymentMethod = (typeof crmOtherIncome.method)["enumValues"][number];

export type OtherIncomeItemInput = {
  description: string;
  quantity: MoneyInput;
  unitPrice: MoneyInput;
  taxRatePercent?: MoneyInput;
};

export type CreateOtherIncomeInput = {
  incomeDate: Date;
  categoryAccountId: string;
  payerName: string;
  description?: string | null;
  method: PaymentMethod;
  depositAccountId: string;
  /** crm."User" id — the OtherIncome.createdById column. */
  createdById: string;
  /** ERP's own numeric users.id — for writeAudit(), never stored on the record. */
  actorId: number;
  /** Legacy flat-amount path. Provide exactly one of `amount` or `items`. */
  amount?: MoneyInput;
  items?: OtherIncomeItemInput[];
  isGstApplicable?: boolean;
};

type PreparedItem = {
  description: string;
  quantity: Money;
  unitPrice: Money;
  taxRatePercent: Money;
  taxableValue: Money;
  taxAmount: Money;
  lineTotal: Money;
};

function prepareItem(item: OtherIncomeItemInput, isGstApplicable: boolean): PreparedItem {
  const quantity = money(item.quantity);
  const unitPrice = money(item.unitPrice);
  const description = item.description.trim();
  if (!description) throw new OtherIncomeError("Every line needs a description.");
  if (!gt(quantity, 0)) throw new OtherIncomeError(`Line "${description}" must have a quantity greater than zero.`);

  const taxableValue = round(mul(quantity, unitPrice));
  const taxRatePercent = isGstApplicable ? money(item.taxRatePercent ?? 0) : money(0);
  const taxAmount = round(percentOf(taxableValue, taxRatePercent));

  return { description, quantity, unitPrice, taxRatePercent, taxableValue, taxAmount, lineTotal: add(taxableValue, taxAmount) };
}

type PreparedOtherIncome = {
  prepared: PreparedItem[];
  subtotal: Money;
  cgstAmount: Money;
  sgstAmount: Money;
  igstAmount: Money;
  roundOff: Money;
  amount: Money;
};

function prepareOtherIncome(input: CreateOtherIncomeInput, isGstApplicable: boolean): PreparedOtherIncome {
  const hasItems = (input.items?.length ?? 0) > 0;

  if (!hasItems) {
    if (input.amount === undefined) throw new OtherIncomeError("Provide either an amount or line items.");
    const amount = round(input.amount);
    if (!gt(amount, 0)) throw new OtherIncomeError("Income amount must be greater than zero.");
    return { prepared: [], subtotal: amount, cgstAmount: money(0), sgstAmount: money(0), igstAmount: money(0), roundOff: money(0), amount };
  }

  const prepared = input.items!.map((item) => prepareItem(item, isGstApplicable));
  const subtotal = round(sum(prepared.map((p) => p.taxableValue)));
  const totalTax = round(sum(prepared.map((p) => p.taxAmount)));

  let cgstAmount = money(0);
  let sgstAmount = money(0);
  const igstAmount = money(0);
  if (gt(totalTax, 0)) {
    cgstAmount = round(div(totalTax, 2));
    sgstAmount = sub(totalTax, cgstAmount);
  }

  const beforeRounding = add(subtotal, totalTax);
  const { rounded: amount, adjustment: roundOff } = roundToRupee(beforeRounding);
  if (!gt(amount, 0)) throw new OtherIncomeError("Income total must be greater than zero.");

  return { prepared, subtotal, cgstAmount, sgstAmount, igstAmount, roundOff, amount };
}

export async function createOtherIncome(input: CreateOtherIncomeInput, existingTx?: Tx): Promise<{ otherIncomeId: string }> {
  const run = async (tx: Tx): Promise<{ otherIncomeId: string }> => {
    if (!input.payerName.trim()) throw new OtherIncomeError("A payer is required.");

    const categoryRows = await tx.select().from(crmLedgerAccounts).where(eq(crmLedgerAccounts.id, input.categoryAccountId));
    const category = categoryRows[0];
    if (!category) throw new OtherIncomeError("That income category account does not exist.");
    if (category.type !== "INCOME") throw new OtherIncomeError(`${category.name} is not an income account.`);
    if (!category.isPostable) throw new OtherIncomeError(`${category.name} is a grouping account and cannot be used directly.`);

    const isGstApplicable = input.isGstApplicable ?? false;
    const { prepared, subtotal, cgstAmount, sgstAmount, igstAmount, roundOff, amount } = prepareOtherIncome(input, isGstApplicable);

    const company = await requireCompany(tx);
    const incomeNumber = await allocateDocumentNumber(tx, {
      companyId: company.id,
      documentType: DOCUMENT_TYPES.OTHER_INCOME,
      financialYear: financialYearOf(input.incomeDate, company.fyStartMonth),
      fyStartMonth: company.fyStartMonth,
    });

    const incomeId = randomUUID();
    const now = new Date().toISOString();
    await tx.insert(crmOtherIncome).values({
      id: incomeId,
      incomeNumber,
      companyId: company.id,
      incomeDate: input.incomeDate.toISOString(),
      categoryAccountId: input.categoryAccountId,
      payerName: input.payerName.trim(),
      description: input.description?.trim() || null,
      amount: toAmountString(amount),
      isGstApplicable,
      subtotal: toAmountString(subtotal),
      cgstAmount: toAmountString(cgstAmount),
      sgstAmount: toAmountString(sgstAmount),
      igstAmount: toAmountString(igstAmount),
      roundOff: toAmountString(roundOff),
      method: input.method,
      depositAccountId: input.depositAccountId,
      status: "SUBMITTED",
      submittedAt: now,
      createdById: input.createdById,
      createdAt: now,
      updatedAt: now,
    });

    if (prepared.length > 0) {
      await tx.insert(crmOtherIncomeItems).values(
        prepared.map((p, i) => ({
          id: randomUUID(),
          otherIncomeId: incomeId,
          description: p.description,
          quantity: toAmountString(p.quantity),
          unitPrice: toAmountString(p.unitPrice),
          taxRatePercent: toAmountString(p.taxRatePercent),
          taxableValue: toAmountString(p.taxableValue),
          taxAmount: toAmountString(p.taxAmount),
          lineTotal: toAmountString(p.lineTotal),
          lineNumber: i + 1,
        }))
      );
    }

    await writeAudit(tx, {
      actorId: input.actorId,
      action: "accounting.create_other_income",
      entity: "crm.OtherIncome",
      after: { otherIncomeId: incomeId, incomeNumber, payerName: input.payerName, amount: toAmountString(amount) },
    });

    return { otherIncomeId: incomeId };
  };

  if (existingTx) return run(existingTx);
  return atomic(run);
}

export type ApproveOtherIncomeInput = {
  otherIncomeId: string;
  approvedById: string;
  actorId: number;
};

/** Approve and post in one step — the dual of approveExpense(). */
export async function approveOtherIncome(input: ApproveOtherIncomeInput, existingTx?: Tx): Promise<{ journalEntryId: string }> {
  const run = async (tx: Tx): Promise<{ journalEntryId: string }> => {
    const incomeRows = await tx.select().from(crmOtherIncome).where(eq(crmOtherIncome.id, input.otherIncomeId));
    const income = incomeRows[0];
    if (!income) throw new OtherIncomeError("Other income entry not found.");
    if (income.status !== "SUBMITTED") throw new OtherIncomeError(`Only a submitted entry can be approved; this one is ${income.status}.`);
    if (income.createdById === input.approvedById) throw new OtherIncomeError("You cannot approve an entry you submitted yourself.");

    const lines: PostingLine[] = [];
    if (gt(income.subtotal, 0)) lines.push({ accountId: income.categoryAccountId, credit: income.subtotal });
    if (gt(income.cgstAmount, 0)) lines.push({ accountKey: "GST_OUTPUT_CGST", credit: income.cgstAmount });
    if (gt(income.sgstAmount, 0)) lines.push({ accountKey: "GST_OUTPUT_SGST", credit: income.sgstAmount });
    if (gt(income.igstAmount, 0)) lines.push({ accountKey: "GST_OUTPUT_IGST", credit: income.igstAmount });
    const roundOff = money(income.roundOff);
    if (!roundOff.isZero()) {
      // The deposit is DEBITED the rounded total, so rounding up (more came
      // in than the lines above sum to) must CREDIT Round Off to balance.
      lines.push(roundOff.isPositive() ? { accountKey: "ROUND_OFF", credit: roundOff } : { accountKey: "ROUND_OFF", debit: roundOff.abs() });
    }
    lines.push({ accountId: income.depositAccountId, debit: income.amount });

    const posted = await postJournalEntry(
      {
        entryDate: new Date(income.incomeDate),
        narration: `Other income ${income.incomeNumber}: ${income.payerName}`,
        sourceType: "OTHER_INCOME",
        sourceId: income.id,
        idempotencyKey: `OTHER_INCOME:${income.id}:1`,
        postedById: input.approvedById,
        actorId: input.actorId,
        lines,
      },
      tx
    );

    await tx.update(crmOtherIncome).set({ status: "APPROVED", approvedById: input.approvedById, approvedAt: new Date().toISOString(), postedEntryId: posted.entryId }).where(eq(crmOtherIncome.id, income.id));

    await writeAudit(tx, {
      actorId: input.actorId,
      action: "accounting.approve_other_income",
      entity: "crm.OtherIncome",
      before: { status: income.status },
      after: { status: "APPROVED", amount: toAmountString(income.amount) },
    });

    return { journalEntryId: posted.entryId };
  };

  if (existingTx) return run(existingTx);
  return atomic(run);
}

export type RejectOtherIncomeInput = {
  otherIncomeId: string;
  reason: string;
  rejectedById: string;
  actorId: number;
};

export async function rejectOtherIncome(input: RejectOtherIncomeInput, existingTx?: Tx): Promise<void> {
  const run = async (tx: Tx): Promise<void> => {
    const incomeRows = await tx.select().from(crmOtherIncome).where(eq(crmOtherIncome.id, input.otherIncomeId));
    const income = incomeRows[0];
    if (!income) throw new OtherIncomeError("Other income entry not found.");
    if (income.status !== "SUBMITTED") throw new OtherIncomeError(`Only a submitted entry can be rejected; this one is ${income.status}.`);

    await tx.update(crmOtherIncome).set({ status: "REJECTED", rejectedReason: input.reason }).where(eq(crmOtherIncome.id, income.id));

    await writeAudit(tx, {
      actorId: input.actorId,
      action: "accounting.reject_other_income",
      entity: "crm.OtherIncome",
      before: { status: income.status },
      after: { status: "REJECTED", reason: input.reason },
    });
  };

  if (existingTx) return run(existingTx);
  return atomic(run);
}

export type CancelOtherIncomeInput = {
  otherIncomeId: string;
  reason: string;
  cancelledById: string;
  actorId: number;
};

/** Reverses an already-approved (posted) entry. */
export async function cancelOtherIncome(input: CancelOtherIncomeInput, existingTx?: Tx): Promise<void> {
  const run = async (tx: Tx): Promise<void> => {
    const incomeRows = await tx.select().from(crmOtherIncome).where(eq(crmOtherIncome.id, input.otherIncomeId));
    const income = incomeRows[0];
    if (!income) throw new OtherIncomeError("Other income entry not found.");
    if (income.status !== "APPROVED") throw new OtherIncomeError(`Only an approved entry can be cancelled; this one is ${income.status}.`);
    if (!income.postedEntryId) throw new OtherIncomeError("This entry has no posting to reverse.");

    await reverseJournalEntry({ entryId: income.postedEntryId, reason: input.reason, postedById: input.cancelledById, actorId: input.actorId }, tx);

    await tx.update(crmOtherIncome).set({ status: "CANCELLED", cancelledAt: new Date().toISOString() }).where(eq(crmOtherIncome.id, income.id));

    await writeAudit(tx, {
      actorId: input.actorId,
      action: "accounting.cancel_other_income",
      entity: "crm.OtherIncome",
      before: { status: income.status },
      after: { status: "CANCELLED", reason: input.reason },
    });
  };

  if (existingTx) return run(existingTx);
  return atomic(run);
}
