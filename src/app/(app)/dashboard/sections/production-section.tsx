import { Suspense } from "react";
import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { DeltaText, KpiCard } from "@/components/kpi-card";
import { fmtPct, fmtQty } from "@/lib/format";
import type { Role } from "@/lib/permissions";
import { QC_BADGE } from "@/modules/batches/badges";
import {
  getActiveOrders,
  getMaintenanceAlerts,
  getProductionKpis,
  getProductionSummary,
  getProductionTrend,
  getRecentBatches,
} from "@/modules/dashboard/production";
import { trendSpan, type Period } from "@/modules/dashboard/period";
import { canSee } from "@/modules/dashboard/sections";
import { MaintenanceAlertsCard } from "../maintenance-alerts-card";
import { ProductionTrendCard } from "../production-trend-card";
import { SectionHeading } from "./section-heading";

async function MaintenanceCard() {
  return <MaintenanceAlertsCard alerts={await getMaintenanceAlerts()} />;
}

async function RecentBatchesCard() {
  const recent = await getRecentBatches(5);
  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between">
        <CardTitle className="text-base">Recent Batches</CardTitle>
        <Link
          href="/batches"
          className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
        >
          All batches <ArrowRight className="h-3.5 w-3.5" />
        </Link>
      </CardHeader>
      <CardContent>
        {recent.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No batches yet — complete a production order to create the first one.
          </p>
        ) : (
          <ul className="space-y-2">
            {recent.map((b) => {
              const qc = QC_BADGE[b.qcStatus];
              return (
                <li key={b.id} className="flex flex-wrap items-center gap-2 text-sm">
                  <Link href={`/batches/${b.id}`} className="font-medium text-primary hover:underline">
                    {b.batchNo}
                  </Link>
                  <span className="text-muted-foreground">
                    {b.productName} · {fmtQty(b.qtyProduced)} {b.uom} · yield {fmtPct(b.yieldPct)}
                  </span>
                  <Badge variant={qc.variant} className="ml-auto">
                    {qc.label}
                  </Badge>
                </li>
              );
            })}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

export async function ProductionSection({ period, role }: { period: Period; role: Role }) {
  if (!canSee(role, "production")) return null;
  const span = trendSpan(period);
  const [kpis, summary, trend, active] = await Promise.all([
    getProductionKpis(period.current, period.previous),
    getProductionSummary(period.current, period.previous, period.today),
    getProductionTrend(span),
    getActiveOrders(),
  ]);

  return (
    <section className="space-y-4">
      <SectionHeading title="Production" href="/production" linkLabel="All orders" />

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <KpiCard
          label="Batches produced"
          value={fmtQty(kpis.batchesCur)}
          delta={{ current: kpis.batchesCur, previous: kpis.batchesPrev }}
          hint="vs previous period"
          href="/batches"
        />
        <KpiCard
          label="Average yield"
          value={kpis.yieldCur === null ? "—" : fmtPct(kpis.yieldCur)}
          delta={
            kpis.yieldCur !== null && kpis.yieldPrev !== null
              ? { current: kpis.yieldCur, previous: kpis.yieldPrev, unit: "pts" }
              : undefined
          }
          hint="vs previous period"
          href="/batches"
        />
        <KpiCard
          label="Orders in progress"
          value={fmtQty(active.length)}
          hint="right now"
          href="/production?status=in_progress"
        />
      </div>

      {/* Per product, never summed — products have different units. */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Output by product · {period.label}</CardTitle>
        </CardHeader>
        <CardContent>
          {summary.length === 0 ? (
            <p className="text-sm text-muted-foreground">No production activity in this period.</p>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Product</TableHead>
                    <TableHead className="text-right">Today</TableHead>
                    <TableHead className="text-right">Produced</TableHead>
                    <TableHead className="text-right">vs previous</TableHead>
                    <TableHead className="text-right">Target vs Actual</TableHead>
                    <TableHead className="text-right">Avg Yield</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {summary.map((p) => {
                    const uom = p.uom ?? "";
                    const targetPct = p.periodTarget > 0 ? (p.periodQty / p.periodTarget) * 100 : null;
                    return (
                      <TableRow key={p.productId}>
                        <TableCell className="font-medium">{p.productName}</TableCell>
                        <TableCell className="text-right font-mono">
                          {fmtQty(p.todayQty)} {uom}
                        </TableCell>
                        <TableCell className="text-right font-mono">
                          {fmtQty(p.periodQty)} {uom}
                        </TableCell>
                        <TableCell className="text-right">
                          <DeltaText delta={{ current: p.periodQty, previous: p.prevQty }} />
                        </TableCell>
                        <TableCell className="text-right font-mono">
                          {targetPct === null ? (
                            <span className="text-muted-foreground">no target set</span>
                          ) : (
                            `${fmtPct(targetPct, 0)} of ${fmtQty(p.periodTarget)} ${uom}`
                          )}
                        </TableCell>
                        <TableCell className="text-right font-mono">
                          {p.avgYield === null ? <span className="text-muted-foreground">—</span> : fmtPct(p.avgYield)}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>

      <ProductionTrendCard trend={trend} from={span.from} to={span.to} />

      <div className="grid gap-4 lg:grid-cols-3">
        <Card>
          <CardHeader className="flex flex-row items-center justify-between">
            <CardTitle className="text-base">Active Production</CardTitle>
            <Link
              href="/production"
              className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
            >
              All orders <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          </CardHeader>
          <CardContent>
            {active.length === 0 ? (
              <p className="text-sm text-muted-foreground">No orders in progress.</p>
            ) : (
              <ul className="space-y-3">
                {active.map((o) => (
                  <li key={o.id} className="flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <Link href={`/production/${o.id}`} className="font-medium text-primary hover:underline">
                        {o.orderNo}
                      </Link>
                      <div className="truncate text-sm text-muted-foreground">
                        {o.productName} · {fmtQty(o.targetQty)} {o.uom} · {o.supervisorName}
                      </div>
                    </div>
                    <Badge variant="default" className="shrink-0">
                      {o.currentStage ?? "—"}
                    </Badge>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>

        <Suspense fallback={<div className="h-40 animate-pulse rounded-xl bg-muted" />}>
          <MaintenanceCard />
        </Suspense>
        <Suspense fallback={<div className="h-40 animate-pulse rounded-xl bg-muted" />}>
          <RecentBatchesCard />
        </Suspense>
      </div>
    </section>
  );
}
