import type { InferSelectModel } from "drizzle-orm";
import { employees, attendance, leaves, holidays, salaryPayments, salaryPaymentInstalments, hrSettings } from "@/db/schema";

export type Employee = InferSelectModel<typeof employees>;
export type Attendance = InferSelectModel<typeof attendance>;
export type Leave = InferSelectModel<typeof leaves>;
export type Holiday = InferSelectModel<typeof holidays>;
export type SalaryPayment = InferSelectModel<typeof salaryPayments>;
export type HrSettings = InferSelectModel<typeof hrSettings>;
export type SalaryPaymentInstalment = InferSelectModel<typeof salaryPaymentInstalments>;

export type AttendanceStatus = "present" | "half_day" | "absent" | "on_leave";
export type Shift = "morning" | "afternoon" | "full";

export const PAYMENT_MODES = ["cash", "bank", "upi", "cheque"] as const;
export type PaymentMode = (typeof PAYMENT_MODES)[number];
export const PAYMENT_MODE_LABELS: Record<PaymentMode, string> = {
  cash: "Cash",
  bank: "Bank transfer",
  upi: "UPI",
  cheque: "Cheque",
};

// Ported from D:\urvar-hr\server.js LEAVE_TYPES. quotaPerYear is null for an
// unquota'd type. Pay weight for "LWP"/"HD" is hardcoded in queries.ts'
// unpaidWeight() (every other type is a full paid day) — not derived from
// this table, to match the original app's logic exactly.
export const LEAVE_TYPES: Record<string, { label: string; quotaPerYear: number | null }> = {
  SL: { label: "Sick Leave", quotaPerYear: 12 },
  ML: { label: "Maternity Leave", quotaPerYear: 7 },
  PL: { label: "Privilege Leave", quotaPerYear: 7 },
  LWP: { label: "Leave Without Pay", quotaPerYear: null },
  AL: { label: "Annual Leave", quotaPerYear: null },
  PUJ: { label: "Puja Leave", quotaPerYear: null },
  BRV: { label: "Bereavement Leave", quotaPerYear: null },
  HD: { label: "Half Day", quotaPerYear: null },
};

export const WEEKDAYS = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
] as const;
