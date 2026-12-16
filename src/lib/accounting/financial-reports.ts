// Ported from D:\urvar-crm\src\lib\accounting\financial-reports.ts.
// profitAndLoss() was ported first (Phase 4a/4e, for the Financial Periods
// page and closeBooks()'s audit trail). Phase 4f part 1 added the core
// financial statements (trial balance, general ledger, balance sheet, day
// book, cash flow, journal entry report). Phase 4f part 2 added party/item/
// business reports. Phase 4f part 3 adds the GST registers (tax summary,
// outward supply register, HSN summary) — GSTR-1/2/3B returns and the
// custom-report builder are still later 4f parts.
import { and, asc, eq, gt, gte, inArray, isNotNull, lte, ne } from "drizzle-orm";
import type { DbOrTx } from "@/db";
import {
  crmCustomers,
  crmExpenseItems,
  crmExpenses,
  crmJournalEntries,
  crmJournalLines,
  crmLedgerAccounts,
  crmOtherIncome,
  crmOtherIncomeItems,
  crmProducts,
  crmPurchaseInvoices,
  crmSalesInvoiceItems,
  crmSalesInvoices,
  crmSuppliers,
} from "@/db/crm-schema";
import { loadAccountMap, type AccountKey } from "./account-map";
import { outstandingOnInvoice } from "./receipts";
import { outstandingOnPurchaseInvoice } from "./supplier-payments";
import { add, money, mul, percentOf, round, sub, sum, type Money } from "./money";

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

// ------------------------------------------------------------ Ageing

export type AgeingBucketKey = "current" | "d1_30" | "d31_60" | "d61_90" | "d90_plus";
export const AGEING_BUCKET_LABELS: Record<AgeingBucketKey, string> = {
  current: "Current",
  d1_30: "1-30 days",
  d31_60: "31-60 days",
  d61_90: "61-90 days",
  d90_plus: "90+ days",
};
export const AGEING_BUCKET_KEYS: AgeingBucketKey[] = ["current", "d1_30", "d31_60", "d61_90", "d90_plus"];

function ageingBucket(daysOverdue: number): AgeingBucketKey {
  if (daysOverdue <= 0) return "current";
  if (daysOverdue <= 30) return "d1_30";
  if (daysOverdue <= 60) return "d31_60";
  if (daysOverdue <= 90) return "d61_90";
  return "d90_plus";
}

export type AgeingRow = { partyId: string; partyName: string; buckets: Record<AgeingBucketKey, Money>; total: Money };

function emptyBuckets(): Record<AgeingBucketKey, Money> {
  return { current: money(0), d1_30: money(0), d31_60: money(0), d61_90: money(0), d90_plus: money(0) };
}

/** Every customer with an open (non-fully-paid, non-cancelled) invoice, bucketed by days past `dueDate`. An invoice with no due date is treated as `current`. */
export async function accountsReceivableAgeing(asOfDate: Date, db: DbOrTx): Promise<AgeingRow[]> {
  const asOfIso = asOfDate.toISOString();
  const invoices = await db
    .select({ id: crmSalesInvoices.id, customerId: crmSalesInvoices.customerId, dueDate: crmSalesInvoices.dueDate, customerName: crmCustomers.name })
    .from(crmSalesInvoices)
    .innerJoin(crmCustomers, eq(crmCustomers.id, crmSalesInvoices.customerId))
    .where(and(inArray(crmSalesInvoices.status, ["POSTED", "PARTIALLY_PAID"]), lte(crmSalesInvoices.invoiceDate, asOfIso)));

  const byCustomer = new Map<string, AgeingRow>();
  for (const inv of invoices) {
    const outstanding = await outstandingOnInvoice(inv.id, db);
    if (outstanding.isZero()) continue;
    const daysOverdue = inv.dueDate ? Math.floor((asOfDate.getTime() - new Date(inv.dueDate).getTime()) / 86400000) : 0;
    const bucket = ageingBucket(daysOverdue);
    const row = byCustomer.get(inv.customerId) ?? { partyId: inv.customerId, partyName: inv.customerName, buckets: emptyBuckets(), total: money(0) };
    row.buckets[bucket] = add(row.buckets[bucket], outstanding);
    row.total = add(row.total, outstanding);
    byCustomer.set(inv.customerId, row);
  }
  return [...byCustomer.values()].sort((a, b) => b.total.comparedTo(a.total));
}

/** Every supplier with an open purchase invoice, bucketed by days since `invoiceDate` — PurchaseInvoice has no due-date field. */
export async function accountsPayableAgeing(asOfDate: Date, db: DbOrTx): Promise<AgeingRow[]> {
  const asOfIso = asOfDate.toISOString();
  const invoices = await db
    .select({ id: crmPurchaseInvoices.id, supplierId: crmPurchaseInvoices.supplierId, invoiceDate: crmPurchaseInvoices.invoiceDate, supplierName: crmSuppliers.name })
    .from(crmPurchaseInvoices)
    .innerJoin(crmSuppliers, eq(crmSuppliers.id, crmPurchaseInvoices.supplierId))
    .where(and(inArray(crmPurchaseInvoices.status, ["POSTED", "PARTIALLY_PAID"]), lte(crmPurchaseInvoices.invoiceDate, asOfIso)));

  const bySupplier = new Map<string, AgeingRow>();
  for (const inv of invoices) {
    const outstanding = await outstandingOnPurchaseInvoice(inv.id, db);
    if (outstanding.isZero()) continue;
    const daysOverdue = Math.floor((asOfDate.getTime() - new Date(inv.invoiceDate).getTime()) / 86400000);
    const bucket = ageingBucket(daysOverdue);
    const row = bySupplier.get(inv.supplierId) ?? { partyId: inv.supplierId, partyName: inv.supplierName, buckets: emptyBuckets(), total: money(0) };
    row.buckets[bucket] = add(row.buckets[bucket], outstanding);
    row.total = add(row.total, outstanding);
    bySupplier.set(inv.supplierId, row);
  }
  return [...bySupplier.values()].sort((a, b) => b.total.comparedTo(a.total));
}

