// Ported from D:\urvar-crm\src\lib\accounting\expenses.ts, adapted to
// Drizzle (unification roadmap Phase 4d).
import { randomUUID } from "crypto";
import { eq } from "drizzle-orm";
import { atomic, writeAudit } from "@/lib/ledger";
import type { Tx } from "@/db";
import { crmExpenseItems, crmExpenses, crmLedgerAccounts } from "@/db/crm-schema";
import { postJournalEntry, reverseJournalEntry, type PostingLine } from "./posting";
import { requireCompany } from "./company";
import { financialYearOf } from "./fiscal";
import { allocateDocumentNumber, DOCUMENT_TYPES } from "./numbering";
import { add, div, gt, money, mul, percentOf, round, roundToRupee, sub, sum, toAmountString, type Money, type MoneyInput } from "./money";

/**
 * Simple, immediately-paid expenses — rent, electricity, travel, a courier
 * bill — as distinct from a PurchaseInvoice, which carries an ongoing AP
 * balance.
 *
 * DRAFT -> SUBMITTED -> APPROVED (posts) or REJECTED. Two shapes coexist: a
 * legacy flat amount (no items, `amount` entered directly) or an itemised
 * expense (line items, optional GST, transportation, round-off).
 * `Expense.amount` is the grand total either way.
 */

export class ExpenseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ExpenseError";
  }
}

type PaymentMethod = (typeof crmExpenses.method)["enumValues"][number];

export type ExpenseItemInput = {
  description: string;
  quantity: MoneyInput;
  unitPrice: MoneyInput;
  /** Ignored (treated as 0) unless the expense's own `isGstApplicable` is true. */
  taxRatePercent?: MoneyInput;
};

