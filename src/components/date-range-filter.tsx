"use client";

// Dashboard date-range bar. Presets are buttons on wide screens and a select on
// phones; "Custom" reveals from/to inputs. State lives in the URL (the server
// page reads it), so every view is linkable and the back button works.

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/form-dialog";
import { cn } from "@/lib/utils";
import {
  MAX_CUSTOM_DAYS,
  RANGES,
  RANGE_LABELS,
  periodHref,
  spanDays,
  type DateSpan,
  type RangeKey,
} from "@/modules/dashboard/period";

export function DateRangeFilter({ range, current }: { range: RangeKey; current: DateSpan }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  function go(next: RangeKey, span?: DateSpan) {
    startTransition(() => router.push(periodHref(next, span)));
  }

  function setCustom(from: string, to: string) {
    // Only navigate on a usable span; the server would otherwise fall back to
    // "this month" and the inputs would jump.
    if (!from || !to || from > to || spanDays(from, to) > MAX_CUSTOM_DAYS) return;
    go("custom", { from, to });
  }

  return (
    <div className={cn("space-y-2", pending && "opacity-70")} aria-busy={pending}>
      <div className="hidden flex-wrap gap-1.5 sm:flex" role="group" aria-label="Date range">
        {RANGES.map((r) => (
          <Button
            key={r}
            size="sm"
            variant={r === range ? "default" : "outline"}
            aria-pressed={r === range}
            onClick={() => go(r, r === "custom" ? current : undefined)}
          >
            {RANGE_LABELS[r]}
          </Button>
        ))}
      </div>
      <NativeSelect
        className="sm:hidden"
        aria-label="Date range"
        value={range}
        onChange={(e) => {
          const r = e.target.value as RangeKey;
          go(r, r === "custom" ? current : undefined);
        }}
      >
        {RANGES.map((r) => (
          <option key={r} value={r}>
            {RANGE_LABELS[r]}
          </option>
        ))}
      </NativeSelect>

      {range === "custom" && (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <Input
            key={`from-${current.from}`}
            type="date"
            aria-label="From date"
            defaultValue={current.from}
            max={current.to}
            className="w-40"
            onChange={(e) => setCustom(e.target.value, current.to)}
          />
          <span className="text-muted-foreground">to</span>
          <Input
            key={`to-${current.to}`}
            type="date"
            aria-label="To date"
            defaultValue={current.to}
            min={current.from}
            className="w-40"
            onChange={(e) => setCustom(current.from, e.target.value)}
          />
          <span className="text-xs text-muted-foreground">up to {MAX_CUSTOM_DAYS} days</span>
        </div>
      )}
    </div>
  );
}
