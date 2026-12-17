"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { Plus, Pencil, Trash2, FileText, Download } from "lucide-react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { FormDialog, NativeSelect } from "@/components/form-dialog";
import { fmtMoney, fmtQty } from "@/lib/format";
import { localDateISO } from "@/lib/dates";
import {
  saveEmployee,
  deleteEmployee,
  markAttendance,
  saveLeave,
  deleteLeave,
  saveHoliday,
  deleteHoliday,
  saveSalaryPayment,
  deleteSalaryPayment,
  updateHrSettings,
  previewSalary,
} from "@/modules/hr/actions";
import {
  LEAVE_TYPES,
  WEEKDAYS,
  type Employee,
  type Holiday,
  type HrSettings,
} from "@/modules/hr/types";
import type { EmployeeRow, LeaveRow, SalaryPaymentRow, EffectiveStatus } from "@/modules/hr/queries";
import { ATTENDANCE_STATUS_BADGE, LEAVE_STATUS_BADGE, PAYMENT_TYPE_BADGE } from "@/modules/hr/badges";

type Grid = { employeeId: string; employeeName: string; days: { date: string; eff: EffectiveStatus }[] }[];

function effLabel(eff: EffectiveStatus): { text: string; variant: "secondary" | "default" | "destructive" | "outline" } {
  if (eff.kind === "marked") {
    const b = ATTENDANCE_STATUS_BADGE[eff.status];
    const suffix = eff.status === "present" && eff.shift && eff.shift !== "full" ? ` (${eff.shift})` : "";
    const leaveSuffix = eff.status === "on_leave" && eff.leaveType ? ` (${eff.leaveType})` : "";
    return { text: `${b.label}${suffix}${leaveSuffix}`, variant: b.variant };
  }
  if (eff.kind === "leave") return { text: `On Leave (${eff.leaveType})`, variant: "default" };
  if (eff.kind === "holiday") return { text: `Holiday — ${eff.name}`, variant: "outline" };
  if (eff.kind === "weekly_off") return { text: "Weekly Off", variant: "outline" };
  return { text: "—", variant: "outline" };
}