export type CreateExpenseInput = {
  expenseDate: Date;
  categoryAccountId: string;
  payeeName: string;
  description?: string | null;
  method: PaymentMethod;
  paymentAccountId: string;
  /** crm."User" id — the Expense.createdById column. */
  createdById: string;
  /** ERP's own numeric users.id — for writeAudit(), never stored on the expense. */
  actorId: number;
  /** Legacy flat-amount path. Provide exactly one of `amount` or `items`. */
  amount?: MoneyInput;
  items?: ExpenseItemInput[];
  isGstApplicable?: boolean;
  /** Whether the GST above may be claimed as Input Tax Credit. Defaults false. */
  claimInputCredit?: boolean;
  transportAmount?: MoneyInput;
  /** An already-uploaded receipt/bill photo (crm."File".relatedExpenseId unset) to attach. */
  fileId?: string;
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

function prepareItem(item: ExpenseItemInput, isGstApplicable: boolean): PreparedItem {
  const quantity = money(item.quantity);
  const unitPrice = money(item.unitPrice);
  const description = item.description.trim();
  if (!description) throw new ExpenseError("Every line needs a description.");
  if (!gt(quantity, 0)) throw new ExpenseError(`Line "${description}" must have a quantity greater than zero.`);

  const taxableValue = round(mul(quantity, unitPrice));
  const taxRatePercent = isGstApplicable ? money(item.taxRatePercent ?? 0) : money(0);
  const taxAmount = round(percentOf(taxableValue, taxRatePercent));

  return { description, quantity, unitPrice, taxRatePercent, taxableValue, taxAmount, lineTotal: add(taxableValue, taxAmount) };
}

type PreparedExpense = {
  prepared: PreparedItem[];
  subtotal: Money;
  transportAmount: Money;
  cgstAmount: Money;
  sgstAmount: Money;
  igstAmount: Money;
  roundOff: Money;
  amount: Money;
};

function prepareExpense(input: CreateExpenseInput, isGstApplicable: boolean): PreparedExpense {
  const hasItems = (input.items?.length ?? 0) > 0;

  if (!hasItems) {
    if (input.amount === undefined) throw new ExpenseError("Provide either an amount or line items.");
    const amount = round(input.amount);
    if (!gt(amount, 0)) throw new ExpenseError("Expense amount must be greater than zero.");
    return {
      prepared: [], subtotal: amount, transportAmount: money(0),
      cgstAmount: money(0), sgstAmount: money(0), igstAmount: money(0), roundOff: money(0), amount,
    };
  }

  const prepared = input.items!.map((item) => prepareItem(item, isGstApplicable));
  const subtotal = round(sum(prepared.map((p) => p.taxableValue)));
  const totalTax = round(sum(prepared.map((p) => p.taxAmount)));
  const transportAmount = round(input.transportAmount ?? 0);

  // No place-of-supply capture here, so tax always splits intra-state
  // (CGST+SGST) — a genuinely inter-state expense is a known gap, never
  // silently mis-posted as IGST. Split by subtraction, not independent
  // rounding, so the two halves always reconcile exactly to totalTax.
  let cgstAmount = money(0);
  let sgstAmount = money(0);
  const igstAmount = money(0);
  if (gt(totalTax, 0)) {
    cgstAmount = round(div(totalTax, 2));
    sgstAmount = sub(totalTax, cgstAmount);
  }

  const beforeRounding = add(add(subtotal, transportAmount), totalTax);
  const { rounded: amount, adjustment: roundOff } = roundToRupee(beforeRounding);
  if (!gt(amount, 0)) throw new ExpenseError("Expense total must be greater than zero.");

  return { prepared, subtotal, transportAmount, cgstAmount, sgstAmount, igstAmount, roundOff, amount };
}

export async function createExpense(input: CreateExpenseInput, existingTx?: Tx): Promise<{ expenseId: string }> {
  const run = async (tx: Tx): Promise<{ expenseId: string }> => {
    if (!input.payeeName.trim()) throw new ExpenseError("A payee is required.");

    const categoryRows = await tx.select().from(crmLedgerAccounts).where(eq(crmLedgerAccounts.id, input.categoryAccountId));
    const category = categoryRows[0];
    if (!category) throw new ExpenseError("That expense category account does not exist.");
    if (category.type !== "EXPENSE") throw new ExpenseError(`${category.name} is not an expense account.`);
    if (!category.isPostable) throw new ExpenseError(`${category.name} is a grouping account and cannot be used directly.`);

    const isGstApplicable = input.isGstApplicable ?? false;
    const claimInputCredit = isGstApplicable ? (input.claimInputCredit ?? false) : false;
    const { prepared, subtotal, transportAmount, cgstAmount, sgstAmount, igstAmount, roundOff, amount } = prepareExpense(input, isGstApplicable);

    const company = await requireCompany(tx);
    const expenseNumber = await allocateDocumentNumber(tx, {
      companyId: company.id,
      documentType: DOCUMENT_TYPES.EXPENSE,
      financialYear: financialYearOf(input.expenseDate, company.fyStartMonth),
      fyStartMonth: company.fyStartMonth,
    });

    const expenseId = randomUUID();
    const now = new Date().toISOString();
    await tx.insert(crmExpenses).values({
      id: expenseId,
      expenseNumber,
      companyId: company.id,
      expenseDate: input.expenseDate.toISOString(),
      categoryAccountId: input.categoryAccountId,
      payeeName: input.payeeName.trim(),
      description: input.description?.trim() || null,
      amount: toAmountString(amount),
      method: input.method,
      paymentAccountId: input.paymentAccountId,
      status: "SUBMITTED",
      submittedAt: now,
      createdById: input.createdById,
      createdAt: now,
      updatedAt: now,
      cgstAmount: toAmountString(cgstAmount),
      claimInputCredit,
      igstAmount: toAmountString(igstAmount),
      isGstApplicable,
      roundOff: toAmountString(roundOff),
      sgstAmount: toAmountString(sgstAmount),
      subtotal: toAmountString(subtotal),
      transportAmount: toAmountString(transportAmount),
    });

    if (prepared.length > 0) {
      await tx.insert(crmExpenseItems).values(
        prepared.map((p, i) => ({
          id: randomUUID(),
          expenseId,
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

    if (input.fileId) {
      const { crmFiles } = await import("@/db/crm-schema");
      const { and, isNull } = await import("drizzle-orm");
      await tx.update(crmFiles).set({ relatedExpenseId: expenseId }).where(and(eq(crmFiles.id, input.fileId), eq(crmFiles.uploadedById, input.createdById), isNull(crmFiles.relatedExpenseId)));
    }

    await writeAudit(tx, {
      actorId: input.actorId,
      action: "accounting.create_expense",
      entity: "crm.Expense",
      after: { expenseId, expenseNumber, payeeName: input.payeeName, amount: toAmountString(amount) },
    });

    return { expenseId };
  };

  if (existingTx) return run(existingTx);
  return atomic(run);
}

export type ApproveExpenseInput = {
  expenseId: string;
  approvedById: string;
  actorId: number;
};

/** Approve and post in one step — see the module comment for why. */
export async function approveExpense(input: ApproveExpenseInput, existingTx?: Tx): Promise<{ journalEntryId: string }> {
  const run = async (tx: Tx): Promise<{ journalEntryId: string }> => {
    const expenseRows = await tx.select().from(crmExpenses).where(eq(crmExpenses.id, input.expenseId));
    const expense = expenseRows[0];
    if (!expense) throw new ExpenseError("Expense not found.");
    if (expense.status !== "SUBMITTED") throw new ExpenseError(`Only a submitted expense can be approved; this one is ${expense.status}.`);
    // Separation of duties, same rule accounting.approve enforces everywhere
    // else: whoever submitted this expense cannot also be the one approving
    // it — no Super Admin self-approve exemption exists in ERP (unlike
    // CRM's canSelfApprove(), which belongs to CRM's own role model, not
    // ERP's requireCapability-based one).
    if (expense.createdById === input.approvedById) throw new ExpenseError("You cannot approve an expense you submitted yourself.");

    // The category is debited the subtotal, plus the tax when it is NOT
    // being claimed as ITC — an unclaimed tax is part of the cost, not a
    // separate receivable from the government.
    const categoryDebit = expense.claimInputCredit
      ? expense.subtotal
      : add(add(expense.subtotal, expense.cgstAmount), add(expense.sgstAmount, expense.igstAmount));

    const lines: PostingLine[] = [];
    if (gt(categoryDebit, 0)) lines.push({ accountId: expense.categoryAccountId, debit: categoryDebit });
    if (gt(expense.transportAmount, 0)) lines.push({ accountKey: "FREIGHT_INWARD", debit: expense.transportAmount });
    if (expense.claimInputCredit) {
      if (gt(expense.cgstAmount, 0)) lines.push({ accountKey: "GST_INPUT_CGST", debit: expense.cgstAmount });
      if (gt(expense.sgstAmount, 0)) lines.push({ accountKey: "GST_INPUT_SGST", debit: expense.sgstAmount });
      if (gt(expense.igstAmount, 0)) lines.push({ accountKey: "GST_INPUT_IGST", debit: expense.igstAmount });
    }
    const roundOff = money(expense.roundOff);
    if (!roundOff.isZero()) {
      // The payment account is CREDITED the rounded total, so rounding up
      // (the payment credit is bigger than what's been debited so far)
      // must DEBIT Round Off to make up the difference, and rounding down
      // mirrors it.
      lines.push(roundOff.isPositive() ? { accountKey: "ROUND_OFF", debit: roundOff } : { accountKey: "ROUND_OFF", credit: roundOff.abs() });
    }
    lines.push({ accountId: expense.paymentAccountId, credit: expense.amount });

    const posted = await postJournalEntry(
      {
        entryDate: new Date(expense.expenseDate),
        narration: `Expense ${expense.expenseNumber}: ${expense.payeeName}`,
        sourceType: "EXPENSE",
        sourceId: expense.id,
        idempotencyKey: `EXPENSE:${expense.id}:1`,
        postedById: input.approvedById,
        actorId: input.actorId,
        lines,
      },
      tx
    );

    await tx.update(crmExpenses).set({ status: "APPROVED", approvedById: input.approvedById, approvedAt: new Date().toISOString(), postedEntryId: posted.entryId }).where(eq(crmExpenses.id, expense.id));

    await writeAudit(tx, {
      actorId: input.actorId,
      action: "accounting.approve_expense",
      entity: "crm.Expense",
      before: { status: expense.status },
      after: { status: "APPROVED", amount: toAmountString(expense.amount) },
    });

    return { journalEntryId: posted.entryId };
  };

  if (existingTx) return run(existingTx);
  return atomic(run);
}

export type RejectExpenseInput = {
  expenseId: string;
  reason: string;
  rejectedById: string;
  actorId: number;
};

export async function rejectExpense(input: RejectExpenseInput, existingTx?: Tx): Promise<void> {
  const run = async (tx: Tx): Promise<void> => {
    const expenseRows = await tx.select().from(crmExpenses).where(eq(crmExpenses.id, input.expenseId));
    const expense = expenseRows[0];
    if (!expense) throw new ExpenseError("Expense not found.");
    if (expense.status !== "SUBMITTED") throw new ExpenseError(`Only a submitted expense can be rejected; this one is ${expense.status}.`);

    await tx.update(crmExpenses).set({ status: "REJECTED", rejectedReason: input.reason }).where(eq(crmExpenses.id, expense.id));

    await writeAudit(tx, {
      actorId: input.actorId,
      action: "accounting.reject_expense",
      entity: "crm.Expense",
      before: { status: expense.status },
      after: { status: "REJECTED", reason: input.reason },
    });
  };

  if (existingTx) return run(existingTx);
  return atomic(run);
}

export type CancelExpenseInput = {
  expenseId: string;
  reason: string;
  cancelledById: string;
  actorId: number;
};

/** Reverses an already-approved (posted) expense. */
export async function cancelExpense(input: CancelExpenseInput, existingTx?: Tx): Promise<void> {
  const run = async (tx: Tx): Promise<void> => {
    const expenseRows = await tx.select().from(crmExpenses).where(eq(crmExpenses.id, input.expenseId));
    const expense = expenseRows[0];
    if (!expense) throw new ExpenseError("Expense not found.");
    if (expense.status !== "APPROVED") throw new ExpenseError(`Only an approved expense can be cancelled; this one is ${expense.status}.`);
    if (!expense.postedEntryId) throw new ExpenseError("This expense has no posting to reverse.");

    await reverseJournalEntry({ entryId: expense.postedEntryId, reason: input.reason, postedById: input.cancelledById, actorId: input.actorId }, tx);

    await tx.update(crmExpenses).set({ status: "CANCELLED", cancelledAt: new Date().toISOString() }).where(eq(crmExpenses.id, expense.id));

    await writeAudit(tx, {
      actorId: input.actorId,
      action: "accounting.cancel_expense",
      entity: "crm.Expense",
      before: { status: expense.status },
      after: { status: "CANCELLED", reason: input.reason },
    });
  };

  if (existingTx) return run(existingTx);
  return atomic(run);
}
