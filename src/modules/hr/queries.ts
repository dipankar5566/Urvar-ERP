// Read-only HR queries. Salary and attendance status are computed here on
// every read from attendance/leaves/holidays rows — never stored, per
// AGENTS.md's "derived time-based status is computed on read" rule. PII
// (Aadhaar/PAN/bank account) is decrypted here only — callers are gated by
// requireCapability("hr") (admin-only) before any of this runs.

import { asc, desc, eq, gte, lte, and } from "drizzle-orm";
import { db } from "@/db";
import { employees, attendance, leaves, holidays, salaryPayments, hrSettings, users } from "@/db/schema";
import { decrypt } from "@/lib/crypto";
import { WEEKDAYS, type AttendanceStatus, type Shift } from "./types";

function decryptOrNull(v: string | null): string | null {
  return v ? decrypt(v) : null;
}

export async function getHrSettings() {
  const row = (await db.select().from(hrSettings).where(eq(hrSettings.id, true)))[0];
  if (!row) throw new Error("hr_settings singleton row is missing");
  return row;
}

export async function getEmployees() {
  const rows = await db.select().from(employees).orderBy(asc(employees.name));
  return rows.map((e) => ({
    ...e,
    aadhaar: decryptOrNull(e.aadhaarEnc),
    pan: decryptOrNull(e.panEnc),
    bankAccount: decryptOrNull(e.bankAccountEnc),
    bankIfsc: decryptOrNull(e.bankIfscEnc),
  }));
}

export async function getEmployeeDetail(employeeId: string) {
  const e = (await db.select().from(employees).where(eq(employees.id, employeeId)))[0];
  if (!e) return undefined;
  return {
    ...e,
    aadhaar: decryptOrNull(e.aadhaarEnc),
    pan: decryptOrNull(e.panEnc),
    bankAccount: decryptOrNull(e.bankAccountEnc),
    bankIfsc: decryptOrNull(e.bankIfscEnc),
  };
}

export async function getHolidays() {
  return db.select().from(holidays).orderBy(asc(holidays.date));
}

export async function getLeaves(employeeId?: string) {
  const rows = await db
    .select({
      id: leaves.id,
      employeeId: leaves.employeeId,
      employeeName: employees.name,
      startDate: leaves.startDate,
      endDate: leaves.endDate,
      leaveType: leaves.leaveType,
      days: leaves.days,
      notes: leaves.notes,
      status: leaves.status,
      createdAt: leaves.createdAt,
    })
    .from(leaves)
    .innerJoin(employees, eq(leaves.employeeId, employees.id))
    .where(employeeId ? eq(leaves.employeeId, employeeId) : undefined)
    .orderBy(desc(leaves.startDate));
  return rows;
}

export async function getSalaryPayments(employeeId?: string) {
  return db
    .select({
      id: salaryPayments.id,
      employeeId: salaryPayments.employeeId,
      employeeName: employees.name,
      workMonth: salaryPayments.workMonth,
      paidDate: salaryPayments.paidDate,
      basicSalary: salaryPayments.basicSalary,
      leaveDays: salaryPayments.leaveDays,
      deductions: salaryPayments.deductions,
      phoneRecharge: salaryPayments.phoneRecharge,
      grossSalary: salaryPayments.grossSalary,
      netSalary: salaryPayments.netSalary,
      amountPaid: salaryPayments.amountPaid,
      balance: salaryPayments.balance,
      dueDate: salaryPayments.dueDate,
      paymentType: salaryPayments.paymentType,
      notes: salaryPayments.notes,
      createdAt: salaryPayments.createdAt,
    })
    .from(salaryPayments)
    .innerJoin(employees, eq(salaryPayments.employeeId, employees.id))
    .where(employeeId ? eq(salaryPayments.employeeId, employeeId) : undefined)
    .orderBy(desc(salaryPayments.workMonth));
}

export async function getSalaryPaymentDetail(paymentId: number) {
  return (
    await db
      .select({
        id: salaryPayments.id,
        employeeId: salaryPayments.employeeId,
        employeeName: employees.name,
        employeeRole: employees.role,
        workMonth: salaryPayments.workMonth,
        paidDate: salaryPayments.paidDate,
        basicSalary: salaryPayments.basicSalary,
        leaveDays: salaryPayments.leaveDays,
        deductions: salaryPayments.deductions,
        phoneRecharge: salaryPayments.phoneRecharge,
        grossSalary: salaryPayments.grossSalary,
        netSalary: salaryPayments.netSalary,
        amountPaid: salaryPayments.amountPaid,
        balance: salaryPayments.balance,
        dueDate: salaryPayments.dueDate,
        paymentType: salaryPayments.paymentType,
        notes: salaryPayments.notes,
      })
      .from(salaryPayments)
      .innerJoin(employees, eq(salaryPayments.employeeId, employees.id))
      .where(eq(salaryPayments.id, paymentId))
  )[0];
}

