// Ported from D:\urvar-crm\src\lib\accounting\financial-reports.ts.
// profitAndLoss() was ported first (Phase 4a/4e, for the Financial Periods
// page and closeBooks()'s audit trail). Phase 4f part 1 adds the remaining
// core financial statements: trial balance, general ledger / account
// statement, balance sheet, day book (+ money-flow), cash flow summary,
// journal entry report, and the account-group/cash-on-hand balance helpers
// other reports in later 4f parts will reuse. Party/item/GST/custom-report
// functions are later 4f parts, not ported here.
import { and, asc, eq, gte, inArray, lte, ne } from "drizzle-orm";
import type { DbOrTx } from "@/db";
import { crmJournalEntries, crmJournalLines, crmLedgerAccounts } from "@/db/crm-schema";
import { add, money, sub, sum, type Money } from "./money";

/** Every entry that isn't DRAFT — a reversed entry keeps its own row and its lines are real historical postings up to the day it was reversed, so date-range filters, not status, decide what a point-in-time report includes. */
const NOT_DRAFT = ne(crmJournalEntries.status, "DRAFT");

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

// ------------------------------------------------------------ Trial Balance

export type TrialBalanceRow = { accountId: string; code: string; name: string; type: string; debit: Money; credit: Money };

/**
 * Every postable account's net balance as of `asOfDate`, placed on whichever
 * side is net-positive — a debit-normal account with a net credit balance
 * (a contra situation) shows in the Credit column, not as a negative debit.
 * Zero-activity accounts are omitted. Sum(debit column) always equals
 * Sum(credit column) by the posting service's own balance invariant.
 */
export async function trialBalance(asOfDate: Date, db: DbOrTx): Promise<TrialBalanceRow[]> {
  const asOfIso = asOfDate.toISOString();
  const lines = await db
    .select({ accountId: crmJournalLines.accountId, debit: crmJournalLines.debit, credit: crmJournalLines.credit })
    .from(crmJournalLines)
    .innerJoin(crmJournalEntries, eq(crmJournalEntries.id, crmJournalLines.entryId))
    .where(and(NOT_DRAFT, lte(crmJournalEntries.entryDate, asOfIso)));

  const byAccount = new Map<string, { debit: Money; credit: Money }>();
  for (const l of lines) {
    const existing = byAccount.get(l.accountId) ?? { debit: money(0), credit: money(0) };
    byAccount.set(l.accountId, { debit: add(existing.debit, l.debit), credit: add(existing.credit, l.credit) });
  }
  if (byAccount.size === 0) return [];

  const accounts = await db
    .select({ id: crmLedgerAccounts.id, code: crmLedgerAccounts.code, name: crmLedgerAccounts.name, type: crmLedgerAccounts.type })
    .from(crmLedgerAccounts)
    .where(inArray(crmLedgerAccounts.id, [...byAccount.keys()]));

  const rows: TrialBalanceRow[] = [];
  for (const account of accounts) {
    const movement = byAccount.get(account.id);
    if (!movement) continue;
    const net = sub(movement.debit, movement.credit);
    if (net.isZero()) continue;
    rows.push({
      accountId: account.id,
      code: account.code,
      name: account.name,
      type: account.type,
      debit: net.isPositive() ? net : money(0),
      credit: net.isNegative() ? net.negated() : money(0),
    });
  }
  return rows.sort((a, b) => a.code.localeCompare(b.code));
}

// ------------------------------------------------------------ General Ledger / Account Statement

export type LedgerLine = {
  entryId: string;
  entryNumber: string;
  entryDate: string;
  narration: string;
  sourceType: string;
  debit: Money;
  credit: Money;
  runningBalance: Money;
};
export type GeneralLedgerResult = {
  account: { id: string; code: string; name: string; type: string; normalBalance: string };
  openingBalance: Money;
  lines: LedgerLine[];
  closingBalance: Money;
};

/**
 * One account's transaction history over a date range, with a running
 * balance — this doubles as the cash book or bank book when `accountId`
 * resolves to Cash on Hand or a bank account, so no separate cash/bank book
 * implementation exists.
 */
