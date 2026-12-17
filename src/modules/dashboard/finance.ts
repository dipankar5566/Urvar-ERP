// Admin-only "Cash & receivables" dashboard section (unification roadmap
// Phase 5, Release 3). Reuses the existing accounting engine instead of
// re-deriving revenue/cash/ageing logic: profitAndLoss(), cashOnHandBalance(),
// accountGroupBalances() from financial-reports.ts, plus the grouped-query
// ageing totals in ageing-totals.ts.
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { crmReceipts } from "@/db/crm-schema";
import { accountGroupBalances, cashOnHandBalance, profitAndLoss } from "@/lib/accounting/financial-reports";
import { payablesAgeingTotals, receivablesAgeingTotals } from "@/lib/accounting/ageing-totals";
import { money } from "@/lib/accounting/money";
import { toInstantRange, type DateSpan } from "./period";

async function getCollections(cur: DateSpan, prev: DateSpan) {
  const c = toInstantRange(cur);
  const p = toInstantRange(prev);
  const cFrom = c.start.toISOString();
  const cTo = c.end.toISOString();
  const pFrom = p.start.toISOString();
  const pTo = p.end.toISOString();

  const [row] = await db
    .select({
      cur: sql<string>`coalesce(sum(${crmReceipts.amount}) filter (where ${crmReceipts.status} = 'POSTED' and ${crmReceipts.receiptDate} between ${cFrom} and ${cTo}), 0)`,
      prev: sql<string>`coalesce(sum(${crmReceipts.amount}) filter (where ${crmReceipts.status} = 'POSTED' and ${crmReceipts.receiptDate} between ${pFrom} and ${pTo}), 0)`,
    })
    .from(crmReceipts);
  return { cur: money(row.cur), prev: money(row.prev) };
}

/**
 * Revenue and net profit compare current vs previous period like every other
 * dashboard KPI. Receivables/payables are "as of now" (end of the current
 * period) with no change-vs-previous figure: historical "as of" outstanding
 * isn't reliable because receipt/payment allocations aren't dated — a POSTED
 * allocation recorded today can settle an invoice from months ago, so
 * recomputing ageing "as of" a past date would misrepresent what the books
 * actually looked like then.
 */
export async function getFinanceKpis(cur: DateSpan, prev: DateSpan) {
  const curRange = toInstantRange(cur);
  const prevRange = toInstantRange(prev);
  const asOf = curRange.end;

  const [pnlCur, pnlPrev, cash, bank, receivables, payables, collections] = await Promise.all([
    profitAndLoss(curRange.start, curRange.end, db),
    profitAndLoss(prevRange.start, prevRange.end, db),
    cashOnHandBalance(asOf, db),
    accountGroupBalances("1120", asOf, db),
    receivablesAgeingTotals(asOf, db),
    payablesAgeingTotals(asOf, db),
    getCollections(cur, prev),
  ]);

  return {
    revenueCur: pnlCur.totalIncome,
    revenuePrev: pnlPrev.totalIncome,
    netProfitCur: pnlCur.netProfit,
    netProfitPrev: pnlPrev.netProfit,
    cash: cash?.balance ?? money(0),
    bank: bank?.total ?? money(0),
    receivables,
    payables,
    collectionsCur: collections.cur,
    collectionsPrev: collections.prev,
  };
}

export type FinanceKpis = Awaited<ReturnType<typeof getFinanceKpis>>;
