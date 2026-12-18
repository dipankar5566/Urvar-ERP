// Read-only HR queries. Salary and attendance status are computed here on
// every read from attendance/leaves/holidays rows — never stored, per
// AGENTS.md's "derived time-based status is computed on read" rule. PII
// (Aadhaar/PAN/bank account) is decrypted here only — callers are gated by
// requireCapability("hr") (admin-only) before any of this runs — and only by
// the functions that actually need it (getEmployeeDetail, payslip), never by
// list screens.

import { asc, desc, eq, gte, lte, and, or, gt, isNull, sql, count, type SQL } from "drizzle-orm";
import { db } from "@/db";
import {
  employees,
  attendance,
  leaves,
  holidays,
  salaryPayments,
  salaryPaymentInstalments,
  salaryAdvances,
  hrSettings,
  users,
} from "@/db/schema";
import { decrypt } from "@/lib/crypto";
import { WEEKDAYS, LEAVE_TYPES, type AttendanceStatus, type Shift, type PaymentMode } from "./types";

function decryptOrNull(v: string | null): string | null {
  return v ? decrypt(v) : null;
}

export async function getHrSettings() {
  const row = (await db.select().from(hrSettings).where(eq(hrSettings.id, true)))[0];
  if (!row) throw new Error("hr_settings singleton row is missing");
  return row;
}