export type InvoiceAgeingRow = { invoiceId: string; invoiceNumber: string; invoiceDate: string; customerName: string; dueDate: string | null; daysOverdue: number; bucket: AgeingBucketKey; outstanding: Money };

/** One row per open sales invoice, unlike accountsReceivableAgeing's per-customer net — Vyapar's "Sales Aging" is bill-wise. */
export async function salesAgeingByInvoice(asOfDate: Date, db: DbOrTx): Promise<InvoiceAgeingRow[]> {
  const asOfIso = asOfDate.toISOString();
  const invoices = await db
    .select({ id: crmSalesInvoices.id, invoiceNumber: crmSalesInvoices.invoiceNumber, invoiceDate: crmSalesInvoices.invoiceDate, dueDate: crmSalesInvoices.dueDate, customerName: crmCustomers.name })
    .from(crmSalesInvoices)
    .innerJoin(crmCustomers, eq(crmCustomers.id, crmSalesInvoices.customerId))
    .where(and(inArray(crmSalesInvoices.status, ["POSTED", "PARTIALLY_PAID"]), lte(crmSalesInvoices.invoiceDate, asOfIso)))
    .orderBy(asc(crmSalesInvoices.invoiceDate));

  const rows: InvoiceAgeingRow[] = [];
  for (const inv of invoices) {
    const outstanding = await outstandingOnInvoice(inv.id, db);
    if (outstanding.isZero()) continue;
    const daysOverdue = inv.dueDate ? Math.floor((asOfDate.getTime() - new Date(inv.dueDate).getTime()) / 86400000) : 0;
    rows.push({ invoiceId: inv.id, invoiceNumber: inv.invoiceNumber, invoiceDate: inv.invoiceDate, customerName: inv.customerName, dueDate: inv.dueDate, daysOverdue, bucket: ageingBucket(daysOverdue), outstanding });
  }
  return rows.sort((a, b) => b.daysOverdue - a.daysOverdue);
}

// ------------------------------------------------------------ Bill Wise Profit

export type BillProfitRow = { invoiceId: string; invoiceNumber: string; invoiceDate: string; customerName: string; revenue: Money; estimatedCost: Money | null; estimatedMargin: Money | null; hasUnknownCostLine: boolean };

/** Per-invoice revenue minus the informational estimated cost snapshot. Excludes opening invoices — a migrated balance has no margin to compute. */
export async function billWiseProfit(fromDate: Date, toDate: Date, db: DbOrTx): Promise<BillProfitRow[]> {
  const fromIso = fromDate.toISOString();
  const toIso = toDate.toISOString();
  const invoices = await db
    .select({ id: crmSalesInvoices.id, invoiceNumber: crmSalesInvoices.invoiceNumber, invoiceDate: crmSalesInvoices.invoiceDate, customerName: crmCustomers.name })
    .from(crmSalesInvoices)
    .innerJoin(crmCustomers, eq(crmCustomers.id, crmSalesInvoices.customerId))
    .where(and(ne(crmSalesInvoices.status, "CANCELLED"), eq(crmSalesInvoices.isOpeningItem, false), gte(crmSalesInvoices.invoiceDate, fromIso), lte(crmSalesInvoices.invoiceDate, toIso)))
    .orderBy(asc(crmSalesInvoices.invoiceDate));
  if (invoices.length === 0) return [];

  const items = await db
    .select({ invoiceId: crmSalesInvoiceItems.invoiceId, taxableValue: crmSalesInvoiceItems.taxableValue, estimatedCostAmount: crmSalesInvoiceItems.estimatedCostAmount })
    .from(crmSalesInvoiceItems)
    .where(inArray(crmSalesInvoiceItems.invoiceId, invoices.map((i) => i.id)));
  const itemsByInvoice = new Map<string, typeof items>();
  for (const item of items) itemsByInvoice.set(item.invoiceId, [...(itemsByInvoice.get(item.invoiceId) ?? []), item]);

  return invoices.map((inv) => {
    const lines = itemsByInvoice.get(inv.id) ?? [];
    const revenue = sum(lines.map((l) => l.taxableValue));
    const hasUnknownCostLine = lines.some((l) => l.estimatedCostAmount === null);
    const estimatedCost = hasUnknownCostLine ? null : sum(lines.map((l) => money(l.estimatedCostAmount)));
    return {
      invoiceId: inv.id,
      invoiceNumber: inv.invoiceNumber,
      invoiceDate: inv.invoiceDate,
      customerName: inv.customerName,
      revenue,
      estimatedCost,
      estimatedMargin: estimatedCost === null ? null : sub(revenue, estimatedCost),
      hasUnknownCostLine,
    };
  });
}

// ------------------------------------------------------------ Party Statement

export type PartyStatementLine = { entryId: string; entryNumber: string; entryDate: string; narration: string; sourceType: string; debit: Money; credit: Money; runningBalance: Money };
export type PartyStatementResult = { partyId: string; partyName: string; openingBalance: Money; lines: PartyStatementLine[]; closingBalance: Money };

