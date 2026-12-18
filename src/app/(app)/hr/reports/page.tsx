import { requireCapability } from "@/lib/session";
import { localDateISO } from "@/lib/dates";
import { getAttendanceGridForMonth } from "@/modules/hr/queries";
import { ReportsView } from "./reports-view";

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const MONTH_RE = /^\d{4}-\d{2}$/;

export default async function HrReportsPage(props: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireCapability("hr");
  const sp = await props.searchParams;
  const month = MONTH_RE.test(one(sp.month) ?? "") ? one(sp.month)! : localDateISO().slice(0, 7);
  const grid = await getAttendanceGridForMonth(month);
  return <ReportsView month={month} grid={grid} />;
}
