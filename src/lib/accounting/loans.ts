// Ported from D:\urvar-crm\src\lib\accounting\loans.ts, adapted to Drizzle
// (unification roadmap Phase 4e). Two-id-space pattern throughout:
// createdById/paidFromAccountId etc. use crm."User" ids (text), actorId is
// ERP's own numeric users.id, for writeAudit() only — same split posting.ts
// and every other Phase 4 lib file already uses.
import { randomUUID } from "crypto";
import { and, eq, isNull } from "drizzle-orm";
import { atomic, writeAudit } from "@/lib/ledger";
import type { DbOrTx, Tx } from "@/db";
import { crmLoanRepayments, crmLoans, crmLoanTransactions } from "@/db/crm-schema";
import { postJournalEntry, reverseJournalEntry } from "./posting";
import { requireAccount, loadAccountMap } from "./account-map";
import { createLedgerAccount, nextChildCode, setLedgerAccountActive } from "./ledger-accounts";
import { computeInstallmentSplit, LoanScheduleError } from "./loan-schedule";
import { add, gt, money, round, sub, sum, toAmountString, type Money, type MoneyInput } from "./money";

/**
 * The loan register: few, named, accountant-created liabilities, each with
 * its OWN LedgerAccount — the opposite end of the sub-ledger-vs-account axis
 * from fixed assets. A loan is a bank account with the sign flipped and
 * should be named on the balance sheet the same way a bank account is.
 *
 * `outstandingPrincipal` is deliberately never a stored column — it is
 * `principal` plus every non-cancelled `TOP_UP` minus the sum of every
 * non-cancelled repayment's `principalPortion`, and it must equal the loan's
 * own ledger account balance to the paisa, the same rule every other derived
 * balance in this system follows.
 *
 * `LoanTransaction` holds everything that isn't the disbursement or an EMI:
 * `recordLoanFee` (a processing fee or an ad-hoc charge, paid from cash/
 * bank, never touching the loan balance) and `recordLoanTopUp` (the
 * opposite direction — increases the balance exactly like the disbursement).
 */

export class LoanError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LoanError";
  }
}

export type CreateLoanInput = {
  lenderName: string;
  lenderReference?: string | null;
  disbursedToAccountId: string;
  principal: MoneyInput;
  annualRatePercent: MoneyInput;
  tenureMonths: number;
  startDate: Date;
  emiAmount: MoneyInput;
  notes?: string | null;
  createdById: string;
  actorId: number;
};

/**
 * Creates the loan's own liability account under 2220 Loan Accounts (never
 * 2210, which already carries a real pre-existing balance and cannot be
 * touched), then posts the disbursement: Dr the account the money landed
 * in, Cr the loan's own account.
 */