export async function getActiveUsers() {
  return db.select({ id: users.id, name: users.name }).from(users).where(eq(users.active, true)).orderBy(asc(users.name));
}

// ---------- Derived attendance / salary (computed on read) ----------

function daysInMonth(monthISO: string): number {
  const [y, m] = monthISO.split("-").map(Number);
  return new Date(y, m, 0).getDate();
}

function dateISO(monthISO: string, day: number): string {
  const [y, m] = monthISO.split("-").map(Number);
  return `${y}-${String(m).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function weekdayName(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  return WEEKDAYS[new Date(y, m - 1, d).getDay()];
}

export type EffectiveStatus =
  | { kind: "marked"; status: AttendanceStatus; shift: Shift | null; leaveType: string | null }
  | { kind: "leave"; leaveType: string }
  | { kind: "holiday"; name: string }
  | { kind: "weekly_off" }
  | { kind: "unmarked" };

// Precedence ported from D:\urvar-hr\server.js effectiveStatus(): stored
// mark → covering (approved) leave → holiday → the employee's own weekly
// off → unmarked. A `leaves` row never writes an attendance row itself —
// it's applied here, at read time, same as the source app.
export function effectiveStatus(
  iso: string,
  attendanceRow: { status: AttendanceStatus; shift: Shift | null; leaveType: string | null } | undefined,
  approvedLeaves: { startDate: string; endDate: string; leaveType: string }[],
  holidayMap: Map<string, string>,
  weeklyOff: string | null
): EffectiveStatus {
  if (attendanceRow) return { kind: "marked", ...attendanceRow };
  const leave = approvedLeaves.find((l) => l.startDate <= iso && iso <= l.endDate);
  if (leave) return { kind: "leave", leaveType: leave.leaveType };
  const holidayName = holidayMap.get(iso);
  if (holidayName !== undefined) return { kind: "holiday", name: holidayName };
  if (weeklyOff && weekdayName(iso) === weeklyOff) return { kind: "weekly_off" };
  return { kind: "unmarked" };
}

// Unpaid-day weight per AGENTS.md Phase-1 spec (ported from computeSalary()):
// absent 1; half_day 0.5; a "present" day marked with a half shift (morning
// or afternoon only, not "full") 0.5; on_leave with type LWP 1, type HD 0.5,
// any other (paid) leave type 0; holiday/weekly_off/unmarked 0.
export function unpaidWeight(eff: EffectiveStatus): number {
  if (eff.kind === "marked") {
    if (eff.status === "absent") return 1;
    if (eff.status === "half_day") return 0.5;
    if (eff.status === "present") return eff.shift && eff.shift !== "full" ? 0.5 : 0;
    if (eff.status === "on_leave") {
      if (eff.leaveType === "LWP") return 1;
      if (eff.leaveType === "HD") return 0.5;
      return 0;
    }
  }
  if (eff.kind === "leave") {
    if (eff.leaveType === "LWP") return 1;
    if (eff.leaveType === "HD") return 0.5;
    return 0;
  }
  return 0; // holiday, weekly_off, unmarked
}

export type SalaryComputation = {
  monthISO: string;
  daysInMonth: number;
  employedDays: number;
  workingDays: number; // display-only: employed days that are neither weekly-off nor holiday
  unpaidDays: number; // rounded to 2dp
  perDay: number;
  deductions: number; // rounded to the rupee
  grossSalary: number; // rounded to the rupee, prorated for a partial month
  phoneRecharge: number;
  netSalary: number; // floored at 0 (bug fix vs. the original app)
};

export async function computeSalaryForMonth(
  employeeId: string,
  monthISO: string,
  phoneRecharge = 0
): Promise<SalaryComputation> {
  const employee = (await db.select().from(employees).where(eq(employees.id, employeeId)))[0];
  if (!employee) throw new Error("Employee not found");
  const settings = await getHrSettings();

  const total = daysInMonth(monthISO);
  const monthStart = dateISO(monthISO, 1);
  const monthEnd = dateISO(monthISO, total);

  const attendanceRows = await db
    .select({ date: attendance.date, status: attendance.status, shift: attendance.shift, leaveType: attendance.leaveType })
    .from(attendance)
    .where(and(eq(attendance.employeeId, employeeId), gte(attendance.date, monthStart), lte(attendance.date, monthEnd)));
  const attendanceByDate = new Map(attendanceRows.map((r) => [r.date, r]));

  const approvedLeaves = await db
    .select({ startDate: leaves.startDate, endDate: leaves.endDate, leaveType: leaves.leaveType })
    .from(leaves)
    .where(
      and(
        eq(leaves.employeeId, employeeId),
        eq(leaves.status, "approved"),
        lte(leaves.startDate, monthEnd),
        gte(leaves.endDate, monthStart)
      )
    );

  const holidayRows = await db
    .select({ date: holidays.date, name: holidays.name })
    .from(holidays)
    .where(and(gte(holidays.date, monthStart), lte(holidays.date, monthEnd)));
  const holidayMap = new Map(holidayRows.map((h) => [h.date, h.name]));

  let employedDays = 0;
  let workingDays = 0;
  let unpaidDays = 0;
  for (let d = 1; d <= total; d++) {
    const iso = dateISO(monthISO, d);
    if (iso < employee.joinDate) continue; // not yet employed — skipped entirely, not even as a working day
    employedDays++;
    const eff = effectiveStatus(iso, attendanceByDate.get(iso), approvedLeaves, holidayMap, employee.weeklyOff);
    if (eff.kind !== "holiday" && eff.kind !== "weekly_off") workingDays++;
    unpaidDays += unpaidWeight(eff);
  }
  unpaidDays = Math.round(unpaidDays * 100) / 100;

  const perDay = employee.basicSalary / settings.perDayDenominator;
  const deductions = Math.round(unpaidDays * perDay);
  const grossSalary = Math.round((employee.basicSalary * employedDays) / total);
  const netSalary = Math.max(0, grossSalary + phoneRecharge - deductions);

  return {
    monthISO,
    daysInMonth: total,
    employedDays,
    workingDays,
    unpaidDays,
    perDay,
    deductions,
    grossSalary,
    phoneRecharge,
    netSalary,
  };
}

// Monthly attendance grid for the Reports tab: one row per employee, one
// cell per day of the month, using the same effectiveStatus() precedence as
// payroll so the two never disagree.
export async function getAttendanceGridForMonth(monthISO: string) {
  const total = daysInMonth(monthISO);
  const monthStart = dateISO(monthISO, 1);
  const monthEnd = dateISO(monthISO, total);
  const allEmployees = await db.select().from(employees).orderBy(asc(employees.name));

  const attendanceRows = await db
    .select({
      employeeId: attendance.employeeId,
      date: attendance.date,
      status: attendance.status,
      shift: attendance.shift,
      leaveType: attendance.leaveType,
    })
    .from(attendance)
    .where(and(gte(attendance.date, monthStart), lte(attendance.date, monthEnd)));

  const leaveRows = await db
    .select({ employeeId: leaves.employeeId, startDate: leaves.startDate, endDate: leaves.endDate, leaveType: leaves.leaveType })
    .from(leaves)
    .where(and(eq(leaves.status, "approved"), lte(leaves.startDate, monthEnd), gte(leaves.endDate, monthStart)));

  const holidayRows = await db
    .select({ date: holidays.date, name: holidays.name })
    .from(holidays)
    .where(and(gte(holidays.date, monthStart), lte(holidays.date, monthEnd)));
  const holidayMap = new Map(holidayRows.map((h) => [h.date, h.name]));

  return allEmployees.map((employee) => {
    const empAttendance = new Map(attendanceRows.filter((r) => r.employeeId === employee.id).map((r) => [r.date, r]));
    const empLeaves = leaveRows.filter((l) => l.employeeId === employee.id);
    const days: { date: string; eff: EffectiveStatus }[] = [];
    for (let d = 1; d <= total; d++) {
      const iso = dateISO(monthISO, d);
      if (iso < employee.joinDate) {
        days.push({ date: iso, eff: { kind: "unmarked" } });
        continue;
      }
      days.push({ date: iso, eff: effectiveStatus(iso, empAttendance.get(iso), empLeaves, holidayMap, employee.weeklyOff) });
    }
    return { employeeId: employee.id, employeeName: employee.name, days };
  });
}

export type EmployeeRow = Awaited<ReturnType<typeof getEmployees>>[number];
export type LeaveRow = Awaited<ReturnType<typeof getLeaves>>[number];
export type SalaryPaymentRow = Awaited<ReturnType<typeof getSalaryPayments>>[number];
