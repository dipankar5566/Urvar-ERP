import { requireCapability } from "@/lib/session";
import { localDateISO } from "@/lib/dates";
import { getEmployeeList } from "@/modules/hr/queries";
import {
  getAttendanceRegister,
  getDuesReport,
  getEmployeeAttendanceReport,
  getLeaveSummary,
  getSalaryRegister,
} from "@/modules/hr/reports";
import { ReportsView, type ReportData } from "./reports-view";
import { REPORT_KEYS, type ReportKey } from "./report-keys";

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const MONTH_RE = /^\d{4}-\d{2}$/;
const YEAR_RE = /^\d{4}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export default async function HrReportsPage(props: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireCapability("hr");
  const sp = await props.searchParams;
  const today = localDateISO();

  const rawReport = one(sp.report);
  const report: ReportKey = REPORT_KEYS.includes(rawReport as ReportKey) ? (rawReport as ReportKey) : "register";
  const month = MONTH_RE.test(one(sp.month) ?? "") ? one(sp.month)! : today.slice(0, 7);
  const year = YEAR_RE.test(one(sp.year) ?? "") ? one(sp.year)! : today.slice(0, 4);
  const from = DATE_RE.test(one(sp.from) ?? "") ? one(sp.from)! : `${month}-01`;
  const to = DATE_RE.test(one(sp.to) ?? "") ? one(sp.to)! : today;

  const employeeList = (await getEmployeeList()).map((e) => ({ id: e.id, name: e.name }));
  const employeeId = employeeList.find((e) => e.id === one(sp.employee))?.id ?? employeeList[0]?.id ?? "";

  let data: ReportData;
  switch (report) {
    case "employee":
      data = { report, value: employeeId ? await getEmployeeAttendanceReport(employeeId, from <= to ? from : to, from <= to ? to : from) : null };
      break;
    case "salary":
      data = { report, value: await getSalaryRegister(month, today) };
      break;
    case "leaves":
      data = { report, value: await getLeaveSummary(year) };
      break;
    case "dues":
      data = { report, value: await getDuesReport(today, from, to) };
      break;
    default:
      data = { report: "register", value: await getAttendanceRegister(month) };
  }

  return <ReportsView data={data} month={month} year={year} from={from} to={to} employeeId={employeeId} employees={employeeList} today={today} />;
}