export async function createLoan(input: CreateLoanInput, existingTx?: Tx): Promise<{ loanId: string }> {
  const run = async (tx: Tx): Promise<{ loanId: string }> => {
    const lenderName = input.lenderName.trim();
    if (!lenderName) throw new LoanError("A lender name is required.");

    const principal = round(input.principal);
    if (!gt(principal, 0)) throw new LoanError("Principal must be greater than zero.");
    const annualRatePercent = money(input.annualRatePercent);
    if (annualRatePercent.isNegative()) throw new LoanError("Interest rate cannot be negative.");
    if (!Number.isInteger(input.tenureMonths) || input.tenureMonths <= 0) {
      throw new LoanError("Tenure must be a positive whole number of instalments.");
    }
    const emiAmount = round(input.emiAmount);
    if (!gt(emiAmount, 0)) throw new LoanError("The instalment amount must be greater than zero.");

    // A quick sanity check, not a substitute for the per-instalment guard in
    // loan-schedule.ts: if the very first instalment wouldn't even cover the
    // first period's interest, the loan can never amortise regardless of how
    // many instalments follow.
    const firstMonthInterest = round(annualRatePercent.dividedBy(1200).times(principal));
    if (emiAmount.lessThanOrEqualTo(firstMonthInterest)) {
      throw new LoanError(
        `An instalment of ${toAmountString(emiAmount)} does not cover the first period's interest of ` +
          `${toAmountString(firstMonthInterest)} — this loan would never amortise.`,
      );
    }

    const loanGroupCode = "2220";
    const suggestedCode = await nextChildCode(loanGroupCode, tx);
    const { accountId: loanAccountId } = await createLedgerAccount(
      {
        code: suggestedCode,
        name: `Loan — ${lenderName}`,
        type: "LIABILITY",
        parentCode: loanGroupCode,
        description: "Created for the loan register. Do not post to this account directly — use the loan's own repayment flow.",
      },
      tx,
    );

    const loanId = randomUUID();
    const now = new Date().toISOString();
    await tx.insert(crmLoans).values({
      id: loanId,
      lenderName,
      lenderReference: input.lenderReference?.trim() || null,
      loanAccountId,
      disbursedToAccountId: input.disbursedToAccountId,
      principal: toAmountString(principal),
      annualRatePercent: annualRatePercent.toFixed(3),
      tenureMonths: input.tenureMonths,
      startDate: input.startDate.toISOString(),
      emiAmount: toAmountString(emiAmount),
      status: "ACTIVE",
      notes: input.notes?.trim() || null,
      createdById: input.createdById,
      createdAt: now,
      updatedAt: now,
    });

    const posted = await postJournalEntry(
      {
        entryDate: input.startDate,
        narration: `Loan disbursed — ${lenderName}`,
        sourceType: "LOAN",
        sourceId: loanId,
        idempotencyKey: `LOAN:${loanId}:1`,
        postedById: input.createdById,
        actorId: input.actorId,
        lines: [
          { accountId: input.disbursedToAccountId, debit: principal },
          { accountId: loanAccountId, credit: principal },
        ],
      },
      tx,
    );

    await tx.update(crmLoans).set({ disbursementEntryId: posted.entryId }).where(eq(crmLoans.id, loanId));

    await writeAudit(tx, {
      actorId: input.actorId,
      action: "accounting.create_loan",
      entity: "crm.Loan",
      after: { loanId, lenderName, principal: toAmountString(principal), loanAccountCode: suggestedCode },
    });

    return { loanId };
  };

  if (existingTx) return run(existingTx);
  return atomic(run);
}

/** `principal - Σ principalPortion of every non-cancelled repayment + Σ every non-cancelled TOP_UP`. Must equal the loan's own ledger account balance. */
export async function outstandingPrincipal(loanId: string, db: DbOrTx): Promise<Money> {
  const loanRows = await db.select({ principal: crmLoans.principal }).from(crmLoans).where(eq(crmLoans.id, loanId));
  const loan = loanRows[0];
  if (!loan) throw new LoanError("That loan does not exist.");

  // A TOP_UP increases the balance exactly like the original disbursement —
  // omitted here, this function would drift from the loan account's real
  // ledger balance the moment a top-up is posted.
  const [repayments, topUps] = await Promise.all([
    db.select({ principalPortion: crmLoanRepayments.principalPortion }).from(crmLoanRepayments).where(and(eq(crmLoanRepayments.loanId, loanId), isNull(crmLoanRepayments.cancelledAt))),
    db.select({ amount: crmLoanTransactions.amount }).from(crmLoanTransactions).where(and(eq(crmLoanTransactions.loanId, loanId), eq(crmLoanTransactions.type, "TOP_UP"), isNull(crmLoanTransactions.cancelledAt))),
  ]);

  const principalWithTopUps = add(money(loan.principal), sum(topUps.map((t) => t.amount)));
  return round(sub(principalWithTopUps, sum(repayments.map((r) => r.principalPortion))));
}

export type RecordRepaymentInput = {
  loanId: string;
  installmentNumber: number;
  paidDate: Date;
  paidFromAccountId: string;
  createdById: string;
  actorId: number;
};

/**
 * Records one instalment, splits it via `computeInstallmentSplit()` against
 * the loan's current outstanding balance, and posts Dr loan account
 * (principal) + Dr Interest Expense (interest) / Cr the paying account
 * (total). Closes the loan when this instalment brings the balance to zero.
 */
