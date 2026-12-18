export type RankedItem = { key: string; name: string; value: number; display: string };

export function RankedBars({ items, empty = "No data in this period." }: { items: RankedItem[]; empty?: string }) {
  if (items.length === 0) return <p className="text-sm text-muted-foreground">{empty}</p>;
  const max = Math.max(...items.map((i) => i.value), 0);

  return (
    <ol className="space-y-2">
      {items.map((item, idx) => {
        const width = max > 0 ? Math.max((item.value / max) * 100, 4) : 0;
        return (
          <li key={item.key} className="flex items-center gap-3">
            <span className="w-4 shrink-0 text-right text-xs text-muted-foreground tabular-nums">{idx + 1}</span>
            <div className="min-w-0 flex-1">
              <div className="mb-1 flex items-baseline justify-between gap-2 text-sm">
                <span className="truncate font-medium" title={item.name}>
                  {item.name}
                </span>
                <span className="shrink-0 font-mono text-xs tabular-nums">{item.display}</span>
              </div>
              <div className="h-2 rounded-full bg-muted/60">
                <div
                  className="h-full rounded-full"
                  style={{
                    width: `${width}%`,
                    backgroundColor: "color-mix(in oklch, var(--chart-1) 75%, transparent)",
                  }}
                />
              </div>
            </div>
          </li>
        );
      })}
    </ol>
  );
}