/** A true ledger sub-account statement for one customer or supplier, the same shape as generalLedger but scoped to a party instead of an account. */
export async function partyStatement(partyId: string, kind: "CUSTOMER" | "SUPPLIER", fromDate: Date, toDate: Date, db: DbOrTx): Promise<PartyStatementResult> {
  const sign = kind === "CUSTOMER" ? 1 : -1;
  const partyName =
    kind === "CUSTOMER"
      ? (await db.select({ name: crmCustomers.name }).from(crmCustomers).where(eq(crmCustomers.id, partyId)))[0]?.name
      : (await db.select({ name: crmSuppliers.name }).from(crmSuppliers).where(eq(crmSuppliers.id, partyId)))[0]?.name;
  if (!partyName) throw new Error(`Party not found: ${partyId}`);

  const fromIso = fromDate.toISOString();
  const toIso = toDate.toISOString();
  const partyCond = and(eq(crmJournalLines.partyType, kind), eq(crmJournalLines.partyId, partyId));

  const priorLines = await db
    .select({ debit: crmJournalLines.debit, credit: crmJournalLines.credit })
    .from(crmJournalLines)
    .innerJoin(crmJournalEntries, eq(crmJournalEntries.id, crmJournalLines.entryId))
    .where(and(partyCond, NOT_DRAFT, lte(crmJournalEntries.entryDate, fromIso)));
  const openingBalance = sum(priorLines.map((l) => sub(l.debit, l.credit))).times(sign);

  const rows = await db
    .select({ entryId: crmJournalLines.entryId, entryNumber: crmJournalEntries.entryNumber, entryDate: crmJournalEntries.entryDate, narration: crmJournalEntries.narration, sourceType: crmJournalEntries.sourceType, debit: crmJournalLines.debit, credit: crmJournalLines.credit })
    .from(crmJournalLines)
    .innerJoin(crmJournalEntries, eq(crmJournalEntries.id, crmJournalLines.entryId))
    .where(and(partyCond, NOT_DRAFT, gte(crmJournalEntries.entryDate, fromIso), lte(crmJournalEntries.entryDate, toIso)))
    .orderBy(asc(crmJournalEntries.entryDate), asc(crmJournalEntries.entryNumber), asc(crmJournalLines.lineNumber));

  let running = openingBalance;
  const lines: PartyStatementLine[] = rows.map((line) => {
    running = add(running, sub(line.debit, line.credit).times(sign));
    return { entryId: line.entryId, entryNumber: line.entryNumber, entryDate: line.entryDate, narration: line.narration, sourceType: line.sourceType, debit: money(line.debit), credit: money(line.credit), runningBalance: running };
  });

  return { partyId, partyName, openingBalance, lines, closingBalance: running };
}

// ------------------------------------------------------------ Party-wise P&L / All Parties / Item by Party

export type PartyProfitRow = { customerId: string; customerName: string; revenue: Money; estimatedCost: Money; estimatedMargin: Money };

/** Revenue and estimated cost per customer. A null per-line cost counts as 0 — an aggregate is already an estimate. */
export async function partyWiseProfitAndLoss(fromDate: Date, toDate: Date, db: DbOrTx): Promise<PartyProfitRow[]> {
  const fromIso = fromDate.toISOString();
  const toIso = toDate.toISOString();
  const items = await db
    .select({ customerId: crmSalesInvoices.customerId, customerName: crmCustomers.name, taxableValue: crmSalesInvoiceItems.taxableValue, estimatedCostAmount: crmSalesInvoiceItems.estimatedCostAmount })
    .from(crmSalesInvoiceItems)
    .innerJoin(crmSalesInvoices, eq(crmSalesInvoices.id, crmSalesInvoiceItems.invoiceId))
    .innerJoin(crmCustomers, eq(crmCustomers.id, crmSalesInvoices.customerId))
    .where(and(ne(crmSalesInvoices.status, "CANCELLED"), eq(crmSalesInvoices.isOpeningItem, false), gte(crmSalesInvoices.invoiceDate, fromIso), lte(crmSalesInvoices.invoiceDate, toIso)));

  const byCustomer = new Map<string, { name: string; revenue: Money; cost: Money }>();
  for (const item of items) {
    const row = byCustomer.get(item.customerId) ?? { name: item.customerName, revenue: money(0), cost: money(0) };
    row.revenue = add(row.revenue, item.taxableValue);
    row.cost = add(row.cost, money(item.estimatedCostAmount ?? 0));
    byCustomer.set(item.customerId, row);
  }
  return [...byCustomer.entries()].map(([customerId, r]) => ({ customerId, customerName: r.name, revenue: r.revenue, estimatedCost: r.cost, estimatedMargin: sub(r.revenue, r.cost) })).sort((a, b) => b.revenue.comparedTo(a.revenue));
}

export type PartySummaryRow = { partyId: string; partyName: string; partyType: "CUSTOMER" | "SUPPLIER"; totalInvoiced: Money; totalSettled: Money; outstanding: Money };

