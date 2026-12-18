"use client";

import Link from "next/link";
import { FileText, Pencil, Trash2, Ban, Download } from "lucide-react";
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { NativeSelect } from "@/components/form-dialog";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { fmtMoney, fmtQty } from "@/lib/format";
import { deleteSalaryRecord } from "@/modules/hr/actions";
import { PAYROLL_STATUS_BADGE } from "@/modules/hr/badges";
import { PAYMENT_MODES, PAYMENT_MODE_LABELS } from "@/modules/hr/types";
import type { AdvanceRow, InstalmentFilters, InstalmentRow, PayrollSheetRow, SalaryPaymentRow } from "@/modules/hr/queries";
import { ConfirmButton, HrPageHeader, MonthPicker, useSetSearchParam } from "../hr-shared";
import { AdvanceTable, GiveAdvanceDialog } from "./advance-dialogs";
import { EditSalaryRecordDialog, PayBalanceDialog, RecordSalaryDialog, VoidInstalmentDialog } from "./payment-dialogs";

function daysBetween(fromISO: string, toISO: string): number {
  const [a, b] = [fromISO, toISO].map((s) => {
    const [y, m, d] = s.split("-").map(Number);
    return Date.UTC(y, m - 1, d);
  });
  return Math.round((b - a) / 86_400_000);
}

// Derived on read: overdue = still owing and past its due date.
function isOverdue(p: { balance: number; dueDate: string | null }, today: string) {
  return p.balance > 0 && !!p.dueDate && p.dueDate < today;
}

// Same default the Record dialog pre-ticks: open advances given on or before the month's end.
function pendingAdvances(r: PayrollSheetRow, month: string) {
  return r.openAdvances.filter((a) => a.givenDate <= `${month}-31`).reduce((s, a) => s + a.amount, 0);
}

