import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { KpiCard } from "@/components/kpi-card";
import { fmtMoney, fmtQty } from "@/lib/format";
import { can, type Role } from "@/lib/permissions";
import { PO_STATUS_LABEL } from "@/modules/procurement/types";
import { getProcurementSummary } from "@/modules/dashboard/procurement";
import type { Period } from "@/modules/dashboard/period";
import { canSee } from "@/modules/dashboard/sections";
import { SectionHeading } from "./section-heading";

export async function ProcurementSection({ period, role }: { period: Period; role: Role }) {
  if (!canSee(role, "procurement") || !can(role, "purchasing")) return null;
  const summary = await getProcurementSummary(period.current, period.previous, period.today);
  const openTotal = summary.openByStatus.reduce((n, s) => n + s.count, 0);

  return (
    <section className="space-y-3">
      <SectionHeading title="Procurement" href="/procurement" linkLabel="Procurement" />
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <KpiCard label="Open purchase orders" value={fmtQty(openTotal)} hint="draft/approved/partial" href="/procurement" />
        <KpiCard
          label="Drafts awaiting approval"
          value={fmtQty(summary.draftsAwaitingApproval)}
          tone={summary.draftsAwaitingApproval > 0 ? "warning" : "default"}
          href="/procurement?status=draft"
        />
        <KpiCard
          label="Overdue deliveries"
          value={fmtQty(summary.overdueDeliveries)}
          tone={summary.overdueDeliveries > 0 ? "danger" : "default"}
          href="/procurement?status=overdue"
        />
        {can(role, "accounts") && (
          <KpiCard
            label="Value received"
            value={fmtMoney(summary.valueReceivedCur)}
            delta={{ current: summary.valueReceivedCur, previous: summary.valueReceivedPrev }}
            hint="vs previous period"
            href="/inventory?tab=receipts"
          />
        )}
      </div>
      {summary.openByStatus.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Open POs by status</CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="space-y-1 text-sm">
              {summary.openByStatus.map((s) => (
                <li key={s.status} className="flex items-center justify-between">
                  <span>{PO_STATUS_LABEL[s.status as keyof typeof PO_STATUS_LABEL] ?? s.status}</span>
                  <span className="font-mono">{fmtQty(s.count)}</span>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      )}
    </section>
  );
}
