// Phase 4a (unification roadmap) — Financial Periods. Ported from
// D:\urvar-crm\src\app\(dashboard)\accounting\periods\page.tsx. "accounts"
// is admin-only in ERP (no SUPER_ADMIN-vs-admin split like CRM's own role
// model), so every "accounts" user can reopen/lock/close-books — CRM's own
// isSuperAdmin gate collapses to true for everyone here.
import { requireCapability } from "@/lib/session";
import { getFinancialPeriodsOverview } from "@/modules/accounting/queries";
import { financialYearLabel } from "@/lib/accounting/fiscal";
import { formatInr } from "@/lib/accounting/money";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { PeriodRowActions, OpenYearButton, CloseBooksButton } from "./period-actions";

const STATUS_VARIANT: Record<string, "default" | "secondary" | "outline"> = {
  OPEN: "default",
  CLOSED: "secondary",
  LOCKED: "outline",
};

export default async function PeriodsPage() {
  await requireCapability("accounts");
  const { company, years, yearCards, currentFy, nextFyOpen } = await getFinancialPeriodsOverview();

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-semibold">Financial Periods</h1>
          <p className="text-sm text-muted-foreground">{company.legalName} — a closed period refuses new postings; a locked one can never be reopened.</p>
        </div>
        {!nextFyOpen && <OpenYearButton financialYear={currentFy + 1} label={financialYearLabel(currentFy + 1, company.fyStartMonth)} />}
      </div>

      {years.length === 0 && (
        <Card>
          <CardContent className="py-12 text-center text-sm text-muted-foreground">No financial periods exist yet.</CardContent>
        </Card>
      )}

      {yearCards.map(({ year, rows, postings, netProfit, allLocked }) => (
        <Card key={year}>
          <CardContent className="p-0">
            <div className="flex items-center justify-between border-b px-4 py-3">
              <span className="text-sm font-semibold">
                FY {financialYearLabel(year, company.fyStartMonth)}
                {year === currentFy && (
                  <Badge variant="outline" className="ml-2 text-[10px]">
                    current
                  </Badge>
                )}
              </span>
              <div className="flex items-center gap-4">
                <span className="text-xs text-muted-foreground">
                  {postings} entr{postings === 1 ? "y" : "ies"} posted
                  {netProfit !== null && ` · Net ${netProfit.isNegative() ? "loss" : "profit"} ${formatInr(netProfit.abs())}`}
                </span>
                {!allLocked && <CloseBooksButton financialYear={year} label={financialYearLabel(year, company.fyStartMonth)} />}
              </div>
            </div>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-32">Period</TableHead>
                  <TableHead>Dates</TableHead>
                  <TableHead className="w-24">Status</TableHead>
                  <TableHead className="w-24 text-right">Entries</TableHead>
                  <TableHead>Closed by</TableHead>
                  <TableHead className="w-44" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((p) => (
                  <TableRow key={p.id}>
                    <TableCell className="font-medium">{p.label}</TableCell>
                    <TableCell className="text-xs text-muted-foreground">
                      {new Date(p.startDate).toLocaleDateString("en-IN")} to {new Date(p.endDate).toLocaleDateString("en-IN")}
                    </TableCell>
                    <TableCell>
                      <Badge variant={STATUS_VARIANT[p.status] ?? "secondary"}>{p.status}</Badge>
                    </TableCell>
                    <TableCell className="text-right tabular-nums text-muted-foreground">{p.entryCount || "—"}</TableCell>
                    <TableCell className="text-xs text-muted-foreground">{p.closedByName ?? "—"}</TableCell>
                    <TableCell>
                      <PeriodRowActions periodId={p.id} label={p.label} status={p.status as "OPEN" | "CLOSED" | "LOCKED"} />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      ))}
    </div>
  );
}
