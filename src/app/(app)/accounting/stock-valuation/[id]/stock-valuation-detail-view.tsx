"use client";

// Phase 4e (unification roadmap) — Stock valuation detail.
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatInr } from "@/lib/accounting/money";
import { STOCK_VALUATION_STATUS_VARIANT } from "@/modules/accounting/badges";
import type { StockValuationDetail } from "@/modules/accounting/queries";
import { PostValuationButton, DeleteDraftButton, CancelValuationButton } from "./stock-valuation-detail-actions";

export function StockValuationDetailView({ detail }: { detail: StockValuationDetail }) {
  const { valuation, periodLabel, lines } = detail;
  const isDraft = valuation.status === "DRAFT";
  const isPosted = valuation.status === "POSTED";

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <Link href="/accounting/stock-valuation" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="size-4" /> Back to Stock Valuation
      </Link>

      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h1 className="text-2xl font-semibold">{periodLabel}</h1>
          <p className="text-sm text-muted-foreground">{new Date(valuation.valuationDate).toLocaleDateString("en-IN")}</p>
        </div>
        <div className="flex items-center gap-2">
          <Badge variant={STOCK_VALUATION_STATUS_VARIANT[valuation.status] ?? "secondary"}>{valuation.status}</Badge>
          {isDraft && <PostValuationButton valuationId={valuation.id} />}
          {isDraft && <DeleteDraftButton valuationId={valuation.id} />}
          {isPosted && <CancelValuationButton valuationId={valuation.id} />}
        </div>
      </div>

      <Card>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Product</TableHead>
                <TableHead className="text-right">Qty on hand</TableHead>
                <TableHead className="text-right">Unit cost</TableHead>
                <TableHead>Source</TableHead>
                <TableHead className="text-right">Value</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {lines.map((l) => (
                <TableRow key={l.line.id}>
                  <TableCell>
                    {l.productSku} — {l.productName}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{l.line.quantityOnHand}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatInr(l.line.unitCost)}</TableCell>
                  <TableCell className="text-xs text-muted-foreground">{l.line.costSource === "WEIGHTED_AVERAGE" ? "Weighted average" : "Manual"}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatInr(l.line.value)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <div className="ml-auto w-64 space-y-1 text-sm">
        <div className="flex justify-between border-t pt-1 font-semibold">
          <span>Total value</span>
          <span className="tabular-nums">{formatInr(valuation.totalValue)}</span>
        </div>
      </div>
    </div>
  );
}