export function PaymentsView(props: {
  month: string;
  maxMonth: string;
  today: string;
  sheet: PayrollSheetRow[];
  outstanding: SalaryPaymentRow[];
  instalments: InstalmentRow[];
  instalmentCount: number;
  limit: number;
  filters: InstalmentFilters;
  employees: { id: string; name: string }[];
  advances: AdvanceRow[];
  advanceCount: number;
  advLimit: number;
}) {
  const { month, maxMonth, today, sheet, outstanding, instalments, instalmentCount, limit, filters, employees, advances, advanceCount, advLimit } = props;
  const setParam = useSetSearchParam();
  const totalDue = outstanding.reduce((s, p) => s + p.balance, 0);
  const overdueCount = outstanding.filter((p) => isOverdue(p, today)).length;
  // From the sheet (every employee's open advances), not the paginated list below.
  const allOpenAdvances = sheet.flatMap((r) => r.openAdvances);
  const openAdvanceTotal = allOpenAdvances.reduce((s, a) => s + a.amount, 0);

  const recordedRows = sheet.filter((r) => r.record);
  const sheetTotals = {
    net: sheet.reduce((s, r) => s + (r.record ? r.record.netSalary : Math.max(0, r.netSalary - pendingAdvances(r, month))), 0),
    paid: recordedRows.reduce((s, r) => s + r.record!.amountPaid, 0),
    balance: recordedRows.reduce((s, r) => s + r.record!.balance, 0),
  };

  return (
    <div className="space-y-6">
      <HrPageHeader
        title="Salary & Payments"
        description="Record each month's salary, pay it in one go or in parts, and clear any balance still owed."
      />

      {/* ---------- Outstanding ---------- */}
      <Card>
        <CardHeader>
          <CardTitle className="flex flex-wrap items-baseline gap-x-3">
            Outstanding balances
            <span className="text-sm font-normal text-muted-foreground">
              {outstanding.length === 0
                ? "nothing owed"
                : `${fmtMoney(totalDue)} owed across ${outstanding.length} record${outstanding.length === 1 ? "" : "s"}`}
              {overdueCount > 0 && <span className="text-destructive"> · {overdueCount} overdue</span>}
            </span>
          </CardTitle>
        </CardHeader>
        {outstanding.length > 0 && (
          <CardContent className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Employee</TableHead>
                  <TableHead>Month</TableHead>
                  <TableHead className="text-right">Net</TableHead>
                  <TableHead className="text-right">Paid</TableHead>
                  <TableHead className="text-right">Balance</TableHead>
                  <TableHead>Due</TableHead>
                  <TableHead></TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {outstanding.map((p) => {
                  const overdue = isOverdue(p, today);
                  return (
                    <TableRow key={p.id}>
                      <TableCell>
                        <Link href={`/hr/employees/${p.employeeId}?tab=payments`} className="hover:underline">
                          {p.employeeName}
                        </Link>
                      </TableCell>
                      <TableCell>{p.workMonth}</TableCell>
                      <TableCell className="text-right tabular-nums">{fmtMoney(p.netSalary)}</TableCell>
                      <TableCell className="text-right tabular-nums">{fmtMoney(p.amountPaid)}</TableCell>
                      <TableCell className="text-right font-medium tabular-nums">{fmtMoney(p.balance)}</TableCell>
                      <TableCell className={overdue ? "font-medium text-destructive" : ""}>
                        {p.dueDate ?? "—"}
                        {overdue && p.dueDate && <span className="ml-1 text-xs">({daysBetween(p.dueDate, today)}d overdue)</span>}
                      </TableCell>
                      <TableCell className="text-right">
                        <PayBalanceDialog payment={p} trigger={<Button size="sm">Pay balance</Button>} />
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </CardContent>
        )}
      </Card>

      {/* ---------- Advances ---------- */}
      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3">
          <CardTitle className="flex flex-wrap items-baseline gap-x-3">
            Salary advances
            <span className="text-sm font-normal text-muted-foreground">
              {allOpenAdvances.length === 0
                ? "none open"
                : `${fmtMoney(openAdvanceTotal)} open across ${allOpenAdvances.length} advance${allOpenAdvances.length === 1 ? "" : "s"}`}
            </span>
          </CardTitle>
          <GiveAdvanceDialog employees={employees} trigger={<Button size="sm">Give advance</Button>} />
        </CardHeader>
        <CardContent className="space-y-3 overflow-x-auto">
          <AdvanceTable advances={advances} showEmployee />
          {advances.length < advanceCount && (
            <div className="flex justify-center">
              <Button size="sm" variant="outline" onClick={() => setParam({ advLimit: String(advLimit + 25) })}>
                Show more
              </Button>
            </div>
          )}
        </CardContent>
      </Card>

      {/* ---------- Payroll sheet ---------- */}
      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3">
          <CardTitle>Payroll sheet</CardTitle>
          <div className="flex flex-wrap items-center gap-2">
            <MonthPicker id="payroll-month" value={month} max={maxMonth} label="Work month" />
            <a href={`/api/hr/export?month=${month}`} className={buttonVariants({ variant: "outline", size: "sm" })}>
              <Download className="mr-1 h-4 w-4" />
              Export .xlsx
            </a>
          </div>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Employee</TableHead>
                <TableHead className="text-right">Gross</TableHead>
                <TableHead className="text-right">Unpaid days</TableHead>
                <TableHead className="text-right">Deductions</TableHead>
                <TableHead className="text-right">Phone</TableHead>
                <TableHead className="text-right">Advance</TableHead>
                <TableHead className="text-right">Net</TableHead>
                <TableHead className="text-right">Paid</TableHead>
                <TableHead className="text-right">Balance</TableHead>
                <TableHead>Status</TableHead>
                <TableHead></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {sheet.map((r) => {
                const rec = r.record;
                const status = !rec ? "unrecorded" : rec.balance <= 0 ? "paid" : isOverdue(rec, today) ? "overdue" : "partial";
                const b = PAYROLL_STATUS_BADGE[status];
                // Recorded rows show the frozen snapshot; unrecorded rows the live computation.
                const pending = pendingAdvances(r, month);
                const fig = rec
                  ? { gross: rec.grossSalary, unpaid: rec.leaveDays, ded: rec.deductions, phone: rec.phoneRecharge, adv: rec.advanceRecovered, net: rec.netSalary }
                  : {
                      gross: r.grossSalary,
                      unpaid: r.unpaidDays,
                      ded: r.deductions,
                      phone: r.phoneRecharge,
                      adv: Math.min(pending, r.netSalary),
                      net: Math.max(0, r.netSalary - pending),
                    };
                // r.netSalary is pre-advance; a recorded netSalary is post-advance.
                const drift = rec && Math.abs(rec.netSalary + rec.advanceRecovered - r.netSalary) >= 1;
                return (
                  <TableRow key={r.employeeId}>
                    <TableCell>
                      <Link href={`/hr/employees/${r.employeeId}?tab=payments`} className="hover:underline">
                        {r.employeeName}
                      </Link>
                      {r.employedDays > 0 && r.employedDays < r.daysInMonth && (
                        <div className="text-xs text-muted-foreground">
                          Prorated · {r.employedDays}/{r.daysInMonth} days
                        </div>
                      )}
                      {r.employedDays === 0 && <div className="text-xs text-muted-foreground">Not employed this month</div>}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{fmtMoney(fig.gross)}</TableCell>
                    <TableCell className="text-right tabular-nums">{fmtQty(fig.unpaid)}</TableCell>
                    <TableCell className="text-right tabular-nums">{fmtMoney(fig.ded)}</TableCell>
                    <TableCell className="text-right tabular-nums">{fmtMoney(fig.phone)}</TableCell>
                    <TableCell className="text-right tabular-nums">
                      {fig.adv > 0 ? `− ${fmtMoney(fig.adv)}` : "—"}
                      {!rec && fig.adv > 0 && <div className="text-xs text-muted-foreground">to recover</div>}
                    </TableCell>
                    <TableCell className="text-right font-medium tabular-nums">
                      {fmtMoney(fig.net)}
                      {drift && (
                        <div className="text-xs font-normal text-warning" title="Attendance changed after this salary was recorded">
                          now calculates {fmtMoney(Math.max(0, r.netSalary - rec.advanceRecovered))}
                        </div>
                      )}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{rec ? fmtMoney(rec.amountPaid) : "—"}</TableCell>
                    <TableCell className="text-right tabular-nums">{rec ? fmtMoney(rec.balance) : "—"}</TableCell>
                    <TableCell>
                      <Badge variant={b.variant}>{b.label}</Badge>
                    </TableCell>
                    <TableCell>
                      <div className="flex justify-end gap-1">
                        {!rec && r.employedDays > 0 && (
                          <RecordSalaryDialog
                            seed={{
                              employeeId: r.employeeId,
                              employeeName: r.employeeName,
                              monthISO: month,
                              unpaidDays: r.unpaidDays,
                              deductions: r.deductions,
                              grossSalary: r.grossSalary,
                              phoneRecharge: r.phoneRecharge,
                              netSalary: r.netSalary,
                              openAdvances: r.openAdvances,
                            }}
                            trigger={<Button size="sm">Record</Button>}
                          />
                        )}
                        {rec && rec.balance > 0 && (
                          <PayBalanceDialog payment={rec} trigger={<Button size="sm">Pay balance</Button>} />
                        )}
                        {rec && <SalaryRecordActions rec={rec} />}
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
            <TableFooter>
              <TableRow>
                <TableCell colSpan={6}>Total</TableCell>
                <TableCell className="text-right tabular-nums">{fmtMoney(sheetTotals.net)}</TableCell>
                <TableCell className="text-right tabular-nums">{fmtMoney(sheetTotals.paid)}</TableCell>
                <TableCell className="text-right tabular-nums">{fmtMoney(sheetTotals.balance)}</TableCell>
                <TableCell colSpan={2}></TableCell>
              </TableRow>
            </TableFooter>
          </Table>
        </CardContent>
      </Card>

      {/* ---------- Payment ledger ---------- */}
      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3">
          <CardTitle>Payment history</CardTitle>
          <div className="flex flex-wrap items-center gap-2">
            <Label htmlFor="ledger-emp" className="sr-only">Employee</Label>
            <div className="w-44">
            <NativeSelect
              id="ledger-emp"
              value={filters.employeeId ?? ""}
              onChange={(e) => setParam({ emp: e.target.value, limit: undefined })}
            >
              <option value="">All employees</option>
              {employees.map((e) => (
                <option key={e.id} value={e.id}>{e.name}</option>
              ))}
            </NativeSelect>
            </div>
            <Label htmlFor="ledger-month" className="sr-only">Work month</Label>
            <Input
              id="ledger-month"
              type="month"
              className="w-40"
              value={filters.workMonth ?? ""}
              onChange={(e) => setParam({ ledgerMonth: e.target.value, limit: undefined })}
            />
            <Label htmlFor="ledger-mode" className="sr-only">Mode</Label>
            <div className="w-36">
            <NativeSelect
              id="ledger-mode"
              value={filters.mode ?? ""}
              onChange={(e) => setParam({ mode: e.target.value, limit: undefined })}
            >
              <option value="">All modes</option>
              {PAYMENT_MODES.map((m) => (
                <option key={m} value={m}>{PAYMENT_MODE_LABELS[m]}</option>
              ))}
            </NativeSelect>
            </div>
            {(filters.employeeId || filters.workMonth || filters.mode) && (
              <Button size="sm" variant="ghost" onClick={() => setParam({ emp: undefined, ledgerMonth: undefined, mode: undefined, limit: undefined })}>
                Clear
              </Button>
            )}
          </div>
        </CardHeader>
        <CardContent className="space-y-3 overflow-x-auto">
          <InstalmentTable instalments={instalments} showEmployee />
          {instalments.length < instalmentCount && (
            <div className="flex justify-center">
              <Button size="sm" variant="outline" onClick={() => setParam({ limit: String(limit + 100) })}>
                Show more
              </Button>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

export function SalaryRecordActions({ rec }: { rec: SalaryPaymentRow }) {
  return (
    <>
      <Link
        href={`/hr/payments/${rec.id}/payslip`}
        target="_blank"
        aria-label={`Payslip for ${rec.employeeName} (${rec.workMonth})`}
        className={buttonVariants({ variant: "ghost", size: "icon" })}
      >
        <FileText className="h-4 w-4" />
      </Link>
      <EditSalaryRecordDialog
        payment={rec}
        trigger={
          <Button size="icon" variant="ghost" aria-label={`Edit salary for ${rec.employeeName} (${rec.workMonth})`}>
            <Pencil className="h-4 w-4" />
          </Button>
        }
      />
      {rec.amountPaid <= 0 && (
        <ConfirmButton
          title={`Delete ${rec.workMonth} salary for ${rec.employeeName}?`}
          description="Only possible while nothing has been paid against it. You can record it again afterwards."
          action={() => deleteSalaryRecord(rec.id)}
          successMessage="Salary record deleted"
          trigger={
            <Button size="icon" variant="ghost" aria-label={`Delete salary for ${rec.employeeName} (${rec.workMonth})`}>
              <Trash2 className="h-4 w-4" />
            </Button>
          }
        />
      )}
    </>
  );
}

export function InstalmentTable({ instalments, showEmployee }: { instalments: InstalmentRow[]; showEmployee?: boolean }) {
  if (instalments.length === 0) {
    return <p className="py-6 text-center text-sm text-muted-foreground">No payments yet.</p>;
  }
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Date</TableHead>
          {showEmployee && <TableHead>Employee</TableHead>}
          <TableHead>For month</TableHead>
          <TableHead className="text-right">Amount</TableHead>
          <TableHead>Mode</TableHead>
          <TableHead>Reference</TableHead>
          <TableHead></TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {instalments.map((i) => {
          const voided = !!i.voidedAt;
          return (
            <TableRow key={i.id} className={voided ? "text-muted-foreground" : ""}>
              <TableCell className={voided ? "line-through" : ""}>{i.paidDate}</TableCell>
              {showEmployee && <TableCell>{i.employeeName}</TableCell>}
              <TableCell>{i.workMonth}</TableCell>
              <TableCell className={`text-right tabular-nums ${voided ? "line-through" : "font-medium"}`}>{fmtMoney(i.amount)}</TableCell>
              <TableCell>{PAYMENT_MODE_LABELS[i.mode]}</TableCell>
              <TableCell className="max-w-48 truncate" title={i.notes || i.reference}>
                {voided ? <span className="text-xs">Voided: {i.voidReason}</span> : i.reference || "—"}
              </TableCell>
              <TableCell className="text-right">
                {!voided && (
                  <VoidInstalmentDialog
                    instalmentId={i.id}
                    label={`${fmtMoney(i.amount)} paid to ${i.employeeName} on ${i.paidDate} for ${i.workMonth}`}
                    trigger={
                      <Button size="icon" variant="ghost" aria-label={`Void payment of ${i.amount} to ${i.employeeName} on ${i.paidDate}`}>
                        <Ban className="h-4 w-4" />
                      </Button>
                    }
                  />
                )}
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}