// List screens: no PII columns selected, nothing decrypted.
export async function getEmployeeList() {
  return db
    .select({
      id: employees.id,
      userId: employees.userId,
      name: employees.name,
      role: employees.role,
      weeklyOff: employees.weeklyOff,
      basicSalary: employees.basicSalary,
      phone: employees.phone,
      joinDate: employees.joinDate,
      status: employees.status,
      exitDate: employees.exitDate,
    })
    .from(employees)
    .orderBy(asc(employees.name));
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

export async function getHolidays(year?: string) {
  return db
    .select()
    .from(holidays)
    .where(year ? and(gte(holidays.date, `${year}-01-01`), lte(holidays.date, `${year}-12-31`)) : undefined)
    .orderBy(asc(holidays.date));
}

// Distinct years that have a holiday, for the year filter.
export async function getHolidayYears(): Promise<string[]> {
  const rows = await db.selectDistinct({ y: sql<string>`substr(${holidays.date}, 1, 4)` }).from(holidays);
  return rows.map((r) => r.y).sort();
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

// Approved leave days used per type in a calendar year, against each type's
// quota (LEAVE_TYPES). A leave spanning the year boundary counts in full in
// both years — same simplification as the ported app's annual matrix.
export async function getLeaveUsage(employeeId: string, year: string, excludeLeaveId?: number) {
  const rows = await db
    .select({ leaveType: leaves.leaveType, days: sql<number>`sum(${leaves.days})`.mapWith(Number) })
    .from(leaves)
    .where(
      and(
        eq(leaves.employeeId, employeeId),
        eq(leaves.status, "approved"),
        excludeLeaveId ? sql`${leaves.id} <> ${excludeLeaveId}` : undefined,
        lte(leaves.startDate, `${year}-12-31`),
        gte(leaves.endDate, `${year}-01-01`)
      )
    )
    .groupBy(leaves.leaveType);
  const used = new Map(rows.map((r) => [r.leaveType, r.days]));
  return Object.entries(LEAVE_TYPES).map(([code, t]) => ({
    code,
    label: t.label,
    quota: t.quotaPerYear,
    used: used.get(code) ?? 0,
  }));
}

export async function getActiveUsers() {
  return db.select({ id: users.id, name: users.name }).from(users).where(eq(users.active, true)).orderBy(asc(users.name));
}

// ---------- Salary payments & instalments ----------

const paymentColumns = {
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
  advanceRecovered: salaryPayments.advanceRecovered,
  amountPaid: salaryPayments.amountPaid,
  balance: salaryPayments.balance,
  dueDate: salaryPayments.dueDate,
  paymentType: salaryPayments.paymentType,
  notes: salaryPayments.notes,
  createdAt: salaryPayments.createdAt,
};

export async function getSalaryPayments(filter: { employeeId?: string; workMonth?: string } = {}) {
  const conds: SQL[] = [];
  if (filter.employeeId) conds.push(eq(salaryPayments.employeeId, filter.employeeId));
  if (filter.workMonth) conds.push(eq(salaryPayments.workMonth, filter.workMonth));
  return db
    .select(paymentColumns)
    .from(salaryPayments)
    .innerJoin(employees, eq(salaryPayments.employeeId, employees.id))
    .where(conds.length ? and(...conds) : undefined)
    .orderBy(desc(salaryPayments.workMonth), asc(employees.name));
}

// Every salary record still owing money, oldest due first. "Overdue" is not
// selected — callers derive it from dueDate vs today (derived on read).
export async function getOutstandingPayments() {
  return db
    .select(paymentColumns)
    .from(salaryPayments)
    .innerJoin(employees, eq(salaryPayments.employeeId, employees.id))
    .where(gt(salaryPayments.balance, 0.004))
    .orderBy(asc(salaryPayments.dueDate), asc(salaryPayments.workMonth));
}

export type InstalmentFilters = { employeeId?: string; workMonth?: string; mode?: PaymentMode };

function instalmentWhere(f: InstalmentFilters): SQL | undefined {
  const conds: SQL[] = [];
  if (f.employeeId) conds.push(eq(salaryPayments.employeeId, f.employeeId));
  if (f.workMonth) conds.push(eq(salaryPayments.workMonth, f.workMonth));
  if (f.mode) conds.push(eq(salaryPaymentInstalments.mode, f.mode));
  return conds.length ? and(...conds) : undefined;
}

// The payment ledger: every amount handed over (voided ones included, so the
// history stays honest), newest first.
export async function getInstalments(f: InstalmentFilters = {}, limit = 100) {
  return db
    .select({
      id: salaryPaymentInstalments.id,
      paymentId: salaryPaymentInstalments.paymentId,
      employeeId: salaryPayments.employeeId,
      employeeName: employees.name,
      workMonth: salaryPayments.workMonth,
      paidDate: salaryPaymentInstalments.paidDate,
      amount: salaryPaymentInstalments.amount,
      mode: salaryPaymentInstalments.mode,
      reference: salaryPaymentInstalments.reference,
      notes: salaryPaymentInstalments.notes,
      voidedAt: salaryPaymentInstalments.voidedAt,
      voidReason: salaryPaymentInstalments.voidReason,
      createdAt: salaryPaymentInstalments.createdAt,
    })
    .from(salaryPaymentInstalments)
    .innerJoin(salaryPayments, eq(salaryPaymentInstalments.paymentId, salaryPayments.id))
    .innerJoin(employees, eq(salaryPayments.employeeId, employees.id))
    .where(instalmentWhere(f))
    .orderBy(desc(salaryPaymentInstalments.paidDate), desc(salaryPaymentInstalments.id))
    .limit(limit);
}

export async function countInstalments(f: InstalmentFilters = {}) {
  const [row] = await db
    .select({ n: count() })
    .from(salaryPaymentInstalments)
    .innerJoin(salaryPayments, eq(salaryPaymentInstalments.paymentId, salaryPayments.id))
    .where(instalmentWhere(f));
  return row?.n ?? 0;
}

export async function getSalaryPaymentDetail(paymentId: number) {
  const payment = (
    await db
      .select({ ...paymentColumns, employeeRole: employees.role, bankAccountEnc: employees.bankAccountEnc, bankIfscEnc: employees.bankIfscEnc })
      .from(salaryPayments)
      .innerJoin(employees, eq(salaryPayments.employeeId, employees.id))
      .where(eq(salaryPayments.id, paymentId))
  )[0];
  if (!payment) return undefined;
  const { bankAccountEnc, bankIfscEnc, ...rest } = payment;
  const bankAccount = decryptOrNull(bankAccountEnc);
  const instalments = await db
    .select()
    .from(salaryPaymentInstalments)
    .where(and(eq(salaryPaymentInstalments.paymentId, paymentId), isNull(salaryPaymentInstalments.voidedAt)))
    .orderBy(asc(salaryPaymentInstalments.paidDate), asc(salaryPaymentInstalments.id));
  return {
    ...rest,
    // Payslips only ever show the last 4 digits.
    bankAccountMasked: bankAccount ? `XXXX${bankAccount.slice(-4)}` : null,
    bankIfsc: decryptOrNull(bankIfscEnc),
    instalments,
  };
}

// ---------- Salary advances ----------

export type AdvanceFilters = { employeeId?: string };

// Newest first. An advance is "open" until a salary record recovers it
// (recoveredPaymentId set) — voided ones stay listed, struck through.
export async function getAdvances(f: AdvanceFilters = {}, limit = 100) {
  return db
    .select({
      id: salaryAdvances.id,
      employeeId: salaryAdvances.employeeId,
      employeeName: employees.name,
      givenDate: salaryAdvances.givenDate,
      amount: salaryAdvances.amount,
      mode: salaryAdvances.mode,
      reference: salaryAdvances.reference,
      notes: salaryAdvances.notes,
      recoveredPaymentId: salaryAdvances.recoveredPaymentId,
      recoveredMonth: salaryPayments.workMonth,
      voidedAt: salaryAdvances.voidedAt,
      voidReason: salaryAdvances.voidReason,
      createdAt: salaryAdvances.createdAt,
    })
    .from(salaryAdvances)
    .innerJoin(employees, eq(salaryAdvances.employeeId, employees.id))
    .leftJoin(salaryPayments, eq(salaryAdvances.recoveredPaymentId, salaryPayments.id))
    .where(f.employeeId ? eq(salaryAdvances.employeeId, f.employeeId) : undefined)
    .orderBy(desc(salaryAdvances.givenDate), desc(salaryAdvances.id))
    .limit(limit);
}

export async function countAdvances(f: AdvanceFilters = {}) {
  const [row] = await db
    .select({ n: count() })
    .from(salaryAdvances)
    .where(f.employeeId ? eq(salaryAdvances.employeeId, f.employeeId) : undefined);
  return row?.n ?? 0;
}

export type OpenAdvance = { id: number; employeeId: string; givenDate: string; amount: number; reference: string };

// Advances still waiting to be recovered from a salary (not voided, not yet
// pointed at a salary record), oldest first.
export async function getOpenAdvances(employeeId?: string): Promise<OpenAdvance[]> {
  return db
    .select({
      id: salaryAdvances.id,
      employeeId: salaryAdvances.employeeId,
      givenDate: salaryAdvances.givenDate,
      amount: salaryAdvances.amount,
      reference: salaryAdvances.reference,
    })
    .from(salaryAdvances)
    .where(
      and(
        isNull(salaryAdvances.voidedAt),
        isNull(salaryAdvances.recoveredPaymentId),
        employeeId ? eq(salaryAdvances.employeeId, employeeId) : undefined
      )
    )
    .orderBy(asc(salaryAdvances.givenDate), asc(salaryAdvances.id));
}

// ---------- Derived attendance / salary (computed on read) ----------

export function daysInMonth(monthISO: string): number {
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
  if (attendanceRow) return { kind: "marked", status: attendanceRow.status, shift: attendanceRow.shift, leaveType: attendanceRow.leaveType };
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

type MonthEmployee = { id: string; name: string; basicSalary: number; joinDate: string; exitDate: string | null; weeklyOff: string | null };
export type AttendanceCell = { status: AttendanceStatus; shift: Shift | null; leaveType: string | null; notes: string };

// One read of everything a month's attendance/salary derivation needs — for
// a single employee or for all of them — so payroll, reports and the export
// share one code path and the all-employee case costs four queries, not four
// per employee.
async function loadMonthContext(monthISO: string, employeeId?: string) {
  const total = daysInMonth(monthISO);
  const monthStart = dateISO(monthISO, 1);
  const monthEnd = dateISO(monthISO, total);

  const [emps, attendanceRows, leaveRows, holidayRows] = await Promise.all([
    db
      .select({ id: employees.id, name: employees.name, basicSalary: employees.basicSalary, joinDate: employees.joinDate, exitDate: employees.exitDate, weeklyOff: employees.weeklyOff })
      .from(employees)
      // Someone who left before this month began has no days in it at all.
      .where(and(employeeId ? eq(employees.id, employeeId) : undefined, or(isNull(employees.exitDate), gte(employees.exitDate, monthStart))))
      .orderBy(asc(employees.name)),
    db
      .select({ employeeId: attendance.employeeId, date: attendance.date, status: attendance.status, shift: attendance.shift, leaveType: attendance.leaveType, notes: attendance.notes })
      .from(attendance)
      .where(
        and(
          gte(attendance.date, monthStart),
          lte(attendance.date, monthEnd),
          employeeId ? eq(attendance.employeeId, employeeId) : undefined
        )
      ),
    db
      .select({ employeeId: leaves.employeeId, startDate: leaves.startDate, endDate: leaves.endDate, leaveType: leaves.leaveType })
      .from(leaves)
      .where(
        and(
          eq(leaves.status, "approved"),
          lte(leaves.startDate, monthEnd),
          gte(leaves.endDate, monthStart),
          employeeId ? eq(leaves.employeeId, employeeId) : undefined
        )
      ),
    db
      .select({ date: holidays.date, name: holidays.name })
      .from(holidays)
      .where(and(gte(holidays.date, monthStart), lte(holidays.date, monthEnd))),
  ]);

  const attendanceByEmp = new Map<string, Map<string, AttendanceCell>>();
  for (const r of attendanceRows) {
    let m = attendanceByEmp.get(r.employeeId);
    if (!m) attendanceByEmp.set(r.employeeId, (m = new Map()));
    m.set(r.date, r);
  }
  const leavesByEmp = new Map<string, { startDate: string; endDate: string; leaveType: string }[]>();
  for (const l of leaveRows) {
    const arr = leavesByEmp.get(l.employeeId) ?? [];
    arr.push(l);
    leavesByEmp.set(l.employeeId, arr);
  }
  const holidayMap = new Map(holidayRows.map((h) => [h.date, h.name]));

  return { total, emps: emps as MonthEmployee[], attendanceByEmp, leavesByEmp, holidayMap };
}

type MonthContext = Awaited<ReturnType<typeof loadMonthContext>>;

function employeeDays(ctx: MonthContext, monthISO: string, employee: MonthEmployee) {
  const empAttendance = ctx.attendanceByEmp.get(employee.id);
  const empLeaves = ctx.leavesByEmp.get(employee.id) ?? [];
  const days: { date: string; employed: boolean; eff: EffectiveStatus; notes: string }[] = [];
  for (let d = 1; d <= ctx.total; d++) {
    const iso = dateISO(monthISO, d);
    if (iso < employee.joinDate || (employee.exitDate !== null && iso > employee.exitDate)) {
      days.push({ date: iso, employed: false, eff: { kind: "unmarked" }, notes: "" });
      continue;
    }
    const mark = empAttendance?.get(iso);
    days.push({ date: iso, employed: true, eff: effectiveStatus(iso, mark, empLeaves, ctx.holidayMap, employee.weeklyOff), notes: mark?.notes ?? "" });
  }
  return days;
}

export type SalaryComputation = {
  employeeId: string;
  employeeName: string;
  basicSalary: number;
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

function computeFromContext(
  ctx: MonthContext,
  monthISO: string,
  employee: MonthEmployee,
  perDayDenominator: number,
  phoneRecharge: number
): SalaryComputation {
  let employedDays = 0;
  let workingDays = 0;
  let unpaidDays = 0;
  for (const day of employeeDays(ctx, monthISO, employee)) {
    if (!day.employed) continue; // not yet employed — skipped entirely, not even as a working day
    employedDays++;
    if (day.eff.kind !== "holiday" && day.eff.kind !== "weekly_off") workingDays++;
    unpaidDays += unpaidWeight(day.eff);
  }
  unpaidDays = Math.round(unpaidDays * 100) / 100;

  const perDay = employee.basicSalary / perDayDenominator;
  const deductions = Math.round(unpaidDays * perDay);
  const grossSalary = Math.round((employee.basicSalary * employedDays) / ctx.total);
  const netSalary = Math.max(0, grossSalary + phoneRecharge - deductions);

  return {
    employeeId: employee.id,
    employeeName: employee.name,
    basicSalary: employee.basicSalary,
    monthISO,
    daysInMonth: ctx.total,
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

// Every employee's salary for a month in one pass. phoneByEmployee supplies
// per-employee phone recharge (default 0).
export async function computeSalaryForMonthAll(
  monthISO: string,
  phoneByEmployee: Map<string, number> = new Map()
): Promise<SalaryComputation[]> {
  const [ctx, settings] = await Promise.all([loadMonthContext(monthISO), getHrSettings()]);
  return ctx.emps.map((e) => computeFromContext(ctx, monthISO, e, settings.perDayDenominator, phoneByEmployee.get(e.id) ?? 0));
}

export async function computeSalaryForMonth(
  employeeId: string,
  monthISO: string,
  phoneRecharge = 0
): Promise<SalaryComputation> {
  const [ctx, settings] = await Promise.all([loadMonthContext(monthISO, employeeId), getHrSettings()]);
  const employee = ctx.emps[0];
  if (!employee) throw new Error("Employee not found");
  return computeFromContext(ctx, monthISO, employee, settings.perDayDenominator, phoneRecharge);
}

// Monthly attendance grid: one row per employee (or just one), one cell per
// day of the month, using the same effectiveStatus() precedence as payroll so
// the two never disagree. Days before the join date carry employed: false.
export async function getAttendanceGridForMonth(monthISO: string, employeeId?: string) {
  const ctx = await loadMonthContext(monthISO, employeeId);
  return ctx.emps.map((employee) => ({
    employeeId: employee.id,
    employeeName: employee.name,
    days: employeeDays(ctx, monthISO, employee),
  }));
}

// One employee over an arbitrary date range (may span months): every day with
// its derived status, same code path as the grid so totals can't disagree.
export async function getEmployeeAttendanceRange(employeeId: string, from: string, to: string) {
  const days: ReturnType<typeof employeeDays> = [];
  let employee: MonthEmployee | undefined;
  for (let m = from.slice(0, 7); m <= to.slice(0, 7); m = nextMonth(m)) {
    const ctx = await loadMonthContext(m, employeeId);
    employee = ctx.emps[0];
    if (!employee) return null;
    days.push(...employeeDays(ctx, m, employee).filter((d) => d.date >= from && d.date <= to));
  }
  return employee ? { employeeId: employee.id, employeeName: employee.name, weeklyOff: employee.weeklyOff, days } : null;
}

function nextMonth(monthISO: string): string {
  const [y, m] = monthISO.split("-").map(Number);
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
}

// One day across every employee — the Attendance page, any date. Someone who
// has already left by that date isn't listed; `marked` carries the stored row
// (if any) so the page can highlight the current status and show its note.
export async function getAttendanceForDate(dateISOStr: string) {
  const ctx = await loadMonthContext(dateISOStr.slice(0, 7));
  return ctx.emps
    .filter((employee) => employee.exitDate === null || dateISOStr <= employee.exitDate)
    .map((employee) => {
      const notYetJoined = dateISOStr < employee.joinDate;
      const mark = ctx.attendanceByEmp.get(employee.id)?.get(dateISOStr) ?? null;
      return {
        employeeId: employee.id,
        employeeName: employee.name,
        notYetJoined,
        marked: mark,
        eff: notYetJoined
          ? ({ kind: "unmarked" } as EffectiveStatus)
          : effectiveStatus(dateISOStr, mark ?? undefined, ctx.leavesByEmp.get(employee.id) ?? [], ctx.holidayMap, employee.weeklyOff),
      };
    });
}

// The Payments page's payroll sheet: every employee's live computation for
// a month next to whatever salary record already exists for it. Unrecorded
// rows also carry the employee's open advances — recordSalary() offers them
// for recovery, pre-ticked when given on or before the month's end.
export async function getPayrollSheet(monthISO: string) {
  const [records, openAdvances] = await Promise.all([getSalaryPayments({ workMonth: monthISO }), getOpenAdvances()]);
  const recordByEmp = new Map(records.map((r) => [r.employeeId, r]));
  const advancesByEmp = new Map<string, OpenAdvance[]>();
  for (const a of openAdvances) {
    const arr = advancesByEmp.get(a.employeeId) ?? [];
    arr.push(a);
    advancesByEmp.set(a.employeeId, arr);
  }
  const computed = await computeSalaryForMonthAll(
    monthISO,
    new Map(records.map((r) => [r.employeeId, r.phoneRecharge]))
  );
  return computed.map((c) => ({
    ...c,
    record: recordByEmp.get(c.employeeId) ?? null,
    openAdvances: advancesByEmp.get(c.employeeId) ?? [],
  }));
}

export type EmployeeListRow = Awaited<ReturnType<typeof getEmployeeList>>[number];
export type EmployeeDetail = NonNullable<Awaited<ReturnType<typeof getEmployeeDetail>>>;
export type LeaveRow = Awaited<ReturnType<typeof getLeaves>>[number];
export type SalaryPaymentRow = Awaited<ReturnType<typeof getSalaryPayments>>[number];
export type AdvanceRow = Awaited<ReturnType<typeof getAdvances>>[number];
export type InstalmentRow = Awaited<ReturnType<typeof getInstalments>>[number];
export type PayrollSheetRow = Awaited<ReturnType<typeof getPayrollSheet>>[number];
export type AttendanceGridRow = Awaited<ReturnType<typeof getAttendanceGridForMonth>>[number];
export type AttendanceDayRow = Awaited<ReturnType<typeof getAttendanceForDate>>[number];
export type LeaveUsageRow = Awaited<ReturnType<typeof getLeaveUsage>>[number];
