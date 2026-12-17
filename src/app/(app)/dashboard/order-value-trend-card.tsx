"use client";

import { useMemo } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { DateAreaChart, fillDateRange } from "@/components/charts";
import type { OrderValueTrendRow } from "@/modules/dashboard/sales";

export function OrderValueTrendCard({ trend, from, to }: { trend: OrderValueTrendRow[]; from: string; to: string }) {
  const data = useMemo(() => {
    const byDate = new Map<string, number>();
    for (const r of trend) byDate.set(r.date, r.value);
    return fillDateRange(byDate, from, to, false);
  }, [trend, from, to]);

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Order Value Trend</CardTitle>
      </CardHeader>
      <CardContent>
        {trend.length === 0 ? (
          <p className="text-sm text-muted-foreground">No orders booked between {from} and {to}.</p>
        ) : (
          <DateAreaChart data={data} format="currency" />
        )}
      </CardContent>
    </Card>
  );
}
