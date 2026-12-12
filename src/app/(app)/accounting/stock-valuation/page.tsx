// Phase 4e (unification roadmap) — Periodic stock valuation.
import Link from "next/link";
import { requireCapability } from "@/lib/session";
import { getStockValuations, getLinkableFinancialPeriods, getValuableProducts } from "@/modules/accounting/queries";
import { STOCK_VALUATION_STATUS_VARIANT } from "@/modules/accounting/badges";
import { formatInr } from "@/lib/accounting/money";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { NewStockValuationDialog } from "./stock-valuation-actions";

export default async function StockValuationPage() {
  await requireCapability("accounts");
  const [valuations, periods, products] = await Promise.all([getStockValuations(), getLinkableFinancialPeriods(), getValuableProducts()]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h1 className="text-2xl font-semibold">Stock Valuation</h1>
          <p className="text-sm text-muted-foreground">{valuations.length === 0 ? "No closing-stock valuations yet." : `${valuations.length} valuation${valuations.length === 1 ? "" : "s"}.`}</p>
        </div>
        <NewStockValuationDialog periods={periods} products={products} />
      </div>

      {valuations.length === 0 ? (
        <Card>
          <CardContent className="py-12 text-center text-sm text-muted-foreground">Create a closing-stock valuation to get started.</CardContent>
        </Card>
      ) : (
        <Card>
          <CardContent className="p-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Period</TableHead>
                  <TableHead>Date</TableHead>
                  <TableHead className="text-right">Total Value</TableHead>
                  <TableHead>Status</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {valuations.map((v) => (
                  <TableRow key={v.valuation.id}>
                    <TableCell>
                      <Link href={`/accounting/stock-valuation/${v.valuation.id}`} className="underline">
                        {v.periodLabel}
                      </Link>
                    </TableCell>
                    <TableCell className="text-xs text-muted-foreground">{new Date(v.valuation.valuationDate).toLocaleDateString("en-IN")}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatInr(v.valuation.totalValue)}</TableCell>
                    <TableCell>
                      <Badge variant={STOCK_VALUATION_STATUS_VARIANT[v.valuation.status] ?? "secondary"}>{v.valuation.status}</Badge>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
