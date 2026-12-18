"use client";

import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { fmtMoney, fmtPct, fmtQty } from "@/lib/format";
import {
  NOT_EMPLOYED_CELL,
  PAYROLL_STATUS_BADGE,
  effCellClass,
  effLabel,
  effShortCode,
  leaveCellClass,
} from "@/modules/hr/badges";
import { PAYMENT_MODE_LABELS, WEEKDAYS } from "@/modules/hr/types";
import type { AttendanceRegister, DuesReport, EmployeeAttendanceReport, LeaveSummary, SalaryRegister } from "@/modules/hr/reports";

function weekdayInitial(iso: string) {
  const [y, m, d] = iso.split("-").map(Number);
  return WEEKDAYS[new Date(y, m - 1, d).getDay()].slice(0, 2);
}

const num = (n: number) => (n === 0 ? "–" : fmtQty(n));

function Stat({ label, value, tone }: { label: string; value: string; tone?: string }) {
  return (
    <div className="rounded-lg border px-3 py-2">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className={`text-lg font-semibold tabular-nums ${tone ?? ""}`}>{value}</div>
    </div>
  );
}

// ---------- Attendance register ----------

type TotalKey = "present" | "half" | "absent" | "paidLeave" | "lwp" | "weeklyOff" | "holiday" | "unmarked" | "unpaidDays";

const TOTAL_COLS: { key: TotalKey; head: string; title: string }[] = [
  { key: "present", head: "P", title: "Full days present" },
  { key: "half", head: "½", title: "Half days (half shift or half-day mark)" },
  { key: "absent", head: "A", title: "Absent" },
  { key: "paidLeave", head: "Leave", title: "Paid leave days" },
  { key: "lwp", head: "LWP", title: "Leave without pay" },
  { key: "weeklyOff", head: "WO", title: "Weekly off" },
  { key: "holiday", head: "H", title: "Holidays" },
  { key: "unmarked", head: "Un", title: "Not marked" },
  { key: "unpaidDays", head: "Unpaid", title: "Unpaid days (what salary deducts)" },
];

export function RegisterTable({ data }: { data: AttendanceRegister }) {
  const { month, dates, rows, footer, sum } = data;
  return (
    <div className="space-y-3">
      <div className="overflow-x-auto rounded-lg border">
        <Table className="text-xs">
          <TableHeader>
            <TableRow>
              <TableHead className="sticky left-0 z-10 bg-card">Employee</TableHead>
              {dates.map((date) => (
                <TableHead key={date} className="px-1 text-center leading-tight">
                  <div>{Number(date.slice(-2))}</div>
                  <div className="font-normal text-muted-foreground">{weekdayInitial(date)}</div>
                </TableHead>
              ))}
              {TOTAL_COLS.map((c, i) => (
                <TableHead key={c.key} title={c.title} className={`px-1.5 text-center ${i === 0 ? "border-l" : ""}`}>
                  {c.head}
                </TableHead>
              ))}
              <TableHead className="px-1.5 text-center" title="(P + ½ × half days) ÷ working days">
                Att %
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row) => (
              <TableRow key={row.employeeId}>
                <TableCell className="sticky left-0 z-10 whitespace-nowrap bg-card font-medium">
                  <Link href={`/hr/employees/${row.employeeId}?tab=attendance&month=${month}`} className="hover:underline">
                    {row.employeeName}
                  </Link>
                </TableCell>
                {row.days.map((d) => (
                  <TableCell
                    key={d.date}
                    className={`p-0 text-center ${d.employed ? effCellClass(d.eff) : NOT_EMPLOYED_CELL}`}
                    title={d.employed ? `${d.date}: ${effLabel(d.eff).text}${d.notes ? ` — ${d.notes}` : ""}` : `${d.date}: not employed`}
                  >
                    <Link href={`/hr/attendance?date=${d.date}`} className="block min-w-6 px-1 py-2">
                      {d.employed ? effShortCode(d.eff) : ""}
                    </Link>
                  </TableCell>
                ))}
                {TOTAL_COLS.map((c, i) => (
                  <TableCell key={c.key} className={`px-1.5 text-center tabular-nums ${i === 0 ? "border-l" : ""}`}>
                    {num(row.totals[c.key])}
                  </TableCell>
                ))}
                <TableCell className="px-1.5 text-center tabular-nums">
                  {row.totals.attendancePct === null ? "–" : fmtPct(row.totals.attendancePct, 0)}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
          <TableFooter>
            <TableRow>
              <TableCell className="sticky left-0 z-10 whitespace-nowrap bg-card font-medium">Present (day)</TableCell>
              {footer.map((f) => (
                <TableCell key={f.date} className="px-1 text-center tabular-nums">
                  {f.present || "–"}
                </TableCell>
              ))}
              {TOTAL_COLS.map((c, i) => (
                <TableCell key={c.key} rowSpan={2} className={`px-1.5 text-center font-medium tabular-nums ${i === 0 ? "border-l" : ""}`}>
                  {num(sum[c.key])}
                </TableCell>
              ))}
              <TableCell rowSpan={2} />
            </TableRow>
            <TableRow>
              <TableCell className="sticky left-0 z-10 whitespace-nowrap bg-card font-medium">Absent (day)</TableCell>
              {footer.map((f) => (
                <TableCell key={f.date} className="px-1 text-center tabular-nums">
                  {f.absent || "–"}
                </TableCell>
              ))}
            </TableRow>
          </TableFooter>
        </Table>
      </div>
      <Legend />
    </div>
  );
}

