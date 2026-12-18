// File download — reserved for API routes per AGENTS.md's unification
// standing rules (everything else in this module is a Server Action).
// GET /api/hr/export?month=YYYY-MM         -> the original two-sheet workbook
//   (attendance register + salary summary), still what the Payments and old
//   report links download.
// GET /api/hr/export?report=<key>&...      -> one report as its own .xlsx,
//   keys in reports/report-keys.ts (register | employee | salary | leaves | dues).
// Every figure comes from modules/hr/reports.ts — the same functions that
// render the screens — so the export can never disagree with what's on screen.
import ExcelJS from "exceljs";
import { requireCapability } from "@/lib/session";
import { localDateISO } from "@/lib/dates";
import { computeSalaryForMonthAll } from "@/modules/hr/queries";
import { effLabel, effShortCode } from "@/modules/hr/badges";
import { PAYMENT_MODE_LABELS, WEEKDAYS } from "@/modules/hr/types";
import {
  getAttendanceRegister,
  getDuesReport,
  getEmployeeAttendanceReport,
  getLeaveSummary,
  getSalaryRegister,
  type AttendanceRegister,
} from "@/modules/hr/reports";
import type { EffectiveStatus } from "@/modules/hr/queries";
import { REPORT_KEYS, type ReportKey } from "@/app/(app)/hr/reports/report-keys";