export async function generalLedger(accountId: string, fromDate: Date, toDate: Date, db: DbOrTx): Promise<GeneralLedgerResult> {
  const [account] = await db
    .select({ id: crmLedgerAccounts.id, code: crmLedgerAccounts.code, name: crmLedgerAccounts.name, type: crmLedgerAccounts.type, normalBalance: crmLedgerAccounts.normalBalance })
    .from(crmLedgerAccounts)
    .where(eq(crmLedgerAccounts.id, accountId));
  if (!account) throw new Error(`Ledger account not found: ${accountId}`);
  const sign = account.normalBalance === "DEBIT" ? 1 : -1;

  const fromIso = fromDate.toISOString();
  const toIso = toDate.toISOString();

  const priorLines = await db
    .select({ debit: crmJournalLines.debit, credit: crmJournalLines.credit })
    .from(crmJournalLines)
    .innerJoin(crmJournalEntries, eq(crmJournalEntries.id, crmJournalLines.entryId))
    .where(and(eq(crmJournalLines.accountId, accountId), NOT_DRAFT, lte(crmJournalEntries.entryDate, fromIso)));
  const priorNet = sum(priorLines.map((l) => sub(l.debit, l.credit)));
  const openingBalance = priorNet.times(sign);

  const rows = await db
    .select({
      entryId: crmJournalLines.entryId,
      entryNumber: crmJournalEntries.entryNumber,
      entryDate: crmJournalEntries.entryDate,
      narration: crmJournalEntries.narration,
      sourceType: crmJournalEntries.sourceType,
      debit: crmJournalLines.debit,
      credit: crmJournalLines.credit,
    })
    .from(crmJournalLines)
    .innerJoin(crmJournalEntries, eq(crmJournalEntries.id, crmJournalLines.entryId))
    .where(and(eq(crmJournalLines.accountId, accountId), NOT_DRAFT, gte(crmJournalEntries.entryDate, fromIso), lte(crmJournalEntries.entryDate, toIso)))
    .orderBy(asc(crmJournalEntries.entryDate), asc(crmJournalEntries.entryNumber), asc(crmJournalLines.lineNumber));

  let running = openingBalance;
  const lines: LedgerLine[] = rows.map((line) => {
    running = add(running, sub(line.debit, line.credit).times(sign));
    return {
      entryId: line.entryId,
      entryNumber: line.entryNumber,
      entryDate: line.entryDate,
      narration: line.narration,
      sourceType: line.sourceType,
      debit: money(line.debit),
      credit: money(line.credit),
      runningBalance: running,
    };
  });

  return { account, openingBalance, lines, closingBalance: running };
}

// ------------------------------------------------------------ Balance Sheet

export type BalanceSheetSection = { groupName: string; lines: PnlLine[]; total: Money };
export type BalanceSheetResult = {
  assets: BalanceSheetSection[];
  totalAssets: Money;
  liabilities: BalanceSheetSection[];
  totalLiabilities: Money;
  equity: BalanceSheetSection[];
  /** Cumulative Income - Expenses from inception to `asOfDate`, folded into equity as a plug — there is no period-close-to-retained-earnings transfer entry in this system. */
  currentEarnings: Money;
  totalEquity: Money;
  /** True when Assets = Liabilities + Equity, which double-entry guarantees unless something bypassed the posting service. */
  balances: boolean;
};

/**
 * Assets, Liabilities and Equity as of a date. Guaranteed to balance by the
 * posting service's own invariant (Σdebit = Σcredit on every entry), with
 * cumulative Income − Expenses folded into Equity as "Current Earnings" —
 * this system has no formal year-end closing entry that moves P&L into
 * Retained Earnings, so the report computes the same result the way a
 * spreadsheet trial balance would.
 */
