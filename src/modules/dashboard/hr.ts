// Admin-only HR dashboard section (unification roadmap Phase 5, Release 4).
// Today's attendance snapshot reuses effectiveStatus() from the HR module
// itself (src/modules/hr/queries.ts) — the single source of the
// marked-attendance -> approved-leave -> holiday -> weekly-off -> unmarked
// precedence — rather than re-deriving it here. Headcount is a plain
// count(*) of employees not yet past their exit date (HR Release 4; before
// that every row counted). No PII (Aadhaar/PAN/bank)
// is read anywhere in this file.
import { and, eq, gte, isNull, lte, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { attendance, employees, holidays, leaves, salaryPayments, salaryPaymentInstalments } from "@/db/schema";
import { effectiveStatus } from "@/modules/hr/queries";
import type { DateSpan } from "./period";

export async function getHrKpis(cur: DateSpan, prev: DateSpan, today: string) {
  const [emps, attendanceToday, leavesToday, holidayToday, [pendingRow], [duesRow], [payrollRow]] = await Promise.all([
    // Anyone whose exit date has passed is no longer headcount (HR Release 4).
    db
      .select({ id: employees.id, weeklyOff: employees.weeklyOff })
      .from(employees)
      .where(or(isNull(employees.exitDate), gte(employees.exitDate, today))),
    db
      .select({ employeeId: attendance.employeeId, status: attendance.status, shift: attendance.shift, leaveType: attendance.leaveType })
      .from(attendance)
      .where(eq(attendance.date, today)),
    db
      .select({ employeeId: leaves.employeeId, startDate: leaves.startDate, endDate: leaves.endDate, leaveType: leaves.leaveType })
      .from(leaves)
      .where(and(eq(leaves.status, "approved"), lte(leaves.startDate, today), gte(leaves.endDate, today))),
    db.select({ name: holidays.name }).from(holidays).where(eq(holidays.date, today)),
    db.select({ count: sql<string>`count(*)` }).from(leaves).where(eq(leaves.status, "pending")),
    db
      .select({
        duesSum: sql<string>`coalesce(sum(${salaryPayments.balance}) filter (where ${salaryPayments.balance} > 0), 0)`,
        overdueCount: sql<string>`count(*) filter (where ${salaryPayments.balance} > 0 and ${salaryPayments.dueDate} is not null and ${salaryPayments.dueDate} < ${today})`,
      })
      .from(salaryPayments),
    // Each instalment counts on its own paid date (a balance paid in December
    // is December's payroll), voided ones not at all — HR redesign Release 1.
    db
      .select({
        paidCur: sql<string>`coalesce(sum(${salaryPaymentInstalments.amount}) filter (where ${salaryPaymentInstalments.paidDate} between ${cur.from} and ${cur.to}), 0)`,
        paidPrev: sql<string>`coalesce(sum(${salaryPaymentInstalments.amount}) filter (where ${salaryPaymentInstalments.paidDate} between ${prev.from} and ${prev.to}), 0)`,
      })
      .from(salaryPaymentInstalments)
      .where(isNull(salaryPaymentInstalments.voidedAt)),
  ]);

  const attByEmp = new Map(attendanceToday.map((a) => [a.employeeId, a]));
  const leavesByEmp = new Map<string, { startDate: string; endDate: string; leaveType: string }[]>();
  for (const l of leavesToday) {
    const arr = leavesByEmp.get(l.employeeId) ?? [];
    arr.push(l);
    leavesByEmp.set(l.employeeId, arr);
  }
  const holidayMap = new Map(holidayToday.length > 0 ? [[today, holidayToday[0].name]] : []);

  let presentToday = 0;
  let absentToday = 0;
  let onLeaveToday = 0;
  for (const e of emps) {
    const eff = effectiveStatus(today, attByEmp.get(e.id), leavesByEmp.get(e.id) ?? [], holidayMap, e.weeklyOff);
    if (eff.kind === "marked") {
      if (eff.status === "present" || eff.status === "half_day") presentToday++;
      else if (eff.status === "absent") absentToday++;
      else if (eff.status === "on_leave") onLeaveToday++;
    } else if (eff.kind === "leave") {
      onLeaveToday++;
    }
    // holiday / weekly_off / unmarked: not counted in any of the three buckets.
  }

  return {
    headcount: emps.length,
    presentToday,
    absentToday,
    onLeaveToday,
    pendingLeaveRequests: Number(pendingRow.count),
    salaryDues: Number(duesRow.duesSum),
    salaryDuesOverdueCount: Number(duesRow.overdueCount),
    payrollPaidCur: Number(payrollRow.paidCur),
    payrollPaidPrev: Number(payrollRow.paidPrev),
  };
}
export type HrKpis = Awaited<ReturnType<typeof getHrKpis>>;
