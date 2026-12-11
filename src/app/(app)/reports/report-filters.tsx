"use client";

// Ported from D:\urvar-crm\src\app\(dashboard)\reports\report-filters.tsx,
// scoped down: no showRepFilter/territory gating (every "sales" user is an
// admin, see queries.ts), and NativeSelect in place of the unused shadcn
// Select, matching this repo's dialog convention.
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/form-dialog";

type RepOption = { id: string; name: string };

export function ReportFiltersBar({ reps, states }: { reps: RepOption[]; states: string[] }) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();

  function set(key: string, value: string) {
    const params = new URLSearchParams(searchParams.toString());
    if (!value || value === "ALL") params.delete(key);
    else params.set(key, value);
    router.push(`${pathname}?${params.toString()}`);
  }

  const from = searchParams.get("from") ?? "";
  const to = searchParams.get("to") ?? "";
  const state = searchParams.get("state") ?? "ALL";
  const repId = searchParams.get("repId") ?? "ALL";

  function exportHref(type: "leads" | "quotations" | "orders", format: "csv" | "xlsx") {
    const params = new URLSearchParams(searchParams.toString());
    params.set("type", type);
    params.set("format", format);
    return `/api/reports/export?${params.toString()}`;
  }

  return (
    <div className="flex flex-wrap items-end gap-3">
      <div className="space-y-1.5">
        <Label className="text-xs text-muted-foreground">From</Label>
        <Input type="date" value={from} onChange={(e) => set("from", e.target.value)} className="w-40" />
      </div>
      <div className="space-y-1.5">
        <Label className="text-xs text-muted-foreground">To</Label>
        <Input type="date" value={to} onChange={(e) => set("to", e.target.value)} className="w-40" />
      </div>
      <div className="space-y-1.5">
        <Label className="text-xs text-muted-foreground">State</Label>
        <NativeSelect className="w-40" value={state} onChange={(e) => set("state", e.target.value)}>
          <option value="ALL">All States</option>
          {states.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </NativeSelect>
      </div>
      <div className="space-y-1.5">
        <Label className="text-xs text-muted-foreground">Rep</Label>
        <NativeSelect className="w-44" value={repId} onChange={(e) => set("repId", e.target.value)}>
          <option value="ALL">All Reps</option>
          <option value="UNASSIGNED">Unassigned</option>
          {reps.map((r) => (
            <option key={r.id} value={r.id}>
              {r.name}
            </option>
          ))}
        </NativeSelect>
      </div>

      <div className="ml-auto flex flex-wrap gap-2">
        <Button size="sm" variant="outline" render={<a href={exportHref("leads", "csv")} />} nativeButton={false}>
          <Download className="mr-1 size-4" /> Leads (CSV)
        </Button>
        <Button size="sm" variant="outline" render={<a href={exportHref("orders", "xlsx")} />} nativeButton={false}>
          <Download className="mr-1 size-4" /> Orders (Excel)
        </Button>
        <Button size="sm" variant="outline" render={<a href={exportHref("quotations", "csv")} />} nativeButton={false}>
          <Download className="mr-1 size-4" /> Quotations (CSV)
        </Button>
      </div>
    </div>
  );
}
