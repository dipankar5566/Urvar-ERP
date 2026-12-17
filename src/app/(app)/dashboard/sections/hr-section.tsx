import { KpiCard } from "@/components/kpi-card";
import { fmtMoney, fmtQty } from "@/lib/format";
import type { Role } from "@/lib/permissions";
import { getHrKpis } from "@/modules/dashboard/hr";
import type { Period } from "@/modules/dashboard/period";
import { canSee } from "@/modules/dashboard/sections";
import { SectionHeading } from "./section-heading";

export async function HrSection({ period, role }: { period: Period; role: Role }) {
  if (!canSee(role, "hr")) return null;
  const kpis = await getHrKpis(period.current, period.previous, period.today);

  return (
    <section className="space-y-3">
      <SectionHeading title="HR" href="/hr" linkLabel="HR" />
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <KpiCard label="Headcount" value={fmtQty(kpis.headcount)} hint="employees" href="/hr" />
        <KpiCard
          label="Present today"
          value={fmtQty(kpis.presentToday)}
          hint={`${fmtQty(kpis.absentToday)} absent · ${fmtQty(kpis.onLeaveToday)} on leave`}
          href="/hr?tab=attendance"
        />
        <KpiCard
          label="Pending leave requests"
          value={fmtQty(kpis.pendingLeaveRequests)}
          tone={kpis.pendingLeaveRequests > 0 ? "warning" : "default"}
          hint="awaiting approval"
          href="/hr?tab=leaves"
        />
        <KpiCard
          label="Salary dues"
          value={fmtMoney(kpis.salaryDues)}
          tone={kpis.salaryDuesOverdueCount > 0 ? "danger" : "default"}
          hint={`${fmtQty(kpis.salaryDuesOverdueCount)} overdue`}
          href="/hr?tab=payroll"
        />
      </div>
      <p className="text-xs text-muted-foreground">
        Payroll paid this period: {fmtMoney(kpis.payrollPaidCur)} (previous period: {fmtMoney(kpis.payrollPaidPrev)})
      </p>
    </section>
  );
}
