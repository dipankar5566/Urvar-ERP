// Ported from D:\urvar-crm\src\lib\accounting\financial-reports.ts — only
// profitAndLoss(), which the Financial Periods page needs for its
// per-year net-profit summary and closeBooks()'s audit trail. The other 38
// report pages (trial balance, balance sheet, GSTR-1/2/3B, HSN, ageing,
// the custom-report builder) are Phase 4f scope, not ported here.
import { and, eq, gte, inArray, lte, ne } from "drizzle-orm";
import type { DbOrTx } from "@/db";
import { crmJournalEntries, crmJournalLines, crmLedgerAccounts } from "@/db/crm-schema";
import { sub, sum, type Money } from "./money";

export type PnlLine = { accountId: string; code: string; name: string; amount: Money };
export type ProfitAndLossResult = {
  income: PnlLine[];
  totalIncome: Money;
  expenses: PnlLine[];
  totalExpenses: Money;
  netProfit: Money;
};

/** Net movement per INCOME/EXPENSE account between two dates (inclusive),
 * over posted/reversed entries only — DRAFT never existed as far as a
 * report is concerned. */
export async function profitAndLoss(fromDate: Date, toDate: Date, db: DbOrTx): Promise<ProfitAndLossResult> {
  const fromIso = fromDate.toISOString();
  const toIso = toDate.toISOString();

  const lines = await db
    .select({ accountId: crmJournalLines.accountId, debit: crmJournalLines.debit, credit: crmJournalLines.credit })
    .from(crmJournalLines)
    .innerJoin(crmJournalEntries, eq(crmJournalEntries.id, crmJournalLines.entryId))
    .where(and(ne(crmJournalEntries.status, "DRAFT"), gte(crmJournalEntries.entryDate, fromIso), lte(crmJournalEntries.entryDate, toIso)));

  const byAccount = new Map<string, { debit: Money; credit: Money }>();
  for (const l of lines) {
    const existing = byAccount.get(l.accountId) ?? { debit: sum([]), credit: sum([]) };
    byAccount.set(l.accountId, { debit: existing.debit.plus(l.debit), credit: existing.credit.plus(l.credit) });
  }

  const accountIds = [...byAccount.keys()];
  const accounts = accountIds.length
    ? await db
        .select({ id: crmLedgerAccounts.id, code: crmLedgerAccounts.code, name: crmLedgerAccounts.name, type: crmLedgerAccounts.type })
        .from(crmLedgerAccounts)
        .where(and(inArray(crmLedgerAccounts.id, accountIds), inArray(crmLedgerAccounts.type, ["INCOME", "EXPENSE"])))
    : [];

  const income: PnlLine[] = [];
  const expenses: PnlLine[] = [];
  for (const account of accounts) {
    const movement = byAccount.get(account.id);
    if (!movement) continue;
    if (account.type === "INCOME") {
      // Credit-normal, but contra rows (returns, discounts) are DEBIT-normal
      // and net out correctly here since they're summed the same way.
      const amount = sub(movement.credit, movement.debit);
      if (!amount.isZero()) income.push({ accountId: account.id, code: account.code, name: account.name, amount });
    } else {
      const amount = sub(movement.debit, movement.credit);
      if (!amount.isZero()) expenses.push({ accountId: account.id, code: account.code, name: account.name, amount });
    }
  }
  income.sort((a, b) => a.code.localeCompare(b.code));
  expenses.sort((a, b) => a.code.localeCompare(b.code));

  const totalIncome = sum(income.map((l) => l.amount));
  const totalExpenses = sum(expenses.map((l) => l.amount));
  return { income, totalIncome, expenses, totalExpenses, netProfit: sub(totalIncome, totalExpenses) };
}