export async function recordLoanRepayment(input: RecordRepaymentInput, existingTx?: Tx): Promise<{ repaymentId: string }> {
  const run = async (tx: Tx): Promise<{ repaymentId: string }> => {
    const loanRows = await tx.select().from(crmLoans).where(eq(crmLoans.id, input.loanId));
    const loan = loanRows[0];
    if (!loan) throw new LoanError("That loan does not exist.");
    if (loan.status !== "ACTIVE") throw new LoanError(`This loan is ${loan.status.toLowerCase()}, not active.`);

    // Enforced here, in the same transaction as the insert, rather than a DB
    // unique constraint — see crmLoanRepayments' own schema comment for why
    // a hard unique would permanently brick a cancelled instalment number.
    const existingActive = (
      await tx
        .select({ id: crmLoanRepayments.id })
        .from(crmLoanRepayments)
        .where(and(eq(crmLoanRepayments.loanId, input.loanId), eq(crmLoanRepayments.installmentNumber, input.installmentNumber), isNull(crmLoanRepayments.cancelledAt)))
    )[0];
    if (existingActive) {
      throw new LoanError(`Instalment ${input.installmentNumber} already has a posted repayment.`);
    }

    const outstanding = await outstandingPrincipal(input.loanId, tx);

    let split;
    try {
      split = computeInstallmentSplit(outstanding, loan.annualRatePercent, loan.emiAmount);
    } catch (err) {
      if (err instanceof LoanScheduleError) throw new LoanError(err.message);
      throw err;
    }

    const repaymentId = randomUUID();
    const now = new Date().toISOString();
    await tx.insert(crmLoanRepayments).values({
      id: repaymentId,
      loanId: input.loanId,
      installmentNumber: input.installmentNumber,
      paidDate: input.paidDate.toISOString(),
      totalPaid: toAmountString(split.totalPaid),
      principalPortion: toAmountString(split.principal),
      interestPortion: toAmountString(split.interest),
      paidFromAccountId: input.paidFromAccountId,
      createdById: input.createdById,
      createdAt: now,
    });

    const accountMap = await loadAccountMap(tx);
    const interestExpenseAccountId = requireAccount(accountMap, "INTEREST_EXPENSE");

    const lines = [
      { accountId: loan.loanAccountId, debit: split.principal },
      ...(gt(split.interest, 0) ? [{ accountId: interestExpenseAccountId, debit: split.interest }] : []),
      { accountId: input.paidFromAccountId, credit: split.totalPaid },
    ];

    const posted = await postJournalEntry(
      {
        entryDate: input.paidDate,
        narration: `Loan instalment ${input.installmentNumber} — ${loan.lenderName}`,
        sourceType: "LOAN_REPAYMENT",
        sourceId: repaymentId,
        idempotencyKey: `LOAN_REPAYMENT:${repaymentId}:1`,
        postedById: input.createdById,
        actorId: input.actorId,
        lines,
      },
      tx,
    );

    await tx.update(crmLoanRepayments).set({ postedEntryId: posted.entryId }).where(eq(crmLoanRepayments.id, repaymentId));

    if (split.isFinal) {
      await tx.update(crmLoans).set({ status: "CLOSED", closedAt: now }).where(eq(crmLoans.id, loan.id));
    }

    await writeAudit(tx, {
      actorId: input.actorId,
      action: "accounting.create_loan_repayment",
      entity: "crm.LoanRepayment",
      after: { installmentNumber: input.installmentNumber, principal: toAmountString(split.principal), interest: toAmountString(split.interest), isFinal: split.isFinal },
    });

    return { repaymentId };
  };

  if (existingTx) return run(existingTx);
  return atomic(run);
}