export async function balanceSheet(asOfDate: Date, db: DbOrTx): Promise<BalanceSheetResult> {
  const asOfIso = asOfDate.toISOString();
  const lines = await db
    .select({ accountId: crmJournalLines.accountId, debit: crmJournalLines.debit, credit: crmJournalLines.credit })
    .from(crmJournalLines)
    .innerJoin(crmJournalEntries, eq(crmJournalEntries.id, crmJournalLines.entryId))
    .where(and(NOT_DRAFT, lte(crmJournalEntries.entryDate, asOfIso)));

  const byAccount = new Map<string, { debit: Money; credit: Money }>();
  for (const l of lines) {
    const existing = byAccount.get(l.accountId) ?? { debit: money(0), credit: money(0) };
    byAccount.set(l.accountId, { debit: add(existing.debit, l.debit), credit: add(existing.credit, l.credit) });
  }

  const allAccounts = await db.select({ id: crmLedgerAccounts.id, code: crmLedgerAccounts.code, name: crmLedgerAccounts.name, type: crmLedgerAccounts.type, parentId: crmLedgerAccounts.parentId }).from(crmLedgerAccounts);
  const accountById = new Map(allAccounts.map((a) => [a.id, a]));

  const group = (type: "ASSET" | "LIABILITY" | "EQUITY"): BalanceSheetSection[] => {
    const byGroup = new Map<string, PnlLine[]>();
    for (const [accountId, movement] of byAccount) {
      const account = accountById.get(accountId);
      if (!account || account.type !== type) continue;
      const raw = sub(movement.debit, movement.credit);
      // Assets are debit-normal; liabilities and equity are credit-normal.
      const amount = type === "ASSET" ? raw : raw.negated();
      if (amount.isZero()) continue;
      const groupName = (account.parentId ? accountById.get(account.parentId)?.name : undefined) ?? account.type;
      const list = byGroup.get(groupName) ?? [];
      list.push({ accountId: account.id, code: account.code, name: account.name, amount });
      byGroup.set(groupName, list);
    }
    return [...byGroup.entries()]
      .map(([groupName, groupLines]) => ({
        groupName,
        lines: groupLines.sort((a, b) => a.code.localeCompare(b.code)),
        total: sum(groupLines.map((l) => l.amount)),
      }))
      .sort((a, b) => a.groupName.localeCompare(b.groupName));
  };

  const assets = group("ASSET");
  const liabilities = group("LIABILITY");
  const equity = group("EQUITY");

  const totalAssets = sum(assets.map((s) => s.total));
  const totalLiabilities = sum(liabilities.map((s) => s.total));
  const totalEquityAccounts = sum(equity.map((s) => s.total));

  const pnl = await profitAndLoss(new Date(0), asOfDate, db);
  const currentEarnings = pnl.netProfit;
  const totalEquity = add(totalEquityAccounts, currentEarnings);

  return {
    assets,
    totalAssets,
    liabilities,
    totalLiabilities,
    equity,
    currentEarnings,
    totalEquity,
    balances: totalAssets.equals(add(totalLiabilities, totalEquity)),
  };
}

// ------------------------------------------------------------ Day Book

export type DayBookLine = { accountId: string; accountCode: string; accountName: string; debit: Money; credit: Money };
export type DayBookEntry = { entryId: string; entryNumber: string; entryDate: string; narration: string; sourceType: string; lines: DayBookLine[] };

