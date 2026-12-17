// Suspense fallback shown while one dashboard section's queries run.
export function SectionSkeleton({ cards = 4 }: { cards?: number }) {
  return (
    <div className="space-y-3" role="status" aria-label="Loading section">
      <div className="h-6 w-32 animate-pulse rounded bg-muted" />
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {Array.from({ length: cards }, (_, i) => (
          <div key={i} className="h-24 animate-pulse rounded-xl bg-muted" />
        ))}
      </div>
      <div className="h-48 animate-pulse rounded-xl bg-muted" />
    </div>
  );
}