/** Reverses a repayment's posting and leaves its instalment number payable again — never deletes the row. */
export async function cancelLoanRepayment(input: { repaymentId: string; reason: string; cancelledById: string; actorId: number }, existingTx?: Tx): Promise<void> {
  const run = async (tx: Tx): Promise<void> => {
    const repaymentRows = await tx.select().from(crmLoanRepayments).where(eq(crmLoanRepayments.id, input.repaymentId));
    const repayment = repaymentRows[0];
    if (!repayment) throw new LoanError("That repayment does not exist.");
    if (repayment.cancelledAt) throw new LoanError("Already cancelled.");
    if (!repayment.postedEntryId) throw new LoanError("This repayment has no posting to reverse.");

    await reverseJournalEntry({ entryId: repayment.postedEntryId, reason: input.reason, postedById: input.cancelledById, actorId: input.actorId }, tx);
    await tx.update(crmLoanRepayments).set({ cancelledAt: new Date().toISOString() }).where(eq(crmLoanRepayments.id, repayment.id));

    // If this repayment had closed the loan, cancelling it must reopen the
    // loan — otherwise a real outstanding balance would sit under a CLOSED
    // status forever.
    const loanRows = await tx.select().from(crmLoans).where(eq(crmLoans.id, repayment.loanId));
    const loan = loanRows[0];
    if (loan && loan.status === "CLOSED") {
      await tx.update(crmLoans).set({ status: "ACTIVE", closedAt: null }).where(eq(crmLoans.id, loan.id));
    }

    await writeAudit(tx, {
      actorId: input.actorId,
      action: "accounting.cancel_loan_repayment",
      entity: "crm.LoanRepayment",
      before: { status: "posted" },
      after: { status: "cancelled", reason: input.reason },
    });
  };

  if (existingTx) return run(existingTx);
  return atomic(run);
}

/**
 * Cancels a loan that was recorded in error — reverses the disbursement and
 * best-effort deactivates its now-empty account (a reversed disbursement
 * nets that account back to exactly zero, so `setLedgerAccountActive`'s own
 * balance guard passes). Refused once any repayment exists — unwind those
 * first, the same "corrections are reversals, applied in order" rule
 * everything else in this system follows.
 */
export async function cancelLoan(input: { loanId: string; reason: string; cancelledById: string; actorId: number }, existingTx?: Tx): Promise<void> {
  const run = async (tx: Tx): Promise<void> => {
    const loanRows = await tx.select().from(crmLoans).where(eq(crmLoans.id, input.loanId));
    const loan = loanRows[0];
    if (!loan) throw new LoanError("That loan does not exist.");
    if (loan.status === "CANCELLED") throw new LoanError("Already cancelled.");

    const repayments = await tx.select({ cancelledAt: crmLoanRepayments.cancelledAt }).from(crmLoanRepayments).where(eq(crmLoanRepayments.loanId, loan.id));
    if (repayments.some((r) => !r.cancelledAt)) {
      throw new LoanError("This loan has repayments recorded against it — cancel those first.");
    }
    if (!loan.disbursementEntryId) throw new LoanError("This loan has no disbursement posting to reverse.");

    await reverseJournalEntry({ entryId: loan.disbursementEntryId, reason: input.reason, postedById: input.cancelledById, actorId: input.actorId }, tx);
    await tx.update(crmLoans).set({ status: "CANCELLED", cancelledAt: new Date().toISOString() }).where(eq(crmLoans.id, loan.id));

    try {
      await setLedgerAccountActive({ accountId: loan.loanAccountId, isActive: false, actorId: input.actorId }, tx);
    } catch {
      // Non-fatal — a stray active, zero-balance loan account left behind is
      // cosmetic and does not affect any balance or report.
    }

    await writeAudit(tx, {
      actorId: input.actorId,
      action: "accounting.cancel_loan",
      entity: "crm.Loan",
      after: { reason: input.reason },
    });
  };

  if (existingTx) return run(existingTx);
  return atomic(run);
}

// ------------------------------------------------------------ Loan Statement

export type LoanStatementRow = {
  date: Date;
  type: "Disbursement" | "Top-up" | "Processing Fee" | "Charges" | "EMI Paid";
  amount: Money;
  endingBalance: Money;
};
export type LoanStatementResult = {
  loanId: string;
  lenderName: string;
  openingBalance: Money;
  rows: LoanStatementRow[];
  balanceDue: Money;
  totalPrincipalPaid: Money;
  totalInterestPaid: Money;
};

/**
 * Every event against one loan, with a running balance: a fee/charge row
 * shows its amount but leaves Ending Balance unchanged; a disbursement or
 * top-up increases it; an EMI reduces it by the instalment's principal
 * portion only (the interest portion never touched the balance). "Total
 * Principal/Interest Paid" are summed over instalments *within* the range,
 * matching every other ranged report here — not a lifetime total.
 */
