"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { eq, count } from "drizzle-orm";
import { db } from "@/db";
import { employees, attendance, leaves, holidays, salaryPayments, hrSettings } from "@/db/schema";
import { requireCapability } from "@/lib/session";
import { atomic, writeAudit } from "@/lib/ledger";
import { encrypt } from "@/lib/crypto";
import { localDateISO } from "@/lib/dates";
import { computeSalaryForMonth, type SalaryComputation } from "@/modules/hr/queries";
import type { ActionResult } from "@/modules/masters/actions";

function fail(e: unknown): ActionResult {
  return { ok: false, error: e instanceof Error ? e.message : "Something went wrong" };
}

// Read-only — lets the Payroll dialog recompute live as the admin changes
// employee/month/phone-recharge, instead of only ever showing a
// server-precomputed default.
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
});

export async function saveEmployee(formData: FormData): Promise<ActionResult> {
  try {
    const user = await requireCapability("hr");
    const raw = Object.fromEntries(formData);
    for (const k of ["weeklyOff", "phone", "aadhaar", "pan", "bankAccount", "bankIfsc", "userId", "id"]) {
      if (raw[k] === "") delete raw[k];
    }
    const data = employeeSchema.parse(raw);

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

    revalidatePath("/hr");
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

export async function deleteEmployee(employeeId: string): Promise<ActionResult> {
  try {
    const user = await requireCapability("hr");
    const [a, l, p] = await Promise.all([
      db.select({ n: count() }).from(attendance).where(eq(attendance.employeeId, employeeId)),
      db.select({ n: count() }).from(leaves).where(eq(leaves.employeeId, employeeId)),
      db.select({ n: count() }).from(salaryPayments).where(eq(salaryPayments.employeeId, employeeId)),
    ]);
    if (a[0]!.n > 0 || l[0]!.n > 0 || p[0]!.n > 0) {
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
    revalidatePath("/hr");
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
  date: z.string().trim().min(1),
  status: z.enum(["present", "half_day", "absent", "on_leave"]),
  shift: z.enum(["morning", "afternoon", "full"]).optional(),
  leaveType: z.string().trim().optional(),
  notes: z.string().trim().optional(),
});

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
      const before = (
        await tx
          .select()
          .from(attendance)
          .where(eq(attendance.employeeId, data.employeeId))
      ).find((r) => r.date === data.date);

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

    revalidatePath("/hr");
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

// ---------- Leaves ----------

const leaveSchema = z.object({
  id: z.coerce.number().min(1).optional(),
  employeeId: z.string().trim().min(1),
  startDate: z.string().trim().min(1),
  endDate: z.string().trim().min(1),
  leaveType: z.string().trim().min(1),
  days: z.coerce.number().min(0).optional(),
  notes: z.string().trim().optional(),
  status: z.enum(["pending", "approved", "rejected"]).optional(),
});

function inclusiveDays(start: string, end: string): number {
  const ms = new Date(end).getTime() - new Date(start).getTime();
  return Math.max(1, Math.round(ms / 86_400_000) + 1);
}

export async function saveLeave(formData: FormData): Promise<ActionResult> {
  try {
    const user = await requireCapability("hr");
    const raw = Object.fromEntries(formData);
    for (const k of ["id", "days", "notes", "status"]) {
      if (raw[k] === "") delete raw[k];
    }
    const data = leaveSchema.parse(raw);
    if (data.endDate < data.startDate) return { ok: false, error: "End date is before start date" };

    const values = {
      employeeId: data.employeeId,
      startDate: data.startDate,
      endDate: data.endDate,
      leaveType: data.leaveType,
      days: data.days ?? inclusiveDays(data.startDate, data.endDate),
      notes: data.notes ?? "",
      status: data.status ?? "approved",
    };

    await atomic(async (tx) => {
      if (data.id) {
        const before = (await tx.select().from(leaves).where(eq(leaves.id, data.id!)))[0];
        if (!before) throw new Error("Leave not found");
        await tx.update(leaves).set(values).where(eq(leaves.id, data.id!));
        await writeAudit(tx, { actorId: user.id, action: "hr.update_leave", entity: "leaves", entityId: data.id, before, after: values });
      } else {
        const inserted = (await tx.insert(leaves).values({ ...values, createdBy: user.id }).returning())[0];
        await writeAudit(tx, { actorId: user.id, action: "hr.create_leave", entity: "leaves", entityId: inserted.id, after: values });
      }
    });

    revalidatePath("/hr");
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
    revalidatePath("/hr");
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

// ---------- Holidays ----------

const holidaySchema = z.object({
  date: z.string().trim().min(1),
  name: z.string().trim().min(1, "Name is required"),
});

export async function saveHoliday(formData: FormData): Promise<ActionResult> {
  try {
    const user = await requireCapability("hr");
    const data = holidaySchema.parse(Object.fromEntries(formData));
    await atomic(async (tx) => {
      const inserted = (await tx.insert(holidays).values(data).returning())[0];
      await writeAudit(tx, { actorId: user.id, action: "hr.create_holiday", entity: "holidays", entityId: inserted.id, after: data });
    });
    revalidatePath("/hr");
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
    revalidatePath("/hr");
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

// ---------- Salary payments ----------
// "No payment for the current month" and "one payment per employee per
// month" are ported rules — the latter is also a DB unique constraint.

const paymentSchema = z.object({
  id: z.coerce.number().min(1).optional(),
  employeeId: z.string().trim().min(1),
  workMonth: z.string().trim().regex(/^\d{4}-\d{2}$/, "Use YYYY-MM"),
  paidDate: z.string().trim().min(1),
  basicSalary: z.coerce.number().min(0),
  leaveDays: z.coerce.number().min(0),
  deductions: z.coerce.number().min(0),
  phoneRecharge: z.coerce.number().min(0).default(0),
  grossSalary: z.coerce.number().min(0),
  netSalary: z.coerce.number().min(0),
  amountPaid: z.coerce.number().min(0),
  notes: z.string().trim().optional(),
});

export async function saveSalaryPayment(formData: FormData): Promise<ActionResult> {
  try {
    const user = await requireCapability("hr");
    const raw = Object.fromEntries(formData);
    for (const k of ["id", "notes"]) {
      if (raw[k] === "") delete raw[k];
    }
    const data = paymentSchema.parse(raw);

    const currentMonth = localDateISO().slice(0, 7);
    if (data.workMonth >= currentMonth) {
      return { ok: false, error: "A payment cannot be recorded for the current or a future month" };
    }

    const balance = Math.max(0, data.netSalary - data.amountPaid);
    const paymentType: "full" | "partial" = data.amountPaid < data.netSalary ? "partial" : "full";
    const dueDate = paymentType === "partial" ? addDays(data.paidDate, 3) : null;

    const values = {
      employeeId: data.employeeId,
      workMonth: data.workMonth,
      paidDate: data.paidDate,
      basicSalary: data.basicSalary,
      leaveDays: data.leaveDays,
      deductions: data.deductions,
      phoneRecharge: data.phoneRecharge,
      grossSalary: data.grossSalary,
      netSalary: data.netSalary,
      amountPaid: data.amountPaid,
      balance,
      dueDate,
      paymentType,
      notes: data.notes ?? "",
    };

    await atomic(async (tx) => {
      if (data.id) {
        const before = (await tx.select().from(salaryPayments).where(eq(salaryPayments.id, data.id!)))[0];
        if (!before) throw new Error("Payment not found");
        // Keep an existing due date when editing a still-partial payment; a
        // payment that becomes full clears it (ported rule).
        await tx
          .update(salaryPayments)
          .set({ ...values, dueDate: paymentType === "partial" ? before.dueDate ?? dueDate : null })
          .where(eq(salaryPayments.id, data.id!));
        await writeAudit(tx, { actorId: user.id, action: "hr.update_salary_payment", entity: "salary_payments", entityId: data.id, before, after: values });
      } else {
        const existing = (
          await tx.select().from(salaryPayments).where(eq(salaryPayments.employeeId, data.employeeId))
        ).find((p) => p.workMonth === data.workMonth);
        if (existing) throw new Error(`A payment for ${data.workMonth} already exists for this employee`);
        const inserted = (await tx.insert(salaryPayments).values({ ...values, createdBy: user.id }).returning())[0];
        await writeAudit(tx, { actorId: user.id, action: "hr.create_salary_payment", entity: "salary_payments", entityId: inserted.id, after: values });
      }
    });

    revalidatePath("/hr");
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

function addDays(dateISOStr: string, days: number): string {
  const d = new Date(dateISOStr);
  d.setDate(d.getDate() + days);
  return localDateISO(d);
}

export async function deleteSalaryPayment(paymentId: number): Promise<ActionResult> {
  try {
    const user = await requireCapability("hr");
    await atomic(async (tx) => {
      const before = (await tx.select().from(salaryPayments).where(eq(salaryPayments.id, paymentId)))[0];
      await tx.delete(salaryPayments).where(eq(salaryPayments.id, paymentId));
      await writeAudit(tx, { actorId: user.id, action: "hr.delete_salary_payment", entity: "salary_payments", entityId: paymentId, before });
    });
    revalidatePath("/hr");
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
        })
        .where(eq(hrSettings.id, true));
      await writeAudit(tx, { actorId: user.id, action: "hr.update_settings", entity: "hr_settings", before, after: data });
    });
    revalidatePath("/hr");
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}