/** One row per party (customer or supplier) with lifetime invoiced, settled and outstanding as of a date. */
export async function allPartiesSummary(asOfDate: Date, db: DbOrTx): Promise<PartySummaryRow[]> {
  const asOfIso = asOfDate.toISOString();
  const [customerTotals, supplierTotals, arAgeing, apAgeing] = await Promise.all([
    db
      .select({ customerId: crmSalesInvoices.customerId, customerName: crmCustomers.name, total: crmSalesInvoices.totalAmount })
      .from(crmSalesInvoices)
      .innerJoin(crmCustomers, eq(crmCustomers.id, crmSalesInvoices.customerId))
      .where(and(ne(crmSalesInvoices.status, "CANCELLED"), eq(crmSalesInvoices.isOpeningItem, false), lte(crmSalesInvoices.invoiceDate, asOfIso))),
    db
      .select({ supplierId: crmPurchaseInvoices.supplierId, supplierName: crmSuppliers.name, total: crmPurchaseInvoices.totalAmount })
      .from(crmPurchaseInvoices)
      .innerJoin(crmSuppliers, eq(crmSuppliers.id, crmPurchaseInvoices.supplierId))
      .where(and(ne(crmPurchaseInvoices.status, "CANCELLED"), eq(crmPurchaseInvoices.isOpeningItem, false), lte(crmPurchaseInvoices.invoiceDate, asOfIso))),
    accountsReceivableAgeing(asOfDate, db),
    accountsPayableAgeing(asOfDate, db),
  ]);
  const arByParty = new Map(arAgeing.map((r) => [r.partyId, r.total]));
  const apByParty = new Map(apAgeing.map((r) => [r.partyId, r.total]));

  const byCustomer = new Map<string, { name: string; total: Money }>();
  for (const c of customerTotals) {
    const row = byCustomer.get(c.customerId) ?? { name: c.customerName, total: money(0) };
    row.total = add(row.total, c.total);
    byCustomer.set(c.customerId, row);
  }
  const bySupplier = new Map<string, { name: string; total: Money }>();
  for (const s of supplierTotals) {
    const row = bySupplier.get(s.supplierId) ?? { name: s.supplierName, total: money(0) };
    row.total = add(row.total, s.total);
    bySupplier.set(s.supplierId, row);
  }

  const customerRows: PartySummaryRow[] = [...byCustomer.entries()].map(([partyId, r]) => {
    const outstanding = arByParty.get(partyId) ?? money(0);
    return { partyId, partyName: r.name, partyType: "CUSTOMER", totalInvoiced: r.total, totalSettled: sub(r.total, outstanding), outstanding };
  });
  const supplierRows: PartySummaryRow[] = [...bySupplier.entries()].map(([partyId, r]) => {
    const outstanding = apByParty.get(partyId) ?? money(0);
    return { partyId, partyName: r.name, partyType: "SUPPLIER", totalInvoiced: r.total, totalSettled: sub(r.total, outstanding), outstanding };
  });

  return [...customerRows, ...supplierRows].sort((a, b) => b.outstanding.comparedTo(a.outstanding));
}

export type PartyItemRow = { productId: string | null; productName: string; quantity: Money; value: Money };

/** Products bought by one customer over a range. */
export async function partyReportByItem(customerId: string, fromDate: Date, toDate: Date, db: DbOrTx): Promise<PartyItemRow[]> {
  const fromIso = fromDate.toISOString();
  const toIso = toDate.toISOString();
  const items = await db
    .select({ productId: crmSalesInvoiceItems.productId, description: crmSalesInvoiceItems.description, quantity: crmSalesInvoiceItems.quantity, taxableValue: crmSalesInvoiceItems.taxableValue })
    .from(crmSalesInvoiceItems)
    .innerJoin(crmSalesInvoices, eq(crmSalesInvoices.id, crmSalesInvoiceItems.invoiceId))
    .where(and(eq(crmSalesInvoices.customerId, customerId), ne(crmSalesInvoices.status, "CANCELLED"), eq(crmSalesInvoices.isOpeningItem, false), gte(crmSalesInvoices.invoiceDate, fromIso), lte(crmSalesInvoices.invoiceDate, toIso)));

  const byProduct = new Map<string, PartyItemRow>();
  for (const item of items) {
    const key = item.productId ?? item.description;
    const row = byProduct.get(key) ?? { productId: item.productId, productName: item.description, quantity: money(0), value: money(0) };
    row.quantity = add(row.quantity, item.quantity);
    row.value = add(row.value, item.taxableValue);
    byProduct.set(key, row);
  }
  return [...byProduct.values()].sort((a, b) => b.value.comparedTo(a.value));
}

// ------------------------------------------------------------ Item-wise / Category-wise P&L

export type ItemProfitRow = { productId: string; productName: string; revenue: Money; estimatedCost: Money; estimatedMargin: Money };

/** Revenue and estimated cost per product. A null per-line cost counts as 0 — same aggregate-estimate reasoning as partyWiseProfitAndLoss. */
export async function itemWiseProfitAndLoss(fromDate: Date, toDate: Date, db: DbOrTx): Promise<ItemProfitRow[]> {
  const fromIso = fromDate.toISOString();
  const toIso = toDate.toISOString();
  const items = await db
    .select({ productId: crmSalesInvoiceItems.productId, description: crmSalesInvoiceItems.description, taxableValue: crmSalesInvoiceItems.taxableValue, estimatedCostAmount: crmSalesInvoiceItems.estimatedCostAmount })
    .from(crmSalesInvoiceItems)
    .innerJoin(crmSalesInvoices, eq(crmSalesInvoices.id, crmSalesInvoiceItems.invoiceId))
    .where(and(isNotNull(crmSalesInvoiceItems.productId), ne(crmSalesInvoices.status, "CANCELLED"), eq(crmSalesInvoices.isOpeningItem, false), gte(crmSalesInvoices.invoiceDate, fromIso), lte(crmSalesInvoices.invoiceDate, toIso)));

  const byProduct = new Map<string, { name: string; revenue: Money; cost: Money }>();
  for (const item of items) {
    const key = item.productId!;
    const row = byProduct.get(key) ?? { name: item.description, revenue: money(0), cost: money(0) };
    row.revenue = add(row.revenue, item.taxableValue);
    row.cost = add(row.cost, money(item.estimatedCostAmount ?? 0));
    byProduct.set(key, row);
  }
  return [...byProduct.entries()].map(([productId, r]) => ({ productId, productName: r.name, revenue: r.revenue, estimatedCost: r.cost, estimatedMargin: sub(r.revenue, r.cost) })).sort((a, b) => b.revenue.comparedTo(a.revenue));
}