function Legend() {
  const items: [string, string][] = [
    ["P — present", "bg-success/20"],
    ["½M / ½A / HD — half day", "bg-warning/20"],
    ["A — absent", "bg-destructive/20"],
    ["SL", leaveCellClass("SL")],
    ["ML", leaveCellClass("ML")],
    ["PL", leaveCellClass("PL")],
    ["AL", leaveCellClass("AL")],
    ["PUJ", leaveCellClass("PUJ")],
    ["BRV", leaveCellClass("BRV")],
    ["LWP — leave without pay", leaveCellClass("LWP")],
    ["H — holiday", "bg-info/15"],
    ["WO — weekly off", "bg-muted"],
    ["Not employed", NOT_EMPLOYED_CELL],
  ];
  return (
    <div data-testid="register-legend" className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
      {items.map(([label, cls]) => (
        <span key={label} className="inline-flex items-center gap-1.5">
          <span className={`inline-block h-3 w-3 rounded-sm border ${cls}`} />
          {label}
        </span>
      ))}
      <span>Blank — not marked. Click a cell to mark that day.</span>
    </div>
  );
}

// ---------- One employee over a date range ----------

export function EmployeeAttendanceTable({ data }: { data: EmployeeAttendanceReport | null }) {
  if (!data) return <p className="text-sm text-muted-foreground">No employee selected.</p>;
  const t = data.totals;
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-8">
        <Stat label="Present" value={fmtQty(t.present)} tone="text-success" />
        <Stat label="Half days" value={fmtQty(t.half)} />
        <Stat label="Absent" value={fmtQty(t.absent)} tone={t.absent ? "text-destructive" : undefined} />
        <Stat label="Paid leave" value={fmtQty(t.paidLeave)} />
        <Stat label="LWP" value={fmtQty(t.lwp)} />
        <Stat label="Unmarked" value={fmtQty(t.unmarked)} tone={t.unmarked ? "text-warning" : undefined} />
        <Stat label="Unpaid days" value={fmtQty(t.unpaidDays)} />
        <Stat label="Attendance" value={t.attendancePct === null ? "–" : fmtPct(t.attendancePct, 0)} />
      </div>
      <div className="overflow-x-auto rounded-lg border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Date</TableHead>
              <TableHead>Day</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>Shift</TableHead>
              <TableHead>Notes</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {data.days.map((d) => {
              const label = d.employed ? effLabel(d.eff) : null;
              return (
                <TableRow key={d.date} className={d.employed ? undefined : NOT_EMPLOYED_CELL}>
                  <TableCell className="whitespace-nowrap">
                    <Link href={`/hr/attendance?date=${d.date}`} className="hover:underline">
                      {d.date}
                    </Link>
                  </TableCell>
                  <TableCell>{weekdayInitial(d.date)}</TableCell>
                  <TableCell>{label ? <Badge variant={label.variant}>{label.text}</Badge> : "Not employed"}</TableCell>
                  <TableCell className="capitalize">{d.employed && d.eff.kind === "marked" && d.eff.shift ? d.eff.shift : "–"}</TableCell>
                  <TableCell className="text-muted-foreground">{d.notes || "–"}</TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}

// ---------- Salary register ----------

export function SalaryRegisterTable({ data }: { data: SalaryRegister }) {
  const { rows, totals } = data;
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Stat label="Recorded / not recorded" value={`${totals.recorded} / ${totals.unrecorded}`} />
        <Stat label="Net payable (recorded)" value={fmtMoney(totals.recordedNet)} />
        <Stat label="Paid" value={fmtMoney(totals.paid)} tone="text-success" />
        <Stat label="Balance owed" value={fmtMoney(totals.balance)} tone={totals.balance > 0 ? "text-destructive" : undefined} />
      </div>
      <div className="overflow-x-auto rounded-lg border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Employee</TableHead>
              <TableHead className="text-right">Unpaid days</TableHead>
              <TableHead className="text-right">Gross</TableHead>
              <TableHead className="text-right">Deductions</TableHead>
              <TableHead className="text-right">Calculated net</TableHead>
              <TableHead className="text-right">Advance recovered</TableHead>
              <TableHead className="text-right">Recorded net</TableHead>
              <TableHead className="text-right">Paid</TableHead>
              <TableHead className="text-right">Balance</TableHead>
              <TableHead>Status</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((r) => {
              const badge = PAYROLL_STATUS_BADGE[r.status];
              return (
                <TableRow key={r.employeeId}>
                  <TableCell className="font-medium">
                    <Link href={`/hr/employees/${r.employeeId}?tab=payments`} className="hover:underline">
                      {r.employeeName}
                    </Link>
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{num(r.unpaidDays)}</TableCell>
                  <TableCell className="text-right tabular-nums">{fmtMoney(r.gross)}</TableCell>
                  <TableCell className="text-right tabular-nums">{fmtMoney(r.deductions)}</TableCell>
                  <TableCell className="text-right tabular-nums">{fmtMoney(r.calcNet)}</TableCell>
                  <TableCell className="text-right tabular-nums">{r.advanceRecovered ? fmtMoney(r.advanceRecovered) : "–"}</TableCell>
                  <TableCell className="text-right tabular-nums">
                    {r.recordedNet === null ? "–" : fmtMoney(r.recordedNet)}
                    {r.drift !== 0 && (
                      <div
                        data-testid="salary-drift"
                        className="text-xs text-warning"
                        title="Attendance or settings changed after this salary was recorded; the record keeps the figure it was paid on."
                      >
                        differs from calculated by {fmtMoney(Math.abs(r.drift))}
                      </div>
                    )}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{r.status === "unrecorded" ? "–" : fmtMoney(r.paid)}</TableCell>
                  <TableCell className={`text-right tabular-nums ${r.balance > 0 ? "text-destructive" : ""}`}>
                    {r.status === "unrecorded" ? "–" : fmtMoney(r.balance)}
                  </TableCell>
                  <TableCell>
                    <Badge variant={badge.variant}>{badge.label}</Badge>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
          <TableFooter>
            <TableRow>
              <TableCell className="font-medium">Total</TableCell>
              <TableCell />
              <TableCell className="text-right font-medium tabular-nums">{fmtMoney(totals.gross)}</TableCell>
              <TableCell className="text-right font-medium tabular-nums">{fmtMoney(totals.deductions)}</TableCell>
              <TableCell className="text-right font-medium tabular-nums">{fmtMoney(totals.calcNet)}</TableCell>
              <TableCell className="text-right font-medium tabular-nums">{fmtMoney(totals.advanceRecovered)}</TableCell>
              <TableCell className="text-right font-medium tabular-nums">{fmtMoney(totals.recordedNet)}</TableCell>
              <TableCell className="text-right font-medium tabular-nums">{fmtMoney(totals.paid)}</TableCell>
              <TableCell className="text-right font-medium tabular-nums">{fmtMoney(totals.balance)}</TableCell>
              <TableCell />
            </TableRow>
          </TableFooter>
        </Table>
      </div>
      {totals.drifted > 0 && (
        <p className="text-xs text-muted-foreground">
          {totals.drifted} record{totals.drifted === 1 ? "" : "s"} differ from today&apos;s calculation. The recorded figure is what the
          employee is owed; the calculated one shows what the same month would come to now.
        </p>
      )}
    </div>
  );
}

// ---------- Leave summary ----------

export function LeaveSummaryTable({ data }: { data: LeaveSummary }) {
  const { types, rows, typeTotals, grandTotal, year } = data;
  return (
    <div className="space-y-3">
      <div className="overflow-x-auto rounded-lg border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Employee</TableHead>
              {types.map((t) => (
                <TableHead key={t.code} className="text-center" title={t.label}>
                  {t.code}
                  <div className="text-xs font-normal text-muted-foreground">{t.quota === null ? "no quota" : `quota ${t.quota}`}</div>
                </TableHead>
              ))}
              <TableHead className="text-right">Total</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((r) => (
              <TableRow key={r.employeeId}>
                <TableCell className="font-medium">
                  <Link href={`/hr/employees/${r.employeeId}?tab=leaves`} className="hover:underline">
                    {r.employeeName}
                  </Link>
                </TableCell>
                {types.map((t) => {
                  const used = r.byType[t.code];
                  const over = r.over.includes(t.code);
                  return (
                    <TableCell
                      key={t.code}
                      data-over={over ? "true" : undefined}
                      className={`text-center tabular-nums ${over ? "bg-destructive/15 font-medium text-destructive" : ""}`}
                      title={over ? `Over the ${t.quota}-day yearly quota` : undefined}
                    >
                      {used === 0 ? <span className="text-muted-foreground">–</span> : t.quota === null ? fmtQty(used) : `${fmtQty(used)}/${t.quota}`}
                    </TableCell>
                  );
                })}
                <TableCell className="text-right font-medium tabular-nums">{num(r.total)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
          <TableFooter>
            <TableRow>
              <TableCell className="font-medium">Total</TableCell>
              {types.map((t) => (
                <TableCell key={t.code} className="text-center font-medium tabular-nums">
                  {num(typeTotals[t.code])}
                </TableCell>
              ))}
              <TableCell className="text-right font-medium tabular-nums">{num(grandTotal)}</TableCell>
            </TableRow>
          </TableFooter>
        </Table>
      </div>
      <p className="text-xs text-muted-foreground">
        Approved leave only, for {year}. Leave that straddles the year boundary is counted in full in each year it touches.
      </p>
    </div>
  );
}

// ---------- Dues and payments ----------

export function DuesTable({ data }: { data: DuesReport }) {
  return (
    <div className="space-y-6">
      <section className="space-y-3">
        <h2 className="text-base font-semibold">Outstanding balances</h2>
        <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
          {data.buckets.map((b) => (
            <Stat
              key={b.key}
              label={`${b.label} (${b.count})`}
              value={fmtMoney(b.amount)}
              tone={b.key !== "current" && b.amount > 0 ? "text-destructive" : undefined}
            />
          ))}
        </div>
        {data.rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">Nothing outstanding.</p>
        ) : (
          <div className="overflow-x-auto rounded-lg border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Employee</TableHead>
                  <TableHead>Month</TableHead>
                  <TableHead>Due</TableHead>
                  <TableHead className="text-right">Days overdue</TableHead>
                  <TableHead className="text-right">Balance</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.rows.map((r) => (
                  <TableRow key={r.paymentId}>
                    <TableCell className="font-medium">
                      <Link href={`/hr/employees/${r.employeeId}?tab=payments`} className="hover:underline">
                        {r.employeeName}
                      </Link>
                    </TableCell>
                    <TableCell>{r.workMonth}</TableCell>
                    <TableCell>{r.dueDate ?? "–"}</TableCell>
                    <TableCell className={`text-right tabular-nums ${r.daysOverdue > 0 ? "text-destructive" : ""}`}>{num(r.daysOverdue)}</TableCell>
                    <TableCell className="text-right tabular-nums">{fmtMoney(r.balance)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
              <TableFooter>
                <TableRow>
                  <TableCell colSpan={4} className="font-medium">
                    Total outstanding
                  </TableCell>
                  <TableCell className="text-right font-medium tabular-nums">{fmtMoney(data.outstandingTotal)}</TableCell>
                </TableRow>
              </TableFooter>
            </Table>
          </div>
        )}
      </section>

      <section className="space-y-3">
        <h2 className="text-base font-semibold">
          Payments made, {data.from} to {data.to}
        </h2>
        <div className="overflow-x-auto rounded-lg border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Mode</TableHead>
                <TableHead className="text-right">Payments</TableHead>
                <TableHead className="text-right">Amount</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.byMode.map((m) => (
                <TableRow key={m.mode}>
                  <TableCell>{PAYMENT_MODE_LABELS[m.mode]}</TableCell>
                  <TableCell className="text-right tabular-nums">{num(m.count)}</TableCell>
                  <TableCell className="text-right tabular-nums">{m.amount ? fmtMoney(m.amount) : "–"}</TableCell>
                </TableRow>
              ))}
            </TableBody>
            <TableFooter>
              <TableRow>
                <TableCell className="font-medium">Total (voided payments excluded)</TableCell>
                <TableCell className="text-right font-medium tabular-nums">{num(data.paidCount)}</TableCell>
                <TableCell className="text-right font-medium tabular-nums">{fmtMoney(data.paidTotal)}</TableCell>
              </TableRow>
            </TableFooter>
          </Table>
        </div>
      </section>
    </div>
  );
}
