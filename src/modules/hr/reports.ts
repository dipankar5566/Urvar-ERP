// Read-only HR report data. Every figure is derived on read from the same
// effectiveStatus()/computeSalaryForMonthAll()/payment queries the screens
// use (queries.ts), so a report can never disagree with a screen. The xlsx
// export (api/hr/export) calls these same functions.

import { and, asc, eq, gte, isNull, lte, sql } from "drizzle-orm";
import { db } from "@/db";
import { employees, leaves, salaryPaymentInstalments } from "@/db/schema";
import { LEAVE_TYPES, PAYMENT_MODES, type PaymentMode } from "./types";
import {
  getAttendanceGridForMonth,
  getEmployeeAttendanceRange,
  getOutstandingPayments,
  getPayrollSheet,
  unpaidWeight,
  type EffectiveStatus,
} from "./queries";

type Day = { date: string; employed: boolean; eff: EffectiveStatus };

export type DayTotals = {
  present: number; // full-day presents
  half: number; // half-shift presents + half-day marks
  absent: number;
  paidLeave: number;
  lwp: number; // leave without pay (an HD leave counts half here, half in paidLeave)
  weeklyOff: number;
  holiday: number;
  unmarked: number;
  unpaidDays: number; // identical to the payroll's unpaid days for the same days
  workingDays: number; // employed days that are neither weekly off nor holiday
  attendancePct: number | null; // (present + half/2) / workingDays
};

const round2 = (n: number) => Math.round(n * 100) / 100;

export function summariseDays(days: Day[]): DayTotals {
  const t: DayTotals = {
    present: 0, half: 0, absent: 0, paidLeave: 0, lwp: 0, weeklyOff: 0, holiday: 0, unmarked: 0,
    unpaidDays: 0, workingDays: 0, attendancePct: null,
  };
  for (const d of days) {
    if (!d.employed) continue;
    const eff = d.eff;
    if (eff.kind !== "holiday" && eff.kind !== "weekly_off") t.workingDays++;
    t.unpaidDays += unpaidWeight(eff);

    let leaveType: string | undefined;
    if (eff.kind === "marked") {
      if (eff.status === "present") {
        if (eff.shift && eff.shift !== "full") t.half++;
        else t.present++;
      } else if (eff.status === "half_day") t.half++;
      else if (eff.status === "absent") t.absent++;
      else leaveType = eff.leaveType ?? "";
    } else if (eff.kind === "leave") leaveType = eff.leaveType;
    else if (eff.kind === "weekly_off") t.weeklyOff++;
    else if (eff.kind === "holiday") t.holiday++;
    else t.unmarked++;

    if (leaveType !== undefined) {
      if (leaveType === "LWP") t.lwp++;
      else if (leaveType === "HD") {
        t.lwp += 0.5;
        t.paidLeave += 0.5;
      } else t.paidLeave++;
    }
  }
  t.unpaidDays = round2(t.unpaidDays);
  t.attendancePct = t.workingDays > 0 ? ((t.present + t.half / 2) / t.workingDays) * 100 : null;
  return t;
}

const SUM_KEYS = ["present", "half", "absent", "paidLeave", "lwp", "weeklyOff", "holiday", "unmarked", "unpaidDays"] as const;

// ---------- Attendance register ----------

export async function getAttendanceRegister(month: string) {
  const grid = await getAttendanceGridForMonth(month);
  const rows = grid.map((r) => ({ ...r, totals: summariseDays(r.days) }));
  const dates = grid[0]?.days.map((d) => d.date) ?? [];

  // Daily headcount: who was at work (any presence, incl. half days) and who was absent.
  const footer = dates.map((date, i) => {
    let present = 0;
    let absent = 0;
    for (const r of grid) {
      const d = r.days[i];
      if (!d.employed || d.eff.kind !== "marked") continue;
      if (d.eff.status === "present" || d.eff.status === "half_day") present++;
      else if (d.eff.status === "absent") absent++;
    }
    return { date, present, absent };
  });

  const sum = Object.fromEntries(SUM_KEYS.map((k) => [k, round2(rows.reduce((s, r) => s + r.totals[k], 0))])) as Record<(typeof SUM_KEYS)[number], number>;
  return { month, dates, rows, footer, sum };
}
export type AttendanceRegister = Awaited<ReturnType<typeof getAttendanceRegister>>;

// ---------- One employee over a date range ----------

export async function getEmployeeAttendanceReport(employeeId: string, from: string, to: string) {
  const r = await getEmployeeAttendanceRange(employeeId, from, to);
  if (!r) return null;
  return { ...r, from, to, totals: summariseDays(r.days) };
}
export type EmployeeAttendanceReport = NonNullable<Awaited<ReturnType<typeof getEmployeeAttendanceReport>>>;

// ---------- Salary register ----------

export type SalaryRegisterStatus = "unrecorded" | "partial" | "overdue" | "paid";