export async function loanStatement(loanId: string, fromDate: Date, toDate: Date, db: DbOrTx): Promise<LoanStatementResult> {
  const loanRows = await db.select().from(crmLoans).where(eq(crmLoans.id, loanId));
  const loan = loanRows[0];
  if (!loan) throw new LoanError("That loan does not exist.");

  const [repayments, transactions] = await Promise.all([
    db.select().from(crmLoanRepayments).where(eq(crmLoanRepayments.loanId, loanId)),
    db.select().from(crmLoanTransactions).where(eq(crmLoanTransactions.loanId, loanId)),
  ]);
  const activeRepayments = repayments.filter((r) => !r.cancelledAt).sort((a, b) => a.paidDate.localeCompare(b.paidDate));
  const activeTransactions = transactions.filter((t) => !t.cancelledAt).sort((a, b) => a.txnDate.localeCompare(b.txnDate));

  type Event = { date: Date; type: LoanStatementRow["type"]; amount: Money; balanceDelta: Money };
  const loanTxnRowType = (t: "PROCESSING_FEE" | "CHARGES" | "TOP_UP"): LoanStatementRow["type"] =>
    t === "TOP_UP" ? "Top-up" : t === "PROCESSING_FEE" ? "Processing Fee" : "Charges";

  const disbursementEvent: Event = {
    date: new Date(loan.startDate),
    type: "Disbursement",
    amount: money(loan.principal),
    balanceDelta: money(loan.principal),
  };
  const transactionEvents: Event[] = activeTransactions.map((t) => ({
    date: new Date(t.txnDate),
    type: loanTxnRowType(t.type),
    amount: money(t.amount),
    balanceDelta: t.type === "TOP_UP" ? money(t.amount) : money(0),
  }));
  const repaymentEvents: Event[] = activeRepayments.map((r) => ({
    date: new Date(r.paidDate),
    type: "EMI Paid",
    amount: money(r.totalPaid),
    balanceDelta: money(r.principalPortion).negated(),
  }));
  const events: Event[] = [disbursementEvent, ...transactionEvents, ...repaymentEvents].sort((a, b) => a.date.getTime() - b.date.getTime());

  let running = money(0);
  let openingBalance = money(0);
  const rows: LoanStatementRow[] = [];
  for (const e of events) {
    if (e.date < fromDate) {
      running = add(running, e.balanceDelta);
      openingBalance = running;
      continue;
    }
    if (e.date > toDate) break; // sorted ascending — nothing further applies within range
    running = add(running, e.balanceDelta);
    rows.push({ date: e.date, type: e.type, amount: e.amount, endingBalance: running });
  }

  const inRange = activeRepayments.filter((r) => new Date(r.paidDate) >= fromDate && new Date(r.paidDate) <= toDate);
  return {
    loanId,
    lenderName: loan.lenderName,
    openingBalance,
    rows,
    balanceDue: await outstandingPrincipal(loanId, db),
    totalPrincipalPaid: sum(inRange.map((r) => r.principalPortion)),
    totalInterestPaid: sum(inRange.map((r) => r.interestPortion)),
  };
}

export type LoanAccountSummaryRow = {
  loanId: string;
  lenderName: string;
  status: string;
  openingPrincipal: Money;
  principalPaid: Money;
  interestPaid: Money;
  balance: Money;
};