/** Every posted entry in a date range, across every account, in the order it happened — the chronological "all transactions" view Day Book means. */
export async function dayBook(fromDate: Date, toDate: Date, db: DbOrTx): Promise<DayBookEntry[]> {
  const fromIso = fromDate.toISOString();
  const toIso = toDate.toISOString();

  const entries = await db
    .select({ id: crmJournalEntries.id, entryNumber: crmJournalEntries.entryNumber, entryDate: crmJournalEntries.entryDate, narration: crmJournalEntries.narration, sourceType: crmJournalEntries.sourceType })
    .from(crmJournalEntries)
    .where(and(NOT_DRAFT, gte(crmJournalEntries.entryDate, fromIso), lte(crmJournalEntries.entryDate, toIso)))
    .orderBy(asc(crmJournalEntries.entryDate), asc(crmJournalEntries.entryNumber));
  if (entries.length === 0) return [];

  const entryIds = entries.map((e) => e.id);
  const lines = await db
    .select({ entryId: crmJournalLines.entryId, accountId: crmJournalLines.accountId, debit: crmJournalLines.debit, credit: crmJournalLines.credit, accountCode: crmLedgerAccounts.code, accountName: crmLedgerAccounts.name, lineNumber: crmJournalLines.lineNumber })
    .from(crmJournalLines)
    .innerJoin(crmLedgerAccounts, eq(crmLedgerAccounts.id, crmJournalLines.accountId))
    .where(inArray(crmJournalLines.entryId, entryIds))
    .orderBy(asc(crmJournalLines.lineNumber));
  const linesByEntry = new Map<string, DayBookLine[]>();
  for (const l of lines) {
    const list = linesByEntry.get(l.entryId) ?? [];
    list.push({ accountId: l.accountId, accountCode: l.accountCode, accountName: l.accountName, debit: money(l.debit), credit: money(l.credit) });
    linesByEntry.set(l.entryId, list);
  }

  return entries.map((e) => ({ entryId: e.id, entryNumber: e.entryNumber, entryDate: e.entryDate, narration: e.narration, sourceType: e.sourceType, lines: linesByEntry.get(e.id) ?? [] }));
}

export type DayBookMoneyFlowEntry = DayBookEntry & { moneyIn: Money; moneyOut: Money };
export type DayBookMoneyFlowResult = { entries: DayBookMoneyFlowEntry[]; totalIn: Money; totalOut: Money; net: Money };

/**
 * `dayBook()` with Vyapar-style Money In / Money Out columns added —
 * "cash-like" being Cash on Hand (1110), every child of Bank Accounts
 * (1120), and the two cheque-in-transit clearing accounts (1115
 * Undeposited Cheques, 2165 Unwithdrawn Cheques). Per entry, Money In is the
 * net debit and Money Out the net credit across only its cash-like lines —
 * netted, not summed separately, so a transfer between two cash-like
 * accounts (deposit, withdrawal, bank-to-bank, a cheque clearing) nets to
 * 0/0 rather than showing as both an equal Money In and Money Out.
 */
export async function dayBookMoneyFlow(fromDate: Date, toDate: Date, db: DbOrTx): Promise<DayBookMoneyFlowResult> {
  const [entries, cashLikeIds] = await Promise.all([dayBook(fromDate, toDate, db), cashLikeAccountIds(db)]);

  const withFlow: DayBookMoneyFlowEntry[] = entries.map((entry) => {
    let net = money(0);
    for (const line of entry.lines) {
      if (!cashLikeIds.has(line.accountId)) continue;
      net = add(net, sub(line.debit, line.credit));
    }
    return { ...entry, moneyIn: net.isPositive() ? net : money(0), moneyOut: net.isNegative() ? net.negated() : money(0) };
  });

  const totalIn = sum(withFlow.map((e) => e.moneyIn));
  const totalOut = sum(withFlow.map((e) => e.moneyOut));
  return { entries: withFlow, totalIn, totalOut, net: sub(totalIn, totalOut) };
}

/** Cash on Hand, every postable child of Bank Accounts, and the two cheque-clearing accounts — shared by dayBookMoneyFlow() and cashFlowSummary(). */
async function cashLikeAccountIds(db: DbOrTx): Promise<Set<string>> {
  const [cashAccount, bankGroup, undeposited, unwithdrawn] = await Promise.all([
    db.select({ id: crmLedgerAccounts.id }).from(crmLedgerAccounts).where(eq(crmLedgerAccounts.code, "1110")).then((r) => r[0]),
    db.select({ id: crmLedgerAccounts.id }).from(crmLedgerAccounts).where(eq(crmLedgerAccounts.code, "1120")).then((r) => r[0]),
    db.select({ id: crmLedgerAccounts.id }).from(crmLedgerAccounts).where(eq(crmLedgerAccounts.code, "1115")).then((r) => r[0]),
    db.select({ id: crmLedgerAccounts.id }).from(crmLedgerAccounts).where(eq(crmLedgerAccounts.code, "2165")).then((r) => r[0]),
  ]);
  const bankChildren = bankGroup
    ? await db.select({ id: crmLedgerAccounts.id }).from(crmLedgerAccounts).where(and(eq(crmLedgerAccounts.parentId, bankGroup.id), eq(crmLedgerAccounts.isPostable, true)))
    : [];
  return new Set([cashAccount?.id, undeposited?.id, unwithdrawn?.id, ...bankChildren.map((c) => c.id)].filter((id): id is string => !!id));
}

