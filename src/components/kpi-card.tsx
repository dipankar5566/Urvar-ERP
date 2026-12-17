// Server-safe KPI tile: label, headline value, change vs the previous period,
// and a hint. The whole tile is a link when `href` is given (drill-down).

import Link from "next/link";
import { ArrowDownRight, ArrowUpRight, Minus } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import { fmtPct, fmtQty } from "@/lib/format";

export type KpiDelta = {
  current: number;
  previous: number;
  /** "pct" = relative change; "pts" = absolute difference (for values already in %). */
  unit?: "pct" | "pts";
};

type DeltaView = { text: string; direction: "up" | "down" | "flat" | "new" };

export function describeDelta({ current, previous, unit = "pct" }: KpiDelta): DeltaView | null {
  if (unit === "pts") {
    const diff = current - previous;
    if (Math.abs(diff) < 0.05) return { text: "no change", direction: "flat" };
    return { text: `${diff > 0 ? "+" : "−"}${fmtQty(Math.abs(diff))} pts`, direction: diff > 0 ? "up" : "down" };
  }
  if (previous === 0) {
    return current === 0 ? null : { text: "new", direction: "new" };
  }
  const change = ((current - previous) / previous) * 100;
  if (Math.abs(change) < 0.05) return { text: "no change", direction: "flat" };
  return { text: `${change > 0 ? "+" : "−"}${fmtPct(Math.abs(change), 0)}`, direction: change > 0 ? "up" : "down" };
}

function deltaColor(direction: DeltaView["direction"], goodWhen: "up" | "down"): string {
  if (direction === "flat" || direction === "new") return "text-muted-foreground";
  return direction === goodWhen ? "text-success" : "text-destructive";
}

export function DeltaText({
  delta,
  goodWhen = "up",
  className,
}: {
  delta: KpiDelta;
  goodWhen?: "up" | "down";
  className?: string;
}) {
  const view = describeDelta(delta);
  if (!view) return null;
  const Icon = view.direction === "up" ? ArrowUpRight : view.direction === "down" ? ArrowDownRight : Minus;
  return (
    <span className={cn("inline-flex items-center gap-0.5 text-xs font-medium", deltaColor(view.direction, goodWhen), className)}>
      <Icon className="h-3 w-3" aria-hidden />
      {view.text}
    </span>
  );
}

export function KpiCard({
  label,
  value,
  hint,
  href,
  delta,
  goodWhen = "up",
  tone = "default",
}: {
  label: string;
  value: string;
  hint?: string;
  href?: string;
  delta?: KpiDelta;
  goodWhen?: "up" | "down";
  /** Colors the value when something needs attention. */
  tone?: "default" | "warning" | "danger";
}) {
  const body = (
    <Card className={cn("h-full", href && "transition-colors hover:bg-muted/50")}>
      <CardContent className="space-y-1 py-4">
        <div className="text-xs font-medium text-muted-foreground">{label}</div>
        <div
          className={cn(
            "text-2xl font-semibold tabular-nums",
            tone === "danger" && "text-destructive",
            tone === "warning" && "text-warning"
          )}
        >
          {value}
        </div>
        <div className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
          {delta && <DeltaText delta={delta} goodWhen={goodWhen} />}
          {hint && <span>{hint}</span>}
        </div>
      </CardContent>
    </Card>
  );
  return href ? (
    <Link href={href} className="block rounded-xl focus-visible:outline-2 focus-visible:outline-ring">
      {body}
    </Link>
  ) : (
    body
  );
}
