import { requireCapability } from "@/lib/session";
import { localDateISO } from "@/lib/dates";
import { getAttendanceForDate } from "@/modules/hr/queries";
import { AttendanceView } from "./attendance-view";

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export default async function HrAttendancePage(props: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireCapability("hr");
  const sp = await props.searchParams;
  const today = localDateISO();
  // Any date, read on the server — the old tab only ever had the current
  // month loaded, so picking another month showed "—" for everyone.
  const asked = one(sp.date) ?? "";
  // A future date can't be marked, so it falls back to today.
  const date = DATE_RE.test(asked) && asked <= today ? asked : today;
  const rows = await getAttendanceForDate(date);
  return <AttendanceView date={date} today={today} rows={rows} />;
}
