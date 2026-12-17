// Phase 4f (unification roadmap) — core financial statements, party/item/
// business reports, GST registers/returns, transaction feeds and the
// custom-report builder. Ported in spirit from
// D:\urvar-crm\src\app\(dashboard)\accounting\reports\. A pure server
// component: filters are a plain GET <form>, report switching is plain
// links, both reading/writing the URL — no client JS needed, same
// "filters live in the URL" convention as the inventory ledger page. The
// custom-report save/delete buttons are the one piece of client JS on this
// page (CustomReportActions, a small client component for the mutations).
import React from "react";
import Link from "next/link";
import { requireCapability } from "@/lib/session";
import { localDateISO, parseStoredDate } from "@/lib/dates";
import { toInstantRange } from "@/modules/dashboard/period";
import { formatInr, money } from "@/lib/accounting/money";
import { fmtQty } from "@/lib/format";
import {
  AGEING_BUCKET_KEYS,
  AGEING_BUCKET_LABELS,
  CORE_REPORTS,
  GST_REPORTS,
  PARTY_ITEM_REPORTS,
  TRANSACTION_REPORTS,
  getCustomerPartyOptions,
  getLoans,
  getPostableAccounts,
  getReportData,
  getSavedCustomReports,
  getSupplierPartyOptions,
  type AnyReportId,
} from "@/modules/accounting/queries";
import { CUSTOM_REPORT_COLUMNS, CUSTOM_REPORT_TRANSACTION_TYPES } from "@/lib/accounting/custom-report";
import { cn } from "@/lib/utils";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { SaveCustomReportForm, DeleteSavedReportButton } from "./custom-report-actions";

const ALL_REPORTS = [...CORE_REPORTS, ...PARTY_ITEM_REPORTS, ...GST_REPORTS, ...TRANSACTION_REPORTS];
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const many = (v: string | string[] | undefined) => (Array.isArray(v) ? v : v ? [v] : []);
const dmy = (stored: string) => localDateISO(parseStoredDate(stored));
const isReportId = (v: string | undefined): v is AnyReportId => !!v && ALL_REPORTS.some((r) => r.id === v);

function monthStart(d: Date): string {
  return localDateISO(new Date(d.getFullYear(), d.getMonth(), 1));
}

function exportHref(base: Record<string, string>, format: string): string {
  return `/api/accounting/reports/export?${new URLSearchParams({ ...base, format }).toString()}`;
}

