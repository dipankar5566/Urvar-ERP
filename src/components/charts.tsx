"use client";

// Shared recharts wrappers. Every chart in this app plots ONE entity's series
// at a time (a product, an item) — never multiple entities with different
// units on a shared axis. Colors come from the --chart-* theme tokens.

import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { fmtMoney, fmtQty } from "@/lib/format";

export type DatePoint = { date: string; value: number };

export function DateAreaChart({
  data,
  unit,
  color = "var(--chart-1)",
  height = 220,
  step = false,
  format = "qty",
}: {
  data: DatePoint[];
  unit?: string;
  color?: string;
  height?: number;
  step?: boolean;
  /** "currency" formats axis ticks and the tooltip value with fmtMoney instead of fmtQty — use for a money-valued series (e.g. order value trend). */
  format?: "qty" | "currency";
}) {
  const fmt = format === "currency" ? fmtMoney : fmtQty;
  return (
    <ResponsiveContainer width="100%" height={height}>
      <AreaChart data={data} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
        <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" vertical={false} />
        <XAxis
          dataKey="date"
          tick={{ fontSize: 11, fill: "var(--muted-foreground)" }}
          tickLine={false}
          axisLine={{ stroke: "var(--border)" }}
          tickFormatter={(d: string) => d.slice(5)}
          minTickGap={28}
        />
        <YAxis
          tick={{ fontSize: 11, fill: "var(--muted-foreground)" }}
          tickLine={false}
          axisLine={false}
          width={48}
          tickFormatter={(v: number) => fmt(v)}
        />
        <Tooltip
          cursor={{ stroke: "var(--border)" }}
          content={({ active, payload, label }) =>
            active && payload?.length ? (
              <div className="rounded-md border bg-popover px-3 py-1.5 text-xs text-popover-foreground shadow-md">
                <div className="text-muted-foreground">{label}</div>
                <div className="font-medium">
                  {fmt(payload[0].value as number)} {format === "currency" ? "" : (unit ?? "")}
                </div>
              </div>
            ) : null
          }
        />
        <Area
          type={step ? "stepAfter" : "monotone"}
          dataKey="value"
          stroke={color}
          strokeWidth={2}
          fill={color}
          fillOpacity={0.12}
        />
      </AreaChart>
    </ResponsiveContainer>
  );
}

// Fill gaps in a sparse day → value map across the last `days` days.
// `carryForward` keeps the previous value on empty days (stock levels);
// otherwise empty days are zero (production output).
export function fillDays(
  byDate: Map<string, number>,
  days: number,
  carryForward: boolean,
  opening = 0
): DatePoint[] {
  const out: DatePoint[] = [];
  let level = opening;
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(Date.now() - i * 86_400_000);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
      d.getDate()
    ).padStart(2, "0")}`;
    const v = byDate.get(key);
    if (carryForward) {
      level += v ?? 0;
      out.push({ date: key, value: Number(level.toFixed(3)) });
    } else {
      out.push({ date: key, value: v ?? 0 });
    }
  }
  return out;
}

// Same as fillDays but over an explicit inclusive ISO date range (dashboard
// periods), so the x-axis matches the selected range exactly.
export function fillDateRange(
  byDate: Map<string, number>,
  fromISO: string,
  toISO: string,
  carryForward: boolean,
  opening = 0
): DatePoint[] {
  const out: DatePoint[] = [];
  let level = opening;
  const [fy, fm, fd] = fromISO.split("-").map(Number);
  const [ty, tm, td] = toISO.split("-").map(Number);
  const end = Date.UTC(ty, tm - 1, td);
  for (let t = Date.UTC(fy, fm - 1, fd); t <= end; t += 86_400_000) {
    const d = new Date(t);
    const key = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
    const v = byDate.get(key);
    if (carryForward) {
      level += v ?? 0;
      out.push({ date: key, value: Number(level.toFixed(3)) });
    } else {
      out.push({ date: key, value: v ?? 0 });
    }
  }
  return out;
}

export type CategoryPoint = { name: string; value: number };

/** One categorical series (a count per status, a revenue total per state) —
 * same single-entity-per-chart rule as DateAreaChart above, just with a
 * category label on the x-axis instead of a date. */
export function CategoryBarChart({
  data,
  format = "count",
  color = "var(--chart-1)",
  height = 220,
}: {
  data: CategoryPoint[];
  format?: "count" | "currency";
  color?: string;
  height?: number;
}) {
  const fmt = format === "currency" ? fmtMoney : fmtQty;
  return (
    <ResponsiveContainer width="100%" height={height}>
      <BarChart data={data} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
        <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" vertical={false} />
        <XAxis dataKey="name" tick={{ fontSize: 11, fill: "var(--muted-foreground)" }} tickLine={false} axisLine={{ stroke: "var(--border)" }} interval={0} angle={-20} textAnchor="end" height={50} />
        <YAxis tick={{ fontSize: 11, fill: "var(--muted-foreground)" }} tickLine={false} axisLine={false} width={56} tickFormatter={(v: number) => fmt(v)} />
        <Tooltip
          cursor={{ fill: "var(--muted)", opacity: 0.4 }}
          content={({ active, payload, label }) =>
            active && payload?.length ? (
              <div className="rounded-md border bg-popover px-3 py-1.5 text-xs text-popover-foreground shadow-md">
                <div className="text-muted-foreground">{label}</div>
                <div className="font-medium">{fmt(payload[0].value as number)}</div>
              </div>
            ) : null
          }
        />
        <Bar dataKey="value" fill={color} radius={[3, 3, 0, 0]} maxBarSize={48} />
      </BarChart>
    </ResponsiveContainer>
  );
}