// ------------------------------------------------------------ Cash Flow

export type CashFlowBucket = { sourceType: string; inflow: Money; outflow: Money; net: Money };
export type CashFlowSummaryResult = { buckets: CashFlowBucket[]; totalInflow: Money; totalOutflow: Money; netChange: Money };

/**
 * Net movement through the cash and bank accounts over a range, bucketed by
 * what caused it (sales receipts, supplier payments, expenses, manual
 * entries). A simplified cash-movement summary, not a formal
 * operating/investing/financing statement.
 */
export async function cashFlowSummary(fromDate: Date, toDate: Date, db: DbOrTx): Promise<CashFlowSummaryResult> {
  const ids = [...(await cashLikeAccountIds(db))];
  if (ids.length === 0) return { buckets: [], totalInflow: money(0), totalOutflow: money(0), netChange: money(0) };

  const fromIso = fromDate.toISOString();
  const toIso = toDate.toISOString();
  const lines = await db
    .select({ debit: crmJournalLines.debit, credit: crmJournalLines.credit, sourceType: crmJournalEntries.sourceType })
    .from(crmJournalLines)
    .innerJoin(crmJournalEntries, eq(crmJournalEntries.id, crmJournalLines.entryId))
    .where(and(inArray(crmJournalLines.accountId, ids), NOT_DRAFT, gte(crmJournalEntries.entryDate, fromIso), lte(crmJournalEntries.entryDate, toIso)));

  const byBucket = new Map<string, { inflow: Money; outflow: Money }>();
  for (const line of lines) {
    const b = byBucket.get(line.sourceType) ?? { inflow: money(0), outflow: money(0) };
    b.inflow = add(b.inflow, line.debit);
    b.outflow = add(b.outflow, line.credit);
    byBucket.set(line.sourceType, b);
  }
  const buckets = [...byBucket.entries()].map(([sourceType, b]) => ({ sourceType, inflow: b.inflow, outflow: b.outflow, net: sub(b.inflow, b.outflow) })).sort((a, b) => a.sourceType.localeCompare(b.sourceType));

  const totalInflow = sum(buckets.map((b) => b.inflow));
  const totalOutflow = sum(buckets.map((b) => b.outflow));
  return { buckets, totalInflow, totalOutflow, netChange: sub(totalInflow, totalOutflow) };
}

// ------------------------------------------------------------ Journal Entry Report

export type JournalEntryReportLine = { entryId: string; entryNumber: string; entryDate: string; narration: string; accountCode: string; accountName: string; debit: Money; credit: Money };

/**
 * Every manually-posted journal entry's lines in range — scoped to
 * `sourceType: "MANUAL"` on purpose: every other entry already has its own
 * document-shaped report (a receipt has the Day Book/Sale Report, a loan
 * repayment the Loan Statement…), and a manual journal is the one kind of
 * posting with no document behind it at all.
 */
export async function journalEntryReport(fromDate: Date, toDate: Date, db: DbOrTx): Promise<JournalEntryReportLine[]> {
  const fromIso = fromDate.toISOString();
  const toIso = toDate.toISOString();
  const rows = await db
    .select({
      entryId: crmJournalEntries.id,
      entryNumber: crmJournalEntries.entryNumber,
      entryDate: crmJournalEntries.entryDate,
      narration: crmJournalEntries.narration,
      accountCode: crmLedgerAccounts.code,
      accountName: crmLedgerAccounts.name,
      debit: crmJournalLines.debit,
      credit: crmJournalLines.credit,
    })
    .from(crmJournalLines)
    .innerJoin(crmJournalEntries, eq(crmJournalEntries.id, crmJournalLines.entryId))
    .innerJoin(crmLedgerAccounts, eq(crmLedgerAccounts.id, crmJournalLines.accountId))
    .where(and(eq(crmJournalEntries.sourceType, "MANUAL"), NOT_DRAFT, gte(crmJournalEntries.entryDate, fromIso), lte(crmJournalEntries.entryDate, toIso)))
    .orderBy(asc(crmJournalEntries.entryDate), asc(crmJournalEntries.entryNumber), asc(crmJournalLines.lineNumber));

  return rows.map((l) => ({ ...l, debit: money(l.debit), credit: money(l.credit) }));
}