export default async function ReportsPage(props: PageProps<"/accounting/reports">) {
  const user = await requireCapability("accounts");
  const sp = await props.searchParams;

  const today = localDateISO();
  const reportId: AnyReportId = isReportId(one(sp.report)) ? (one(sp.report) as AnyReportId) : "trial-balance";
  const report = ALL_REPORTS.find((r) => r.id === reportId)!;

  const asOf = one(sp.asOf) || today;
  const from = one(sp.from) || monthStart(new Date());
  const to = one(sp.to) || today;
  const accountId = one(sp.accountId);
  const partyType = one(sp.partyType) === "SUPPLIER" ? ("SUPPLIER" as const) : ("CUSTOMER" as const);
  const partyId = one(sp.partyId);
  const loanId = one(sp.loanId);
  const customColumns = many(sp.columns);
  const customTypes = many(sp.types);
  const partyContains = one(sp.partyContains) ?? "";
  const minAmount = one(sp.minAmount) ?? "";
  const maxAmount = one(sp.maxAmount) ?? "";

  const needsRange = report.needs === "range" || report.needs === "accountRange" || report.needs === "partyRange" || report.needs === "customerRange" || report.needs === "loanRange" || report.needs === "custom";

  const [accounts, customers, suppliers, loans, savedCustomReports] = await Promise.all([
    report.needs === "accountRange" ? getPostableAccounts() : Promise.resolve([]),
    report.needs === "partyRange" || report.needs === "customerRange" ? getCustomerPartyOptions() : Promise.resolve([]),
    report.needs === "partyRange" ? getSupplierPartyOptions() : Promise.resolve([]),
    report.needs === "loanRange" ? getLoans() : Promise.resolve([]),
    report.needs === "custom" && user.crmUserId ? getSavedCustomReports(user.crmUserId) : Promise.resolve([]),
  ]);

  const data = await getReportData(reportId, {
    asOf: report.needs === "asOf" ? new Date(asOf) : undefined,
    from: needsRange ? new Date(from) : undefined,
    // Treat `to` as the END of that calendar day (IST) — a bare `new Date(to)`
    // on a date-only string lands at its UTC midnight start, silently
    // excluding everything that happened on the "to" day itself.
    to: needsRange ? toInstantRange({ from, to }).end : undefined,
    accountId: report.needs === "accountRange" ? accountId : undefined,
    partyId: report.needs === "partyRange" ? partyId : report.needs === "customerRange" ? partyId : undefined,
    partyType: report.needs === "partyRange" ? partyType : undefined,
    loanId: report.needs === "loanRange" ? loanId : undefined,
    custom: report.needs === "custom" && customColumns.length > 0 ? { columns: customColumns, transactionTypes: customTypes, partyContains, minAmount, maxAmount } : undefined,
  });

  const exportParams: Record<string, string> = { report: reportId, asOf, from, to };
  if (accountId) exportParams.accountId = accountId;
  if (partyId) exportParams.partyId = partyId;
  if (report.needs === "partyRange") exportParams.partyType = partyType;
  if (loanId) exportParams.loanId = loanId;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">Reports</h1>
        <p className="text-sm text-muted-foreground">Core financial statements and party/item reports, derived from posted journal lines and documents. More reports land in later releases.</p>
      </div>

      <div className="flex flex-col gap-6 lg:flex-row">
        <nav className="flex shrink-0 flex-col gap-4 lg:w-56">
          {([
            ["Financial statements", CORE_REPORTS],
            ["Party, item & business", PARTY_ITEM_REPORTS],
            ["GST", GST_REPORTS],
            ["Transactions & custom", TRANSACTION_REPORTS],
          ] as const).map(([label, group]) => (
            <div key={label}>
              <div className="mb-1 px-3 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{label}</div>
              <div className="flex flex-row flex-wrap gap-1 lg:flex-col lg:flex-nowrap">
                {group.map((r) => (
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
              </div>
            </div>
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
                {needsRange && (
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
                {report.needs === "partyRange" && (
                  <>
                    <label className="text-sm">
                      <span className="mb-1 block text-xs text-muted-foreground">Party type</span>
                      <select name="partyType" defaultValue={partyType} className="h-9 rounded-md border bg-background px-2 text-sm">
                        <option value="CUSTOMER">Customer</option>
                        <option value="SUPPLIER">Supplier</option>
                      </select>
                    </label>
                    <label className="text-sm">
                      <span className="mb-1 block text-xs text-muted-foreground">Party</span>
                      <select name="partyId" defaultValue={partyId ?? ""} className="h-9 min-w-[16rem] rounded-md border bg-background px-2 text-sm">
                        <option value="" disabled>
                          Select a party
                        </option>
                        {(partyType === "CUSTOMER" ? customers : suppliers).map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name}
                          </option>
                        ))}
                      </select>
                    </label>
                  </>
                )}
                {report.needs === "customerRange" && (
                  <label className="text-sm">
                    <span className="mb-1 block text-xs text-muted-foreground">Customer</span>
                    <select name="partyId" defaultValue={partyId ?? ""} className="h-9 min-w-[16rem] rounded-md border bg-background px-2 text-sm">
                      <option value="" disabled>
                        Select a customer
                      </option>
                      {customers.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                {report.needs === "loanRange" && (
                  <label className="text-sm">
                    <span className="mb-1 block text-xs text-muted-foreground">Loan</span>
                    <select name="loanId" defaultValue={loanId ?? ""} className="h-9 min-w-[16rem] rounded-md border bg-background px-2 text-sm">
                      <option value="" disabled>
                        Select a loan
                      </option>
                      {loans.map((l) => (
                        <option key={l.loan.id} value={l.loan.id}>
                          {l.loan.lenderName}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                {report.needs === "custom" && (
                  <>
                    <fieldset className="text-sm">
                      <legend className="mb-1 text-xs text-muted-foreground">Columns</legend>
                      <div className="flex max-w-xl flex-wrap gap-x-3 gap-y-1">
                        {CUSTOM_REPORT_COLUMNS.map((c) => (
                          <label key={c.key} className="flex items-center gap-1 text-xs">
                            <input type="checkbox" name="columns" value={c.key} defaultChecked={customColumns.length === 0 || customColumns.includes(c.key)} />
                            {c.label}
                          </label>
                        ))}
                      </div>
                    </fieldset>
                    <fieldset className="text-sm">
                      <legend className="mb-1 text-xs text-muted-foreground">Transaction types</legend>
                      <div className="flex max-w-md flex-wrap gap-x-3 gap-y-1">
                        {CUSTOM_REPORT_TRANSACTION_TYPES.map((t) => (
                          <label key={t} className="flex items-center gap-1 text-xs">
                            <input type="checkbox" name="types" value={t} defaultChecked={customTypes.includes(t)} />
                            {t}
                          </label>
                        ))}
                      </div>
                    </fieldset>
                    <label className="text-sm">
                      <span className="mb-1 block text-xs text-muted-foreground">Party contains</span>
                      <input type="text" name="partyContains" defaultValue={partyContains} className="h-9 rounded-md border bg-background px-2 text-sm" />
                    </label>
                    <label className="text-sm">
                      <span className="mb-1 block text-xs text-muted-foreground">Min amount</span>
                      <input type="number" step="0.01" name="minAmount" defaultValue={minAmount} className="h-9 w-28 rounded-md border bg-background px-2 text-sm" />
                    </label>
                    <label className="text-sm">
                      <span className="mb-1 block text-xs text-muted-foreground">Max amount</span>
                      <input type="number" step="0.01" name="maxAmount" defaultValue={maxAmount} className="h-9 w-28 rounded-md border bg-background px-2 text-sm" />
                    </label>
                  </>
                )}
                <button type="submit" className="h-9 rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground">
                  Apply
                </button>
              </form>
              {report.needs !== "custom" && report.needs !== "none" && (
                <div className="ml-auto flex items-center gap-2">
                  <span className="text-xs text-muted-foreground">Export:</span>
                  {["csv", "xlsx", "pdf"].map((fmt) => (
                    <a key={fmt} href={exportHref(exportParams, fmt)} className="rounded-md border px-3 py-1.5 text-xs font-medium hover:bg-muted">
                      {fmt.toUpperCase()}
                    </a>
                  ))}
                </div>
              )}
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

          {data?.kind === "ageing" && (
            <Card>
              <CardContent className="p-0">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Party</TableHead>
                      {AGEING_BUCKET_KEYS.map((k) => (
                        <TableHead key={k} className="text-right">
                          {AGEING_BUCKET_LABELS[k]}
                        </TableHead>
                      ))}
                      <TableHead className="text-right">Total</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {data.rows.length === 0 && (
                      <TableRow>
                        <TableCell colSpan={7} className="py-8 text-center text-sm text-muted-foreground">
                          Nothing outstanding as of {asOf}.
                        </TableCell>
                      </TableRow>
                    )}
                    {data.rows.map((r) => (
                      <TableRow key={r.partyId}>
                        <TableCell>{r.partyName}</TableCell>
                        {AGEING_BUCKET_KEYS.map((k) => (
                          <TableCell key={k} className="text-right">
                            {r.buckets[k].isZero() ? "" : formatInr(r.buckets[k])}
                          </TableCell>
                        ))}
                        <TableCell className="text-right font-medium">{formatInr(r.total)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          )}

          {data?.kind === "sales-aging" && (
            <Card>
              <CardContent className="p-0">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Invoice</TableHead>
                      <TableHead>Date</TableHead>
                      <TableHead>Party</TableHead>
                      <TableHead>Due date</TableHead>
                      <TableHead className="text-right">Days overdue</TableHead>
                      <TableHead>Bucket</TableHead>
                      <TableHead className="text-right">Outstanding</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {data.rows.length === 0 && (
                      <TableRow>
                        <TableCell colSpan={7} className="py-8 text-center text-sm text-muted-foreground">
                          Nothing outstanding as of {asOf}.
                        </TableCell>
                      </TableRow>
                    )}
                    {data.rows.map((r) => (
                      <TableRow key={r.invoiceId}>
                        <TableCell>{r.invoiceNumber}</TableCell>
                        <TableCell>{dmy(r.invoiceDate)}</TableCell>
                        <TableCell>{r.customerName}</TableCell>
                        <TableCell>{r.dueDate ? dmy(r.dueDate) : "—"}</TableCell>
                        <TableCell className="text-right">{r.daysOverdue}</TableCell>
                        <TableCell>{AGEING_BUCKET_LABELS[r.bucket]}</TableCell>
                        <TableCell className="text-right">{formatInr(r.outstanding)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          )}

          {data?.kind === "all-parties" && (
            <Card>
              <CardContent className="p-0">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Party</TableHead>
                      <TableHead>Type</TableHead>
                      <TableHead className="text-right">Invoiced</TableHead>
                      <TableHead className="text-right">Settled</TableHead>
                      <TableHead className="text-right">Outstanding</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {data.rows.length === 0 && (
                      <TableRow>
                        <TableCell colSpan={5} className="py-8 text-center text-sm text-muted-foreground">
                          No parties as of {asOf}.
                        </TableCell>
                      </TableRow>
                    )}
                    {data.rows.map((r) => (
                      <TableRow key={`${r.partyType}-${r.partyId}`}>
                        <TableCell>{r.partyName}</TableCell>
                        <TableCell className="text-muted-foreground">{r.partyType === "CUSTOMER" ? "Customer" : "Supplier"}</TableCell>
                        <TableCell className="text-right">{formatInr(r.totalInvoiced)}</TableCell>
                        <TableCell className="text-right">{formatInr(r.totalSettled)}</TableCell>
                        <TableCell className="text-right">{formatInr(r.outstanding)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          )}

          {data?.kind === "party-statement" && (
            <Card>
              <CardContent className="p-0">
                {!data.result ? (
                  <div className="py-12 text-center text-sm text-muted-foreground">Select a party above.</div>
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

          {data?.kind === "party-profit-loss" && (
            <Card>
              <CardContent className="p-0">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Customer</TableHead>
                      <TableHead className="text-right">Revenue</TableHead>
                      <TableHead className="text-right">Estimated cost</TableHead>
                      <TableHead className="text-right">Estimated margin</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {data.rows.length === 0 && (
                      <TableRow>
                        <TableCell colSpan={4} className="py-8 text-center text-sm text-muted-foreground">
                          No sales between {from} and {to}.
                        </TableCell>
                      </TableRow>
                    )}
                    {data.rows.map((r) => (
                      <TableRow key={r.customerId}>
                        <TableCell>{r.customerName}</TableCell>
                        <TableCell className="text-right">{formatInr(r.revenue)}</TableCell>
                        <TableCell className="text-right">{formatInr(r.estimatedCost)}</TableCell>
                        <TableCell className="text-right">{formatInr(r.estimatedMargin)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          )}

          {data?.kind === "party-item-report" && (
            <Card>
              <CardContent className="p-0">
                {!data.rows ? (
                  <div className="py-12 text-center text-sm text-muted-foreground">Select a customer above.</div>
                ) : (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Item</TableHead>
                        <TableHead className="text-right">Quantity</TableHead>
                        <TableHead className="text-right">Value</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {data.rows.length === 0 && (
                        <TableRow>
                          <TableCell colSpan={3} className="py-8 text-center text-sm text-muted-foreground">
                            No purchases between {from} and {to}.
                          </TableCell>
                        </TableRow>
                      )}
                      {data.rows.map((r, i) => (
                        <TableRow key={r.productId ?? i}>
                          <TableCell>{r.productName}</TableCell>
                          <TableCell className="text-right">{fmtQty(r.quantity.toNumber())}</TableCell>
                          <TableCell className="text-right">{formatInr(r.value)}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                )}
              </CardContent>
            </Card>
          )}

          {data?.kind === "bill-wise-profit" && (
            <Card>
              <CardContent className="p-0">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Invoice</TableHead>
                      <TableHead>Date</TableHead>
                      <TableHead>Party</TableHead>
                      <TableHead className="text-right">Revenue</TableHead>
                      <TableHead className="text-right">Estimated cost</TableHead>
                      <TableHead className="text-right">Estimated margin</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {data.rows.length === 0 && (
                      <TableRow>
                        <TableCell colSpan={6} className="py-8 text-center text-sm text-muted-foreground">
                          No invoices between {from} and {to}.
                        </TableCell>
                      </TableRow>
                    )}
                    {data.rows.map((r) => (
                      <TableRow key={r.invoiceId}>
                        <TableCell>{r.invoiceNumber}</TableCell>
                        <TableCell>{dmy(r.invoiceDate)}</TableCell>
                        <TableCell>{r.customerName}</TableCell>
                        <TableCell className="text-right">{formatInr(r.revenue)}</TableCell>
                        <TableCell className="text-right">{r.estimatedCost === null ? "Unknown" : formatInr(r.estimatedCost)}</TableCell>
                        <TableCell className="text-right">{r.estimatedMargin === null ? "Unknown" : formatInr(r.estimatedMargin)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          )}

          {(data?.kind === "item-profit-loss" || data?.kind === "item-category-profit-loss") && (
            <Card>
              <CardContent className="p-0">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{data.kind === "item-profit-loss" ? "Item" : "Category"}</TableHead>
                      <TableHead className="text-right">Revenue</TableHead>
                      <TableHead className="text-right">Estimated cost</TableHead>
                      <TableHead className="text-right">Estimated margin</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {data.rows.length === 0 && (
                      <TableRow>
                        <TableCell colSpan={4} className="py-8 text-center text-sm text-muted-foreground">
                          No sales between {from} and {to}.
                        </TableCell>
                      </TableRow>
                    )}
                    {data.kind === "item-profit-loss"
                      ? data.rows.map((r) => (
                          <TableRow key={r.productId}>
                            <TableCell>{r.productName}</TableCell>
                            <TableCell className="text-right">{formatInr(r.revenue)}</TableCell>
                            <TableCell className="text-right">{formatInr(r.estimatedCost)}</TableCell>
                            <TableCell className="text-right">{formatInr(r.estimatedMargin)}</TableCell>
                          </TableRow>
                        ))
                      : data.rows.map((r) => (
                          <TableRow key={r.category}>
                            <TableCell>{r.category}</TableCell>
                            <TableCell className="text-right">{formatInr(r.revenue)}</TableCell>
                            <TableCell className="text-right">{formatInr(r.estimatedCost)}</TableCell>
                            <TableCell className="text-right">{formatInr(r.estimatedMargin)}</TableCell>
                          </TableRow>
                        ))}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          )}

          {data?.kind === "discount" && (
            <Card>
              <CardContent className="p-0">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{reportId === "discount-report" ? "Customer" : "Item"}</TableHead>
                      <TableHead className="text-right">Discount</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {data.rows.length === 0 && (
                      <TableRow>
                        <TableCell colSpan={2} className="py-8 text-center text-sm text-muted-foreground">
                          No discounted lines between {from} and {to}.
                        </TableCell>
                      </TableRow>
                    )}
                    {data.rows.map((r) => (
                      <TableRow key={r.key}>
                        <TableCell>{r.label}</TableCell>
                        <TableCell className="text-right">{formatInr(r.discountAmount)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          )}

          {data?.kind === "category-count" && (
            <Card>
              <CardContent className="p-0">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Code</TableHead>
                      <TableHead>Category</TableHead>
                      <TableHead className="text-right">Count</TableHead>
                      <TableHead className="text-right">Total</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {data.rows.length === 0 && (
                      <TableRow>
                        <TableCell colSpan={4} className="py-8 text-center text-sm text-muted-foreground">
                          Nothing approved between {from} and {to}.
                        </TableCell>
                      </TableRow>
                    )}
                    {data.rows.map((r) => (
                      <TableRow key={r.accountId}>
                        <TableCell>{r.code}</TableCell>
                        <TableCell>{r.name}</TableCell>
                        <TableCell className="text-right">{r.count}</TableCell>
                        <TableCell className="text-right">{formatInr(r.total)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          )}

          {data?.kind === "item-value" && (
            <Card>
              <CardContent className="p-0">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Description</TableHead>
                      <TableHead className="text-right">Quantity</TableHead>
                      <TableHead className="text-right">Total value</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {data.rows.length === 0 && (
                      <TableRow>
                        <TableCell colSpan={3} className="py-8 text-center text-sm text-muted-foreground">
                          Nothing approved between {from} and {to}.
                        </TableCell>
                      </TableRow>
                    )}
                    {data.rows.map((r) => (
                      <TableRow key={r.description}>
                        <TableCell>{r.description}</TableCell>
                        <TableCell className="text-right">{fmtQty(r.quantity.toNumber())}</TableCell>
                        <TableCell className="text-right">{formatInr(r.totalValue)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          )}

          {data?.kind === "tds-tcs" && (
            <Card>
              <CardContent className="p-0">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Code</TableHead>
                      <TableHead>Account</TableHead>
                      <TableHead>Type</TableHead>
                      <TableHead className="text-right">Balance</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {data.rows.length === 0 && (
                      <TableRow>
                        <TableCell colSpan={4} className="py-8 text-center text-sm text-muted-foreground">
                          No TDS/TCS accounts found.
                        </TableCell>
                      </TableRow>
                    )}
                    {data.rows.map((r) => (
                      <TableRow key={r.accountId}>
                        <TableCell>{r.code}</TableCell>
                        <TableCell>{r.name}</TableCell>
                        <TableCell className="text-muted-foreground">{r.type}</TableCell>
                        <TableCell className="text-right">{formatInr(r.balance)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          )}

          {data?.kind === "loan-statement" && (
            <Card>
              <CardContent className="p-0">
                {!data.result ? (
                  <div className="py-12 text-center text-sm text-muted-foreground">Select a loan above.</div>
                ) : (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Date</TableHead>
                        <TableHead>Type</TableHead>
                        <TableHead className="text-right">Amount</TableHead>
                        <TableHead className="text-right">Ending balance</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      <TableRow>
                        <TableCell colSpan={3} className="text-muted-foreground">
                          Opening balance
                        </TableCell>
                        <TableCell className="text-right">{formatInr(data.result.openingBalance)}</TableCell>
                      </TableRow>
                      {data.result.rows.map((r, i) => (
                        <TableRow key={i}>
                          <TableCell>{localDateISO(r.date)}</TableCell>
                          <TableCell>{r.type}</TableCell>
                          <TableCell className="text-right">{formatInr(r.amount)}</TableCell>
                          <TableCell className="text-right">{formatInr(r.endingBalance)}</TableCell>
                        </TableRow>
                      ))}
                      <TableRow className="font-medium">
                        <TableCell colSpan={3}>Balance due</TableCell>
                        <TableCell className="text-right">{formatInr(data.result.balanceDue)}</TableCell>
                      </TableRow>
                      <TableRow>
                        <TableCell colSpan={2} className="text-muted-foreground">
                          Total principal / interest paid (in range)
                        </TableCell>
                        <TableCell className="text-right">{formatInr(data.result.totalPrincipalPaid)}</TableCell>
                        <TableCell className="text-right">{formatInr(data.result.totalInterestPaid)}</TableCell>
                      </TableRow>
                    </TableBody>
                  </Table>
                )}
              </CardContent>
            </Card>
          )}

          {data?.kind === "loan-account-summary" && (
            <Card>
              <CardContent className="p-0">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Lender</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead className="text-right">Opening principal</TableHead>
                      <TableHead className="text-right">Principal paid</TableHead>
                      <TableHead className="text-right">Interest paid</TableHead>
                      <TableHead className="text-right">Balance</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {data.rows.length === 0 && (
                      <TableRow>
                        <TableCell colSpan={6} className="py-8 text-center text-sm text-muted-foreground">
                          No loans as of {asOf}.
                        </TableCell>
                      </TableRow>
                    )}
                    {data.rows.map((r) => (
                      <TableRow key={r.loanId}>
                        <TableCell>{r.lenderName}</TableCell>
                        <TableCell className="text-muted-foreground">{r.status}</TableCell>
                        <TableCell className="text-right">{formatInr(r.openingPrincipal)}</TableCell>
                        <TableCell className="text-right">{formatInr(r.principalPaid)}</TableCell>
                        <TableCell className="text-right">{formatInr(r.interestPaid)}</TableCell>
                        <TableCell className="text-right">{formatInr(r.balance)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          )}

          {data?.kind === "gst-summary" && (
            <Card>
              <CardContent className="p-0">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead></TableHead>
                      <TableHead className="text-right">CGST</TableHead>
                      <TableHead className="text-right">SGST</TableHead>
                      <TableHead className="text-right">IGST</TableHead>
                      <TableHead className="text-right">Cess</TableHead>
                      <TableHead className="text-right">Total</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    <TableRow>
                      <TableCell>Output tax (on sales)</TableCell>
                      <TableCell className="text-right">{formatInr(data.result.outputCgst)}</TableCell>
                      <TableCell className="text-right">{formatInr(data.result.outputSgst)}</TableCell>
                      <TableCell className="text-right">{formatInr(data.result.outputIgst)}</TableCell>
                      <TableCell className="text-right">{formatInr(data.result.outputCess)}</TableCell>
                      <TableCell className="text-right font-medium">{formatInr(data.result.totalOutput)}</TableCell>
                    </TableRow>
                    <TableRow>
                      <TableCell>Input tax credit (on purchases)</TableCell>
                      <TableCell className="text-right">{formatInr(data.result.inputCgst)}</TableCell>
                      <TableCell className="text-right">{formatInr(data.result.inputSgst)}</TableCell>
                      <TableCell className="text-right">{formatInr(data.result.inputIgst)}</TableCell>
                      <TableCell className="text-right">{formatInr(data.result.inputCess)}</TableCell>
                      <TableCell className="text-right font-medium">{formatInr(data.result.totalInput)}</TableCell>
                    </TableRow>
                    <TableRow className="font-semibold">
                      <TableCell colSpan={5}>{data.result.netPayable.isNegative() ? "Net credit carried forward" : "Net GST payable"}</TableCell>
                      <TableCell className="text-right">{formatInr(data.result.netPayable.abs())}</TableCell>
                    </TableRow>
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          )}

          {data?.kind === "gst-outward-register" && (
            <Card>
              <CardContent className="p-0">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Date</TableHead>
                      <TableHead>Invoice</TableHead>
                      <TableHead>Customer</TableHead>
                      <TableHead>GSTIN</TableHead>
                      <TableHead>Place of supply</TableHead>
                      <TableHead>HSN</TableHead>
                      <TableHead className="text-right">Taxable</TableHead>
                      <TableHead className="text-right">Rate %</TableHead>
                      <TableHead className="text-right">Total</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {data.rows.length === 0 && (
                      <TableRow>
                        <TableCell colSpan={9} className="py-8 text-center text-sm text-muted-foreground">
                          No outward supplies between {from} and {to}.
                        </TableCell>
                      </TableRow>
                    )}
                    {data.rows.map((r, i) => (
                      <TableRow key={`${r.invoiceId}-${i}`}>
                        <TableCell>{dmy(r.invoiceDate)}</TableCell>
                        <TableCell>{r.invoiceNumber}</TableCell>
                        <TableCell>{r.customerName}</TableCell>
                        <TableCell>{r.customerGstin ?? "B2C"}</TableCell>
                        <TableCell>{r.placeOfSupply}</TableCell>
                        <TableCell>{r.hsnCode}</TableCell>
                        <TableCell className="text-right">{formatInr(r.taxableValue)}</TableCell>
                        <TableCell className="text-right">{r.taxRatePercent.toString()}</TableCell>
                        <TableCell className="text-right">{formatInr(r.total)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          )}

          {data?.kind === "hsn-summary" && (
            <Card>
              <CardContent className="p-0">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>HSN</TableHead>
                      <TableHead className="text-right">Taxable</TableHead>
                      <TableHead className="text-right">CGST</TableHead>
                      <TableHead className="text-right">SGST</TableHead>
                      <TableHead className="text-right">IGST</TableHead>
                      <TableHead className="text-right">Cess</TableHead>
                      <TableHead className="text-right">Total</TableHead>
                      <TableHead className="text-right">Count</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {data.rows.length === 0 && (
                      <TableRow>
                        <TableCell colSpan={8} className="py-8 text-center text-sm text-muted-foreground">
                          No outward supplies between {from} and {to}.
                        </TableCell>
                      </TableRow>
                    )}
                    {data.rows.map((r) => (
                      <TableRow key={r.hsnCode}>
                        <TableCell>{r.hsnCode}</TableCell>
                        <TableCell className="text-right">{formatInr(r.taxableValue)}</TableCell>
                        <TableCell className="text-right">{formatInr(r.cgst)}</TableCell>
                        <TableCell className="text-right">{formatInr(r.sgst)}</TableCell>
                        <TableCell className="text-right">{formatInr(r.igst)}</TableCell>
                        <TableCell className="text-right">{formatInr(r.cess)}</TableCell>
                        <TableCell className="text-right">{formatInr(r.total)}</TableCell>
                        <TableCell className="text-right">{r.count}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          )}

          {data?.kind === "sheets" && (
            <div className="space-y-4">
              <div className="rounded-md border border-warning/50 bg-warning/10 px-3 py-2 text-sm">For review, not for filing — cross-check against the GST portal before relying on it.</div>
              {data.sheets.map((sheet) => {
                const columns = sheet.rows.length > 0 ? Object.keys(sheet.rows[0]) : [];
                return (
                  <Card key={sheet.name}>
                    <CardContent className="p-0">
                      <div className="border-b px-4 py-2 text-sm font-semibold">{sheet.name}</div>
                      {sheet.rows.length === 0 ? (
                        <div className="py-6 text-center text-sm text-muted-foreground">No rows.</div>
                      ) : (
                        <div className="overflow-x-auto">
                          <Table>
                            <TableHeader>
                              <TableRow>
                                {columns.map((c) => (
                                  <TableHead key={c} className="whitespace-nowrap">
                                    {c}
                                  </TableHead>
                                ))}
                              </TableRow>
                            </TableHeader>
                            <TableBody>
                              {sheet.rows.map((row, i) => (
                                <TableRow key={i}>
                                  {columns.map((c) => (
                                    <TableCell key={c} className="whitespace-nowrap text-right">
                                      {row[c]}
                                    </TableCell>
                                  ))}
                                </TableRow>
                              ))}
                            </TableBody>
                          </Table>
                        </div>
                      )}
                    </CardContent>
                  </Card>
                );
              })}
            </div>
          )}

          {data?.kind === "sale-report" && (
            <Card>
              <CardContent className="p-0">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Date</TableHead>
                      <TableHead>Invoice</TableHead>
                      <TableHead>Party</TableHead>
                      <TableHead>Payment Type</TableHead>
                      <TableHead className="text-right">Total</TableHead>
                      <TableHead className="text-right">Received</TableHead>
                      <TableHead className="text-right">Balance Due</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {data.result.rows.length === 0 && (
                      <TableRow>
                        <TableCell colSpan={7} className="py-8 text-center text-sm text-muted-foreground">
                          No sales invoices between {from} and {to}.
                        </TableCell>
                      </TableRow>
                    )}
                    {data.result.rows.map((r) => (
                      <TableRow key={r.invoiceId}>
                        <TableCell>{dmy(r.date)}</TableCell>
                        <TableCell>{r.invoiceNumber}</TableCell>
                        <TableCell>{r.partyName}</TableCell>
                        <TableCell className="text-muted-foreground">{r.paymentType}</TableCell>
                        <TableCell className="text-right">{formatInr(r.totalAmount)}</TableCell>
                        <TableCell className="text-right">{formatInr(r.receivedAmount)}</TableCell>
                        <TableCell className="text-right">{formatInr(r.balanceDue)}</TableCell>
                      </TableRow>
                    ))}
                    {data.result.rows.length > 0 && (
                      <TableRow className="font-medium">
                        <TableCell colSpan={4}>Total</TableCell>
                        <TableCell className="text-right">{formatInr(data.result.totals.totalAmount)}</TableCell>
                        <TableCell className="text-right">{formatInr(data.result.totals.receivedAmount)}</TableCell>
                        <TableCell className="text-right">{formatInr(data.result.totals.totalAmount.minus(data.result.totals.receivedAmount))}</TableCell>
                      </TableRow>
                    )}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          )}

          {data?.kind === "purchase-report" && (
            <Card>
              <CardContent className="p-0">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Date</TableHead>
                      <TableHead>Invoice</TableHead>
                      <TableHead>Party</TableHead>
                      <TableHead>Payment Type</TableHead>
                      <TableHead className="text-right">Total</TableHead>
                      <TableHead className="text-right">Paid</TableHead>
                      <TableHead className="text-right">Balance Due</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {data.result.rows.length === 0 && (
                      <TableRow>
                        <TableCell colSpan={7} className="py-8 text-center text-sm text-muted-foreground">
                          No purchase invoices between {from} and {to}.
                        </TableCell>
                      </TableRow>
                    )}
                    {data.result.rows.map((r) => (
                      <TableRow key={r.invoiceId}>
                        <TableCell>{dmy(r.date)}</TableCell>
                        <TableCell>{r.invoiceNumber}</TableCell>
                        <TableCell>{r.partyName}</TableCell>
                        <TableCell className="text-muted-foreground">{r.paymentType}</TableCell>
                        <TableCell className="text-right">{formatInr(r.totalAmount)}</TableCell>
                        <TableCell className="text-right">{formatInr(r.paidAmount)}</TableCell>
                        <TableCell className="text-right">{formatInr(r.balanceDue)}</TableCell>
                      </TableRow>
                    ))}
                    {data.result.rows.length > 0 && (
                      <TableRow className="font-medium">
                        <TableCell colSpan={4}>Total</TableCell>
                        <TableCell className="text-right">{formatInr(data.result.totals.totalAmount)}</TableCell>
                        <TableCell className="text-right">{formatInr(data.result.totals.paidAmount)}</TableCell>
                        <TableCell className="text-right">{formatInr(data.result.totals.totalAmount.minus(data.result.totals.paidAmount))}</TableCell>
                      </TableRow>
                    )}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          )}

          {data?.kind === "all-transactions" && (
            <Card>
              <CardContent className="p-0">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Date</TableHead>
                      <TableHead>Reference</TableHead>
                      <TableHead>Party</TableHead>
                      <TableHead>Type</TableHead>
                      <TableHead className="text-right">Total</TableHead>
                      <TableHead>Payment Type</TableHead>
                      <TableHead className="text-right">Paid</TableHead>
                      <TableHead className="text-right">Received</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {data.rows.length === 0 && (
                      <TableRow>
                        <TableCell colSpan={8} className="py-8 text-center text-sm text-muted-foreground">
                          No transactions between {from} and {to}.
                        </TableCell>
                      </TableRow>
                    )}
                    {data.rows.map((r, i) => (
                      <TableRow key={i}>
                        <TableCell>{dmy(r.date)}</TableCell>
                        <TableCell>{r.referenceNo ?? ""}</TableCell>
                        <TableCell>{r.partyName ?? ""}</TableCell>
                        <TableCell className="text-muted-foreground">{r.transactionType}</TableCell>
                        <TableCell className="text-right">{formatInr(r.total)}</TableCell>
                        <TableCell>{r.paymentType ?? ""}</TableCell>
                        <TableCell className="text-right">{r.paid ? formatInr(r.paid) : ""}</TableCell>
                        <TableCell className="text-right">{r.received ? formatInr(r.received) : ""}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          )}

          {data?.kind === "itemwise-transaction" && (
            <Card>
              <CardContent className="p-0">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Date</TableHead>
                      <TableHead>Txn No</TableHead>
                      <TableHead>Party</TableHead>
                      <TableHead>Item</TableHead>
                      <TableHead>HSN</TableHead>
                      <TableHead className="text-right">Quantity</TableHead>
                      <TableHead className="text-right">Unit Price</TableHead>
                      <TableHead>Type</TableHead>
                      <TableHead className="text-right">Amount</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {data.rows.length === 0 && (
                      <TableRow>
                        <TableCell colSpan={9} className="py-8 text-center text-sm text-muted-foreground">
                          No lines between {from} and {to}.
                        </TableCell>
                      </TableRow>
                    )}
                    {data.rows.map((r, i) => (
                      <TableRow key={i}>
                        <TableCell>{dmy(r.date)}</TableCell>
                        <TableCell>{r.txnNumber}</TableCell>
                        <TableCell>{r.partyName ?? ""}</TableCell>
                        <TableCell>{r.itemName}</TableCell>
                        <TableCell>{r.hsnCode ?? ""}</TableCell>
                        <TableCell className="text-right">{fmtQty(r.quantity.toNumber())}</TableCell>
                        <TableCell className="text-right">{formatInr(r.unitPrice)}</TableCell>
                        <TableCell className="text-muted-foreground">{r.transactionType}</TableCell>
                        <TableCell className="text-right">{formatInr(r.amount)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          )}

          {data?.kind === "sale-purchase-by-party" && (
            <Card>
              <CardContent className="p-0">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Party</TableHead>
                      <TableHead>Type</TableHead>
                      <TableHead className="text-right">Sale Total</TableHead>
                      <TableHead className="text-right">Purchase Total</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {data.rows.length === 0 && (
                      <TableRow>
                        <TableCell colSpan={4} className="py-8 text-center text-sm text-muted-foreground">
                          No activity between {from} and {to}.
                        </TableCell>
                      </TableRow>
                    )}
                    {data.rows.map((r) => (
                      <TableRow key={`${r.partyType}-${r.partyId}`}>
                        <TableCell>{r.partyName}</TableCell>
                        <TableCell className="text-muted-foreground">{r.partyType === "CUSTOMER" ? "Customer" : "Supplier"}</TableCell>
                        <TableCell className="text-right">{formatInr(r.saleTotal)}</TableCell>
                        <TableCell className="text-right">{formatInr(r.purchaseTotal)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          )}

          {data?.kind === "account-group" && (
            <Card>
              <CardContent className="p-0">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Bank Account</TableHead>
                      <TableHead className="text-right">Balance</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {(!data.result || data.result.accounts.length === 0) && (
                      <TableRow>
                        <TableCell colSpan={2} className="py-8 text-center text-sm text-muted-foreground">
                          No bank accounts as of {asOf}.
                        </TableCell>
                      </TableRow>
                    )}
                    {data.result?.accounts.map((a) => (
                      <TableRow key={a.accountId}>
                        <TableCell>
                          {a.code} {a.name}
                        </TableCell>
                        <TableCell className="text-right">{formatInr(a.balance)}</TableCell>
                      </TableRow>
                    ))}
                    {data.result && data.result.accounts.length > 0 && (
                      <TableRow className="font-medium">
                        <TableCell>Total</TableCell>
                        <TableCell className="text-right">{formatInr(data.result.total)}</TableCell>
                      </TableRow>
                    )}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          )}

          {data?.kind === "cash-bank-assets" && (
            <Card>
              <CardContent className="p-0">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Group</TableHead>
                      <TableHead>Account</TableHead>
                      <TableHead className="text-right">Balance</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {data.result.cash && (
                      <TableRow>
                        <TableCell>Cash In Hand</TableCell>
                        <TableCell>
                          {data.result.cash.code} {data.result.cash.name}
                        </TableCell>
                        <TableCell className="text-right">{formatInr(data.result.cash.balance)}</TableCell>
                      </TableRow>
                    )}
                    {([
                      ["Bank Accounts", data.result.bank],
                      ["Fixed Assets", data.result.fixedAssets],
                      ["Loan Accounts", data.result.loans],
                    ] as const).map(([label, group]) =>
                      group ? (
                        <React.Fragment key={label}>
                          {group.accounts.map((a) => (
                            <TableRow key={a.accountId}>
                              <TableCell>{label}</TableCell>
                              <TableCell>
                                {a.code} {a.name}
                              </TableCell>
                              <TableCell className="text-right">{formatInr(a.balance)}</TableCell>
                            </TableRow>
                          ))}
                          <TableRow className="font-medium">
                            <TableCell>{label}</TableCell>
                            <TableCell>Total {label}</TableCell>
                            <TableCell className="text-right">{formatInr(group.total)}</TableCell>
                          </TableRow>
                        </React.Fragment>
                      ) : null,
                    )}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          )}

          {data?.kind === "custom-report" && (
            <div className="space-y-4">
              <Card>
                <CardContent className="space-y-3 py-4">
                  <div className="text-sm font-semibold">Save this report</div>
                  <SaveCustomReportForm
                    columns={customColumns}
                    transactionTypes={customTypes}
                    partyContains={partyContains}
                    minAmount={minAmount}
                    maxAmount={maxAmount}
                  />
                  {savedCustomReports.length > 0 && (
                    <div className="space-y-1 border-t pt-3">
                      <div className="text-xs font-medium text-muted-foreground">Saved reports</div>
                      {savedCustomReports.map((r) => {
                        const params = new URLSearchParams({ report: "custom-report", from, to, partyContains: r.partyContains ?? "", minAmount: r.minAmount ?? "", maxAmount: r.maxAmount ?? "" });
                        for (const c of r.columns) params.append("columns", c);
                        for (const t of r.transactionTypes) params.append("types", t);
                        return (
                          <div key={r.id} className="flex items-center justify-between gap-2 text-sm">
                            <Link href={`?${params.toString()}`} className="hover:underline">
                              {r.name}
                            </Link>
                            <DeleteSavedReportButton id={r.id} />
                          </div>
                        );
                      })}
                    </div>
                  )}
                </CardContent>
              </Card>

              <Card>
                <CardContent className="p-0">
                  {!data.result ? (
                    <div className="py-12 text-center text-sm text-muted-foreground">Pick at least one column above and press Apply.</div>
                  ) : (
                    <div className="overflow-x-auto">
                      <Table>
                        <TableHeader>
                          <TableRow>
                            {data.result.columns.map((c) => (
                              <TableHead key={c.key}>{c.label}</TableHead>
                            ))}
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {data.result.rows.length === 0 && (
                            <TableRow>
                              <TableCell colSpan={data.result.columns.length} className="py-8 text-center text-sm text-muted-foreground">
                                No matching transactions between {from} and {to}.
                              </TableCell>
                            </TableRow>
                          )}
                          {data.result.rows.map((row, i) => (
                            <TableRow key={i}>
                              {data.result.columns.map((c) => (
                                <TableCell key={c.key}>{row[c.label]}</TableCell>
                              ))}
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    </div>
                  )}
                </CardContent>
              </Card>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
