import { and, eq, gte, lte } from "drizzle-orm";
import type { Tx } from "@/db";
import { crmFinancialPeriods, crmJournalEntries, crmLedgerAccounts } from "@/db/crm-schema";
import { postJournalEntry, reverseJournalEntry, PostingError } from "./posting";
import { round, toAmountString } from "./money";

/**
 * HR cash-out to Accounting (HR redesign Release 5).
 *
 * Every salary instalment and every salary advance is booked the moment money
 * leaves: Dr Salaries & Wages (5410) / Cr Cash on Hand or Bank. Books are
 * therefore cash-basis for payroll — an advance is expensed when handed over,
 * and the later salary instalment is already net of what was recovered, so a
 * month's expense still adds up to its gross.
 *
 * Voiding the HR record reverses its entry; nothing here edits a posted row.
 */

export const SALARIES_AND_WAGES_CODE = "5410";

export type PayrollKind = "SALARY_PAYMENT" | "SALARY_ADVANCE";
export type PayrollMode = "cash" | "bank" | "upi" | "cheque";

export class PayrollPostingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PayrollPostingError";
  }
}

export type PayrollPayoutInput = {
  kind: PayrollKind;
  /** salary_payment_instalments.id or salary_advances.id */
  recordId: number;
  /** Date-only ISO, the day the money moved. */
  date: string;
  amount: number;
  mode: PayrollMode;
  narration: string;
  /** crm."User" id of the signed-in user. */
  postedById: string;
  actorId: number;
};

function asUtcDate(dateISO: string): Date {
  return new Date(`${dateISO}T00:00:00.000Z`);
}

async function wrap<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (e) {
    if (e instanceof PostingError) throw new PayrollPostingError(`Could not post to Accounting — ${e.message}`);
    throw e;
  }
}

/** Books one payout and returns the journal entry id to store on the HR row. */
export async function postPayrollPayout(input: PayrollPayoutInput, tx: Tx): Promise<string> {
  const amount = round(input.amount);
  if (!amount.isPositive()) throw new PayrollPostingError("A payroll posting needs a positive amount.");

  const expense = (await tx.select({ id: crmLedgerAccounts.id }).from(crmLedgerAccounts).where(eq(crmLedgerAccounts.code, SALARIES_AND_WAGES_CODE)))[0];
  if (!expense) throw new PayrollPostingError(`Ledger account ${SALARIES_AND_WAGES_CODE} (Salaries & Wages) is missing.`);

  const posted = await wrap(() =>
    postJournalEntry(
      {
        entryDate: asUtcDate(input.date),
        narration: input.narration,
        sourceType: input.kind,
        sourceId: String(input.recordId),
        idempotencyKey: `${input.kind}:${input.recordId}:1`,
        postedById: input.postedById,
        actorId: input.actorId,
        lines: [
          { accountId: expense.id, debit: toAmountString(amount) },
          { accountKey: input.mode === "cash" ? "CASH_ON_HAND" : "BANK_DEFAULT", credit: toAmountString(amount) },
        ],
      },
      tx
    )
  );
  return posted.entryId;
}

/**
 * Reverses a payout's entry. The reversal sits on the original date so the
 * two net to zero in that period; if that period is no longer open it goes on
 * `today` instead, which keeps closed periods untouched.
 */
export async function reversePayrollPayout(input: { entryId: string; reason: string; today: string; postedById: string; actorId: number }, tx: Tx): Promise<string> {
  const original = (await tx.select({ entryDate: crmJournalEntries.entryDate }).from(crmJournalEntries).where(eq(crmJournalEntries.id, input.entryId)))[0];
  if (!original) throw new PayrollPostingError(`Journal entry ${input.entryId} does not exist.`);

  // entryDate is a timestamp-without-time-zone string; parse it as UTC so the
  // digits survive (a bare new Date() would read it as local time).
  const originalDate = new Date(`${original.entryDate.replace(" ", "T")}Z`);
  const dateIso = originalDate.toISOString();
  const period = (
    await tx
      .select({ status: crmFinancialPeriods.status })
      .from(crmFinancialPeriods)
      .where(and(lte(crmFinancialPeriods.startDate, dateIso), gte(crmFinancialPeriods.endDate, dateIso)))
  )[0];
  const reversalDate = period?.status === "OPEN" ? originalDate : asUtcDate(input.today);

  const reversed = await wrap(() =>
    reverseJournalEntry({ entryId: input.entryId, reason: input.reason, postedById: input.postedById, actorId: input.actorId, reversalDate }, tx)
  );
  return reversed.entryId;
}
