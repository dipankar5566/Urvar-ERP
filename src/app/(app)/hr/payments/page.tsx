import { requireCapability } from "@/lib/session";
import { localDateISO } from "@/lib/dates";
import {
  getPayrollSheet,
  getOutstandingPayments,
  getInstalments,
  countInstalments,
  getEmployeeList,
  getAdvances,
  countAdvances,
  type InstalmentFilters,
} from "@/modules/hr/queries";
import { PAYMENT_MODES, type PaymentMode } from "@/modules/hr/types";
import { PaymentsView } from "./payments-view";

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const MONTH_RE = /^\d{4}-\d{2}$/;

function previousMonth(): string {
  const [y, m] = localDateISO().split("-").map(Number);
  const d = new Date(y, m - 2, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

export default async function HrPaymentsPage(props: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireCapability("hr");
  const sp = await props.searchParams;

  // Payroll sheet month defaults to last month — salary is only ever
  // recorded for a completed month.
  const month = MONTH_RE.test(one(sp.month) ?? "") ? one(sp.month)! : previousMonth();
  const mode = one(sp.mode);
  const filters: InstalmentFilters = {
    employeeId: one(sp.emp) || undefined,
    workMonth: MONTH_RE.test(one(sp.ledgerMonth) ?? "") ? one(sp.ledgerMonth) : undefined,
    mode: PAYMENT_MODES.includes(mode as PaymentMode) ? (mode as PaymentMode) : undefined,
  };
  const limit = Math.min(Math.max(Number(one(sp.limit)) || 50, 1), 2000);

  const advLimit = Math.min(Math.max(Number(one(sp.advLimit)) || 25, 1), 1000);

  const [sheet, outstanding, instalments, instalmentCount, employees, advances, advanceCount] = await Promise.all([
    getPayrollSheet(month),
    getOutstandingPayments(),
    getInstalments(filters, limit),
    countInstalments(filters),
    getEmployeeList(),
    getAdvances({}, advLimit),
    countAdvances({}),
  ]);

  return (
    <PaymentsView
      month={month}
      maxMonth={previousMonth()}
      today={localDateISO()}
      sheet={sheet}
      outstanding={outstanding}
      instalments={instalments}
      instalmentCount={instalmentCount}
      limit={limit}
      filters={filters}
      employees={employees.map((e) => ({ id: e.id, name: e.name }))}
      advances={advances}
      advanceCount={advanceCount}
      advLimit={advLimit}
    />
  );
}