/** One row per loan, as of a date. Reuses `outstandingPrincipal`'s own arithmetic, scoped to `asOfDate` instead of "now". */
export async function loanAccountSummary(asOfDate: Date, db: DbOrTx): Promise<LoanAccountSummaryRow[]> {
  const asOfIso = asOfDate.toISOString();
  const loans = await db.select().from(crmLoans);
  const eligible = loans.filter((l) => l.startDate <= asOfIso);

  const result: LoanAccountSummaryRow[] = [];
  for (const l of eligible) {
    const [repayments, topUps] = await Promise.all([
      db.select({ principalPortion: crmLoanRepayments.principalPortion, interestPortion: crmLoanRepayments.interestPortion, cancelledAt: crmLoanRepayments.cancelledAt, paidDate: crmLoanRepayments.paidDate }).from(crmLoanRepayments).where(eq(crmLoanRepayments.loanId, l.id)),
      db.select({ amount: crmLoanTransactions.amount, cancelledAt: crmLoanTransactions.cancelledAt, txnDate: crmLoanTransactions.txnDate }).from(crmLoanTransactions).where(and(eq(crmLoanTransactions.loanId, l.id), eq(crmLoanTransactions.type, "TOP_UP"))),
    ]);
    const inRangeRepayments = repayments.filter((r) => !r.cancelledAt && r.paidDate <= asOfIso);
    const inRangeTopUps = topUps.filter((t) => !t.cancelledAt && t.txnDate <= asOfIso);

    const principalPaid = sum(inRangeRepayments.map((r) => r.principalPortion));
    const interestPaid = sum(inRangeRepayments.map((r) => r.interestPortion));
    const openingPrincipal = add(money(l.principal), sum(inRangeTopUps.map((t) => t.amount)));
    result.push({
      loanId: l.id,
      lenderName: l.lenderName,
      status: l.status,
      openingPrincipal,
      principalPaid,
      interestPaid,
      balance: sub(openingPrincipal, principalPaid),
    });
  }
  return result.sort((a, b) => a.loanId.localeCompare(b.loanId));
}

export type RecordLoanFeeInput = {
  loanId: string;
  /** PROCESSING_FEE or CHARGES only — TOP_UP has its own function below (opposite posting direction). */
  type: "PROCESSING_FEE" | "CHARGES";
  txnDate: Date;
  amount: MoneyInput;
  /** Cash/bank account the fee or charge was paid from. */
  paymentAccountId: string;
  notes?: string | null;
  createdById: string;
  actorId: number;
};

/**
 * A one-off processing fee or an ad-hoc charge — Dr the matching expense
 * account (LOAN_PROCESSING_FEE / LOAN_CHARGES), Cr the paying account.
 * Never touches the loan's own balance: a charge paid from cash/bank is an
 * expense of the period it was paid in, not debt.
 */
export async function recordLoanFee(input: RecordLoanFeeInput, existingTx?: Tx): Promise<{ loanTransactionId: string }> {
  const run = async (tx: Tx): Promise<{ loanTransactionId: string }> => {
    const loanRows = await tx.select().from(crmLoans).where(eq(crmLoans.id, input.loanId));
    const loan = loanRows[0];
    if (!loan) throw new LoanError("That loan does not exist.");
    if (loan.status === "CANCELLED") throw new LoanError("This loan has been cancelled.");

    const amount = round(input.amount);
    if (!gt(amount, 0)) throw new LoanError("Amount must be greater than zero.");

    const loanTransactionId = randomUUID();
    const now = new Date().toISOString();
    await tx.insert(crmLoanTransactions).values({
      id: loanTransactionId,
      loanId: input.loanId,
      type: input.type,
      txnDate: input.txnDate.toISOString(),
      amount: toAmountString(amount),
      accountId: input.paymentAccountId,
      notes: input.notes?.trim() || null,
      createdById: input.createdById,
      createdAt: now,
    });

    const accountMap = await loadAccountMap(tx);
    const expenseAccountId = requireAccount(accountMap, input.type === "PROCESSING_FEE" ? "LOAN_PROCESSING_FEE" : "LOAN_CHARGES");
    const label = input.type === "PROCESSING_FEE" ? "Processing fee" : "Charges";

    const posted = await postJournalEntry(
      {
        entryDate: input.txnDate,
        narration: `${label} — ${loan.lenderName}`,
        sourceType: "LOAN_TRANSACTION",
        sourceId: loanTransactionId,
        idempotencyKey: `LOAN_TRANSACTION:${loanTransactionId}:1`,
        postedById: input.createdById,
        actorId: input.actorId,
        lines: [
          { accountId: expenseAccountId, debit: amount },
          { accountId: input.paymentAccountId, credit: amount },
        ],
      },
      tx,
    );

    await tx.update(crmLoanTransactions).set({ postedEntryId: posted.entryId }).where(eq(crmLoanTransactions.id, loanTransactionId));

    await writeAudit(tx, {
      actorId: input.actorId,
      action: "accounting.create_loan_transaction",
      entity: "crm.LoanTransaction",
      after: { loanId: input.loanId, type: input.type, amount: toAmountString(amount) },
    });

    return { loanTransactionId };
  };

  if (existingTx) return run(existingTx);
  return atomic(run);
}

