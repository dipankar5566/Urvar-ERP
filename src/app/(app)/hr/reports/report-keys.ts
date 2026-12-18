export const REPORT_KEYS = ["register", "employee", "salary", "leaves", "dues"] as const;
export type ReportKey = (typeof REPORT_KEYS)[number];

export const REPORT_LABELS: Record<ReportKey, string> = {
  register: "Attendance register",
  employee: "Employee attendance",
  salary: "Salary register",
  leaves: "Leave summary",
  dues: "Dues & payments",
};
