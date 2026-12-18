import Link from "next/link";
import { redirect } from "next/navigation";
import { requireCapability } from "@/lib/session";
import { localDateISO } from "@/lib/dates";
import { fmtMoney, fmtQty } from "@/lib/format";
import { KpiCard } from "@/components/kpi-card";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { getHrKpis } from "@/modules/dashboard/hr";
import { parsePeriod } from "@/modules/dashboard/period";
import { getOutstandingPayments } from "@/modules/hr/queries";
import { HrPageHeader } from "./hr-shared";

// The old single-page HR screen used ?tab=…; keep those links (bookmarks,
// older dashboard drill-downs) working by sending them to the new sub-page.
const LEGACY_TABS: Record<string, string> = {
  employees: "/hr/employees",
  attendance: "/hr/attendance",
  leaves: "/hr/leaves",
  holidays: "/hr/leaves",
  payroll: "/hr/payments",
  reports: "/hr/reports",
  settings: "/hr/settings",
};

export default async function HrOverviewPage(props: PageProps<"/hr">) {
  await requireCapability("hr");
  const sp = await props.searchParams;
  const tab = Array.isArray(sp.tab) ? sp.tab[0] : sp.tab;
  if (tab && LEGACY_TABS[tab]) redirect(LEGACY_TABS[tab]);

  const today = localDateISO();
  const period = parsePeriod({ range: "month" }, today);
  const [kpis, outstanding] = await Promise.all([
    getHrKpis(period.current, period.previous, today),
    getOutstandingPayments(),
  ]);
  const overdue = outstanding.filter((p) => p.dueDate && p.dueDate < today);
  const unmarkedToday = kpis.headcount - kpis.presentToday - kpis.absentToday - kpis.onLeaveToday;

  return (
    <div className="space-y-6">
      <HrPageHeader title="HR" description="Today at a glance. Use the HR section of the sidebar for each area." />
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <KpiCard label="Headcount" value={fmtQty(kpis.headcount)} hint="employees" href="/hr/employees" />
        <KpiCard
          label="Present today"
          value={fmtQty(kpis.presentToday)}
          hint={`${fmtQty(kpis.absentToday)} absent · ${fmtQty(kpis.onLeaveToday)} on leave · ${fmtQty(Math.max(0, unmarkedToday))} other`}
          href="/hr/attendance"
        />
        <KpiCard
          label="Salary owed"
          value={fmtMoney(kpis.salaryDues)}
          tone={kpis.salaryDuesOverdueCount > 0 ? "danger" : kpis.salaryDues > 0 ? "warning" : "default"}
          hint={`${fmtQty(kpis.salaryDuesOverdueCount)} overdue`}
          href="/hr/payments"
        />
        <KpiCard
          label="Paid this month"
          value={fmtMoney(kpis.payrollPaidCur)}
          hint={`last month ${fmtMoney(kpis.payrollPaidPrev)}`}
          href="/hr/payments"
        />
      </div>

      {overdue.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-destructive">Overdue salary balances</CardTitle>
          </CardHeader>
          <CardContent className="space-y-1 text-sm">
            {overdue.map((p) => (
              <div key={p.id} className="flex flex-wrap justify-between gap-2">
                <Link href={`/hr/employees/${p.employeeId}?tab=payments`} className="hover:underline">
                  {p.employeeName} — {p.workMonth}
                </Link>
                <span className="tabular-nums">
                  {fmtMoney(p.balance)} <span className="text-muted-foreground">due {p.dueDate}</span>
                </span>
              </div>
            ))}
            <Link href="/hr/payments" className="inline-block pt-2 text-sm underline">
              Pay on Salary & Payments
            </Link>
          </CardContent>
        </Card>
      )}

      {kpis.pendingLeaveRequests > 0 && (
        <p className="text-sm">
          <Link href="/hr/leaves" className="underline">
            {kpis.pendingLeaveRequests} leave request{kpis.pendingLeaveRequests === 1 ? "" : "s"} pending
          </Link>
        </p>
      )}
    </div>
  );
}