export async function getSalaryRegister(month: string, today: string) {
  const sheet = await getPayrollSheet(month);
  const rows = sheet.map((r) => {
    const rec = r.record;
    const status: SalaryRegisterStatus = !rec ? "unrecorded" : rec.balance <= 0 ? "paid" : rec.dueDate && rec.dueDate < today ? "overdue" : "partial";
    // The record's net is stored after advance recovery; the live figure is before it.
    const drift = rec ? Math.round(rec.netSalary + rec.advanceRecovered - r.netSalary) : 0;
    return {
      employeeId: r.employeeId,
      employeeName: r.employeeName,
      unpaidDays: r.unpaidDays,
      gross: r.grossSalary,
      deductions: r.deductions,
      phone: r.phoneRecharge,
      calcNet: r.netSalary,
      recordedNet: rec ? rec.netSalary : null,
      advanceRecovered: rec?.advanceRecovered ?? 0,
      paid: rec?.amountPaid ?? 0,
      balance: rec?.balance ?? 0,
      status,
      drift: Math.abs(drift) >= 1 ? drift : 0,
    };
  });
  const sumOf = (f: (r: (typeof rows)[number]) => number) => rows.reduce((s, r) => s + f(r), 0);
  const totals = {
    gross: sumOf((r) => r.gross),
    deductions: sumOf((r) => r.deductions),
    calcNet: sumOf((r) => r.calcNet),
    recordedNet: sumOf((r) => r.recordedNet ?? 0),
    advanceRecovered: sumOf((r) => r.advanceRecovered),
    paid: sumOf((r) => r.paid),
    balance: sumOf((r) => r.balance),
    recorded: rows.filter((r) => r.status !== "unrecorded").length,
    unrecorded: rows.filter((r) => r.status === "unrecorded").length,
    drifted: rows.filter((r) => r.drift !== 0).length,
  };
  return { month, rows, totals };
}
export type SalaryRegister = Awaited<ReturnType<typeof getSalaryRegister>>;

// ---------- Leave summary (year) ----------

export async function getLeaveSummary(year: string) {
  const [emps, used] = await Promise.all([
    db.select({ id: employees.id, name: employees.name }).from(employees).orderBy(asc(employees.name)),
    db
      .select({ employeeId: leaves.employeeId, leaveType: leaves.leaveType, days: sql<number>`sum(${leaves.days})`.mapWith(Number) })
      .from(leaves)
      .where(and(eq(leaves.status, "approved"), lte(leaves.startDate, `${year}-12-31`), gte(leaves.endDate, `${year}-01-01`)))
      .groupBy(leaves.employeeId, leaves.leaveType),
  ]);
  const types = Object.entries(LEAVE_TYPES).map(([code, t]) => ({ code, label: t.label, quota: t.quotaPerYear }));
  const byEmp = new Map<string, Map<string, number>>();
  for (const u of used) {
    const m = byEmp.get(u.employeeId) ?? new Map<string, number>();
    m.set(u.leaveType, u.days);
    byEmp.set(u.employeeId, m);
  }
  const rows = emps.map((e) => {
    const m = byEmp.get(e.id);
    const byType: Record<string, number> = {};
    let total = 0;
    const over: string[] = [];
    for (const t of types) {
      const n = m?.get(t.code) ?? 0;
      byType[t.code] = n;
      total += n;
      if (t.quota !== null && n > t.quota) over.push(t.code);
    }
    return { employeeId: e.id, employeeName: e.name, byType, total, over };
  });
  const typeTotals = Object.fromEntries(types.map((t) => [t.code, rows.reduce((s, r) => s + r.byType[t.code], 0)]));
  return { year, types, rows, typeTotals, grandTotal: rows.reduce((s, r) => s + r.total, 0) };
}
export type LeaveSummary = Awaited<ReturnType<typeof getLeaveSummary>>;

// ---------- Dues and payments ----------

export const DUES_BUCKETS = [
  { key: "current", label: "Not yet due" },
  { key: "d1_7", label: "1–7 days overdue" },
  { key: "d8_30", label: "8–30 days overdue" },
  { key: "d30p", label: "Over 30 days overdue" },
] as const;
export type DuesBucketKey = (typeof DUES_BUCKETS)[number]["key"];

function daysBetween(fromISO: string, toISO: string): number {
  const [a, b] = [fromISO, toISO].map((s) => {
    const [y, m, d] = s.split("-").map(Number);
    return Date.UTC(y, m - 1, d);
  });
  return Math.round((b - a) / 86_400_000);
}

export async function getDuesReport(today: string, from: string, to: string) {
  const [outstanding, paidRows] = await Promise.all([
    getOutstandingPayments(),
    db
      .select({ mode: salaryPaymentInstalments.mode, amount: salaryPaymentInstalments.amount })
      .from(salaryPaymentInstalments)
      .where(and(isNull(salaryPaymentInstalments.voidedAt), gte(salaryPaymentInstalments.paidDate, from), lte(salaryPaymentInstalments.paidDate, to))),
  ]);

  const rows = outstanding.map((p) => {
    const daysOverdue = p.dueDate && p.dueDate < today ? daysBetween(p.dueDate, today) : 0;
    const bucket: DuesBucketKey = daysOverdue === 0 ? "current" : daysOverdue <= 7 ? "d1_7" : daysOverdue <= 30 ? "d8_30" : "d30p";
    return { paymentId: p.id, employeeId: p.employeeId, employeeName: p.employeeName, workMonth: p.workMonth, dueDate: p.dueDate, daysOverdue, balance: p.balance, bucket };
  });
  const buckets = DUES_BUCKETS.map((b) => {
    const inBucket = rows.filter((r) => r.bucket === b.key);
    return { ...b, count: inBucket.length, amount: inBucket.reduce((s, r) => s + r.balance, 0) };
  });
  const byMode = PAYMENT_MODES.map((mode: PaymentMode) => {
    const m = paidRows.filter((r) => r.mode === mode);
    return { mode, count: m.length, amount: m.reduce((s, r) => s + r.amount, 0) };
  });
  return {
    today,
    from,
    to,
    rows,
    buckets,
    outstandingTotal: rows.reduce((s, r) => s + r.balance, 0),
    byMode,
    paidTotal: byMode.reduce((s, m) => s + m.amount, 0),
    paidCount: paidRows.length,
  };
}
export type DuesReport = Awaited<ReturnType<typeof getDuesReport>>;
