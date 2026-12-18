export const ATTENDANCE_STATUS_BADGE: Record<
  string,
  { label: string; variant: "secondary" | "default" | "destructive" | "outline" }
> = {
  present: { label: "Present", variant: "secondary" },
  half_day: { label: "Half Day", variant: "outline" },
  absent: { label: "Absent", variant: "destructive" },
  on_leave: { label: "On Leave", variant: "default" },
};

export const LEAVE_STATUS_BADGE: Record<
  string,
  { label: string; variant: "secondary" | "default" | "destructive" | "outline" }
> = {
  pending: { label: "Pending", variant: "outline" },
  approved: { label: "Approved", variant: "secondary" },
  rejected: { label: "Rejected", variant: "destructive" },
};

export const PAYMENT_TYPE_BADGE: Record<
  string,
  { label: string; variant: "secondary" | "default" | "destructive" | "outline" }
> = {
  full: { label: "Paid", variant: "secondary" },
  partial: { label: "Partial", variant: "outline" },
};

// Payroll sheet row status: no salary record yet / some owed / settled.
export const PAYROLL_STATUS_BADGE: Record<
  "unrecorded" | "partial" | "overdue" | "paid",
  { label: string; variant: "secondary" | "default" | "destructive" | "outline" }
> = {
  unrecorded: { label: "Not recorded", variant: "outline" },
  partial: { label: "Partial", variant: "default" },
  overdue: { label: "Overdue", variant: "destructive" },
  paid: { label: "Paid", variant: "secondary" },
};

// Display helpers for a derived attendance day (EffectiveStatus). Plain
// functions in a plain module so server pages, client views and the xlsx
// export all label a day the same way.
type EffLike =
  | { kind: "marked"; status: string; shift: string | null; leaveType: string | null }
  | { kind: "leave"; leaveType: string }
  | { kind: "holiday"; name: string }
  | { kind: "weekly_off" }
  | { kind: "unmarked" };

export function effLabel(eff: EffLike): { text: string; variant: "secondary" | "default" | "destructive" | "outline" } {
  if (eff.kind === "marked") {
    const b = ATTENDANCE_STATUS_BADGE[eff.status];
    const suffix = eff.status === "present" && eff.shift && eff.shift !== "full" ? ` (${eff.shift})` : "";
    const leaveSuffix = eff.status === "on_leave" && eff.leaveType ? ` (${eff.leaveType})` : "";
    return { text: `${b.label}${suffix}${leaveSuffix}`, variant: b.variant };
  }
  if (eff.kind === "leave") return { text: `On Leave (${eff.leaveType})`, variant: "default" };
  if (eff.kind === "holiday") return { text: `Holiday — ${eff.name}`, variant: "outline" };
  if (eff.kind === "weekly_off") return { text: "Weekly Off", variant: "outline" };
  return { text: "Not marked", variant: "outline" };
}

export function effShortCode(eff: EffLike): string {
  if (eff.kind === "marked") {
    if (eff.status === "present") return eff.shift === "morning" ? "½M" : eff.shift === "afternoon" ? "½A" : "P";
    if (eff.status === "half_day") return "HD";
    if (eff.status === "absent") return "A";
    return eff.leaveType ?? "L";
  }
  if (eff.kind === "leave") return eff.leaveType;
  if (eff.kind === "holiday") return "H";
  if (eff.kind === "weekly_off") return "WO";
  return "";
}

// Cell colour for a derived attendance day, from the semantic theme tokens
// (globals.css) — never raw emerald/amber utilities. Shared by the employee
// calendar and the attendance register so both read the same.
export function effCellClass(eff: EffLike): string {
  if (eff.kind === "marked") {
    if (eff.status === "present") return eff.shift && eff.shift !== "full" ? "bg-warning/20" : "bg-success/20";
    if (eff.status === "half_day") return "bg-warning/20";
    if (eff.status === "absent") return "bg-destructive/20";
    return eff.leaveType === "LWP" ? "bg-destructive/10" : "bg-chart-4/25";
  }
  if (eff.kind === "leave") return eff.leaveType === "LWP" ? "bg-destructive/10" : "bg-chart-4/25";
  if (eff.kind === "holiday") return "bg-info/15";
  if (eff.kind === "weekly_off") return "bg-muted";
  return "";
}
