import { requireCapability } from "@/lib/session";
import { getEmployeeList, getActiveUsers, getOutstandingPayments } from "@/modules/hr/queries";
import { EmployeesView } from "./employees-view";

export default async function HrEmployeesPage() {
  await requireCapability("hr");
  const [employees, users, outstanding] = await Promise.all([getEmployeeList(), getActiveUsers(), getOutstandingPayments()]);
  const owedByEmployee: Record<string, number> = {};
  for (const p of outstanding) owedByEmployee[p.employeeId] = (owedByEmployee[p.employeeId] ?? 0) + p.balance;
  return <EmployeesView employees={employees} users={users} owedByEmployee={owedByEmployee} />;
}