// ------------------------------------------------------------ Cash, Bank & Assets group balances

export type AccountGroupBalance = { accountId: string; code: string; name: string; balance: Money };
export type AccountGroupResult = { groupName: string; accounts: AccountGroupBalance[]; total: Money };

/**
 * Net balances for every postable account under a named parent group, as of
 * a date — reuses balanceSheet()'s own group-by-parent logic, just scoped
 * to one named group. Backs Bank Accounts (parent "1120"), Fixed Assets
 * ("1200") and Loan Accounts ("2220").
 */
export async function accountGroupBalances(parentCode: string, asOfDate: Date, db: DbOrTx): Promise<AccountGroupResult | null> {
  const [parent] = await db.select().from(crmLedgerAccounts).where(eq(crmLedgerAccounts.code, parentCode));
  if (!parent) return null;

  const children = await db
    .select({ id: crmLedgerAccounts.id, code: crmLedgerAccounts.code, name: crmLedgerAccounts.name })
    .from(crmLedgerAccounts)
    .where(and(eq(crmLedgerAccounts.parentId, parent.id), eq(crmLedgerAccounts.isPostable, true)));
  if (children.length === 0) return { groupName: parent.name, accounts: [], total: money(0) };

  const asOfIso = asOfDate.toISOString();
  const childIds = children.map((c) => c.id);
  const lines = await db
    .select({ accountId: crmJournalLines.accountId, debit: crmJournalLines.debit, credit: crmJournalLines.credit })
    .from(crmJournalLines)
    .innerJoin(crmJournalEntries, eq(crmJournalEntries.id, crmJournalLines.entryId))
    .where(and(inArray(crmJournalLines.accountId, childIds), NOT_DRAFT, lte(crmJournalEntries.entryDate, asOfIso)));

  const byAccount = new Map<string, Money>();
  for (const l of lines) {
    byAccount.set(l.accountId, add(byAccount.get(l.accountId) ?? money(0), sub(l.debit, l.credit)));
  }

  // Sign by the PARENT's own normal balance, not each child's — a contra
  // account (e.g. 1290 Accumulated Depreciation, normalBalance CREDIT, but
  // living inside the debit-normal Fixed Assets group) must still net DOWN
  // the group total rather than add to it.
  const groupSign = parent.normalBalance === "DEBIT" ? 1 : -1;
  const accounts: AccountGroupBalance[] = children.map((c) => ({ accountId: c.id, code: c.code, name: c.name, balance: (byAccount.get(c.id) ?? money(0)).times(groupSign) }));
  return { groupName: parent.name, accounts, total: sum(accounts.map((a) => a.balance)) };
}

/** Cash on Hand (1110) has no children of its own — it IS the account — so its balance is read directly rather than through accountGroupBalances. */
export async function cashOnHandBalance(asOfDate: Date, db: DbOrTx): Promise<AccountGroupBalance | null> {
  const [account] = await db.select().from(crmLedgerAccounts).where(eq(crmLedgerAccounts.code, "1110"));
  if (!account) return null;
  const asOfIso = asOfDate.toISOString();
  const lines = await db
    .select({ debit: crmJournalLines.debit, credit: crmJournalLines.credit })
    .from(crmJournalLines)
    .innerJoin(crmJournalEntries, eq(crmJournalEntries.id, crmJournalLines.entryId))
    .where(and(eq(crmJournalLines.accountId, account.id), NOT_DRAFT, lte(crmJournalEntries.entryDate, asOfIso)));
  const balance = sum(lines.map((l) => sub(l.debit, l.credit))); // Cash is debit-normal
  return { accountId: account.id, code: account.code, name: account.name, balance };
}
