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
  full: { label: "Full", variant: "secondary" },
  partial: { label: "Partial", variant: "outline" },
};
