import { notFound } from "next/navigation";
import { requireCapability } from "@/lib/session";
import { localDateISO } from "@/lib/dates";
import {
  getEmployeeDetail,
  getActiveUsers,
  getAttendanceGridForMonth,
  getLeaves,
  getLeaveUsage,
  getSalaryPayments,
  getInstalments,
  getAdvances,
  getOpenAdvances,
  computeSalaryForMonth,
} from "@/modules/hr/queries";
import { EmployeeDetailView } from "./employee-detail-view";

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const MONTH_RE = /^\d{4}-\d{2}$/;
const TABS = ["profile", "attendance", "leaves", "payments"] as const;

function previousMonth(today: string): string {
  const [y, m] = today.split("-").map(Number);
  const d = new Date(y, m - 2, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

export default async function HrEmployeePage(props: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireCapability("hr");
  const { id } = await props.params;
  const sp = await props.searchParams;
  const today = localDateISO();
  const month = MONTH_RE.test(one(sp.month) ?? "") ? one(sp.month)! : today.slice(0, 7);
  const tabParam = one(sp.tab);
  const tab = TABS.includes(tabParam as (typeof TABS)[number]) ? (tabParam as string) : "profile";

  const employee = await getEmployeeDetail(id);
  if (!employee) notFound();

  const lastMonth = previousMonth(today);
  const [users, grid, leaves, leaveUsage, records, instalments, advances, openAdvances] = await Promise.all([
    getActiveUsers(),
    getAttendanceGridForMonth(month, id),
    getLeaves(id),
    getLeaveUsage(id, month.slice(0, 4)),
    getSalaryPayments({ employeeId: id }),
    getInstalments({ employeeId: id }, 500),
    getAdvances({ employeeId: id }, 200),
    getOpenAdvances(id),
  ]);

  // Offer "Record salary" for last month straight from this page when it
  // isn't recorded yet and the employee had joined by then.
  const lastMonthRecorded = records.some((r) => r.workMonth === lastMonth);
  const lastMonthSalary =
    !lastMonthRecorded && employee.joinDate.slice(0, 7) <= lastMonth ? await computeSalaryForMonth(id, lastMonth) : null;

  return (
    <EmployeeDetailView
      employee={employee}
      users={users}
      tab={tab}
      month={month}
      today={today}
      days={grid[0]?.days ?? []}
      leaves={leaves}
      leaveUsage={leaveUsage}
      records={records}
      instalments={instalments}
      advances={advances}
      openAdvances={openAdvances}
      lastMonthSalary={lastMonthSalary}
    />
  );
}