const FILL = {
  presentFull: "FFC6EFCE",
  half: "FFFFEB9C",
  absent: "FFFFC7CE",
  weeklyOff: "FFD9D9D9",
  holiday: "FFBDD7EE",
  notEmployed: "FFEDEDED",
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

function weekdayInitial(iso: string) {
  const [y, m, d] = iso.split("-").map(Number);
  return WEEKDAYS[new Date(y, m - 1, d).getDay()].slice(0, 2);
}

const solid = (argb: string): ExcelJS.Fill => ({ type: "pattern", pattern: "solid", fgColor: { argb } });

function boldRow(row: ExcelJS.Row) {
  row.font = { bold: true };
}

const TOTAL_HEADS = ["P", "½", "A", "Leave", "LWP", "WO", "H", "Un", "Unpaid", "Att %"];

function addRegisterSheet(workbook: ExcelJS.Workbook, reg: AttendanceRegister) {
  const sheet = workbook.addWorksheet(`Attendance ${monthLabel(reg.month)}`);
  sheet.columns = [
    { header: "Employee", width: 20 },
    ...reg.dates.map((d) => ({ header: `${Number(d.slice(-2))} ${weekdayInitial(d)}`, width: 5 })),
    ...TOTAL_HEADS.map((h) => ({ header: h, width: h === "Unpaid" ? 8 : 6 })),
  ];
  boldRow(sheet.getRow(1));
  sheet.views = [{ state: "frozen", xSplit: 1, ySplit: 1 }];

  for (const r of reg.rows) {
    const t = r.totals;
    const excelRow = sheet.addRow([
      r.employeeName,
      ...r.days.map((d) => (d.employed ? effShortCode(d.eff) : "")),
      t.present, t.half, t.absent, t.paidLeave, t.lwp, t.weeklyOff, t.holiday, t.unmarked, t.unpaidDays,
      t.attendancePct === null ? "" : Math.round(t.attendancePct * 10) / 10,
    ]);
    r.days.forEach((d, i) => {
      const fill = d.employed ? fillFor(d.eff) : FILL.notEmployed;
      if (fill) excelRow.getCell(i + 2).fill = solid(fill);
    });
  }

  boldRow(sheet.addRow(["Present (day)", ...reg.footer.map((f) => f.present || ""), ...Object.values(reg.sum)]));
  boldRow(sheet.addRow(["Absent (day)", ...reg.footer.map((f) => f.absent || "")]));

  sheet.addRow([]);
  boldRow(sheet.addRow(["Legend"]));
  const legend: [string, string | undefined, string][] = [
    ["P", FILL.presentFull, "Present (full day)"],
    ["½M / ½A / HD", FILL.half, "Half day"],
    ["A", FILL.absent, "Absent"],
    ["SL, ML, PL, AL, PUJ, BRV", LEAVE_FILL.SL, "Paid leave (one colour per type)"],
    ["LWP", LEAVE_FILL.LWP, "Leave without pay"],
    ["H", FILL.holiday, "Holiday"],
    ["WO", FILL.weeklyOff, "Weekly off"],
    ["", FILL.notEmployed, "Not employed on this day"],
    ["", undefined, "Blank — attendance not marked"],
  ];
  for (const [code, fill, text] of legend) {
    const row = sheet.addRow([code, text]);
    if (fill) row.getCell(1).fill = solid(fill);
  }
  sheet.addRow(["Att % = (P + ½ × half days) ÷ working days (employed days that aren't a holiday or weekly off). Unpaid = days the salary deducts."]);
  return sheet;
}

function addSalarySummarySheet(workbook: ExcelJS.Workbook, label: string, salaries: Awaited<ReturnType<typeof computeSalaryForMonthAll>>) {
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
  boldRow(salSheet.getRow(1));
  for (const computed of salaries) {
    salSheet.addRow([
      computed.employeeName,
      computed.basicSalary,
      computed.workingDays,
      Math.round(computed.perDay * 100) / 100,
      computed.unpaidDays,
      computed.deductions,
      computed.phoneRecharge,
      computed.netSalary,
    ]);
  }
}

function xlsx(buffer: ExcelJS.Buffer, filename: string) {
  return new Response(buffer, {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="${filename}"`,
    },
  });
}

const MONTH_RE = /^\d{4}-\d{2}$/;
const YEAR_RE = /^\d{4}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export async function GET(req: Request) {
  try {
    await requireCapability("hr");
  } catch (e) {
    return new Response(e instanceof Error ? e.message : "Forbidden", { status: 403 });
  }

  const sp = new URL(req.url).searchParams;
  const today = localDateISO();
  const rawReport = sp.get("report");
  const workbook = new ExcelJS.Workbook();

  // No ?report= -> the original attendance + salary workbook.
  if (!rawReport) {
    const monthISO = sp.get("month");
    if (!monthISO || !MONTH_RE.test(monthISO)) return new Response("Provide ?month=YYYY-MM", { status: 400 });
    // One batch salary computation for everyone (the old loop ran four queries per employee).
    const [reg, salaries] = await Promise.all([getAttendanceRegister(monthISO), computeSalaryForMonthAll(monthISO)]);
    addRegisterSheet(workbook, reg);
    addSalarySummarySheet(workbook, monthLabel(monthISO), salaries);
    return xlsx(await workbook.xlsx.writeBuffer(), `hr-${monthISO}.xlsx`);
  }

  if (!REPORT_KEYS.includes(rawReport as ReportKey)) return new Response(`Unknown report. Use one of: ${REPORT_KEYS.join(", ")}`, { status: 400 });
  const report = rawReport as ReportKey;

  const month = sp.get("month") && MONTH_RE.test(sp.get("month")!) ? sp.get("month")! : today.slice(0, 7);
  const year = sp.get("year") && YEAR_RE.test(sp.get("year")!) ? sp.get("year")! : today.slice(0, 4);
  const from = sp.get("from") && DATE_RE.test(sp.get("from")!) ? sp.get("from")! : `${month}-01`;
  const to = sp.get("to") && DATE_RE.test(sp.get("to")!) ? sp.get("to")! : today;

  if (report === "register") {
    addRegisterSheet(workbook, await getAttendanceRegister(month));
    return xlsx(await workbook.xlsx.writeBuffer(), `hr-attendance-register-${month}.xlsx`);
  }

  if (report === "employee") {
    const id = sp.get("employee") ?? "";
    const data = await getEmployeeAttendanceReport(id, from <= to ? from : to, from <= to ? to : from);
    if (!data) return new Response("Unknown employee", { status: 404 });
    const sheet = workbook.addWorksheet(data.employeeName.slice(0, 31));
    sheet.columns = [
      { header: "Date", width: 12 },
      { header: "Day", width: 6 },
      { header: "Status", width: 26 },
      { header: "Shift", width: 11 },
      { header: "Notes", width: 40 },
    ];
    boldRow(sheet.getRow(1));
    for (const d of data.days) {
      const row = sheet.addRow([
        d.date,
        weekdayInitial(d.date),
        d.employed ? effLabel(d.eff).text : "Not employed",
        d.employed && d.eff.kind === "marked" && d.eff.shift ? d.eff.shift : "",
        d.notes,
      ]);
      const fill = d.employed ? fillFor(d.eff) : FILL.notEmployed;
      if (fill) row.getCell(3).fill = solid(fill);
    }
    const t = data.totals;
    sheet.addRow([]);
    boldRow(sheet.addRow(["Totals", "", `Present ${t.present}, half ${t.half}, absent ${t.absent}`]));
    sheet.addRow(["", "", `Paid leave ${t.paidLeave}, LWP ${t.lwp}, unmarked ${t.unmarked}`]);
    sheet.addRow(["", "", `Unpaid days ${t.unpaidDays}, attendance ${t.attendancePct === null ? "–" : Math.round(t.attendancePct) + "%"}`]);
    return xlsx(await workbook.xlsx.writeBuffer(), `hr-attendance-${data.employeeId}-${data.from}-to-${data.to}.xlsx`);
  }

  if (report === "salary") {
    const data = await getSalaryRegister(month, today);
    const sheet = workbook.addWorksheet(`Salary register ${monthLabel(month)}`);
    sheet.columns = [
      { header: "Employee", width: 22 },
      { header: "Unpaid days", width: 12 },
      { header: "Gross", width: 12 },
      { header: "Deductions", width: 12 },
      { header: "Calculated net", width: 14 },
      { header: "Advance recovered", width: 17 },
      { header: "Recorded net", width: 14 },
      { header: "Paid", width: 12 },
      { header: "Balance", width: 12 },
      { header: "Status", width: 14 },
      { header: "Note", width: 34 },
    ];
    boldRow(sheet.getRow(1));
    for (const r of data.rows) {
      sheet.addRow([
        r.employeeName, r.unpaidDays, r.gross, r.deductions, r.calcNet, r.advanceRecovered,
        r.recordedNet ?? "", r.status === "unrecorded" ? "" : r.paid, r.status === "unrecorded" ? "" : r.balance,
        r.status,
        r.drift !== 0 ? `Differs from today's calculation by ${Math.abs(r.drift)}` : "",
      ]);
    }
    const t = data.totals;
    boldRow(sheet.addRow(["Total", "", t.gross, t.deductions, t.calcNet, t.advanceRecovered, t.recordedNet, t.paid, t.balance]));
    return xlsx(await workbook.xlsx.writeBuffer(), `hr-salary-register-${month}.xlsx`);
  }

  if (report === "leaves") {
    const data = await getLeaveSummary(year);
    const sheet = workbook.addWorksheet(`Leave ${year}`);
    sheet.columns = [
      { header: "Employee", width: 22 },
      ...data.types.map((t) => ({ header: t.quota === null ? t.code : `${t.code} (quota ${t.quota})`, width: 14 })),
      { header: "Total", width: 10 },
    ];
    boldRow(sheet.getRow(1));
    for (const r of data.rows) {
      const row = sheet.addRow([r.employeeName, ...data.types.map((t) => r.byType[t.code]), r.total]);
      data.types.forEach((t, i) => {
        if (r.over.includes(t.code)) row.getCell(i + 2).fill = solid(FILL.absent);
      });
    }
    boldRow(sheet.addRow(["Total", ...data.types.map((t) => data.typeTotals[t.code]), data.grandTotal]));
    sheet.addRow([]);
    sheet.addRow(["Approved leave only. Red cells are over the yearly quota."]);
    return xlsx(await workbook.xlsx.writeBuffer(), `hr-leave-summary-${year}.xlsx`);
  }

  // dues
  const data = await getDuesReport(today, from, to);
  const dues = workbook.addWorksheet("Outstanding");
  dues.columns = [
    { header: "Employee", width: 22 },
    { header: "Month", width: 10 },
    { header: "Due date", width: 12 },
    { header: "Days overdue", width: 13 },
    { header: "Balance", width: 12 },
    { header: "Age bucket", width: 22 },
  ];
  boldRow(dues.getRow(1));
  const bucketLabel = new Map<string, string>(data.buckets.map((b) => [b.key, b.label]));
  for (const r of data.rows) {
    dues.addRow([r.employeeName, r.workMonth, r.dueDate ?? "", r.daysOverdue, r.balance, bucketLabel.get(r.bucket) ?? ""]);
  }
  boldRow(dues.addRow(["Total outstanding", "", "", "", data.outstandingTotal]));
  dues.addRow([]);
  boldRow(dues.addRow(["Age bucket", "Count", "", "", "Amount"]));
  for (const b of data.buckets) dues.addRow([b.label, b.count, "", "", b.amount]);

  const paid = workbook.addWorksheet("Payments made");
  paid.columns = [
    { header: `Mode (${from} to ${to})`, width: 26 },
    { header: "Payments", width: 12 },
    { header: "Amount", width: 14 },
  ];
  boldRow(paid.getRow(1));
  for (const m of data.byMode) paid.addRow([PAYMENT_MODE_LABELS[m.mode], m.count, m.amount]);
  boldRow(paid.addRow(["Total (voided excluded)", data.paidCount, data.paidTotal]));
  return xlsx(await workbook.xlsx.writeBuffer(), `hr-dues-${from}-to-${to}.xlsx`);
}
