import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { KpiCard } from "@/components/kpi-card";
import { fmtMoney } from "@/lib/format";
import type { Role } from "@/lib/permissions";
import { AGEING_BUCKET_KEYS, AGEING_BUCKET_LABELS } from "@/lib/accounting/financial-reports";
import type { AgeingTotals } from "@/lib/accounting/ageing-totals";
import { getFinanceKpis } from "@/modules/dashboard/finance";
import { drillQuery, type Period } from "@/modules/dashboard/period";
import { canSee } from "@/modules/dashboard/sections";
import { SectionHeading } from "./section-heading";

function AgeingCard({ title, href, totals }: { title: string; href: string; totals: AgeingTotals }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">{title}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="grid grid-cols-5 gap-2 text-center">
          {AGEING_BUCKET_KEYS.map((k) => (
            <div key={k}>
              <div className="text-[11px] text-muted-foreground">{AGEING_BUCKET_LABELS[k]}</div>
              <div className="font-mono text-sm">{fmtMoney(totals.buckets[k].toNumber())}</div>
            </div>
          ))}
        </div>
        {totals.top5.length > 0 && (
          <ul className="space-y-1 border-t pt-2 text-sm">
            {totals.top5.map((p) => (
              <li key={p.partyId} className="flex items-center justify-between gap-2">
                <span className="truncate">{p.partyName}</span>
                <span className="font-mono text-muted-foreground">{fmtMoney(p.outstanding.toNumber())}</span>
              </li>
            ))}
          </ul>
        )}
        <a href={href} className="block text-xs text-muted-foreground hover:text-foreground">
          {totals.overdueCount} overdue · {fmtMoney(totals.overdue.toNumber())} past due
        </a>
      </CardContent>
    </Card>
  );
}

export async function FinanceSection({ period, role }: { period: Period; role: Role }) {
  if (!canSee(role, "finance")) return null;
  const kpis = await getFinanceKpis(period.current, period.previous);

  return (
    <section className="space-y-4">
      <SectionHeading title="Cash & Receivables" href="/accounting/reports" linkLabel="Reports" />

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <KpiCard
          label="Revenue"
          value={fmtMoney(kpis.revenueCur.toNumber())}
          delta={{ current: kpis.revenueCur.toNumber(), previous: kpis.revenuePrev.toNumber() }}
          hint="vs previous period"
          href="/accounting/reports?report=profit-and-loss"
        />
        <KpiCard
          label="Net profit"
          value={fmtMoney(kpis.netProfitCur.toNumber())}
          delta={{ current: kpis.netProfitCur.toNumber(), previous: kpis.netProfitPrev.toNumber() }}
          hint="vs previous period"
          href="/accounting/reports?report=profit-and-loss"
        />
        <KpiCard
          label="Cash & bank"
          value={fmtMoney(kpis.cash.plus(kpis.bank).toNumber())}
          hint="right now"
          href="/accounting/reports?report=cash-flow"
        />
        <KpiCard
          label="Collections"
          value={fmtMoney(kpis.collectionsCur.toNumber())}
          delta={{ current: kpis.collectionsCur.toNumber(), previous: kpis.collectionsPrev.toNumber() }}
          hint="receipts posted, vs previous period"
          href={`/accounting/receipts${drillQuery(period)}`}
        />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <AgeingCard title="Receivables" href="/accounting/reports?report=sales-aging" totals={kpis.receivables} />
        <AgeingCard title="Payables" href="/accounting/reports?report=purchase-aging" totals={kpis.payables} />
      </div>
    </section>
  );
}
