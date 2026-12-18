"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { and, eq, count, inArray, isNull, sql } from "drizzle-orm";
import { db, type Tx } from "@/db";
import { employees, attendance, leaves, holidays, salaryPayments, salaryPaymentInstalments, salaryAdvances, hrSettings } from "@/db/schema";
import { requireCapability } from "@/lib/session";
import { atomic, writeAudit } from "@/lib/ledger";
import { encrypt } from "@/lib/crypto";
import { localDateISO } from "@/lib/dates";
import {
  computeSalaryForMonth,
  getAttendanceForDate,
  getHrSettings,
  getLeaveUsage,
  getOpenAdvances,
  type SalaryComputation,
} from "@/modules/hr/queries";
import { postPayrollPayout, reversePayrollPayout } from "@/lib/accounting/payroll";
import { LEAVE_TYPES, PAYMENT_MODES } from "@/modules/hr/types";
import type { ActionResult } from "@/modules/masters/actions";

function fail(e: unknown): ActionResult {
  return { ok: false, error: e instanceof Error ? e.message : "Something went wrong" };
}

// Payroll posts to Accounting as the signed-in user, who therefore needs a
// linked accounting identity — refuse before any write rather than half-post.
function accountingUserId(user: { crmUserId: string | null }): string {
  if (!user.crmUserId) throw new Error("Your login is not linked to an Accounting user, so this payment cannot be posted to the books");
  return user.crmUserId;
}

// Every HR sub-page (/hr, /hr/payments, /hr/employees/[id], …) reads the same
// tables, so a write refreshes the whole /hr layout subtree.
function revalidateHr() {
  revalidatePath("/hr", "layout");
}

// Read-only — lets the Record Salary dialog recompute live as the admin
// changes phone recharge, instead of only ever showing a server-precomputed
// default.
export async function previewSalary(
  employeeId: string,
  monthISO: string,
  phoneRecharge: number
): Promise<{ ok: true; data: SalaryComputation } | { ok: false; error: string }> {
  try {
    await requireCapability("hr");
    const data = await computeSalaryForMonth(employeeId, monthISO, phoneRecharge);
    return { ok: true, data };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Something went wrong" };
  }
}

function encOrNull(v: string | undefined): string | null {
  return v && v.trim() ? encrypt(v.trim()) : null;
}

// ---------- Employees ----------

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

const employeeSchema = z.object({
  id: z.string().trim().optional(), // present on edit
  name: z.string().trim().min(1, "Name is required"),
  role: z.string().trim().optional(),
  weeklyOff: z.string().trim().optional(),
  basicSalary: z.coerce.number().min(0),
  phone: z.string().trim().optional(),
  joinDate: z.string().trim().min(1, "Join date is required"),
  address: z.string().trim().optional(),
  aadhaar: z.string().trim().optional(),
  pan: z.string().trim().optional(),
  bankAccount: z.string().trim().optional(),
  bankIfsc: z.string().trim().optional(),
  userId: z.coerce.number().min(1).optional(),
  status: z.enum(["active", "exited"]).optional(),
  exitDate: z.string().trim().regex(ISO_DATE, "Exit date must be a date").optional(),
});