export type RecordLoanTopUpInput = {
  loanId: string;
  txnDate: Date;
  amount: MoneyInput;
  /** Where the top-up landed — same shape as the original disbursement. */
  receivingAccountId: string;
  notes?: string | null;
  createdById: string;
  actorId: number;
};

/**
 * Increases the outstanding principal — Dr the receiving account, Cr the
 * loan's own account, the same shape as `createLoan`'s disbursement. Only a
 * still-ACTIVE loan can be topped up; `outstandingPrincipal` picks this up
 * automatically (it sums every non-cancelled TOP_UP into the balance).
 */
export async function recordLoanTopUp(input: RecordLoanTopUpInput, existingTx?: Tx): Promise<{ loanTransactionId: string }> {
  const run = async (tx: Tx): Promise<{ loanTransactionId: string }> => {
    const loanRows = await tx.select().from(crmLoans).where(eq(crmLoans.id, input.loanId));
    const loan = loanRows[0];
    if (!loan) throw new LoanError("That loan does not exist.");
    if (loan.status !== "ACTIVE") throw new LoanError(`This loan is ${loan.status.toLowerCase()}, not active.`);

    const amount = round(input.amount);
    if (!gt(amount, 0)) throw new LoanError("Amount must be greater than zero.");

    const loanTransactionId = randomUUID();
    const now = new Date().toISOString();
    await tx.insert(crmLoanTransactions).values({
      id: loanTransactionId,
      loanId: input.loanId,
      type: "TOP_UP",
      txnDate: input.txnDate.toISOString(),
      amount: toAmountString(amount),
      accountId: input.receivingAccountId,
      notes: input.notes?.trim() || null,
      createdById: input.createdById,
      createdAt: now,
    });

    const posted = await postJournalEntry(
      {
        entryDate: input.txnDate,
        narration: `Top-up — ${loan.lenderName}`,
        sourceType: "LOAN_TRANSACTION",
        sourceId: loanTransactionId,
        idempotencyKey: `LOAN_TRANSACTION:${loanTransactionId}:1`,
        postedById: input.createdById,
        actorId: input.actorId,
        lines: [
          { accountId: input.receivingAccountId, debit: amount },
          { accountId: loan.loanAccountId, credit: amount },
        ],
      },
      tx,
    );

    await tx.update(crmLoanTransactions).set({ postedEntryId: posted.entryId }).where(eq(crmLoanTransactions.id, loanTransactionId));

    await writeAudit(tx, {
      actorId: input.actorId,
      action: "accounting.create_loan_transaction",
      entity: "crm.LoanTransaction",
      after: { loanId: input.loanId, type: "TOP_UP", amount: toAmountString(amount) },
    });

    return { loanTransactionId };
  };

  if (existingTx) return run(existingTx);
  return atomic(run);
}

/** Reverses a fee/charge/top-up's posting — never deletes the row, mirroring `cancelLoanRepayment`. */
export async function cancelLoanTransaction(input: { loanTransactionId: string; reason: string; cancelledById: string; actorId: number }, existingTx?: Tx): Promise<void> {
  const run = async (tx: Tx): Promise<void> => {
    const txnRows = await tx.select().from(crmLoanTransactions).where(eq(crmLoanTransactions.id, input.loanTransactionId));
    const txn = txnRows[0];
    if (!txn) throw new LoanError("That loan transaction does not exist.");
    if (txn.cancelledAt) throw new LoanError("Already cancelled.");
    if (!txn.postedEntryId) throw new LoanError("This has no posting to reverse.");

    await reverseJournalEntry({ entryId: txn.postedEntryId, reason: input.reason, postedById: input.cancelledById, actorId: input.actorId }, tx);
    await tx.update(crmLoanTransactions).set({ cancelledAt: new Date().toISOString() }).where(eq(crmLoanTransactions.id, txn.id));

    await writeAudit(tx, {
      actorId: input.actorId,
      action: "accounting.cancel_loan_transaction",
      entity: "crm.LoanTransaction",
      after: { reason: input.reason },
    });
  };

  if (existingTx) return run(existingTx);
  return atomic(run);
}
