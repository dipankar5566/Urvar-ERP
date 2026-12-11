// Phase 3e (unification roadmap) — Sales reports. Ported from
// D:\urvar-crm\src\app\(dashboard)\reports\page.tsx, scoped down: no
// territory/scope gating (every "sales" user is an admin — see
// modules/reports/queries.ts), and the Safe-Zone Classifier card is
// dropped — that's Phase 4 accounting scope (dealerTier/creditLimit
// discount-autoprocessing eligibility), not relevant yet.
import { requireCapability } from "@/lib/session";
import {
  parseReportFilters,
  getLeadsReport,
  getOrdersReport,
  getQuotationsReport,
  getRepLeaderboard,
  getRepOptions,
  getStateOptions,
} from "@/modules/reports/queries";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { CategoryBarChart } from "@/components/charts";
import { fmtMoney } from "@/lib/format";
import { LEAD_STATUS_LABELS } from "@/modules/sales/badges";
import { QUOTATION_STATUS_LABELS, ORDER_STATUS_LABELS } from "@/modules/quotations/badges";
import { ReportFiltersBar } from "./report-filters";

export default async function ReportsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  await requireCapability("sales");
  const params = await searchParams;
  const filters = parseReportFilters(params);

  const [leadsReport, ordersReport, quotationsReport, leaderboard, reps, states] = await Promise.all([
    getLeadsReport(filters),
    getOrdersReport(filters),
    getQuotationsReport(filters),
    getRepLeaderboard(filters),
    getRepOptions(),
    getStateOptions(),
  ]);

  const acceptedValue = quotationsReport.byStatus.find((s) => s.status === "ACCEPTED")?.totalValue ?? 0;

  const leadsByStatusChart = leadsReport.byStatus.map((row) => ({ name: LEAD_STATUS_LABELS[row.status] ?? row.status, value: row.count }));
  const revenueByStateChart = ordersReport.byState.map((row) => ({ name: row.state, value: row.totalValue }));

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">Reports</h1>
        <p className="text-sm text-muted-foreground">Filterable sales performance reports with CSV/Excel export.</p>
      </div>

      <ReportFiltersBar reps={reps} states={states} />

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground">Leads (pipeline value)</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold">{leadsReport.totalCount}</div>
            <p className="text-xs text-muted-foreground">{fmtMoney(leadsReport.totalValue)}</p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground">Quotations Sent Value</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold">{fmtMoney(quotationsReport.totalValue)}</div>
            <p className="text-xs text-muted-foreground">{quotationsReport.quotations.length} quotations</p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground">Quotations Accepted Value</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold">{fmtMoney(acceptedValue)}</div>
            <p className="text-xs text-muted-foreground">
              {quotationsReport.totalValue > 0 ? `${Math.round((acceptedValue / quotationsReport.totalValue) * 100)}% of sent` : "—"}
            </p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground">Order Revenue</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold">{fmtMoney(ordersReport.totalValue)}</div>
            <p className="text-xs text-muted-foreground">{ordersReport.totalCount} orders</p>
          </CardContent>
        </Card>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Leads by Status</CardTitle>
          </CardHeader>
          <CardContent>
            {leadsByStatusChart.length === 0 ? <p className="text-sm text-muted-foreground">No leads in range.</p> : <CategoryBarChart data={leadsByStatusChart} format="count" />}
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Order Revenue by State</CardTitle>
          </CardHeader>
          <CardContent>
            {revenueByStateChart.length === 0 ? (
              <p className="text-sm text-muted-foreground">No orders in range.</p>
            ) : (
              <CategoryBarChart data={revenueByStateChart} format="currency" color="var(--chart-2)" />
            )}
          </CardContent>
        </Card>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Top Products (quoted value)</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2">
            {quotationsReport.topProducts.length === 0 && <p className="text-sm text-muted-foreground">No quotations in range.</p>}
            {quotationsReport.topProducts.map((p) => (
              <div key={p.productName} className="flex items-center justify-between text-sm">
                <span className="truncate">{p.productName}</span>
                <span className="font-medium">{fmtMoney(p.totalValue)}</span>
              </div>
            ))}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Rep Leaderboard</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2">
            {leaderboard.length === 0 && <p className="text-sm text-muted-foreground">No data in range.</p>}
            {leaderboard.map((r) => (
              <div key={r.repId} className="flex items-center justify-between text-sm">
                <span>{r.repName}</span>
                <span className="flex items-center gap-2">
                  <Badge variant="secondary">{r.totalLeads} leads</Badge>
                  <Badge>{r.wonLeads} won</Badge>
                </span>
              </div>
            ))}
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Quotation Status Breakdown</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2">
          {quotationsReport.byStatus.length === 0 && <p className="text-sm text-muted-foreground">No quotations in range.</p>}
          {quotationsReport.byStatus.map((row) => (
            <div key={row.status} className="flex items-center justify-between text-sm">
              <span>{QUOTATION_STATUS_LABELS[row.status] ?? row.status}</span>
              <span className="flex items-center gap-2">
                <Badge variant="secondary">{row.count}</Badge>
                <span className="font-medium">{fmtMoney(row.totalValue)}</span>
              </span>
            </div>
          ))}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Order Status Breakdown</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2">
          {ordersReport.byStatus.length === 0 && <p className="text-sm text-muted-foreground">No orders in range.</p>}
          {ordersReport.byStatus.map((row) => (
            <div key={row.status} className="flex items-center justify-between text-sm">
              <span>{ORDER_STATUS_LABELS[row.status] ?? row.status}</span>
              <Badge variant="secondary">{row.count}</Badge>
            </div>
          ))}
        </CardContent>
      </Card>
    </div>
  );
}
