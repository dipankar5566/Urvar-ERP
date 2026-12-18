import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { KpiCard } from "@/components/kpi-card";
import { Funnel } from "@/components/funnel";
import { RankedBars } from "@/components/ranked-bars";
import { fmtMoney, fmtQty } from "@/lib/format";
import type { Role } from "@/lib/permissions";
import { LEAD_STATUS_LABELS } from "@/modules/sales/badges";
import {
  getOpenPipeline,
  getOrderValueTrend,
  getSalesFunnel,
  getSalesKpis,
  getTopCustomers,
  getTopProducts,
} from "@/modules/dashboard/sales";
import { drillQuery, trendSpan, type Period } from "@/modules/dashboard/period";
import { canSee } from "@/modules/dashboard/sections";
import { OrderValueTrendCard } from "../order-value-trend-card";
import { SectionHeading } from "./section-heading";

export async function SalesSection({ period, role }: { period: Period; role: Role }) {
  if (!canSee(role, "sales")) return null;
  const span = trendSpan(period);
  const ordersHref = `/orders${drillQuery(period)}`;
  const [kpis, pipeline, trend, funnel, topCustomers, topProducts] = await Promise.all([
    getSalesKpis(period.current, period.previous),
    getOpenPipeline(),
    getOrderValueTrend(span),
    getSalesFunnel(period.current),
    getTopCustomers(period.current),
    getTopProducts(period.current),
  ]);

  return (
    <section className="space-y-4">
      <SectionHeading title="Sales & Pipeline" href="/sales" linkLabel="Sales" />

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <KpiCard
          label="New leads"
          value={fmtQty(kpis.newLeadsCur)}
          delta={{ current: kpis.newLeadsCur, previous: kpis.newLeadsPrev }}
          hint="vs previous period"
          href="/sales?tab=leads"
        />
        <KpiCard
          label="Won leads"
          value={fmtQty(kpis.wonLeadsCur)}
          delta={{ current: kpis.wonLeadsCur, previous: kpis.wonLeadsPrev }}
          hint="vs previous period"
          href="/sales?tab=leads&status=WON"
        />
        <KpiCard
          label="Quotations sent"
          value={fmtMoney(kpis.quotationsSentValueCur.toNumber())}
          delta={{ current: kpis.quotationsSentValueCur.toNumber(), previous: kpis.quotationsSentValuePrev.toNumber() }}
          hint="value, vs previous period"
          href="/quotations?status=SENT"
        />
        <KpiCard
          label="Orders booked"
          value={fmtMoney(kpis.ordersBookedValueCur.toNumber())}
          delta={{ current: kpis.ordersBookedValueCur.toNumber(), previous: kpis.ordersBookedValuePrev.toNumber() }}
          hint={`${fmtQty(kpis.ordersBookedCountCur)} orders`}
          href={ordersHref}
        />
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Sales funnel</CardTitle>
          <p className="text-xs text-muted-foreground">
            Activity in the selected period, not one group of leads followed through. A later step can exceed an earlier one.
          </p>
        </CardHeader>
        <CardContent>
          <Funnel
            steps={[
              { label: "Leads", value: funnel.leads },
              { label: "Quotations sent", value: funnel.quotationsSent },
              { label: "Orders booked", value: funnel.ordersBooked },
              { label: "Invoiced", value: funnel.invoiced },
              { label: "Delivered", value: funnel.delivered },
            ]}
          />
        </CardContent>
      </Card>

      <div className="grid gap-3 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Top customers</CardTitle>
            <p className="text-xs text-muted-foreground">By order value booked in the period.</p>
          </CardHeader>
          <CardContent>
            <RankedBars
              items={topCustomers.map((c) => ({ key: c.id, name: c.name, value: c.value, display: fmtMoney(c.value) }))}
              empty="No orders booked in this period."
            />
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Top products</CardTitle>
            <p className="text-xs text-muted-foreground">By order line value booked in the period.</p>
          </CardHeader>
          <CardContent>
            <RankedBars
              items={topProducts.map((p) => ({ key: p.name, name: p.name, value: p.value, display: fmtMoney(p.value) }))}
              empty="No orders booked in this period."
            />
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Open Pipeline</CardTitle>
        </CardHeader>
        <CardContent>
          {pipeline.length === 0 ? (
            <p className="text-sm text-muted-foreground">No open leads right now.</p>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Status</TableHead>
                    <TableHead className="text-right">Leads</TableHead>
                    <TableHead className="text-right">Estimated value</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {pipeline.map((p) => (
                    <TableRow key={p.status}>
                      <TableCell className="font-medium">{LEAD_STATUS_LABELS[p.status] ?? p.status}</TableCell>
                      <TableCell className="text-right font-mono">{fmtQty(p.count)}</TableCell>
                      <TableCell className="text-right font-mono">{fmtMoney(p.value.toNumber())}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>

      <OrderValueTrendCard trend={trend} from={span.from} to={span.to} />
    </section>
  );
}
