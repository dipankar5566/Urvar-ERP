// Phase 4a (unification roadmap) — ledger core read queries.
import { and, count, desc, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import {
  crmAccountMappings,
  crmCustomers,
  crmFinancialPeriods,
  crmJournalEntries,
  crmJournalLines,
  crmLedgerAccounts,
  crmTaxRates,
  crmUsers,
} from "@/db/crm-schema";
import { validateAccountMappings } from "@/lib/accounting/account-map";
import { requireCompany } from "@/lib/accounting/company";
import { financialYearOf } from "@/lib/accounting/fiscal";
import { profitAndLoss } from "@/lib/accounting/financial-reports";

export async function getChartOfAccounts() {
  const [accounts, lines, mappings, validation] = await Promise.all([
    db.select().from(crmLedgerAccounts).orderBy(crmLedgerAccounts.code),
    db.select({ accountId: crmJournalLines.accountId, debit: crmJournalLines.debit, credit: crmJournalLines.credit }).from(crmJournalLines),
    db.select({ key: crmAccountMappings.key, accountId: crmAccountMappings.accountId }).from(crmAccountMappings),
    validateAccountMappings(db),
  ]);

  // Net movement per account. Balances are always derived from posted lines
  // — no account carries a stored balance column (same "derived on read"
  // rule AGENTS.md already applies everywhere else in this repo).
  const movement = new Map<string, { debit: number; credit: number }>();
  for (const l of lines) {
    const existing = movement.get(l.accountId) ?? { debit: 0, credit: 0 };
    existing.debit += Number(l.debit);
    existing.credit += Number(l.credit);
    movement.set(l.accountId, existing);
  }

  const mappedKeys = new Map<string, string[]>();
  for (const m of mappings) {
    mappedKeys.set(m.accountId, [...(mappedKeys.get(m.accountId) ?? []), m.key]);
  }

  const depth = new Map<string, number>();
  const byId = new Map(accounts.map((a) => [a.id, a]));
  for (const a of accounts) {
    let d = 0;
    let cursor = a.parentId;
    const seen = new Set<string>();
    while (cursor && !seen.has(cursor)) {
      seen.add(cursor);
      d++;
      cursor = byId.get(cursor)?.parentId ?? null;
    }
    depth.set(a.id, d);
  }

  return { accounts, movement, mappedKeys, depth, validation, postableCount: accounts.filter((a) => a.isPostable).length };
}

const JOURNAL_PAGE_SIZE = 100;

export async function getJournalEntries(page: number) {
  const offset = (Math.max(1, page) - 1) * JOURNAL_PAGE_SIZE;

  const [entries, totalRow] = await Promise.all([
    db
      .select({
        id: crmJournalEntries.id,
        entryNumber: crmJournalEntries.entryNumber,
        entryDate: crmJournalEntries.entryDate,
        narration: crmJournalEntries.narration,
        status: crmJournalEntries.status,
        sourceType: crmJournalEntries.sourceType,
        periodLabel: crmFinancialPeriods.label,
        postedByName: crmUsers.name,
      })
      .from(crmJournalEntries)
      .innerJoin(crmFinancialPeriods, eq(crmFinancialPeriods.id, crmJournalEntries.periodId))
      .innerJoin(crmUsers, eq(crmUsers.id, crmJournalEntries.postedById))
      .orderBy(desc(crmJournalEntries.entryDate), desc(crmJournalEntries.entryNumber))
      .limit(JOURNAL_PAGE_SIZE)
      .offset(offset),
    db.select({ count: count() }).from(crmJournalEntries),
  ]);

  const entryIds = entries.map((e) => e.id);
  const lines = entryIds.length
    ? await db
        .select({
          entryId: crmJournalLines.entryId,
          lineNumber: crmJournalLines.lineNumber,
          debit: crmJournalLines.debit,
          credit: crmJournalLines.credit,
          narration: crmJournalLines.narration,
          accountCode: crmLedgerAccounts.code,
          accountName: crmLedgerAccounts.name,
        })
        .from(crmJournalLines)
        .innerJoin(crmLedgerAccounts, eq(crmLedgerAccounts.id, crmJournalLines.accountId))
        .where(inArray(crmJournalLines.entryId, entryIds))
        .orderBy(crmJournalLines.lineNumber)
    : [];
  const linesByEntry = new Map<string, typeof lines>();
  for (const l of lines) {
    linesByEntry.set(l.entryId, [...(linesByEntry.get(l.entryId) ?? []), l]);
  }

  return {
    entries: entries.map((e) => ({ ...e, lines: linesByEntry.get(e.id) ?? [] })),
    total: totalRow[0]?.count ?? 0,
    pageSize: JOURNAL_PAGE_SIZE,
  };
}

export async function getFinancialPeriodsOverview() {
  const company = await requireCompany(db);
  const periods = await db
    .select({
      id: crmFinancialPeriods.id,
      financialYear: crmFinancialPeriods.financialYear,
      periodNumber: crmFinancialPeriods.periodNumber,
      label: crmFinancialPeriods.label,
      startDate: crmFinancialPeriods.startDate,
      endDate: crmFinancialPeriods.endDate,
      status: crmFinancialPeriods.status,
      closedAt: crmFinancialPeriods.closedAt,
      closedByName: crmUsers.name,
    })
    .from(crmFinancialPeriods)
    .leftJoin(crmUsers, eq(crmUsers.id, crmFinancialPeriods.closedById))
    .where(eq(crmFinancialPeriods.companyId, company.id))
    .orderBy(desc(crmFinancialPeriods.financialYear), crmFinancialPeriods.periodNumber);

  const entryCounts = await db.select({ periodId: crmJournalEntries.periodId }).from(crmJournalEntries);
  const countByPeriod = new Map<string, number>();
  for (const e of entryCounts) {
    countByPeriod.set(e.periodId, (countByPeriod.get(e.periodId) ?? 0) + 1);
  }

  const years = [...new Set(periods.map((p) => p.financialYear))].sort((a, b) => b - a);
  const currentFy = financialYearOf(new Date(), company.fyStartMonth);

  const yearCards = await Promise.all(
    years.map(async (year) => {
      const rows = periods.filter((p) => p.financialYear === year).map((p) => ({ ...p, entryCount: countByPeriod.get(p.id) ?? 0 }));
      const postings = rows.reduce((n, p) => n + p.entryCount, 0);
      const fyStart = rows.reduce((min, p) => (p.startDate < min ? p.startDate : min), rows[0].startDate);
      const fyEnd = rows.reduce((max, p) => (p.endDate > max ? p.endDate : max), rows[0].endDate);
      const netProfit = postings > 0 ? (await profitAndLoss(new Date(fyStart), new Date(fyEnd), db)).netProfit : null;
      const allLocked = rows.every((p) => p.status === "LOCKED");
      return { year, rows, postings, netProfit, allLocked };
    })
  );

  return { company, years, yearCards, currentFy, nextFyOpen: years.includes(currentFy + 1) };
}

/** Accounts a manual entry can post to — leaf, active accounts only. */
export async function getPostableAccounts() {
  return db
    .select({ id: crmLedgerAccounts.id, code: crmLedgerAccounts.code, name: crmLedgerAccounts.name, type: crmLedgerAccounts.type })
    .from(crmLedgerAccounts)
    .where(and(eq(crmLedgerAccounts.isPostable, true), eq(crmLedgerAccounts.isActive, true)))
    .orderBy(crmLedgerAccounts.code);
}

/** Customers for the AR_TRADE party-linkage dropdown on a manual entry.
 * Suppliers are deferred to Phase 4c (vendors merge), so AP_TRADE has no
 * party dropdown yet — the posting service itself accepts either. */
export async function getCustomerPartyOptions() {
  return db.select({ id: crmCustomers.id, name: crmCustomers.name }).from(crmCustomers).orderBy(crmCustomers.name);
}

export async function getTaxRates() {
  return db.select().from(crmTaxRates).orderBy(crmTaxRates.hsnCode, desc(crmTaxRates.effectiveFrom));
}