export function HrView(props: {
  employees: EmployeeRow[];
  holidays: Holiday[];
  leaves: LeaveRow[];
  payments: SalaryPaymentRow[];
  settings: HrSettings;
  users: { id: number; name: string }[];
  grid: Grid;
  monthISO: string;
  initialTab?: string;
}) {
  const { employees, holidays, leaves, payments, settings, users, grid, monthISO, initialTab = "employees" } = props;
  const [attendanceDate, setAttendanceDate] = useState(localDateISO());

  const dateInGrid = grid[0]?.days.some((d) => d.date === attendanceDate) ?? false;

  return (
    <div>
      <h1 className="text-xl font-semibold">HR</h1>
      <p className="mt-1 text-sm text-muted-foreground">
        Employees, attendance, leave and payroll. Admin-only — Aadhaar, PAN and bank details are
        encrypted at rest.
      </p>

      <Tabs defaultValue={initialTab} className="mt-6">
        <TabsList className="flex-wrap">
          <TabsTrigger value="employees">Employees</TabsTrigger>
          <TabsTrigger value="attendance">Attendance</TabsTrigger>
          <TabsTrigger value="leaves">Leaves</TabsTrigger>
          <TabsTrigger value="payroll">Payroll</TabsTrigger>
          <TabsTrigger value="reports">Reports</TabsTrigger>
          <TabsTrigger value="holidays">Holidays</TabsTrigger>
          <TabsTrigger value="settings">Settings</TabsTrigger>
        </TabsList>

        {/* ---------- Employees ---------- */}
        <TabsContent value="employees" className="mt-4 space-y-3">
          <div className="flex justify-end">
            <EmployeeDialog users={users} trigger={<Button size="sm"><Plus className="mr-1 h-4 w-4" />Add Employee</Button>} />
          </div>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>ID</TableHead>
                <TableHead>Name</TableHead>
                <TableHead>Role</TableHead>
                <TableHead>Weekly Off</TableHead>
                <TableHead>Basic Salary</TableHead>
                <TableHead>Join Date</TableHead>
                <TableHead>Phone</TableHead>
                <TableHead></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {employees.map((e) => (
                <TableRow key={e.id}>
                  <TableCell className="font-mono text-xs">{e.id}</TableCell>
                  <TableCell>{e.name}</TableCell>
                  <TableCell>{e.role}</TableCell>
                  <TableCell>{e.weeklyOff ?? "—"}</TableCell>
                  <TableCell>{fmtMoney(e.basicSalary)}</TableCell>
                  <TableCell>{e.joinDate}</TableCell>
                  <TableCell>{e.phone}</TableCell>
                  <TableCell className="flex justify-end gap-1">
                    <Link
                      href={`/hr/${e.id}/contract`}
                      target="_blank"
                      aria-label={`Contract for ${e.name}`}
                      className={buttonVariants({ variant: "ghost", size: "icon" })}
                    >
                      <FileText className="h-4 w-4" />
                    </Link>
                    <EmployeeDialog
                      employee={e}
                      users={users}
                      trigger={
                        <Button size="icon" variant="ghost" aria-label="Edit">
                          <Pencil className="h-4 w-4" />
                        </Button>
                      }
                    />
                    <DeleteButton action={() => deleteEmployee(e.id)} label={`Delete ${e.name}`} />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TabsContent>

        {/* ---------- Attendance ---------- */}
        <TabsContent value="attendance" className="mt-4 space-y-3">
          <div className="flex items-center gap-2">
            <Label htmlFor="att-date">Date</Label>
            <Input
              id="att-date"
              type="date"
              className="w-40"
              value={attendanceDate}
              onChange={(e) => setAttendanceDate(e.target.value)}
            />
            {!dateInGrid && (
              <span className="text-xs text-muted-foreground">
                Only the current month ({monthISO}) is loaded on this page — reload after the month
                changes.
              </span>
            )}
          </div>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Employee</TableHead>
                <TableHead>Current status</TableHead>
                <TableHead>Mark</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {employees.map((e) => {
                const day = grid.find((g) => g.employeeId === e.id)?.days.find((d) => d.date === attendanceDate);
                const label = day ? effLabel(day.eff) : { text: "—", variant: "outline" as const };
                return (
                  <TableRow key={e.id}>
                    <TableCell>{e.name}</TableCell>
                    <TableCell>
                      <Badge variant={label.variant}>{label.text}</Badge>
                    </TableCell>
                    <TableCell>
                      <AttendanceMarker employeeId={e.id} date={attendanceDate} />
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </TabsContent>

        {/* ---------- Leaves ---------- */}
        <TabsContent value="leaves" className="mt-4 space-y-3">
          <div className="flex justify-end">
            <LeaveDialog employees={employees} trigger={<Button size="sm"><Plus className="mr-1 h-4 w-4" />Add Leave</Button>} />
          </div>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Employee</TableHead>
                <TableHead>Dates</TableHead>
                <TableHead>Type</TableHead>
                <TableHead>Days</TableHead>
                <TableHead>Status</TableHead>
                <TableHead></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {leaves.map((l) => {
                const b = LEAVE_STATUS_BADGE[l.status];
                return (
                  <TableRow key={l.id}>
                    <TableCell>{l.employeeName}</TableCell>
                    <TableCell>{l.startDate} → {l.endDate}</TableCell>
                    <TableCell>{LEAVE_TYPES[l.leaveType]?.label ?? l.leaveType}</TableCell>
                    <TableCell>{fmtQty(l.days)}</TableCell>
                    <TableCell><Badge variant={b.variant}>{b.label}</Badge></TableCell>
                    <TableCell className="flex justify-end">
                      <DeleteButton action={() => deleteLeave(l.id)} label={`Delete leave for ${l.employeeName}`} />
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </TabsContent>

        {/* ---------- Payroll ---------- */}
        <TabsContent value="payroll" className="mt-4 space-y-3">
          <div className="flex justify-end">
            <PaymentDialog employees={employees} trigger={<Button size="sm"><Plus className="mr-1 h-4 w-4" />Record Payment</Button>} />
          </div>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Employee</TableHead>
                <TableHead>Month</TableHead>
                <TableHead>Net Salary</TableHead>
                <TableHead>Paid</TableHead>
                <TableHead>Balance</TableHead>
                <TableHead>Type</TableHead>
                <TableHead>Due</TableHead>
                <TableHead></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {payments.map((p) => {
                const b = PAYMENT_TYPE_BADGE[p.paymentType];
                return (
                  <TableRow key={p.id}>
                    <TableCell>{p.employeeName}</TableCell>
                    <TableCell>{p.workMonth}</TableCell>
                    <TableCell>{fmtMoney(p.netSalary)}</TableCell>
                    <TableCell>{fmtMoney(p.amountPaid)}</TableCell>
                    <TableCell>{fmtMoney(p.balance)}</TableCell>
                    <TableCell><Badge variant={b.variant}>{b.label}</Badge></TableCell>
                    <TableCell>{p.dueDate ?? "—"}</TableCell>
                    <TableCell className="flex justify-end gap-1">
                      <Link
                        href={`/hr/payments/${p.id}/payslip`}
                        target="_blank"
                        aria-label={`Payslip for ${p.employeeName} (${p.workMonth})`}
                        className={buttonVariants({ variant: "ghost", size: "icon" })}
                      >
                        <FileText className="h-4 w-4" />
                      </Link>
                      <DeleteButton action={() => deleteSalaryPayment(p.id)} label={`Delete payment for ${p.employeeName}`} />
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </TabsContent>

        {/* ---------- Reports ---------- */}
        <TabsContent value="reports" className="mt-4 space-y-3">
          <div className="flex items-center justify-between">
            <p className="text-sm text-muted-foreground">Attendance for {monthISO}.</p>
            <a href={`/api/hr/export?month=${monthISO}`} className={buttonVariants({ variant: "outline", size: "sm" })}>
              <Download className="mr-1 h-4 w-4" />
              Export .xlsx
            </a>
          </div>
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="sticky left-0 bg-card">Employee</TableHead>
                  {grid[0]?.days.map((d) => (
                    <TableHead key={d.date} className="px-1 text-center text-xs">
                      {d.date.slice(-2)}
                    </TableHead>
                  ))}
                </TableRow>
              </TableHeader>
              <TableBody>
                {grid.map((row) => (
                  <TableRow key={row.employeeId}>
                    <TableCell className="sticky left-0 bg-card font-medium">{row.employeeName}</TableCell>
                    {row.days.map((d) => {
                      const label = effLabel(d.eff);
                      const short =
                        d.eff.kind === "marked"
                          ? d.eff.status === "present"
                            ? d.eff.shift === "morning"
                              ? "½M"
                              : d.eff.shift === "afternoon"
                                ? "½A"
                                : "P"
                            : d.eff.status === "half_day"
                              ? "HD"
                              : d.eff.status === "absent"
                                ? "Ab"
                                : d.eff.leaveType ?? "L"
                          : d.eff.kind === "leave"
                            ? d.eff.leaveType
                            : d.eff.kind === "holiday"
                              ? "H"
                              : d.eff.kind === "weekly_off"
                                ? "WO"
                                : "";
                      return (
                        <TableCell key={d.date} className="px-1 text-center text-xs" title={label.text}>
                          {short}
                        </TableCell>
                      );
                    })}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </TabsContent>

        {/* ---------- Holidays ---------- */}
        <TabsContent value="holidays" className="mt-4 space-y-3">
          <div className="flex justify-end">
            <HolidayDialog trigger={<Button size="sm"><Plus className="mr-1 h-4 w-4" />Add Holiday</Button>} />
          </div>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Date</TableHead>
                <TableHead>Name</TableHead>
                <TableHead></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {holidays.map((h) => (
                <TableRow key={h.id}>
                  <TableCell>{h.date}</TableCell>
                  <TableCell>{h.name}</TableCell>
                  <TableCell className="flex justify-end">
                    <DeleteButton action={() => deleteHoliday(h.id)} label={`Delete ${h.name}`} />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TabsContent>

        {/* ---------- Settings ---------- */}
        <TabsContent value="settings" className="mt-4 max-w-md space-y-3">
          <FormDialog
            title="HR Settings"
            action={updateHrSettings}
            submitLabel="Save"
            defaultOpen
            trigger={<span />}
          >
            <div className="space-y-2">
              <Label htmlFor="s-company">Company name</Label>
              <Input id="s-company" name="companyName" defaultValue={settings.companyName} required />
            </div>
            <div className="space-y-2">
              <Label htmlFor="s-address">Company address</Label>
              <Textarea id="s-address" name="companyAddress" defaultValue={settings.companyAddress} />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-2">
                <Label htmlFor="s-sig-name">Signatory name</Label>
                <Input id="s-sig-name" name="signatoryName" defaultValue={settings.signatoryName} />
              </div>
              <div className="space-y-2">
                <Label htmlFor="s-sig-title">Signatory title</Label>
                <Input id="s-sig-title" name="signatoryTitle" defaultValue={settings.signatoryTitle} />
              </div>
            </div>
            <div className="space-y-2">
              <Label htmlFor="s-denom">Per-day salary denominator</Label>
              <Input
                id="s-denom"
                name="perDayDenominator"
                type="number"
                min={1}
                max={31}
                defaultValue={settings.perDayDenominator}
                required
              />
            </div>
          </FormDialog>
        </TabsContent>
      </Tabs>
    </div>
  );
}

function DeleteButton({ action, label }: { action: () => Promise<{ ok: boolean; error?: string }>; label: string }) {
  const [pending, startTransition] = useTransition();
  return (
    <Button
      size="icon"
      variant="ghost"
      aria-label={label}
      disabled={pending}
      onClick={() =>
        startTransition(async () => {
          const result = await action();
          if (result.ok) toast.success("Deleted");
          else toast.error(result.error ?? "Could not delete");
        })
      }
    >
      <Trash2 className="h-4 w-4" />
    </Button>
  );
}

function AttendanceMarker({ employeeId, date }: { employeeId: string; date: string }) {
  const [pending, startTransition] = useTransition();

  function mark(status: string, extra?: Record<string, string>) {
    startTransition(async () => {
      const fd = new FormData();
      fd.set("employeeId", employeeId);
      fd.set("date", date);
      fd.set("status", status);
      for (const [k, v] of Object.entries(extra ?? {})) fd.set(k, v);
      const result = await markAttendance(fd);
      if (result.ok) toast.success("Marked");
      else toast.error(result.error);
    });
  }

  return (
    <div className="flex flex-wrap gap-1">
      <Button size="sm" variant="outline" disabled={pending} onClick={() => mark("present", { shift: "full" })}>Full</Button>
      <Button size="sm" variant="outline" disabled={pending} onClick={() => mark("present", { shift: "morning" })}>Morning</Button>
      <Button size="sm" variant="outline" disabled={pending} onClick={() => mark("present", { shift: "afternoon" })}>Afternoon</Button>
      <Button size="sm" variant="outline" disabled={pending} onClick={() => mark("absent")}>Absent</Button>
      <FormDialog
        trigger={<Button size="sm" variant="outline">Leave</Button>}
        title="Mark Leave"
        action={markAttendance}
        submitLabel="Mark"
      >
        <input type="hidden" name="employeeId" value={employeeId} />
        <input type="hidden" name="date" value={date} />
        <input type="hidden" name="status" value="on_leave" />
        <div className="space-y-2">
          <Label htmlFor="leave-type">Leave type</Label>
          <NativeSelect id="leave-type" name="leaveType" required defaultValue="">
            <option value="" disabled>Select…</option>
            {Object.entries(LEAVE_TYPES).map(([code, t]) => (
              <option key={code} value={code}>{t.label} ({code})</option>
            ))}
          </NativeSelect>
        </div>
      </FormDialog>
    </div>
  );
}

function EmployeeDialog({ employee, users, trigger }: { employee?: EmployeeRow; users: { id: number; name: string }[]; trigger: React.ReactNode }) {
  return (
    <FormDialog trigger={trigger} title={employee ? "Edit Employee" : "Add Employee"} action={saveEmployee}>
      {employee && <input type="hidden" name="id" value={employee.id} />}
      <div className="space-y-2">
        <Label htmlFor="e-name">Name</Label>
        <Input id="e-name" name="name" defaultValue={employee?.name} required />
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-2">
          <Label htmlFor="e-role">Role</Label>
          <Input id="e-role" name="role" defaultValue={employee?.role ?? ""} />
        </div>
        <div className="space-y-2">
          <Label htmlFor="e-weekly-off">Weekly off</Label>
          <NativeSelect id="e-weekly-off" name="weeklyOff" defaultValue={employee?.weeklyOff ?? ""}>
            <option value="">None</option>
            {WEEKDAYS.map((w) => (
              <option key={w} value={w}>{w}</option>
            ))}
          </NativeSelect>
        </div>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-2">
          <Label htmlFor="e-basic">Basic salary</Label>
          <Input id="e-basic" name="basicSalary" type="number" min={0} step="0.01" defaultValue={employee?.basicSalary ?? 0} required />
        </div>
        <div className="space-y-2">
          <Label htmlFor="e-join">Join date</Label>
          <Input id="e-join" name="joinDate" type="date" defaultValue={employee?.joinDate} required />
        </div>
      </div>
      <div className="space-y-2">
        <Label htmlFor="e-phone">Phone</Label>
        <Input id="e-phone" name="phone" defaultValue={employee?.phone ?? ""} />
      </div>
      <div className="space-y-2">
        <Label htmlFor="e-address">Address</Label>
        <Textarea id="e-address" name="address" defaultValue={employee?.address ?? ""} />
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-2">
          <Label htmlFor="e-aadhaar">Aadhaar</Label>
          <Input id="e-aadhaar" name="aadhaar" defaultValue={employee?.aadhaar ?? ""} />
        </div>
        <div className="space-y-2">
          <Label htmlFor="e-pan">PAN</Label>
          <Input id="e-pan" name="pan" defaultValue={employee?.pan ?? ""} />
        </div>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-2">
          <Label htmlFor="e-bank-account">Bank account</Label>
          <Input id="e-bank-account" name="bankAccount" defaultValue={employee?.bankAccount ?? ""} />
        </div>
        <div className="space-y-2">
          <Label htmlFor="e-ifsc">IFSC</Label>
          <Input id="e-ifsc" name="bankIfsc" defaultValue={employee?.bankIfsc ?? ""} />
        </div>
      </div>
      <div className="space-y-2">
        <Label htmlFor="e-user">Linked ERP login (optional)</Label>
        <NativeSelect id="e-user" name="userId" defaultValue={employee?.userId ? String(employee.userId) : ""}>
          <option value="">None</option>
          {users.map((u) => (
            <option key={u.id} value={u.id}>{u.name}</option>
          ))}
        </NativeSelect>
      </div>
    </FormDialog>
  );
}

function LeaveDialog({ employees, trigger }: { employees: Employee[]; trigger: React.ReactNode }) {
  return (
    <FormDialog trigger={trigger} title="Add Leave" action={saveLeave}>
      <div className="space-y-2">
        <Label htmlFor="l-employee">Employee</Label>
        <NativeSelect id="l-employee" name="employeeId" required defaultValue="">
          <option value="" disabled>Select…</option>
          {employees.map((e) => (
            <option key={e.id} value={e.id}>{e.name}</option>
          ))}
        </NativeSelect>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-2">
          <Label htmlFor="l-start">Start date</Label>
          <Input id="l-start" name="startDate" type="date" required />
        </div>
        <div className="space-y-2">
          <Label htmlFor="l-end">End date</Label>
          <Input id="l-end" name="endDate" type="date" required />
        </div>
      </div>
      <div className="space-y-2">
        <Label htmlFor="l-type">Leave type</Label>
        <NativeSelect id="l-type" name="leaveType" required defaultValue="">
          <option value="" disabled>Select…</option>
          {Object.entries(LEAVE_TYPES).map(([code, t]) => (
            <option key={code} value={code}>{t.label} ({code})</option>
          ))}
        </NativeSelect>
      </div>
      <div className="space-y-2">
        <Label htmlFor="l-notes">Notes</Label>
        <Textarea id="l-notes" name="notes" />
      </div>
    </FormDialog>
  );
}

function HolidayDialog({ trigger }: { trigger: React.ReactNode }) {
  return (
    <FormDialog trigger={trigger} title="Add Holiday" action={saveHoliday}>
      <div className="space-y-2">
        <Label htmlFor="h-date">Date</Label>
        <Input id="h-date" name="date" type="date" required />
      </div>
      <div className="space-y-2">
        <Label htmlFor="h-name">Name</Label>
        <Input id="h-name" name="name" required />
      </div>
    </FormDialog>
  );
}

function PaymentDialog({ employees, trigger }: { employees: EmployeeRow[]; trigger: React.ReactNode }) {
  const [employeeId, setEmployeeId] = useState("");
  const [workMonth, setWorkMonth] = useState(() => {
    const d = new Date();
    d.setMonth(d.getMonth() - 1);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
  });
  const [phoneRecharge, setPhoneRecharge] = useState(0);
  const [preview, setPreview] = useState<{ leaveDays: number; deductions: number; grossSalary: number; netSalary: number } | null>(null);
  const [amountPaid, setAmountPaid] = useState("");
  const [, startTransition] = useTransition();
  const [loadingPreview, setLoadingPreview] = useState(false);

  function refreshPreview(emp: string, month: string, phone: number) {
    if (!emp || !month) return;
    setLoadingPreview(true);
    startTransition(async () => {
      const result = await previewSalary(emp, month, phone);
      setLoadingPreview(false);
      if (result.ok) {
        setPreview({ leaveDays: result.data.unpaidDays, deductions: result.data.deductions, grossSalary: result.data.grossSalary, netSalary: result.data.netSalary });
        setAmountPaid(String(result.data.netSalary));
      } else {
        toast.error(result.error);
        setPreview(null);
      }
    });
  }

  return (
    <FormDialog
      trigger={trigger}
      title="Record Payment"
      action={saveSalaryPayment}
      submitLabel="Record"
      onSuccess={() => setPreview(null)}
    >
      <div className="space-y-2">
        <Label htmlFor="pay-employee">Employee</Label>
        <NativeSelect
          id="pay-employee"
          name="employeeId"
          required
          value={employeeId}
          onChange={(e) => {
            setEmployeeId(e.target.value);
            refreshPreview(e.target.value, workMonth, phoneRecharge);
          }}
        >
          <option value="" disabled>Select…</option>
          {employees.map((e) => (
            <option key={e.id} value={e.id}>{e.name}</option>
          ))}
        </NativeSelect>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-2">
          <Label htmlFor="pay-month">Work month</Label>
          <Input
            id="pay-month"
            name="workMonth"
            type="month"
            required
            value={workMonth}
            onChange={(e) => {
              setWorkMonth(e.target.value);
              refreshPreview(employeeId, e.target.value, phoneRecharge);
            }}
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="pay-date">Paid date</Label>
          <Input id="pay-date" name="paidDate" type="date" required />
        </div>
      </div>
      <div className="space-y-2">
        <Label htmlFor="pay-phone">Phone recharge</Label>
        <Input
          id="pay-phone"
          name="phoneRecharge"
          type="number"
          min={0}
          step="0.01"
          value={phoneRecharge}
          onChange={(e) => {
            const v = Number(e.target.value) || 0;
            setPhoneRecharge(v);
            refreshPreview(employeeId, workMonth, v);
          }}
        />
      </div>
      {loadingPreview && <p className="text-xs text-muted-foreground">Computing…</p>}
      {preview && (
        <div className="rounded-md border p-3 text-sm">
          <div className="flex justify-between"><span>Unpaid days</span><span>{fmtQty(preview.leaveDays)}</span></div>
          <div className="flex justify-between"><span>Deductions</span><span>{fmtMoney(preview.deductions)}</span></div>
          <div className="flex justify-between"><span>Gross salary</span><span>{fmtMoney(preview.grossSalary)}</span></div>
          <div className="flex justify-between font-medium"><span>Net salary</span><span>{fmtMoney(preview.netSalary)}</span></div>
        </div>
      )}
      <input type="hidden" name="basicSalary" value={employees.find((e) => e.id === employeeId)?.basicSalary ?? 0} />
      <input type="hidden" name="leaveDays" value={preview?.leaveDays ?? 0} />
      <input type="hidden" name="deductions" value={preview?.deductions ?? 0} />
      <input type="hidden" name="grossSalary" value={preview?.grossSalary ?? 0} />
      <input type="hidden" name="netSalary" value={preview?.netSalary ?? 0} />
      <div className="space-y-2">
        <Label htmlFor="pay-amount">Amount paid</Label>
        <Input
          id="pay-amount"
          name="amountPaid"
          type="number"
          min={0}
          step="0.01"
          value={amountPaid}
          onChange={(e) => setAmountPaid(e.target.value)}
          required
        />
      </div>
      <div className="space-y-2">
        <Label htmlFor="pay-notes">Notes</Label>
        <Textarea id="pay-notes" name="notes" />
      </div>
    </FormDialog>
  );
}
