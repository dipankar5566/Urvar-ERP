// Phase 4f part 1 (unification roadmap) — core financial statements.
// Ported in spirit from D:\urvar-crm\src\app\(dashboard)\accounting\reports\.
// A pure server component: filters are a plain GET <form>, report switching
// is plain links, both reading/writing the URL — no client JS needed, same
// "filters live in the URL" convention as the inventory ledger page.
import React from "react";
import Link from "next/link";
import { requireCapability } from "@/lib/session";
import { localDateISO, parseStoredDate } from "@/lib/dates";
import { formatInr, money } from "@/lib/accounting/money";
import { CORE_REPORTS, getPostableAccounts, getReportData, type CoreReportId } from "@/modules/accounting/queries";
import { cn } from "@/lib/utils";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const dmy = (stored: string) => localDateISO(parseStoredDate(stored));
const isReportId = (v: string | undefined): v is CoreReportId => !!v && CORE_REPORTS.some((r) => r.id === v);

function monthStart(d: Date): string {
  return localDateISO(new Date(d.getFullYear(), d.getMonth(), 1));
}

export default async function ReportsPage(props: PageProps<"/accounting/reports">) {
  await requireCapability("accounts");
  const sp = await props.searchParams;

  const today = localDateISO();
  const reportId: CoreReportId = isReportId(one(sp.report)) ? (one(sp.report) as CoreReportId) : "trial-balance";
  const report = CORE_REPORTS.find((r) => r.id === reportId)!;

  const asOf = one(sp.asOf) || today;
  const from = one(sp.from) || monthStart(new Date());
  const to = one(sp.to) || today;
  const accountId = one(sp.accountId);

  const accounts = report.needs === "accountRange" ? await getPostableAccounts() : [];

  const data = await getReportData(reportId, {
    asOf: report.needs === "asOf" ? new Date(asOf) : undefined,
    from: report.needs === "range" || report.needs === "accountRange" ? new Date(from) : undefined,
    to: report.needs === "range" || report.needs === "accountRange" ? new Date(to) : undefined,
    accountId: report.needs === "accountRange" ? accountId : undefined,
  });

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">Reports</h1>
        <p className="text-sm text-muted-foreground">Core financial statements, derived from posted journal lines. More reports land in later releases.</p>
      </div>

      <div className="flex flex-col gap-6 lg:flex-row">
        <nav className="flex shrink-0 flex-row gap-1 overflow-x-auto lg:w-56 lg:flex-col lg:overflow-visible">
          {CORE_REPORTS.map((r) => (
            <Link
              key={r.id}
              href={`?${new URLSearchParams({ report: r.id, asOf, from, to }).toString()}`}
              className={cn(
                "whitespace-nowrap rounded-md px-3 py-2 text-sm hover:bg-muted",
                r.id === reportId ? "bg-muted font-medium" : "text-muted-foreground",
              )}
            >
              {r.title}
            </Link>
          ))}
        </nav>

        <div className="min-w-0 flex-1 space-y-4">
          <Card>
            <CardContent className="flex flex-wrap items-end gap-3 py-4">
              <form method="get" className="flex flex-wrap items-end gap-3">
                <input type="hidden" name="report" value={reportId} />
                {report.needs === "asOf" && (
                  <label className="text-sm">
                    <span className="mb-1 block text-xs text-muted-foreground">As of</span>
                    <input type="date" name="asOf" defaultValue={asOf} className="h-9 rounded-md border bg-background px-2 text-sm" />
                  </label>
                )}
                {(report.needs === "range" || report.needs === "accountRange") && (
                  <>
                    <label className="text-sm">
                      <span className="mb-1 block text-xs text-muted-foreground">From</span>
                      <input type="date" name="from" defaultValue={from} className="h-9 rounded-md border bg-background px-2 text-sm" />
                    </label>
                    <label className="text-sm">
                      <span className="mb-1 block text-xs text-muted-foreground">To</span>
                      <input type="date" name="to" defaultValue={to} className="h-9 rounded-md border bg-background px-2 text-sm" />
                    </label>
                  </>
                )}
                {report.needs === "accountRange" && (
                  <label className="text-sm">
                    <span className="mb-1 block text-xs text-muted-foreground">Account</span>
                    <select name="accountId" defaultValue={accountId ?? ""} className="h-9 min-w-[16rem] rounded-md border bg-background px-2 text-sm">
                      <option value="" disabled>
                        Select an account
                      </option>
                      {accounts.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.code} {a.name}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                <button type="submit" className="h-9 rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground">
                  Apply
                </button>
              </form>
            </CardContent>
          </Card>

          {data?.kind === "trial-balance" && (
            <Card>
              <CardContent className="p-0">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Code</TableHead>
                      <TableHead>Account</TableHead>
                      <TableHead>Type</TableHead>
                      <TableHead className="text-right">Debit</TableHead>
                      <TableHead className="text-right">Credit</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {data.rows.length === 0 && (
                      <TableRow>
                        <TableCell colSpan={5} className="py-8 text-center text-sm text-muted-foreground">
                          No activity as of {asOf}.
                        </TableCell>
                      </TableRow>
                    )}
                    {data.rows.map((r) => (
                      <TableRow key={r.accountId}>
                        <TableCell>{r.code}</TableCell>
                        <TableCell>{r.name}</TableCell>
                        <TableCell className="text-muted-foreground">{r.type}</TableCell>
                        <TableCell className="text-right">{r.debit.isZero() ? "" : formatInr(r.debit)}</TableCell>
                        <TableCell className="text-right">{r.credit.isZero() ? "" : formatInr(r.credit)}</TableCell>
                      </TableRow>
                    ))}
                    {data.rows.length > 0 && (
                      <TableRow className="font-medium">
                        <TableCell colSpan={3}>Total</TableCell>
                        <TableCell className="text-right">{formatInr(data.rows.reduce((s, r) => s.plus(r.debit), money(0)))}</TableCell>
                        <TableCell className="text-right">{formatInr(data.rows.reduce((s, r) => s.plus(r.credit), money(0)))}</TableCell>
                      </TableRow>
                    )}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          )}

          {data?.kind === "balance-sheet" && (
            <div className="space-y-4">
              {!data.result.balances && (
                <div className="rounded-md border border-destructive/50 bg-destructive/10 px-3 py-2 text-sm text-destructive">
                  Assets do not equal Liabilities + Equity — this should never happen if every posting went through the ledger service.
                </div>
              )}
              {([
                ["Assets", data.result.assets, data.result.totalAssets],
                ["Liabilities", data.result.liabilities, data.result.totalLiabilities],
                ["Equity", data.result.equity, data.result.totalEquity],
              ] as const).map(([label, sections, total]) => (
                <Card key={label}>
                  <CardContent className="p-0">
                    <div className="border-b px-4 py-2 text-sm font-semibold">{label}</div>
                    <Table>
                      <TableBody>
                        {sections.map((section) => (
                          <React.Fragment key={section.groupName}>
                            <TableRow className="bg-muted/40">
                              <TableCell colSpan={2} className="font-medium">
                                {section.groupName}
                              </TableCell>
                            </TableRow>
                            {section.lines.map((l) => (
                              <TableRow key={l.accountId}>
                                <TableCell className="pl-8 text-muted-foreground">
                                  {l.code} {l.name}
                                </TableCell>
                                <TableCell className="text-right">{formatInr(l.amount)}</TableCell>
                              </TableRow>
                            ))}
                            <TableRow>
                              <TableCell className="pl-8 font-medium">Total {section.groupName}</TableCell>
                              <TableCell className="text-right font-medium">{formatInr(section.total)}</TableCell>
                            </TableRow>
                          </React.Fragment>
                        ))}
                        {label === "Equity" && (
                          <TableRow>
                            <TableCell className="pl-8 font-medium">Current Earnings</TableCell>
                            <TableCell className="text-right font-medium">{formatInr(data.result.currentEarnings)}</TableCell>
                          </TableRow>
                        )}
                        <TableRow className="font-semibold">
                          <TableCell>Total {label}</TableCell>
                          <TableCell className="text-right">{formatInr(total)}</TableCell>
                        </TableRow>
                      </TableBody>
                    </Table>
                  </CardContent>
                </Card>
              ))}
            </div>
          )}

          {data?.kind === "profit-and-loss" && (
            <Card>
              <CardContent className="p-0">
                <Table>
                  <TableBody>
                    <TableRow className="bg-muted/40">
                      <TableCell colSpan={2} className="font-medium">
                        Income
                      </TableCell>
                    </TableRow>
                    {data.result.income.map((l) => (
                      <TableRow key={l.accountId}>
                        <TableCell className="pl-8 text-muted-foreground">
                          {l.code} {l.name}
                        </TableCell>
                        <TableCell className="text-right">{formatInr(l.amount)}</TableCell>
                      </TableRow>
                    ))}
                    <TableRow className="font-medium">
                      <TableCell className="pl-8">Total Income</TableCell>
                      <TableCell className="text-right">{formatInr(data.result.totalIncome)}</TableCell>
                    </TableRow>
                    <TableRow className="bg-muted/40">
                      <TableCell colSpan={2} className="font-medium">
                        Expenses
                      </TableCell>
                    </TableRow>
                    {data.result.expenses.map((l) => (
                      <TableRow key={l.accountId}>
                        <TableCell className="pl-8 text-muted-foreground">
                          {l.code} {l.name}
                        </TableCell>
                        <TableCell className="text-right">{formatInr(l.amount)}</TableCell>
                      </TableRow>
                    ))}
                    <TableRow className="font-medium">
                      <TableCell className="pl-8">Total Expenses</TableCell>
                      <TableCell className="text-right">{formatInr(data.result.totalExpenses)}</TableCell>
                    </TableRow>
                    <TableRow className="font-semibold">
                      <TableCell>Net {data.result.netProfit.isNegative() ? "Loss" : "Profit"}</TableCell>
                      <TableCell className="text-right">{formatInr(data.result.netProfit.abs())}</TableCell>
                    </TableRow>
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          )}

          {data?.kind === "general-ledger" && (
            <Card>
              <CardContent className="p-0">
                {!data.result ? (
                  <div className="py-12 text-center text-sm text-muted-foreground">Select an account above.</div>
                ) : (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Date</TableHead>
                        <TableHead>Entry</TableHead>
                        <TableHead>Narration</TableHead>
                        <TableHead className="text-right">Debit</TableHead>
                        <TableHead className="text-right">Credit</TableHead>
                        <TableHead className="text-right">Balance</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      <TableRow>
                        <TableCell colSpan={5} className="text-muted-foreground">
                          Opening balance
                        </TableCell>
                        <TableCell className="text-right">{formatInr(data.result.openingBalance)}</TableCell>
                      </TableRow>
                      {data.result.lines.map((l, i) => (
                        <TableRow key={`${l.entryId}-${i}`}>
                          <TableCell>{dmy(l.entryDate)}</TableCell>
                          <TableCell>{l.entryNumber}</TableCell>
                          <TableCell>{l.narration}</TableCell>
                          <TableCell className="text-right">{l.debit.isZero() ? "" : formatInr(l.debit)}</TableCell>
                          <TableCell className="text-right">{l.credit.isZero() ? "" : formatInr(l.credit)}</TableCell>
                          <TableCell className="text-right">{formatInr(l.runningBalance)}</TableCell>
                        </TableRow>
                      ))}
                      <TableRow className="font-medium">
                        <TableCell colSpan={5}>Closing balance</TableCell>
                        <TableCell className="text-right">{formatInr(data.result.closingBalance)}</TableCell>
                      </TableRow>
                    </TableBody>
                  </Table>
                )}
              </CardContent>
            </Card>
          )}

          {data?.kind === "day-book" && (
            <Card>
              <CardContent className="p-0">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Date</TableHead>
                      <TableHead>Entry</TableHead>
                      <TableHead>Narration</TableHead>
                      <TableHead>Lines</TableHead>
                      <TableHead className="text-right">Money In</TableHead>
                      <TableHead className="text-right">Money Out</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {data.result.entries.length === 0 && (
                      <TableRow>
                        <TableCell colSpan={6} className="py-8 text-center text-sm text-muted-foreground">
                          No entries between {from} and {to}.
                        </TableCell>
                      </TableRow>
                    )}
                    {data.result.entries.map((e) => (
                      <TableRow key={e.entryId}>
                        <TableCell>{dmy(e.entryDate)}</TableCell>
                        <TableCell>{e.entryNumber}</TableCell>
                        <TableCell>{e.narration}</TableCell>
                        <TableCell className="text-xs text-muted-foreground">
                          {e.lines.map((l) => `${l.accountName} ${l.debit.isZero() ? `Cr ${formatInr(l.credit)}` : `Dr ${formatInr(l.debit)}`}`).join(" \u00b7 ")}
                        </TableCell>
                        <TableCell className="text-right">{e.moneyIn.isZero() ? "" : formatInr(e.moneyIn)}</TableCell>
                        <TableCell className="text-right">{e.moneyOut.isZero() ? "" : formatInr(e.moneyOut)}</TableCell>
                      </TableRow>
                    ))}
                    {data.result.entries.length > 0 && (
                      <TableRow className="font-medium">
                        <TableCell colSpan={4}>Total</TableCell>
                        <TableCell className="text-right">{formatInr(data.result.totalIn)}</TableCell>
                        <TableCell className="text-right">{formatInr(data.result.totalOut)}</TableCell>
                      </TableRow>
                    )}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          )}

          {data?.kind === "cash-flow" && (
            <Card>
              <CardContent className="p-0">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Source</TableHead>
                      <TableHead className="text-right">Inflow</TableHead>
                      <TableHead className="text-right">Outflow</TableHead>
                      <TableHead className="text-right">Net</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {data.result.buckets.length === 0 && (
                      <TableRow>
                        <TableCell colSpan={4} className="py-8 text-center text-sm text-muted-foreground">
                          No cash/bank movement between {from} and {to}.
                        </TableCell>
                      </TableRow>
                    )}
                    {data.result.buckets.map((b) => (
                      <TableRow key={b.sourceType}>
                        <TableCell>{b.sourceType}</TableCell>
                        <TableCell className="text-right">{formatInr(b.inflow)}</TableCell>
                        <TableCell className="text-right">{formatInr(b.outflow)}</TableCell>
                        <TableCell className="text-right">{formatInr(b.net)}</TableCell>
                      </TableRow>
                    ))}
                    {data.result.buckets.length > 0 && (
                      <TableRow className="font-medium">
                        <TableCell>Total</TableCell>
                        <TableCell className="text-right">{formatInr(data.result.totalInflow)}</TableCell>
                        <TableCell className="text-right">{formatInr(data.result.totalOutflow)}</TableCell>
                        <TableCell className="text-right">{formatInr(data.result.netChange)}</TableCell>
                      </TableRow>
                    )}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          )}

          {data?.kind === "journal-entry" && (
            <Card>
              <CardContent className="p-0">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Date</TableHead>
                      <TableHead>Ref</TableHead>
                      <TableHead>Narration</TableHead>
                      <TableHead>Account</TableHead>
                      <TableHead className="text-right">Debit</TableHead>
                      <TableHead className="text-right">Credit</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {data.rows.length === 0 && (
                      <TableRow>
                        <TableCell colSpan={6} className="py-8 text-center text-sm text-muted-foreground">
                          No manual journal entries between {from} and {to}.
                        </TableCell>
                      </TableRow>
                    )}
                    {data.rows.map((l, i) => (
                      <TableRow key={`${l.entryId}-${i}`}>
                        <TableCell>{dmy(l.entryDate)}</TableCell>
                        <TableCell>{l.entryNumber}</TableCell>
                        <TableCell>{l.narration}</TableCell>
                        <TableCell>
                          {l.accountCode} {l.accountName}
                        </TableCell>
                        <TableCell className="text-right">{l.debit.isZero() ? "" : formatInr(l.debit)}</TableCell>
                        <TableCell className="text-right">{l.credit.isZero() ? "" : formatInr(l.credit)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          )}
        </div>
      </div>
    </div>
  );
}
