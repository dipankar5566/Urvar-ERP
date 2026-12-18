"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, FileText, Pencil, Trash2 } from "lucide-react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { KpiCard } from "@/components/kpi-card";
import { fmtMoney, fmtQty } from "@/lib/format";
import { deleteEmployee } from "@/modules/hr/actions";
import { LEAVE_TYPES, WEEKDAYS } from "@/modules/hr/types";
import { LEAVE_STATUS_BADGE, PAYROLL_STATUS_BADGE, effCellClass, effLabel, effShortCode } from "@/modules/hr/badges";
import type {
  AdvanceRow,
  AttendanceGridRow,
  EmployeeDetail,
  InstalmentRow,
  LeaveRow,
  LeaveUsageRow,
  OpenAdvance,
  SalaryComputation,
  SalaryPaymentRow,
} from "@/modules/hr/queries";
import { ConfirmButton, HrPageHeader, MonthPicker, useSetSearchParam } from "../../hr-shared";
import { EmployeeDialog } from "../employees-view";
import { PayBalanceDialog, RecordSalaryDialog } from "../../payments/payment-dialogs";
import { InstalmentTable, SalaryRecordActions } from "../../payments/payments-view";
import { AdvanceTable, GiveAdvanceDialog } from "../../payments/advance-dialogs";

function mask(v: string | null, keep = 4) {
  if (!v) return "—";
  return v.length <= keep ? v : `${"•".repeat(Math.min(8, v.length - keep))}${v.slice(-keep)}`;
}