export type ItemCategoryProfitRow = { category: string; revenue: Money; estimatedCost: Money; estimatedMargin: Money };

/** Same as itemWiseProfitAndLoss, grouped by Product.category instead of product. */
export async function itemCategoryWiseProfitAndLoss(fromDate: Date, toDate: Date, db: DbOrTx): Promise<ItemCategoryProfitRow[]> {
  const fromIso = fromDate.toISOString();
  const toIso = toDate.toISOString();
  const items = await db
    .select({ category: crmProducts.category, taxableValue: crmSalesInvoiceItems.taxableValue, estimatedCostAmount: crmSalesInvoiceItems.estimatedCostAmount })
    .from(crmSalesInvoiceItems)
    .innerJoin(crmSalesInvoices, eq(crmSalesInvoices.id, crmSalesInvoiceItems.invoiceId))
    .innerJoin(crmProducts, eq(crmProducts.id, crmSalesInvoiceItems.productId))
    .where(and(ne(crmSalesInvoices.status, "CANCELLED"), eq(crmSalesInvoices.isOpeningItem, false), gte(crmSalesInvoices.invoiceDate, fromIso), lte(crmSalesInvoices.invoiceDate, toIso)));

  const byCategory = new Map<string, { revenue: Money; cost: Money }>();
  for (const item of items) {
    const row = byCategory.get(item.category) ?? { revenue: money(0), cost: money(0) };
    row.revenue = add(row.revenue, item.taxableValue);
    row.cost = add(row.cost, money(item.estimatedCostAmount ?? 0));
    byCategory.set(item.category, row);
  }
  return [...byCategory.entries()].map(([category, r]) => ({ category, revenue: r.revenue, estimatedCost: r.cost, estimatedMargin: sub(r.revenue, r.cost) })).sort((a, b) => b.revenue.comparedTo(a.revenue));
}

// ------------------------------------------------------------ Discount reports

function lineDiscountAmount(item: { quantity: string; unitPrice: string; discountPercent: string }): Money {
  return round(percentOf(mul(money(item.quantity), money(item.unitPrice)), money(item.discountPercent)));
}

export type DiscountRow = { key: string; label: string; discountAmount: Money };

/** Discount given per product, recomputed from quantity x unitPrice x discountPercent — never stored as a standalone amount. */
export async function itemWiseDiscount(fromDate: Date, toDate: Date, db: DbOrTx): Promise<DiscountRow[]> {
  const fromIso = fromDate.toISOString();
  const toIso = toDate.toISOString();
  const items = await db
    .select({ productId: crmSalesInvoiceItems.productId, description: crmSalesInvoiceItems.description, quantity: crmSalesInvoiceItems.quantity, unitPrice: crmSalesInvoiceItems.unitPrice, discountPercent: crmSalesInvoiceItems.discountPercent })
    .from(crmSalesInvoiceItems)
    .innerJoin(crmSalesInvoices, eq(crmSalesInvoices.id, crmSalesInvoiceItems.invoiceId))
    .where(and(gt(crmSalesInvoiceItems.discountPercent, "0"), ne(crmSalesInvoices.status, "CANCELLED"), eq(crmSalesInvoices.isOpeningItem, false), gte(crmSalesInvoices.invoiceDate, fromIso), lte(crmSalesInvoices.invoiceDate, toIso)));

  const byProduct = new Map<string, DiscountRow>();
  for (const item of items) {
    const key = item.productId ?? item.description;
    const row = byProduct.get(key) ?? { key, label: item.description, discountAmount: money(0) };
    row.discountAmount = add(row.discountAmount, lineDiscountAmount(item));
    byProduct.set(key, row);
  }
  return [...byProduct.values()].sort((a, b) => b.discountAmount.comparedTo(a.discountAmount));
}

/** Same discount data as itemWiseDiscount, grouped by customer instead of product. */
export async function discountReport(fromDate: Date, toDate: Date, db: DbOrTx): Promise<DiscountRow[]> {
  const fromIso = fromDate.toISOString();
  const toIso = toDate.toISOString();
  const items = await db
    .select({ customerId: crmSalesInvoices.customerId, customerName: crmCustomers.name, quantity: crmSalesInvoiceItems.quantity, unitPrice: crmSalesInvoiceItems.unitPrice, discountPercent: crmSalesInvoiceItems.discountPercent })
    .from(crmSalesInvoiceItems)
    .innerJoin(crmSalesInvoices, eq(crmSalesInvoices.id, crmSalesInvoiceItems.invoiceId))
    .innerJoin(crmCustomers, eq(crmCustomers.id, crmSalesInvoices.customerId))
    .where(and(gt(crmSalesInvoiceItems.discountPercent, "0"), ne(crmSalesInvoices.status, "CANCELLED"), eq(crmSalesInvoices.isOpeningItem, false), gte(crmSalesInvoices.invoiceDate, fromIso), lte(crmSalesInvoices.invoiceDate, toIso)));

  const byCustomer = new Map<string, DiscountRow>();
  for (const item of items) {
    const row = byCustomer.get(item.customerId) ?? { key: item.customerId, label: item.customerName, discountAmount: money(0) };
    row.discountAmount = add(row.discountAmount, lineDiscountAmount(item));
    byCustomer.set(item.customerId, row);
  }
  return [...byCustomer.values()].sort((a, b) => b.discountAmount.comparedTo(a.discountAmount));
}

