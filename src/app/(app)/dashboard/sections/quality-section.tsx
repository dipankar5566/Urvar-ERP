import { ShieldCheck } from "lucide-react";
import { KpiCard } from "@/components/kpi-card";
import { fmtQty } from "@/lib/format";
import type { Role } from "@/lib/permissions";
import { getQualityCounts } from "@/modules/dashboard/production";
import { canSee } from "@/modules/dashboard/sections";
import { SectionHeading } from "./section-heading";

// Point-in-time counts: they describe what is open right now, so the date range
// does not apply.
export async function QualitySection({ role }: { role: Role }) {
  if (!canSee(role, "quality")) return null;
  const q = await getQualityCounts();
  const allClear = q.pendingInspections + q.batchesAwaitingQC + q.batchesOnHold + q.openCapas === 0;

  return (
    <section className="space-y-3">
      <SectionHeading title="Quality" href="/quality" linkLabel="Quality" />
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <KpiCard
          label="Inspections pending"
          value={fmtQty(q.pendingInspections)}
          hint="incoming lots"
          href="/quality?tab=incoming"
        />
        <KpiCard
          label="Batches awaiting QC"
          value={fmtQty(q.batchesAwaitingQC)}
          hint="not yet released"
          href="/quality?tab=testing"
        />
        <KpiCard
          label="Batches on hold"
          value={fmtQty(q.batchesOnHold)}
          tone={q.batchesOnHold > 0 ? "danger" : "default"}
          hint="blocked from dispatch"
          href="/quality?tab=testing"
        />
        <KpiCard label="Open CAPAs" value={fmtQty(q.openCapas)} hint="not closed" href="/quality?tab=capa" />
      </div>
      {allClear && (
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <ShieldCheck className="h-3.5 w-3.5 text-success" /> All clear
        </p>
      )}
    </section>
  );
}