export function EmployeeDetailView(props: {
  employee: EmployeeDetail;
  users: { id: number; name: string }[];
  tab: string;
  month: string;
  today: string;
  days: AttendanceGridRow["days"];
  leaves: LeaveRow[];
  leaveUsage: LeaveUsageRow[];
  records: SalaryPaymentRow[];
  instalments: InstalmentRow[];
  advances: AdvanceRow[];
  openAdvances: OpenAdvance[];
  lastMonthSalary: SalaryComputation | null;
}) {
  const { employee: e, users, tab, month, today, days, leaves, leaveUsage, records, instalments, advances, openAdvances, lastMonthSalary } = props;
  const openAdvanceTotal = openAdvances.reduce((s, a) => s + a.amount, 0);
  // Same default the Record dialog pre-ticks: advances given on or before the month's end.
  const lastMonthAdvance = lastMonthSalary
    ? openAdvances.filter((a) => a.givenDate <= `${lastMonthSalary.monthISO}-31`).reduce((s, a) => s + a.amount, 0)
    : 0;
  const setParam = useSetSearchParam();
  const router = useRouter();
  const owed = records.reduce((s, r) => s + r.balance, 0);
  const paidThisYear = instalments
    .filter((i) => !i.voidedAt && i.paidDate.startsWith(today.slice(0, 4)))
    .reduce((s, i) => s + i.amount, 0);

  return (
    <div className="space-y-4">
      <Link href="/hr/employees" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-4 w-4" /> Employees
      </Link>
      <HrPageHeader title={e.name} description={`${e.id} · ${e.role || "No role set"} · joined ${e.joinDate}`}>
        <Link href={`/hr/${e.id}/contract`} target="_blank" className={buttonVariants({ variant: "outline", size: "sm" })}>
          <FileText className="mr-1 h-4 w-4" />
          Contract
        </Link>
        <EmployeeDialog
          employee={e}
          users={users}
          trigger={
            <Button size="sm" variant="outline">
              <Pencil className="mr-1 h-4 w-4" />
              Edit
            </Button>
          }
        />
      </HrPageHeader>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <KpiCard label="Basic salary" value={fmtMoney(e.basicSalary)} hint="per month" />
        <KpiCard label="Salary owed" value={fmtMoney(owed)} tone={owed > 0 ? "warning" : "default"} hint={owed > 0 ? "see Payments" : "all settled"} />
        <KpiCard label={`Paid in ${today.slice(0, 4)}`} value={fmtMoney(paidThisYear)} />
        <KpiCard label="Weekly off" value={e.weeklyOff ?? "None"} />
      </div>

      <Tabs value={tab} onValueChange={(v) => setParam({ tab: v as string })}>
        <TabsList className="flex-wrap">
          <TabsTrigger value="profile">Profile</TabsTrigger>
          <TabsTrigger value="attendance">Attendance</TabsTrigger>
          <TabsTrigger value="leaves">Leaves</TabsTrigger>
          <TabsTrigger value="payments">Payments</TabsTrigger>
        </TabsList>

        {/* ---------- Profile ---------- */}
        <TabsContent value="profile" className="mt-4">
          <Card>
            <CardContent className="grid gap-x-8 gap-y-3 py-4 text-sm sm:grid-cols-2">
              <Field label="Phone" value={e.phone || "—"} />
              <Field label="Address" value={e.address || "—"} />
              <Field label="Aadhaar" value={mask(e.aadhaar)} />
              <Field label="PAN" value={mask(e.pan)} />
              <Field label="Bank account" value={mask(e.bankAccount)} />
              <Field label="IFSC" value={e.bankIfsc || "—"} />
              <Field label="Linked ERP login" value={users.find((u) => u.id === e.userId)?.name ?? "—"} />
            </CardContent>
          </Card>
          <div className="mt-4 flex justify-end">
            <ConfirmButton
              title={`Delete ${e.name}?`}
              description="Only possible for an employee with no attendance, leave or payment history."
              action={async () => {
                const r = await deleteEmployee(e.id);
                if (r.ok) router.push("/hr/employees");
                return r;
              }}
              successMessage="Employee deleted"
              trigger={
                <Button size="sm" variant="ghost" className="text-destructive">
                  <Trash2 className="mr-1 h-4 w-4" />
                  Delete employee
                </Button>
              }
            />
          </div>
        </TabsContent>

        {/* ---------- Attendance ---------- */}
        <TabsContent value="attendance" className="mt-4 space-y-3">
          <MonthPicker id="emp-att-month" value={month} />
          <AttendanceCalendar days={days} />
        </TabsContent>

        {/* ---------- Leaves ---------- */}
        <TabsContent value="leaves" className="mt-4 space-y-4">
          <Card>
            <CardHeader>
              <CardTitle>Leave balance — {month.slice(0, 4)}</CardTitle>
            </CardHeader>
            <CardContent className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              {leaveUsage
                .filter((u) => u.quota !== null || u.used > 0)
                .map((u) => {
                  const over = u.quota !== null && u.used > u.quota;
                  return (
                    <div key={u.code} className="rounded-md border p-3">
                      <div className="text-xs text-muted-foreground">{u.label}</div>
                      <div className={`text-lg font-semibold tabular-nums ${over ? "text-destructive" : ""}`}>
                        {fmtQty(u.used)}
                        {u.quota !== null && <span className="text-sm font-normal text-muted-foreground"> / {u.quota}</span>}
                      </div>
                      {u.quota !== null && (
                        <div className="text-xs text-muted-foreground">
                          {over ? `${fmtQty(u.used - u.quota)} over quota` : `${fmtQty(u.quota - u.used)} left`}
                        </div>
                      )}
                    </div>
                  );
                })}
            </CardContent>
          </Card>
          <div className="overflow-x-auto rounded-lg border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Dates</TableHead>
                  <TableHead>Type</TableHead>
                  <TableHead className="text-right">Days</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Notes</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {leaves.map((l) => {
                  const b = LEAVE_STATUS_BADGE[l.status];
                  return (
                    <TableRow key={l.id}>
                      <TableCell>{l.startDate === l.endDate ? l.startDate : `${l.startDate} → ${l.endDate}`}</TableCell>
                      <TableCell>{LEAVE_TYPES[l.leaveType]?.label ?? l.leaveType}</TableCell>
                      <TableCell className="text-right tabular-nums">{fmtQty(l.days)}</TableCell>
                      <TableCell><Badge variant={b.variant}>{b.label}</Badge></TableCell>
                      <TableCell className="max-w-64 truncate">{l.notes || "—"}</TableCell>
                    </TableRow>
                  );
                })}
                {leaves.length === 0 && (
                  <TableRow>
                    <TableCell colSpan={5} className="py-6 text-center text-sm text-muted-foreground">No leave recorded.</TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </div>
          <p className="text-xs text-muted-foreground">
            Add or approve leave on <Link href="/hr/leaves" className="underline">Leaves & Holidays</Link>.
          </p>
        </TabsContent>

        {/* ---------- Payments ---------- */}
        <TabsContent value="payments" className="mt-4 space-y-4">
          {lastMonthSalary && lastMonthSalary.employedDays > 0 && (
            <Card>
              <CardContent className="flex flex-wrap items-center justify-between gap-3 py-4 text-sm">
                <span>
                  Salary for <strong>{lastMonthSalary.monthISO}</strong> is not recorded yet — calculated net{" "}
                  <strong>{fmtMoney(Math.max(0, lastMonthSalary.netSalary - lastMonthAdvance))}</strong>
                  {lastMonthAdvance > 0 && <> (after {fmtMoney(lastMonthAdvance)} advance)</>}.
                </span>
                <RecordSalaryDialog
                  seed={{
                    employeeId: e.id,
                    employeeName: e.name,
                    monthISO: lastMonthSalary.monthISO,
                    unpaidDays: lastMonthSalary.unpaidDays,
                    deductions: lastMonthSalary.deductions,
                    grossSalary: lastMonthSalary.grossSalary,
                    phoneRecharge: 0,
                    netSalary: lastMonthSalary.netSalary,
                    openAdvances,
                  }}
                  trigger={<Button size="sm">Record salary</Button>}
                />
              </CardContent>
            </Card>
          )}
          <Card>
            <CardHeader>
              <CardTitle>Salary by month</CardTitle>
            </CardHeader>
            <CardContent className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Month</TableHead>
                    <TableHead className="text-right">Gross</TableHead>
                    <TableHead className="text-right">Deductions</TableHead>
                    <TableHead className="text-right">Advance</TableHead>
                    <TableHead className="text-right">Net</TableHead>
                    <TableHead className="text-right">Paid</TableHead>
                    <TableHead className="text-right">Balance</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead></TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {records.map((r) => {
                    const overdue = r.balance > 0 && !!r.dueDate && r.dueDate < today;
                    const b = PAYROLL_STATUS_BADGE[r.balance <= 0 ? "paid" : overdue ? "overdue" : "partial"];
                    return (
                      <TableRow key={r.id}>
                        <TableCell>{r.workMonth}</TableCell>
                        <TableCell className="text-right tabular-nums">{fmtMoney(r.grossSalary)}</TableCell>
                        <TableCell className="text-right tabular-nums">{fmtMoney(r.deductions)}</TableCell>
                        <TableCell className="text-right tabular-nums">{r.advanceRecovered > 0 ? `− ${fmtMoney(r.advanceRecovered)}` : "—"}</TableCell>
                        <TableCell className="text-right font-medium tabular-nums">{fmtMoney(r.netSalary)}</TableCell>
                        <TableCell className="text-right tabular-nums">{fmtMoney(r.amountPaid)}</TableCell>
                        <TableCell className="text-right tabular-nums">{fmtMoney(r.balance)}</TableCell>
                        <TableCell>
                          <Badge variant={b.variant}>{b.label}</Badge>
                          {r.balance > 0 && r.dueDate && (
                            <div className={`text-xs ${overdue ? "text-destructive" : "text-muted-foreground"}`}>due {r.dueDate}</div>
                          )}
                        </TableCell>
                        <TableCell>
                          <div className="flex justify-end gap-1">
                            {r.balance > 0 && <PayBalanceDialog payment={r} trigger={<Button size="sm">Pay balance</Button>} />}
                            <SalaryRecordActions rec={r} />
                          </div>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                  {records.length === 0 && (
                    <TableRow>
                      <TableCell colSpan={9} className="py-6 text-center text-sm text-muted-foreground">No salary recorded yet.</TableCell>
                    </TableRow>
                  )}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
          <Card>
            <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3">
              <CardTitle className="flex flex-wrap items-baseline gap-x-3">
                Salary advances
                <span className="text-sm font-normal text-muted-foreground">
                  {openAdvances.length === 0 ? "none open" : `${fmtMoney(openAdvanceTotal)} open`}
                </span>
              </CardTitle>
              <GiveAdvanceDialog employee={{ id: e.id, name: e.name }} trigger={<Button size="sm">Give advance</Button>} />
            </CardHeader>
            <CardContent className="overflow-x-auto">
              <AdvanceTable advances={advances} />
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Payment history</CardTitle>
            </CardHeader>
            <CardContent className="overflow-x-auto">
              <InstalmentTable instalments={instalments} />
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
    </div>
  );
}

function Field({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="font-medium">{value}</div>
    </div>
  );
}

// Month calendar, Sunday-first, one cell per day coloured by its derived
// status, plus the month's totals.
function AttendanceCalendar({ days }: { days: AttendanceGridRow["days"] }) {
  if (days.length === 0) return null;
  const [y, m] = days[0].date.split("-").map(Number);
  const lead = new Date(y, m - 1, 1).getDay();
  const counts = { present: 0, half: 0, absent: 0, leave: 0, off: 0, unmarked: 0 };
  for (const d of days) {
    if (!d.employed) continue;
    const eff = d.eff;
    if (eff.kind === "marked") {
      if (eff.status === "present") {
        if (eff.shift && eff.shift !== "full") counts.half++;
        else counts.present++;
      } else if (eff.status === "half_day") counts.half++;
      else if (eff.status === "absent") counts.absent++;
      else counts.leave++;
    } else if (eff.kind === "leave") counts.leave++;
    else if (eff.kind === "holiday" || eff.kind === "weekly_off") counts.off++;
    else counts.unmarked++;
  }
  return (
    <div className="space-y-3">
      <div className="grid max-w-xl grid-cols-7 gap-1 text-center text-xs">
        {WEEKDAYS.map((w) => (
          <div key={w} className="py-1 font-medium text-muted-foreground">{w.slice(0, 3)}</div>
        ))}
        {Array.from({ length: lead }, (_, i) => <div key={`lead-${i}`} />)}
        {days.map((d) => (
          <div
            key={d.date}
            title={d.employed ? effLabel(d.eff).text : "Not yet employed"}
            className={`flex aspect-square flex-col items-center justify-center rounded-md border ${d.employed ? effCellClass(d.eff) : "opacity-40"}`}
          >
            <span className="text-[10px] text-muted-foreground">{Number(d.date.slice(-2))}</span>
            <span className="font-medium">{d.employed ? effShortCode(d.eff) : ""}</span>
          </div>
        ))}
      </div>
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
        <span>Present <strong>{counts.present}</strong></span>
        <span>Half day <strong>{counts.half}</strong></span>
        <span>Absent <strong>{counts.absent}</strong></span>
        <span>Leave <strong>{counts.leave}</strong></span>
        <span>Off / holiday <strong>{counts.off}</strong></span>
        <span className="text-muted-foreground">Not marked <strong>{counts.unmarked}</strong></span>
      </div>
    </div>
  );
}