// ------------------------------------------------------------ Expense / Other Income reports

export type ExpenseCategoryRow = { accountId: string; code: string; name: string; total: Money; count: number };

/** Approved expenses grouped by category account. */
export async function expenseCategoryReport(fromDate: Date, toDate: Date, db: DbOrTx): Promise<ExpenseCategoryRow[]> {
  const fromIso = fromDate.toISOString();
  const toIso = toDate.toISOString();
  const rows = await db
    .select({ accountId: crmExpenses.categoryAccountId, code: crmLedgerAccounts.code, name: crmLedgerAccounts.name, amount: crmExpenses.amount })
    .from(crmExpenses)
    .innerJoin(crmLedgerAccounts, eq(crmLedgerAccounts.id, crmExpenses.categoryAccountId))
    .where(and(eq(crmExpenses.status, "APPROVED"), gte(crmExpenses.expenseDate, fromIso), lte(crmExpenses.expenseDate, toIso)));

  const byAccount = new Map<string, ExpenseCategoryRow>();
  for (const r of rows) {
    const row = byAccount.get(r.accountId) ?? { accountId: r.accountId, code: r.code, name: r.name, total: money(0), count: 0 };
    row.total = add(row.total, r.amount);
    row.count += 1;
    byAccount.set(r.accountId, row);
  }
  return [...byAccount.values()].sort((a, b) => b.total.comparedTo(a.total));
}

export type ExpenseItemRow = { description: string; quantity: Money; totalValue: Money };

/** Approved expenses' itemised lines, grouped by description. */
export async function expenseItemReport(fromDate: Date, toDate: Date, db: DbOrTx): Promise<ExpenseItemRow[]> {
  const fromIso = fromDate.toISOString();
  const toIso = toDate.toISOString();
  const items = await db
    .select({ description: crmExpenseItems.description, quantity: crmExpenseItems.quantity, lineTotal: crmExpenseItems.lineTotal })
    .from(crmExpenseItems)
    .innerJoin(crmExpenses, eq(crmExpenses.id, crmExpenseItems.expenseId))
    .where(and(eq(crmExpenses.status, "APPROVED"), gte(crmExpenses.expenseDate, fromIso), lte(crmExpenses.expenseDate, toIso)));

  const byDescription = new Map<string, ExpenseItemRow>();
  for (const item of items) {
    const key = item.description.trim().toLowerCase();
    const row = byDescription.get(key) ?? { description: item.description, quantity: money(0), totalValue: money(0) };
    row.quantity = add(row.quantity, item.quantity);
    row.totalValue = add(row.totalValue, item.lineTotal);
    byDescription.set(key, row);
  }
  return [...byDescription.values()].sort((a, b) => b.totalValue.comparedTo(a.totalValue));
}

export type OtherIncomeCategoryRow = { accountId: string; code: string; name: string; total: Money; count: number };

/** Approved other-income entries grouped by category account — the mirror of expenseCategoryReport(). */
export async function otherIncomeCategoryReport(fromDate: Date, toDate: Date, db: DbOrTx): Promise<OtherIncomeCategoryRow[]> {
  const fromIso = fromDate.toISOString();
  const toIso = toDate.toISOString();
  const rows = await db
    .select({ accountId: crmOtherIncome.categoryAccountId, code: crmLedgerAccounts.code, name: crmLedgerAccounts.name, amount: crmOtherIncome.amount })
    .from(crmOtherIncome)
    .innerJoin(crmLedgerAccounts, eq(crmLedgerAccounts.id, crmOtherIncome.categoryAccountId))
    .where(and(eq(crmOtherIncome.status, "APPROVED"), gte(crmOtherIncome.incomeDate, fromIso), lte(crmOtherIncome.incomeDate, toIso)));

  const byAccount = new Map<string, OtherIncomeCategoryRow>();
  for (const r of rows) {
    const row = byAccount.get(r.accountId) ?? { accountId: r.accountId, code: r.code, name: r.name, total: money(0), count: 0 };
    row.total = add(row.total, r.amount);
    row.count += 1;
    byAccount.set(r.accountId, row);
  }
  return [...byAccount.values()].sort((a, b) => b.total.comparedTo(a.total));
}

export type OtherIncomeItemRow = { description: string; quantity: Money; totalValue: Money };

