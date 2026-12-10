// File download — reserved for API routes per AGENTS.md's unification
// standing rules (everything else in this module is a Server Action).
// GET /api/hr/export?month=YYYY-MM -> a two-sheet .xlsx, ported from
// D:\urvar-hr\server.js's /api/reports/export (colour-coded attendance grid
// + a salary summary), but built from the same effectiveStatus()/
// computeSalaryForMonth() this app's screens already use, so the export can
// never disagree with what's on screen.
import ExcelJS from "exceljs";
import { requireCapability } from "@/lib/session";
import { getAttendanceGridForMonth, getEmployees, computeSalaryForMonth, type EffectiveStatus } from "@/modules/hr/queries";

const FILL = {
  presentFull: "FFC6EFCE",
  half: "FFFFEB9C",
  absent: "FFFFC7CE",
  weeklyOff: "FFD9D9D9",
  holiday: "FFBDD7EE",
} as const;

// Distinct colour per leave type (original app assigned one per LEAVE_TYPES
// entry; exact hex values weren't recoverable from the source, so this is a
// fresh but equally distinct palette).
const LEAVE_FILL: Record<string, string> = {
  SL: "FFFCE4D6",
  ML: "FFE2EFDA",
  PL: "FFDDEBF7",
  LWP: "FFF8CBAD",
  AL: "FFFFF2CC",
  PUJ: "FFD9E1F2",
  BRV: "FFE2D9F3",
  HD: "FFFFEB9C",
};

function shortLabel(eff: EffectiveStatus): string {
  if (eff.kind === "marked") {
    if (eff.status === "present") return eff.shift === "morning" ? "½M" : eff.shift === "afternoon" ? "½A" : "P";
    if (eff.status === "half_day") return "HD";
    if (eff.status === "absent") return "Ab";
    if (eff.status === "on_leave") return eff.leaveType ?? "L";
  }
  if (eff.kind === "leave") return eff.leaveType;
  if (eff.kind === "holiday") return "H";
  if (eff.kind === "weekly_off") return "WO";
  return "";
}

function fillFor(eff: EffectiveStatus): string | undefined {
  if (eff.kind === "marked") {
    if (eff.status === "present") return eff.shift && eff.shift !== "full" ? FILL.half : FILL.presentFull;
    if (eff.status === "half_day") return FILL.half;
    if (eff.status === "absent") return FILL.absent;
    if (eff.status === "on_leave") return LEAVE_FILL[eff.leaveType ?? ""] ?? FILL.half;
  }
  if (eff.kind === "leave") return LEAVE_FILL[eff.leaveType] ?? FILL.half;
  if (eff.kind === "holiday") return FILL.holiday;
  if (eff.kind === "weekly_off") return FILL.weeklyOff;
  return undefined;
}

function monthLabel(monthISO: string): string {
  const [y, m] = monthISO.split("-").map(Number);
  return new Date(y, m - 1, 1).toLocaleString("en-US", { month: "short", year: "numeric" });
}

export async function GET(req: Request) {
  try {
    await requireCapability("hr");
  } catch (e) {
    return new Response(e instanceof Error ? e.message : "Forbidden", { status: 403 });
  }

  const monthISO = new URL(req.url).searchParams.get("month");
  if (!monthISO || !/^\d{4}-\d{2}$/.test(monthISO)) {
    return new Response("Provide ?month=YYYY-MM", { status: 400 });
  }

  const [grid, employees] = await Promise.all([getAttendanceGridForMonth(monthISO), getEmployees()]);
  const basicById = new Map(employees.map((e) => [e.id, e.basicSalary]));
  const label = monthLabel(monthISO);

  const workbook = new ExcelJS.Workbook();

  const attSheet = workbook.addWorksheet(`Attendance ${label}`);
  const dayCount = grid[0]?.days.length ?? 0;
  attSheet.columns = [
    { header: "Employee", width: 20 },
    ...Array.from({ length: dayCount }, (_, i) => ({ header: String(i + 1), width: 5 })),
  ];
  for (const row of grid) {
    const excelRow = attSheet.addRow([row.employeeName, ...row.days.map((d) => shortLabel(d.eff))]);
    row.days.forEach((d, i) => {
      const fill = fillFor(d.eff);
      if (fill) excelRow.getCell(i + 2).fill = { type: "pattern", pattern: "solid", fgColor: { argb: fill } };
    });
  }

  const salSheet = workbook.addWorksheet(`Salary ${label}`);
  salSheet.columns = [
    { header: "Employee", width: 20 },
    { header: "Basic", width: 12 },
    { header: "Working Days", width: 14 },
    { header: "Per Day", width: 10 },
    { header: "Unpaid Days", width: 12 },
    { header: "Deductions", width: 12 },
    { header: "Phone Recharge", width: 14 },
    { header: "Net", width: 12 },
  ];
  for (const row of grid) {
    const computed = await computeSalaryForMonth(row.employeeId, monthISO, 0);
    salSheet.addRow([
      row.employeeName,
      basicById.get(row.employeeId) ?? 0,
      computed.workingDays,
      Math.round(computed.perDay * 100) / 100,
      computed.unpaidDays,
      computed.deductions,
      computed.phoneRecharge,
      computed.netSalary,
    ]);
  }

  const buffer = await workbook.xlsx.writeBuffer();
  return new Response(buffer, {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="hr-${monthISO}.xlsx"`,
    },
  });
}
