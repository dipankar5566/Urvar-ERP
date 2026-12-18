import { fmtPct, fmtQty } from "@/lib/format";

export type FunnelStep = { label: string; value: number };

// Bars fade from the strongest chart token to a pale tint as the funnel narrows.
const SHADES = [100, 80, 62, 46, 32];

function shadeColor(i: number) {
  const shade = SHADES[Math.min(i, SHADES.length - 1)];
  return `color-mix(in oklch, var(--chart-1) ${shade}%, transparent)`;
}

export function Funnel({ steps }: { steps: FunnelStep[] }) {
  const top = steps[0]?.value ?? 0;
  const max = Math.max(...steps.map((s) => s.value), 0);
  const pctOfTop = (i: number, value: number) =>
    i === 0 ? "baseline" : top > 0 ? `${fmtPct((value / top) * 100)} of ${steps[0].label.toLowerCase()}` : "-";
  const size = (value: number) => (max > 0 ? Math.max((value / max) * 100, value > 0 ? 8 : 0) : 0);

  return (
    <>
      <div className="hidden gap-2 sm:grid" style={{ gridTemplateColumns: `repeat(${steps.length}, minmax(0, 1fr))` }}>
        {steps.map((s, i) => (
          <div key={s.label} className="flex min-w-0 flex-col gap-1">
            <div className="truncate text-xs text-muted-foreground" title={s.label}>
              {s.label}
            </div>
            <div className="text-xl font-semibold tabular-nums leading-tight">{fmtQty(s.value)}</div>
            <div className="text-xs text-muted-foreground tabular-nums">{pctOfTop(i, s.value)}</div>
            <div className="flex h-24 items-end rounded-md bg-muted/50">
              <div className="w-full rounded-md" style={{ height: `${size(s.value)}%`, backgroundColor: shadeColor(i) }} aria-hidden />
            </div>
          </div>
        ))}
      </div>

      <ol className="space-y-3 sm:hidden">
        {steps.map((s, i) => (
          <li key={s.label} className="space-y-1">
            <div className="flex items-baseline justify-between gap-2">
              <span className="text-sm text-muted-foreground">{s.label}</span>
              <span className="text-sm">
                <span className="font-semibold tabular-nums">{fmtQty(s.value)}</span>{" "}
                <span className="text-xs text-muted-foreground tabular-nums">{pctOfTop(i, s.value)}</span>
              </span>
            </div>
            <div className="h-2 rounded-full bg-muted/50">
              <div className="h-full rounded-full" style={{ width: `${size(s.value)}%`, backgroundColor: shadeColor(i) }} aria-hidden />
            </div>
          </li>
        ))}
      </ol>
    </>
  );
}