/** Approved other-income entries' itemised lines, grouped by description — the mirror of expenseItemReport(). */
export async function otherIncomeItemReport(fromDate: Date, toDate: Date, db: DbOrTx): Promise<OtherIncomeItemRow[]> {
  const fromIso = fromDate.toISOString();
  const toIso = toDate.toISOString();
  const items = await db
    .select({ description: crmOtherIncomeItems.description, quantity: crmOtherIncomeItems.quantity, lineTotal: crmOtherIncomeItems.lineTotal })
    .from(crmOtherIncomeItems)
    .innerJoin(crmOtherIncome, eq(crmOtherIncome.id, crmOtherIncomeItems.otherIncomeId))
    .where(and(eq(crmOtherIncome.status, "APPROVED"), gte(crmOtherIncome.incomeDate, fromIso), lte(crmOtherIncome.incomeDate, toIso)));

  const byDescription = new Map<string, OtherIncomeItemRow>();
  for (const item of items) {
    const key = item.description.trim().toLowerCase();
    const row = byDescription.get(key) ?? { description: item.description, quantity: money(0), totalValue: money(0) };
    row.quantity = add(row.quantity, item.quantity);
    row.totalValue = add(row.totalValue, item.lineTotal);
    byDescription.set(key, row);
  }
  return [...byDescription.values()].sort((a, b) => b.totalValue.comparedTo(a.totalValue));
}

// ------------------------------------------------------------ TDS/TCS report

export type TdsTcsRow = { accountId: string; code: string; name: string; type: "ASSET" | "LIABILITY"; balance: Money };

/** Balances of TDS/TCS Payable and Receivable as of a date — for review, not for filing (Form 27EQ isn't built). */
export async function tdsTcsReport(asOfDate: Date, db: DbOrTx): Promise<TdsTcsRow[]> {
  const codes = ["1145", "1146", "2140", "2141"]; // TDS Receivable, TCS Receivable, TDS Payable, TCS Payable
  const accounts = await db.select({ id: crmLedgerAccounts.id, code: crmLedgerAccounts.code, name: crmLedgerAccounts.name, type: crmLedgerAccounts.type }).from(crmLedgerAccounts).where(inArray(crmLedgerAccounts.code, codes));
  if (accounts.length === 0) return [];

  const asOfIso = asOfDate.toISOString();
  const accountIds = accounts.map((a) => a.id);
  const lines = await db
    .select({ accountId: crmJournalLines.accountId, debit: crmJournalLines.debit, credit: crmJournalLines.credit })
    .from(crmJournalLines)
    .innerJoin(crmJournalEntries, eq(crmJournalEntries.id, crmJournalLines.entryId))
    .where(and(inArray(crmJournalLines.accountId, accountIds), NOT_DRAFT, lte(crmJournalEntries.entryDate, asOfIso)));

  const byAccount = new Map<string, Money>();
  for (const l of lines) byAccount.set(l.accountId, add(byAccount.get(l.accountId) ?? money(0), sub(l.debit, l.credit)));

  return accounts
    .map((a) => {
      const net = byAccount.get(a.id) ?? money(0); // ASSET (Receivable) is debit-normal; LIABILITY (Payable) is credit-normal
      return { accountId: a.id, code: a.code, name: a.name, type: a.type as "ASSET" | "LIABILITY", balance: a.type === "ASSET" ? net : net.negated() };
    })
    .sort((a, b) => a.code.localeCompare(b.code));
}

// ------------------------------------------------------------ GST registers (Phase 4f part 3)

export type GstTaxSummary = {
  outputCgst: Money; outputSgst: Money; outputIgst: Money; outputCess: Money; totalOutput: Money;
  inputCgst: Money; inputSgst: Money; inputIgst: Money; inputCess: Money; totalInput: Money;
  netPayable: Money;
};

const OUTPUT_KEYS: AccountKey[] = ["GST_OUTPUT_CGST", "GST_OUTPUT_SGST", "GST_OUTPUT_IGST", "GST_OUTPUT_CESS"];
const INPUT_KEYS: AccountKey[] = ["GST_INPUT_CGST", "GST_INPUT_SGST", "GST_INPUT_IGST", "GST_INPUT_CESS"];

/** Output tax collected vs. input tax credit available over a date range, read directly off the GST ledger accounts — an internal register, not a filed return. */
export async function gstTaxSummary(fromDate: Date, toDate: Date, db: DbOrTx): Promise<GstTaxSummary> {
  const map = await loadAccountMap(db);
  const ids = [...OUTPUT_KEYS, ...INPUT_KEYS].map((k) => map.get(k)).filter((id): id is string => !!id);
  if (ids.length === 0) {
    return { outputCgst: money(0), outputSgst: money(0), outputIgst: money(0), outputCess: money(0), totalOutput: money(0), inputCgst: money(0), inputSgst: money(0), inputIgst: money(0), inputCess: money(0), totalInput: money(0), netPayable: money(0) };
  }

  const fromIso = fromDate.toISOString();
  const toIso = toDate.toISOString();
  const lines = await db
    .select({ accountId: crmJournalLines.accountId, debit: crmJournalLines.debit, credit: crmJournalLines.credit })
    .from(crmJournalLines)
    .innerJoin(crmJournalEntries, eq(crmJournalEntries.id, crmJournalLines.entryId))
    .where(and(inArray(crmJournalLines.accountId, ids), NOT_DRAFT, gte(crmJournalEntries.entryDate, fromIso), lte(crmJournalEntries.entryDate, toIso)));

  const byAccount = new Map<string, { debit: Money; credit: Money }>();
  for (const l of lines) {
    const existing = byAccount.get(l.accountId) ?? { debit: money(0), credit: money(0) };
    byAccount.set(l.accountId, { debit: add(existing.debit, l.debit), credit: add(existing.credit, l.credit) });
  }

  const outputOf = (key: AccountKey) => {
    const id = map.get(key);
    return id ? (byAccount.get(id)?.credit ?? money(0)) : money(0);
  };
  const inputOf = (key: AccountKey) => {
    const id = map.get(key);
    return id ? (byAccount.get(id)?.debit ?? money(0)) : money(0);
  };

  const outputCgst = outputOf("GST_OUTPUT_CGST");
  const outputSgst = outputOf("GST_OUTPUT_SGST");
  const outputIgst = outputOf("GST_OUTPUT_IGST");
  const outputCess = outputOf("GST_OUTPUT_CESS");
  const inputCgst = inputOf("GST_INPUT_CGST");
  const inputSgst = inputOf("GST_INPUT_SGST");
  const inputIgst = inputOf("GST_INPUT_IGST");
  const inputCess = inputOf("GST_INPUT_CESS");

  const totalOutput = sum([outputCgst, outputSgst, outputIgst, outputCess]);
  const totalInput = sum([inputCgst, inputSgst, inputIgst, inputCess]);

  return { outputCgst, outputSgst, outputIgst, outputCess, totalOutput, inputCgst, inputSgst, inputIgst, inputCess, totalInput, netPayable: sub(totalOutput, totalInput) };
}

