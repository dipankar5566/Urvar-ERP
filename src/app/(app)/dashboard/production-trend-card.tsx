"use client";

import { useMemo, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { NativeSelect } from "@/components/form-dialog";
import { DateAreaChart, fillDateRange } from "@/components/charts";
import type { ProductionTrendRow } from "@/modules/dashboard/production";

export function ProductionTrendCard({
  trend,
  from,
  to,
}: {
  trend: ProductionTrendRow[];
  from: string;
  to: string;
}) {
  // One product at a time — products have different units (ton/litre/kg), so
  // their series never share an axis.
  const productList = useMemo(() => {
    const seen = new Map<number, { productId: number; productName: string; uom: string; total: number }>();
    for (const r of trend) {
      const p = seen.get(r.productId) ?? { ...r, total: 0 };
      p.total += r.qty;
      seen.set(r.productId, p);
    }
    return [...seen.values()].sort((a, b) => b.total - a.total);
  }, [trend]);

  const [productId, setProductId] = useState<number | null>(null);
  const active = productList.find((p) => p.productId === productId) ?? productList[0] ?? null;

  const data = useMemo(() => {
    if (!active) return [];
    const byDate = new Map<string, number>();
    for (const r of trend) {
      if (r.productId === active.productId) byDate.set(r.date, (byDate.get(r.date) ?? 0) + r.qty);
    }
    return fillDateRange(byDate, from, to, false);
  }, [trend, active, from, to]);

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between gap-3">
        <CardTitle className="text-base">Production Trend</CardTitle>
        {productList.length > 1 && (
          <NativeSelect
            className="max-w-[220px]"
            aria-label="Product"
            value={active?.productId ?? ""}
            onChange={(e) => setProductId(Number(e.target.value))}
          >
            {productList.map((p) => (
              <option key={p.productId} value={p.productId}>
                {p.productName}
              </option>
            ))}
          </NativeSelect>
        )}
      </CardHeader>
      <CardContent>
        {active ? (
          <DateAreaChart data={data} unit={active.uom} />
        ) : (
          <p className="text-sm text-muted-foreground">No production between {from} and {to}.</p>
        )}
      </CardContent>
    </Card>
  );
}
