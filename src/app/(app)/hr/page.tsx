import { requireCapability } from "@/lib/session";
import { localDateISO } from "@/lib/dates";
import {
  getEmployees,
  getHolidays,
  getLeaves,
  getSalaryPayments,
  getHrSettings,
  getActiveUsers,
  getAttendanceGridForMonth,
} from "@/modules/hr/queries";
import { HrView } from "./hr-view";

export default async function HrPage(props: PageProps<"/hr">) {
  await requireCapability("hr");
  const sp = await props.searchParams;
  const initialTab = (Array.isArray(sp.tab) ? sp.tab[0] : sp.tab) ?? "employees";

  const monthISO = localDateISO().slice(0, 7);
  const [employees, holidays, leaves, payments, settings, users, grid] = await Promise.all([
    getEmployees(),
    getHolidays(),
    getLeaves(),
    getSalaryPayments(),
    getHrSettings(),
    getActiveUsers(),
    getAttendanceGridForMonth(monthISO),
  ]);

  return (
    <HrView
      employees={employees}
      holidays={holidays}
      leaves={leaves}
      payments={payments}
      settings={settings}
      users={users}
      grid={grid}
      monthISO={monthISO}
      initialTab={initialTab}
    />
  );
}