export type OutwardSupplyRow = {
  invoiceId: string;
  invoiceNumber: string;
  invoiceDate: string;
  customerName: string;
  customerGstin: string | null;
  placeOfSupply: string;
  hsnCode: string;
  quantity: Money;
  taxableValue: Money;
  taxRatePercent: Money;
  cgst: Money;
  sgst: Money;
  igst: Money;
  cess: Money;
  total: Money;
};

/** Line-level outward-supply detail for GSTR-1 preparation — every posted (non-cancelled, non-opening) sales invoice line in the range. Not a filed return. */
export async function gstOutwardSupplyRegister(fromDate: Date, toDate: Date, db: DbOrTx): Promise<OutwardSupplyRow[]> {
  const fromIso = fromDate.toISOString();
  const toIso = toDate.toISOString();
  const items = await db
    .select({
      invoiceId: crmSalesInvoiceItems.invoiceId,
      invoiceNumber: crmSalesInvoices.invoiceNumber,
      invoiceDate: crmSalesInvoices.invoiceDate,
      customerName: crmCustomers.name,
      customerGstin: crmSalesInvoices.customerGstin,
      placeOfSupply: crmSalesInvoices.placeOfSupply,
      hsnCode: crmSalesInvoiceItems.hsnCode,
      quantity: crmSalesInvoiceItems.quantity,
      taxableValue: crmSalesInvoiceItems.taxableValue,
      taxRatePercent: crmSalesInvoiceItems.taxRatePercent,
      cgst: crmSalesInvoiceItems.cgstAmount,
      sgst: crmSalesInvoiceItems.sgstAmount,
      igst: crmSalesInvoiceItems.igstAmount,
      cess: crmSalesInvoiceItems.cessAmount,
      total: crmSalesInvoiceItems.lineTotal,
    })
    .from(crmSalesInvoiceItems)
    .innerJoin(crmSalesInvoices, eq(crmSalesInvoices.id, crmSalesInvoiceItems.invoiceId))
    .innerJoin(crmCustomers, eq(crmCustomers.id, crmSalesInvoices.customerId))
    .where(and(ne(crmSalesInvoices.status, "CANCELLED"), eq(crmSalesInvoices.isOpeningItem, false), gte(crmSalesInvoices.invoiceDate, fromIso), lte(crmSalesInvoices.invoiceDate, toIso)))
    .orderBy(asc(crmSalesInvoices.invoiceDate));

  return items.map((item) => ({
    invoiceId: item.invoiceId,
    invoiceNumber: item.invoiceNumber,
    invoiceDate: item.invoiceDate,
    customerName: item.customerName,
    customerGstin: item.customerGstin,
    placeOfSupply: item.placeOfSupply,
    hsnCode: item.hsnCode ?? "—",
    quantity: money(item.quantity),
    taxableValue: money(item.taxableValue),
    taxRatePercent: money(item.taxRatePercent),
    cgst: money(item.cgst),
    sgst: money(item.sgst),
    igst: money(item.igst),
    cess: money(item.cess),
    total: money(item.total),
  }));
}

export type HsnSummaryRow = { hsnCode: string; taxableValue: Money; cgst: Money; sgst: Money; igst: Money; cess: Money; total: Money; count: number };

/** gstOutwardSupplyRegister's line detail, aggregated by HSN — "Sale Summary By HSN". No SAC equivalent: Urvar sells physical goods, not services. */
export async function hsnSummary(fromDate: Date, toDate: Date, db: DbOrTx): Promise<HsnSummaryRow[]> {
  const rows = await gstOutwardSupplyRegister(fromDate, toDate, db);
  const byHsn = new Map<string, HsnSummaryRow>();
  for (const r of rows) {
    const row = byHsn.get(r.hsnCode) ?? { hsnCode: r.hsnCode, taxableValue: money(0), cgst: money(0), sgst: money(0), igst: money(0), cess: money(0), total: money(0), count: 0 };
    row.taxableValue = add(row.taxableValue, r.taxableValue);
    row.cgst = add(row.cgst, r.cgst);
    row.sgst = add(row.sgst, r.sgst);
    row.igst = add(row.igst, r.igst);
    row.cess = add(row.cess, r.cess);
    row.total = add(row.total, r.total);
    row.count += 1;
    byHsn.set(r.hsnCode, row);
  }
  return [...byHsn.values()].sort((a, b) => b.taxableValue.comparedTo(a.taxableValue));
}
