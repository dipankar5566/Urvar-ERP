import { requireCapability } from "@/lib/session";
import { localDateISO } from "@/lib/dates";
import { getEmployeeList, getHolidays, getHolidayYears, getLeaves } from "@/modules/hr/queries";
import { LeavesView } from "./leaves-view";

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export default async function HrLeavesPage(props: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireCapability("hr");
  const sp = await props.searchParams;
  const thisYear = localDateISO().slice(0, 4);
  const asked = one(sp.year) ?? "";
  const year = asked === "all" || /^\d{4}$/.test(asked) ? asked : thisYear;
  const [employees, leaves, holidays, years] = await Promise.all([
    getEmployeeList(),
    getLeaves(),
    getHolidays(year === "all" ? undefined : year),
    getHolidayYears(),
  ]);
  // The filter always offers the current year and the one being viewed, even
  // when no holiday has been entered for them yet.
  const yearOptions = [...new Set([...years, thisYear, ...(year === "all" ? [] : [year])])].sort();
  return (
    <LeavesView
      employees={employees.map((e) => ({ id: e.id, name: e.name }))}
      leaves={leaves}
      holidays={holidays}
      year={year}
      yearOptions={yearOptions}
    />
  );
}