export async function saveEmployee(formData: FormData): Promise<ActionResult> {
  try {
    const user = await requireCapability("hr");
    const raw = Object.fromEntries(formData);
    for (const k of ["weeklyOff", "phone", "aadhaar", "pan", "bankAccount", "bankIfsc", "userId", "id", "status", "exitDate"]) {
      if (raw[k] === "") delete raw[k];
    }
    const data = employeeSchema.parse(raw);
    const exited = data.status === "exited";
    if (exited && !data.exitDate) return { ok: false, error: "Enter the exit date (last day employed)" };
    if (exited && data.exitDate! < data.joinDate) return { ok: false, error: "Exit date is before the join date" };

    const values = {
      name: data.name,
      role: data.role ?? "",
      weeklyOff: data.weeklyOff ?? null,
      basicSalary: data.basicSalary,
      phone: data.phone ?? "",
      joinDate: data.joinDate,
      address: data.address ?? "",
      aadhaarEnc: encOrNull(data.aadhaar),
      panEnc: encOrNull(data.pan),
      bankAccountEnc: encOrNull(data.bankAccount),
      bankIfscEnc: encOrNull(data.bankIfsc),
      userId: data.userId ?? null,
      status: exited ? ("exited" as const) : ("active" as const),
      exitDate: exited ? data.exitDate! : null,
    };

    await atomic(async (tx) => {
      if (data.id) {
        const before = (await tx.select().from(employees).where(eq(employees.id, data.id!)))[0];
        if (!before) throw new Error("Employee not found");
        await tx.update(employees).set(values).where(eq(employees.id, data.id!));
        await writeAudit(tx, {
          actorId: user.id,
          action: "hr.update_employee",
          entity: "employees",
          before: { ...before, aadhaarEnc: undefined, panEnc: undefined, bankAccountEnc: undefined, bankIfscEnc: undefined },
          after: { ...values, aadhaarEnc: undefined, panEnc: undefined, bankAccountEnc: undefined, bankIfscEnc: undefined },
        });
      } else {
        const inserted = (await tx.insert(employees).values(values).returning())[0];
        await writeAudit(tx, {
          actorId: user.id,
          action: "hr.create_employee",
          entity: "employees",
          after: { id: inserted.id, name: values.name, role: values.role },
        });
      }
    });

    revalidateHr();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

export async function deleteEmployee(employeeId: string): Promise<ActionResult> {
  try {
    const user = await requireCapability("hr");
    const [a, l, p, adv] = await Promise.all([
      db.select({ n: count() }).from(attendance).where(eq(attendance.employeeId, employeeId)),
      db.select({ n: count() }).from(leaves).where(eq(leaves.employeeId, employeeId)),
      db.select({ n: count() }).from(salaryPayments).where(eq(salaryPayments.employeeId, employeeId)),
      db.select({ n: count() }).from(salaryAdvances).where(eq(salaryAdvances.employeeId, employeeId)),
    ]);
    if (a[0]!.n > 0 || l[0]!.n > 0 || p[0]!.n > 0 || adv[0]!.n > 0) {
      return { ok: false, error: "This employee has attendance, leave or payment history and cannot be deleted" };
    }
    await atomic(async (tx) => {
      const before = (await tx.select().from(employees).where(eq(employees.id, employeeId)))[0];
      await tx.delete(employees).where(eq(employees.id, employeeId));
      await writeAudit(tx, {
        actorId: user.id,
        action: "hr.delete_employee",
        entity: "employees",
        before: before ? { id: before.id, name: before.name } : undefined,
      });
    });
    revalidateHr();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

// ---------- Attendance ----------
// No "holiday" status here (bug fix) — holidays are managed on the Holidays
// tab and apply automatically via effectiveStatus() at read time.

const markAttendanceSchema = z.object({
  employeeId: z.string().trim().min(1),
  date: z.string().trim().regex(ISO_DATE, "Invalid date"),
  status: z.enum(["present", "half_day", "absent", "on_leave"]),
  shift: z.enum(["morning", "afternoon", "full"]).optional(),
  leaveType: z.string().trim().optional(),
  notes: z.string().trim().optional(),
});

// A day can be marked only between the employee's join date and their exit
// date (if any), and never in the future.
async function assertMarkable(tx: Tx, employeeId: string, date: string) {
  if (date > localDateISO()) throw new Error("Can't mark attendance for a future date");
  const emp = (await tx.select({ joinDate: employees.joinDate, exitDate: employees.exitDate }).from(employees).where(eq(employees.id, employeeId)))[0];
  if (!emp) throw new Error("Employee not found");
  if (date < emp.joinDate) throw new Error(`Can't mark a day before the employee joined (${emp.joinDate})`);
  if (emp.exitDate && date > emp.exitDate) throw new Error(`Can't mark a day after the employee's exit date (${emp.exitDate})`);
}

export async function markAttendance(formData: FormData): Promise<ActionResult> {
  try {
    const user = await requireCapability("hr");
    const raw = Object.fromEntries(formData);
    for (const k of ["shift", "leaveType", "notes"]) {
      if (raw[k] === "") delete raw[k];
    }
    const data = markAttendanceSchema.parse(raw);
    if (data.status === "on_leave" && !data.leaveType) {
      return { ok: false, error: "Select a leave type" };
    }

    await atomic(async (tx) => {
      await assertMarkable(tx, data.employeeId, data.date);
      const before = (
        await tx
          .select()
          .from(attendance)
          .where(and(eq(attendance.employeeId, data.employeeId), eq(attendance.date, data.date)))
      )[0];

      const values = {
        employeeId: data.employeeId,
        date: data.date,
        status: data.status,
        shift: data.status === "present" ? data.shift ?? "full" : null,
        leaveType: data.status === "on_leave" ? data.leaveType ?? null : null,
        notes: data.notes ?? "",
        markedBy: user.id,
        markedAt: new Date().toISOString(),
      };

      if (before) {
        await tx.update(attendance).set(values).where(eq(attendance.id, before.id));
      } else {
        await tx.insert(attendance).values(values);
      }

      await writeAudit(tx, {
        actorId: user.id,
        action: "hr.mark_attendance",
        entity: "attendance",
        entityId: before?.id,
        before,
        after: values,
      });
    });

    revalidateHr();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

// Marks everyone still "unmarked" on a day as Present (full shift) in one
// transaction. People on leave, a holiday or their weekly off are already
// accounted for by effectiveStatus() and are left alone.
export async function markAttendanceBulk(date: string): Promise<ActionResult> {
  try {
    const user = await requireCapability("hr");
    if (!ISO_DATE.test(date)) return { ok: false, error: "Invalid date" };
    if (date > localDateISO()) return { ok: false, error: "Can't mark attendance for a future date" };
    const rows = await getAttendanceForDate(date);
    const targets = rows.filter((r) => !r.notYetJoined && r.eff.kind === "unmarked");
    if (targets.length === 0) return { ok: false, error: "Nobody is unmarked on this day" };

    await atomic(async (tx) => {
      const now = new Date().toISOString();
      await tx
        .insert(attendance)
        .values(
          targets.map((r) => ({
            employeeId: r.employeeId,
            date,
            status: "present" as const,
            shift: "full" as const,
            leaveType: null,
            notes: "",
            markedBy: user.id,
            markedAt: now,
          }))
        )
        .onConflictDoNothing();
      await writeAudit(tx, {
        actorId: user.id,
        action: "hr.mark_attendance_bulk",
        entity: "attendance",
        after: { date, status: "present", employeeIds: targets.map((r) => r.employeeId) },
      });
    });

    revalidateHr();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

// Removes a stored mark so the day falls back to leave / holiday / weekly off
// / unmarked. The deleted row is kept in the audit trail.
export async function clearAttendance(employeeId: string, date: string): Promise<ActionResult> {
  try {
    const user = await requireCapability("hr");
    if (!ISO_DATE.test(date)) return { ok: false, error: "Invalid date" };
    await atomic(async (tx) => {
      const before = (
        await tx.select().from(attendance).where(and(eq(attendance.employeeId, employeeId), eq(attendance.date, date)))
      )[0];
      if (!before) throw new Error("There is no mark to clear");
      await tx.delete(attendance).where(eq(attendance.id, before.id));
      await writeAudit(tx, { actorId: user.id, action: "hr.clear_attendance", entity: "attendance", entityId: before.id, before });
    });
    revalidateHr();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

// ---------- Leaves ----------

const leaveSchema = z.object({
  id: z.coerce.number().min(1).optional(),
  employeeId: z.string().trim().min(1),
  startDate: z.string().trim().regex(ISO_DATE, "Invalid start date"),
  endDate: z.string().trim().regex(ISO_DATE, "Invalid end date"),
  leaveType: z.string().trim().min(1),
  days: z.coerce.number().min(0).optional(),
  notes: z.string().trim().optional(),
  status: z.enum(["pending", "approved", "rejected"]).optional(),
  allowOverlap: z.string().optional(), // "1" once the admin has seen the overlap warning
});

function inclusiveDays(start: string, end: string): number {
  const ms = new Date(end).getTime() - new Date(start).getTime();
  return Math.max(1, Math.round(ms / 86_400_000) + 1);
}

// Half-day leave counts 0.5 per day; the Leaves dialog mirrors this default.
function defaultLeaveDays(leaveType: string, start: string, end: string): number {
  return (leaveType === "HD" ? 0.5 : 1) * inclusiveDays(start, end);
}

// Other pending/approved leaves of the same employee that share a day with
// [start, end] (a rejected leave never counts).
async function findOverlaps(tx: Tx | typeof db, employeeId: string, start: string, end: string, excludeId?: number) {
  const rows = await tx
    .select({ id: leaves.id, startDate: leaves.startDate, endDate: leaves.endDate, leaveType: leaves.leaveType, status: leaves.status })
    .from(leaves)
    .where(
      and(
        eq(leaves.employeeId, employeeId),
        sql`${leaves.status} <> 'rejected'`,
        sql`${leaves.startDate} <= ${end}`,
        sql`${leaves.endDate} >= ${start}`,
        excludeId ? sql`${leaves.id} <> ${excludeId}` : undefined
      )
    );
  return rows;
}

// Read-only helper for the leave dialog: overlaps plus the employee's balance
// for the leave type in the leave's year (approved leave only).
export async function previewLeave(input: {
  employeeId: string;
  startDate: string;
  endDate: string;
  leaveType: string;
  excludeId?: number;
}): Promise<
  | { ok: true; data: { overlaps: { id: number; startDate: string; endDate: string; leaveType: string; status: string }[]; quota: number | null; used: number; year: string } }
  | { ok: false; error: string }
> {
  try {
    await requireCapability("hr");
    if (!ISO_DATE.test(input.startDate) || !ISO_DATE.test(input.endDate) || input.endDate < input.startDate) {
      return { ok: false, error: "Pick a valid date range" };
    }
    const year = input.startDate.slice(0, 4);
    const [overlaps, usage] = await Promise.all([
      findOverlaps(db, input.employeeId, input.startDate, input.endDate, input.excludeId),
      getLeaveUsage(input.employeeId, year, input.excludeId),
    ]);
    const row = usage.find((u) => u.code === input.leaveType);
    return { ok: true, data: { overlaps, quota: row?.quota ?? null, used: row?.used ?? 0, year } };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Something went wrong" };
  }
}

export async function saveLeave(formData: FormData): Promise<ActionResult> {
  try {
    const user = await requireCapability("hr");
    const raw = Object.fromEntries(formData);
    for (const k of ["id", "days", "notes", "status", "allowOverlap"]) {
      if (raw[k] === "") delete raw[k];
    }
    const data = leaveSchema.parse(raw);
    if (data.endDate < data.startDate) return { ok: false, error: "End date is before start date" };
    if (!LEAVE_TYPES[data.leaveType]) return { ok: false, error: "Unknown leave type" };

    await atomic(async (tx) => {
      const before = data.id ? (await tx.select().from(leaves).where(eq(leaves.id, data.id))).at(0) : undefined;
      if (data.id && !before) throw new Error("Leave not found");

      const values = {
        employeeId: data.employeeId,
        startDate: data.startDate,
        endDate: data.endDate,
        leaveType: data.leaveType,
        days: data.days ?? defaultLeaveDays(data.leaveType, data.startDate, data.endDate),
        notes: data.notes ?? "",
        // An edit keeps the leave's current status unless one is sent.
        status: data.status ?? before?.status ?? "approved",
      };

      if (values.status !== "rejected" && data.allowOverlap !== "1") {
        const overlaps = await findOverlaps(tx, values.employeeId, values.startDate, values.endDate, data.id);
        if (overlaps.length > 0) {
          const o = overlaps[0];
          throw new Error(`Overlaps an existing leave (${o.startDate} → ${o.endDate}, ${o.leaveType}, ${o.status}). Tick "Save anyway" to keep both.`);
        }
      }

      if (data.id) {
        await tx.update(leaves).set(values).where(eq(leaves.id, data.id!));
        await writeAudit(tx, { actorId: user.id, action: "hr.update_leave", entity: "leaves", entityId: data.id, before, after: values });
      } else {
        const inserted = (await tx.insert(leaves).values({ ...values, createdBy: user.id }).returning())[0];
        await writeAudit(tx, { actorId: user.id, action: "hr.create_leave", entity: "leaves", entityId: inserted.id, after: values });
      }
    });

    revalidateHr();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

export async function deleteLeave(leaveId: number): Promise<ActionResult> {
  try {
    const user = await requireCapability("hr");
    await atomic(async (tx) => {
      const before = (await tx.select().from(leaves).where(eq(leaves.id, leaveId)))[0];
      await tx.delete(leaves).where(eq(leaves.id, leaveId));
      await writeAudit(tx, { actorId: user.id, action: "hr.delete_leave", entity: "leaves", entityId: leaveId, before });
    });
    revalidateHr();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

// Approve or reject a leave. Only approved leave touches attendance/salary, so
// this is what makes a pending request count (or stop counting).
export async function setLeaveStatus(leaveId: number, status: "approved" | "rejected"): Promise<ActionResult> {
  try {
    const user = await requireCapability("hr");
    z.enum(["approved", "rejected"]).parse(status);
    await atomic(async (tx) => {
      const before = (await tx.select().from(leaves).where(eq(leaves.id, leaveId)))[0];
      if (!before) throw new Error("Leave not found");
      if (before.status === status) throw new Error(`Leave is already ${status}`);
      await tx.update(leaves).set({ status }).where(eq(leaves.id, leaveId));
      await writeAudit(tx, {
        actorId: user.id,
        action: status === "approved" ? "hr.approve_leave" : "hr.reject_leave",
        entity: "leaves",
        entityId: leaveId,
        before: { status: before.status },
        after: { status },
      });
    });
    revalidateHr();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

// ---------- Holidays ----------

const holidaySchema = z.object({
  id: z.coerce.number().min(1).optional(),
  date: z.string().trim().regex(ISO_DATE, "Invalid date"),
  name: z.string().trim().min(1, "Name is required"),
});

export async function saveHoliday(formData: FormData): Promise<ActionResult> {
  try {
    const user = await requireCapability("hr");
    const raw = Object.fromEntries(formData);
    if (raw.id === "") delete raw.id;
    const { id, ...data } = holidaySchema.parse(raw);
    await atomic(async (tx) => {
      const clash = (await tx.select({ id: holidays.id }).from(holidays).where(eq(holidays.date, data.date))).find((h) => h.id !== id);
      if (clash) throw new Error("There is already a holiday on that date");
      if (id) {
        const before = (await tx.select().from(holidays).where(eq(holidays.id, id)))[0];
        if (!before) throw new Error("Holiday not found");
        await tx.update(holidays).set(data).where(eq(holidays.id, id));
        await writeAudit(tx, { actorId: user.id, action: "hr.update_holiday", entity: "holidays", entityId: id, before, after: data });
      } else {
        const inserted = (await tx.insert(holidays).values(data).returning())[0];
        await writeAudit(tx, { actorId: user.id, action: "hr.create_holiday", entity: "holidays", entityId: inserted.id, after: data });
      }
    });
    revalidateHr();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

export async function deleteHoliday(holidayId: number): Promise<ActionResult> {
  try {
    const user = await requireCapability("hr");
    await atomic(async (tx) => {
      const before = (await tx.select().from(holidays).where(eq(holidays.id, holidayId)))[0];
      await tx.delete(holidays).where(eq(holidays.id, holidayId));
      await writeAudit(tx, { actorId: user.id, action: "hr.delete_holiday", entity: "holidays", entityId: holidayId, before });
    });
    revalidateHr();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

// ---------- Salary records & instalments ----------
// A salary record (salary_payments) is the frozen snapshot of one employee's
// one month — computed here on the server from attendance, never taken from
// client-sent figures. Money actually handed over lives in
// salary_payment_instalments; amountPaid/balance/paymentType on the record
// are cached totals refreshed by refreshPaymentTotals() in the same atomic().
// "No salary for the current month" and "one record per employee per month"
// are ported rules — the latter is also a DB unique constraint.

const MONEY_EPSILON = 0.005;
const paymentModeSchema = z.enum(PAYMENT_MODES);

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function addDays(dateISOStr: string, days: number): string {
  const [y, m, d] = dateISOStr.split("-").map(Number);
  return localDateISO(new Date(y, m - 1, d + days));
}

// Recomputes a record's cached totals from its non-voided instalments. A
// record that still owes money keeps (or gets) a due date; a settled one
// clears it.
async function refreshPaymentTotals(tx: Tx, paymentId: number, balanceDueDays: number) {
  const payment = (await tx.select().from(salaryPayments).where(eq(salaryPayments.id, paymentId)))[0];
  if (!payment) throw new Error("Salary record not found");
  const [row] = await tx
    .select({ paid: sql<number>`coalesce(sum(${salaryPaymentInstalments.amount}), 0)`.mapWith(Number) })
    .from(salaryPaymentInstalments)
    .where(and(eq(salaryPaymentInstalments.paymentId, paymentId), isNull(salaryPaymentInstalments.voidedAt)));
  const amountPaid = round2(row?.paid ?? 0);
  const balance = round2(Math.max(0, payment.netSalary - amountPaid));
  const partial = balance > MONEY_EPSILON;
  const totals = {
    amountPaid,
    balance: partial ? balance : 0,
    paymentType: (partial ? "partial" : "full") as "partial" | "full",
    dueDate: partial ? payment.dueDate ?? addDays(payment.paidDate, balanceDueDays) : null,
  };
  await tx.update(salaryPayments).set(totals).where(eq(salaryPayments.id, paymentId));
  return totals;
}

function assertNotFuture(dateISOStr: string, label: string) {
  if (dateISOStr > localDateISO()) throw new Error(`${label} cannot be in the future`);
}

const recordSalarySchema = z.object({
  employeeId: z.string().trim().min(1),
  workMonth: z.string().trim().regex(/^\d{4}-\d{2}$/, "Use YYYY-MM"),
  paidDate: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick a date"),
  phoneRecharge: z.coerce.number().min(0).default(0),
  amountPaid: z.coerce.number().min(0),
  mode: paymentModeSchema.default("cash"),
  reference: z.string().trim().optional(),
  notes: z.string().trim().optional(),
  advanceIds: z.array(z.coerce.number().int().min(1)).default([]),
});

export async function recordSalary(formData: FormData): Promise<ActionResult> {
  try {
    const user = await requireCapability("hr");
    const raw = Object.fromEntries(formData);
    for (const k of ["reference", "notes", "phoneRecharge"]) {
      if (raw[k] === "") delete raw[k];
    }
    const data = recordSalarySchema.parse({ ...raw, advanceIds: [...new Set(formData.getAll("advanceIds").map(String))] });

    const currentMonth = localDateISO().slice(0, 7);
    if (data.workMonth >= currentMonth) {
      return { ok: false, error: "Salary cannot be recorded for the current or a future month" };
    }
    assertNotFuture(data.paidDate, "Paid date");
    const postedById = data.amountPaid > 0 ? accountingUserId(user) : "";

    const [computed, settings] = await Promise.all([
      computeSalaryForMonth(data.employeeId, data.workMonth, data.phoneRecharge),
      getHrSettings(),
    ]);
    if (computed.employedDays === 0) {
      return { ok: false, error: "This employee had not joined yet in that month" };
    }
    // Early pre-check so the common mistakes return before a transaction
    // opens; the authoritative figure is re-read under a row lock below.
    const advanceTotalGuess = data.advanceIds.length
      ? (await getOpenAdvances(data.employeeId)).filter((a) => data.advanceIds.includes(a.id)).reduce((s, a) => s + a.amount, 0)
      : 0;
    if (advanceTotalGuess > computed.netSalary + MONEY_EPSILON) {
      return { ok: false, error: "The selected advances exceed this month's salary — untick some" };
    }
    if (data.amountPaid > computed.netSalary - advanceTotalGuess + MONEY_EPSILON) {
      return { ok: false, error: `Amount paid is more than the net salary (${round2(computed.netSalary - advanceTotalGuess)})` };
    }

    await atomic(async (tx) => {
      const existing = (
        await tx
          .select({ id: salaryPayments.id })
          .from(salaryPayments)
          .where(and(eq(salaryPayments.employeeId, data.employeeId), eq(salaryPayments.workMonth, data.workMonth)))
      )[0];
      if (existing) throw new Error(`Salary for ${data.workMonth} is already recorded for this employee — use Pay balance`);

      const advances = data.advanceIds.length
        ? await tx
            .select()
            .from(salaryAdvances)
            .where(and(inArray(salaryAdvances.id, data.advanceIds), eq(salaryAdvances.employeeId, data.employeeId)))
            .for("update")
        : [];
      if (advances.length !== data.advanceIds.length || advances.some((a) => a.voidedAt || a.recoveredPaymentId)) {
        throw new Error("One of the selected advances is no longer open — reload and try again");
      }
      const advanceRecovered = round2(advances.reduce((s, a) => s + a.amount, 0));
      if (advanceRecovered > computed.netSalary + MONEY_EPSILON) {
        throw new Error("The selected advances exceed this month's salary — untick some");
      }
      const netSalary = round2(Math.max(0, computed.netSalary - advanceRecovered));
      if (data.amountPaid > netSalary + MONEY_EPSILON) {
        throw new Error(`Amount paid is more than the net salary (${netSalary})`);
      }
      const snapshot = {
        employeeId: data.employeeId,
        workMonth: data.workMonth,
        paidDate: data.paidDate,
        basicSalary: computed.basicSalary,
        leaveDays: computed.unpaidDays,
        deductions: computed.deductions,
        phoneRecharge: computed.phoneRecharge,
        grossSalary: computed.grossSalary,
        advanceRecovered,
        netSalary,
        amountPaid: 0,
        balance: netSalary,
        dueDate: null,
        paymentType: "partial" as const,
        notes: data.notes ?? "",
      };

      const inserted = (await tx.insert(salaryPayments).values({ ...snapshot, createdBy: user.id }).returning())[0];
      if (advances.length) {
        await tx.update(salaryAdvances).set({ recoveredPaymentId: inserted.id }).where(inArray(salaryAdvances.id, data.advanceIds));
      }
      let instalmentId: number | undefined;
      let journalEntryId: string | undefined;
      if (data.amountPaid > 0) {
        const inst = (
          await tx
            .insert(salaryPaymentInstalments)
            .values({
              paymentId: inserted.id,
              paidDate: data.paidDate,
              amount: round2(data.amountPaid),
              mode: data.mode,
              reference: data.reference ?? "",
              createdBy: user.id,
            })
            .returning()
        )[0];
        instalmentId = inst.id;
        journalEntryId = await postPayrollPayout(
          {
            kind: "SALARY_PAYMENT",
            recordId: inst.id,
            date: data.paidDate,
            amount: inst.amount,
            mode: inst.mode,
            narration: `Salary ${data.workMonth} — ${computed.employeeName} (${data.employeeId})`,
            postedById,
            actorId: user.id,
          },
          tx
        );
        await tx.update(salaryPaymentInstalments).set({ journalEntryId }).where(eq(salaryPaymentInstalments.id, inst.id));
      }
      const totals = await refreshPaymentTotals(tx, inserted.id, settings.balanceDueDays);
      await writeAudit(tx, {
        actorId: user.id,
        action: "hr.record_salary",
        entity: "salary_payments",
        entityId: inserted.id,
        after: {
          ...snapshot,
          ...totals,
          advancesRecovered: advances.map((a) => ({ id: a.id, amount: a.amount, givenDate: a.givenDate })),
          firstInstalment: instalmentId ? { id: instalmentId, amount: data.amountPaid, mode: data.mode, journalEntryId } : null,
        },
      });
    });

    revalidateHr();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

const payBalanceSchema = z.object({
  paymentId: z.coerce.number().int().min(1),
  amount: z.coerce.number().positive("Enter an amount"),
  paidDate: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick a date"),
  mode: paymentModeSchema.default("cash"),
  reference: z.string().trim().optional(),
  notes: z.string().trim().optional(),
});

export async function payBalance(formData: FormData): Promise<ActionResult> {
  try {
    const user = await requireCapability("hr");
    const raw = Object.fromEntries(formData);
    for (const k of ["reference", "notes"]) {
      if (raw[k] === "") delete raw[k];
    }
    const data = payBalanceSchema.parse(raw);
    assertNotFuture(data.paidDate, "Paid date");
    const postedById = accountingUserId(user);
    const settings = await getHrSettings();

    await atomic(async (tx) => {
      // Row lock so two concurrent "Pay balance" clicks can't both pass the
      // balance check.
      const payment = (
        await tx.select().from(salaryPayments).where(eq(salaryPayments.id, data.paymentId)).for("update")
      )[0];
      if (!payment) throw new Error("Salary record not found");
      if (payment.balance <= MONEY_EPSILON) throw new Error("Nothing is owed on this salary record");
      if (data.amount > payment.balance + MONEY_EPSILON) {
        throw new Error(`Amount is more than the balance owed (${payment.balance})`);
      }
      const inst = (
        await tx
          .insert(salaryPaymentInstalments)
          .values({
            paymentId: payment.id,
            paidDate: data.paidDate,
            amount: round2(data.amount),
            mode: data.mode,
            reference: data.reference ?? "",
            notes: data.notes ?? "",
            createdBy: user.id,
          })
          .returning()
      )[0];
      const employeeName = (await tx.select({ name: employees.name }).from(employees).where(eq(employees.id, payment.employeeId)))[0]?.name ?? payment.employeeId;
      const journalEntryId = await postPayrollPayout(
        {
          kind: "SALARY_PAYMENT",
          recordId: inst.id,
          date: data.paidDate,
          amount: inst.amount,
          mode: inst.mode,
          narration: `Salary ${payment.workMonth} balance — ${employeeName} (${payment.employeeId})`,
          postedById,
          actorId: user.id,
        },
        tx
      );
      await tx.update(salaryPaymentInstalments).set({ journalEntryId }).where(eq(salaryPaymentInstalments.id, inst.id));
      const totals = await refreshPaymentTotals(tx, payment.id, settings.balanceDueDays);
      await writeAudit(tx, {
        actorId: user.id,
        action: "hr.pay_salary_balance",
        entity: "salary_payment_instalments",
        entityId: inst.id,
        before: { paymentId: payment.id, amountPaid: payment.amountPaid, balance: payment.balance },
        after: { ...inst, journalEntryId, ...totals },
      });
    });

    revalidateHr();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

const voidInstalmentSchema = z.object({
  instalmentId: z.coerce.number().int().min(1),
  reason: z.string().trim().min(3, "Give a reason"),
});

export async function voidInstalment(formData: FormData): Promise<ActionResult> {
  try {
    const user = await requireCapability("hr");
    const data = voidInstalmentSchema.parse(Object.fromEntries(formData));
    const settings = await getHrSettings();
    await atomic(async (tx) => {
      // Only a payment that was booked needs a reversal, so a pre-R5 payment
      // can still be voided by a user with no accounting identity.
      const before = (
        await tx
          .select()
          .from(salaryPaymentInstalments)
          .where(eq(salaryPaymentInstalments.id, data.instalmentId))
          .for("update")
      )[0];
      if (!before) throw new Error("Payment not found");
      if (before.voidedAt) throw new Error("This payment is already voided");
      const reversalEntryId = before.journalEntryId
        ? await reversePayrollPayout(
            { entryId: before.journalEntryId, reason: `Salary payment voided: ${data.reason}`, today: localDateISO(), postedById: accountingUserId(user), actorId: user.id },
            tx
          )
        : null;
      const voidedAt = new Date().toISOString();
      await tx
        .update(salaryPaymentInstalments)
        .set({ voidedAt, voidReason: data.reason })
        .where(eq(salaryPaymentInstalments.id, data.instalmentId));
      const totals = await refreshPaymentTotals(tx, before.paymentId, settings.balanceDueDays);
      await writeAudit(tx, {
        actorId: user.id,
        action: "hr.void_salary_instalment",
        entity: "salary_payment_instalments",
        entityId: before.id,
        before,
        after: { voidedAt, voidReason: data.reason, reversalEntryId, recordTotals: totals },
      });
    });
    revalidateHr();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

const updateSalaryRecordSchema = z.object({
  paymentId: z.coerce.number().int().min(1),
  phoneRecharge: z.coerce.number().min(0).default(0),
  notes: z.string().trim().optional(),
  recalculate: z.enum(["on"]).optional(),
});

// Phone recharge / notes, and optionally re-derive the whole snapshot from
// current attendance (e.g. attendance was corrected after salary was
// recorded). Never lets net drop below what has already been paid.
export async function updateSalaryRecord(formData: FormData): Promise<ActionResult> {
  try {
    const user = await requireCapability("hr");
    const raw = Object.fromEntries(formData);
    for (const k of ["notes", "phoneRecharge", "recalculate"]) {
      if (raw[k] === "") delete raw[k];
    }
    const data = updateSalaryRecordSchema.parse(raw);
    const settings = await getHrSettings();

    await atomic(async (tx) => {
      const before = (
        await tx.select().from(salaryPayments).where(eq(salaryPayments.id, data.paymentId)).for("update")
      )[0];
      if (!before) throw new Error("Salary record not found");

      let figures: {
        basicSalary?: number;
        leaveDays?: number;
        deductions?: number;
        grossSalary?: number;
        phoneRecharge: number;
        netSalary: number;
      };
      if (data.recalculate) {
        const c = await computeSalaryForMonth(before.employeeId, before.workMonth, data.phoneRecharge);
        if (before.advanceRecovered > c.netSalary + MONEY_EPSILON) {
          throw new Error(
            `Advances of ${before.advanceRecovered} were recovered from this record but it now calculates only ${c.netSalary} — delete the record to release them`
          );
        }
        figures = {
          basicSalary: c.basicSalary,
          leaveDays: c.unpaidDays,
          deductions: c.deductions,
          phoneRecharge: c.phoneRecharge,
          grossSalary: c.grossSalary,
          netSalary: round2(Math.max(0, c.netSalary - before.advanceRecovered)),
        };
      } else {
        const beforeAdvances = before.grossSalary + data.phoneRecharge - before.deductions;
        if (before.advanceRecovered > beforeAdvances + MONEY_EPSILON) {
          throw new Error(
            `Advances of ${before.advanceRecovered} were recovered from this record — phone recharge can't bring salary below that`
          );
        }
        figures = {
          phoneRecharge: data.phoneRecharge,
          netSalary: round2(Math.max(0, beforeAdvances - before.advanceRecovered)),
        };
      }
      if (figures.netSalary < before.amountPaid - MONEY_EPSILON) {
        throw new Error(
          `New net salary (${figures.netSalary}) would be less than what has already been paid (${before.amountPaid}) — void a payment first`
        );
      }
      const notes = data.notes ?? before.notes;
      await tx
        .update(salaryPayments)
        .set({ ...figures, notes })
        .where(eq(salaryPayments.id, before.id));
      const totals = await refreshPaymentTotals(tx, before.id, settings.balanceDueDays);
      await writeAudit(tx, {
        actorId: user.id,
        action: "hr.update_salary_record",
        entity: "salary_payments",
        entityId: before.id,
        before,
        after: { ...figures, notes, ...totals, recalculated: !!data.recalculate },
      });
    });

    revalidateHr();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

// Only a record with no live money against it can go — void its payments
// first. Its voided instalment rows go with it (FK), captured in the audit.
export async function deleteSalaryRecord(paymentId: number): Promise<ActionResult> {
  try {
    const user = await requireCapability("hr");
    await atomic(async (tx) => {
      const before = (
        await tx.select().from(salaryPayments).where(eq(salaryPayments.id, paymentId)).for("update")
      )[0];
      if (!before) throw new Error("Salary record not found");
      const instalments = await tx
        .select()
        .from(salaryPaymentInstalments)
        .where(eq(salaryPaymentInstalments.paymentId, paymentId));
      if (instalments.some((i) => !i.voidedAt)) {
        throw new Error("This salary record still has payments against it — void them first");
      }
      // Advances recovered by this record go back to "open".
      const released = await tx
        .update(salaryAdvances)
        .set({ recoveredPaymentId: null })
        .where(eq(salaryAdvances.recoveredPaymentId, paymentId))
        .returning({ id: salaryAdvances.id });
      await tx.delete(salaryPaymentInstalments).where(eq(salaryPaymentInstalments.paymentId, paymentId));
      await tx.delete(salaryPayments).where(eq(salaryPayments.id, paymentId));
      await writeAudit(tx, {
        actorId: user.id,
        action: "hr.delete_salary_record",
        entity: "salary_payments",
        entityId: paymentId,
        before: { ...before, voidedInstalments: instalments, releasedAdvanceIds: released.map((a) => a.id) },
      });
    });
    revalidateHr();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

// ---------- Salary advances ----------
// Money handed over ahead of salary. Open until a salary record recovers it
// (recordSalary above); a recovered advance can't be voided — delete the
// salary record first, which releases it.

const recordAdvanceSchema = z.object({
  employeeId: z.string().trim().min(1, "Pick an employee"),
  givenDate: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick a date"),
  amount: z.coerce.number().positive("Enter an amount"),
  mode: paymentModeSchema.default("cash"),
  reference: z.string().trim().optional(),
  notes: z.string().trim().optional(),
});

export async function recordAdvance(formData: FormData): Promise<ActionResult> {
  try {
    const user = await requireCapability("hr");
    const raw = Object.fromEntries(formData);
    for (const k of ["reference", "notes"]) {
      if (raw[k] === "") delete raw[k];
    }
    const data = recordAdvanceSchema.parse(raw);
    assertNotFuture(data.givenDate, "Advance date");
    const postedById = accountingUserId(user);
    await atomic(async (tx) => {
      const employee = (
        await tx.select({ id: employees.id, name: employees.name, joinDate: employees.joinDate }).from(employees).where(eq(employees.id, data.employeeId))
      )[0];
      if (!employee) throw new Error("Employee not found");
      if (data.givenDate < employee.joinDate) throw new Error("Advance date is before the employee joined");
      const inserted = (
        await tx
          .insert(salaryAdvances)
          .values({
            employeeId: data.employeeId,
            givenDate: data.givenDate,
            amount: round2(data.amount),
            mode: data.mode,
            reference: data.reference ?? "",
            notes: data.notes ?? "",
            createdBy: user.id,
          })
          .returning()
      )[0];
      const journalEntryId = await postPayrollPayout(
        {
          kind: "SALARY_ADVANCE",
          recordId: inserted.id,
          date: data.givenDate,
          amount: inserted.amount,
          mode: inserted.mode,
          narration: `Salary advance — ${employee.name} (${employee.id})`,
          postedById,
          actorId: user.id,
        },
        tx
      );
      await tx.update(salaryAdvances).set({ journalEntryId }).where(eq(salaryAdvances.id, inserted.id));
      await writeAudit(tx, { actorId: user.id, action: "hr.record_advance", entity: "salary_advances", entityId: inserted.id, after: { ...inserted, journalEntryId } });
    });
    revalidateHr();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

const voidAdvanceSchema = z.object({
  advanceId: z.coerce.number().int().min(1),
  reason: z.string().trim().min(3, "Give a reason"),
});

export async function voidAdvance(formData: FormData): Promise<ActionResult> {
  try {
    const user = await requireCapability("hr");
    const data = voidAdvanceSchema.parse(Object.fromEntries(formData));
    await atomic(async (tx) => {
      const before = (await tx.select().from(salaryAdvances).where(eq(salaryAdvances.id, data.advanceId)).for("update"))[0];
      if (!before) throw new Error("Advance not found");
      if (before.voidedAt) throw new Error("This advance is already voided");
      if (before.recoveredPaymentId) {
        throw new Error("This advance has been recovered from a salary — delete that salary record first to release it");
      }
      const reversalEntryId = before.journalEntryId
        ? await reversePayrollPayout(
            { entryId: before.journalEntryId, reason: `Salary advance voided: ${data.reason}`, today: localDateISO(), postedById: accountingUserId(user), actorId: user.id },
            tx
          )
        : null;
      const voidedAt = new Date().toISOString();
      await tx.update(salaryAdvances).set({ voidedAt, voidReason: data.reason }).where(eq(salaryAdvances.id, data.advanceId));
      await writeAudit(tx, {
        actorId: user.id,
        action: "hr.void_advance",
        entity: "salary_advances",
        entityId: before.id,
        before,
        after: { voidedAt, voidReason: data.reason, reversalEntryId },
      });
    });
    revalidateHr();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

// ---------- Settings ----------

const settingsSchema = z.object({
  companyName: z.string().trim().min(1),
  companyAddress: z.string().trim().optional(),
  signatoryName: z.string().trim().optional(),
  signatoryTitle: z.string().trim().optional(),
  perDayDenominator: z.coerce.number().int().min(1).max(31),
  balanceDueDays: z.coerce.number().int().min(0).max(60),
});

export async function updateHrSettings(formData: FormData): Promise<ActionResult> {
  try {
    const user = await requireCapability("hr");
    const raw = Object.fromEntries(formData);
    for (const k of ["companyAddress", "signatoryName", "signatoryTitle"]) {
      if (raw[k] === "") delete raw[k];
    }
    const data = settingsSchema.parse(raw);
    await atomic(async (tx) => {
      const before = (await tx.select().from(hrSettings).where(eq(hrSettings.id, true)))[0];
      await tx
        .update(hrSettings)
        .set({
          companyName: data.companyName,
          companyAddress: data.companyAddress ?? "",
          signatoryName: data.signatoryName ?? "",
          signatoryTitle: data.signatoryTitle ?? "",
          perDayDenominator: data.perDayDenominator,
          balanceDueDays: data.balanceDueDays,
        })
        .where(eq(hrSettings.id, true));
      await writeAudit(tx, { actorId: user.id, action: "hr.update_settings", entity: "hr_settings", before, after: data });
    });
    revalidateHr();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}
