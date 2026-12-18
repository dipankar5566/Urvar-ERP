import { requireCapability } from "@/lib/session";
import { getEmployeeList, getHolidays, getLeaves } from "@/modules/hr/queries";
import { LeavesView } from "./leaves-view";

export default async function HrLeavesPage() {
  await requireCapability("hr");
  const [employees, leaves, holidays] = await Promise.all([getEmployeeList(), getLeaves(), getHolidays()]);
  return <LeavesView employees={employees.map((e) => ({ id: e.id, name: e.name }))} leaves={leaves} holidays={holidays} />;
}
