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

export default async function HrPage() {
  await requireCapability("hr");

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
    />
  );
}
