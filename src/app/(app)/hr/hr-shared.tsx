"use client";

// Small client pieces shared by every HR sub-page.

import { useState, useTransition } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import type { ActionResult } from "@/modules/masters/actions";

export function HrPageHeader({ title, description, children }: { title: string; description?: string; children?: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="text-xl font-semibold">{title}</h1>
        {description && <p className="mt-1 text-sm text-muted-foreground">{description}</p>}
      </div>
      {children && <div className="flex flex-wrap items-center gap-2">{children}</div>}
    </div>
  );
}

// Asks before running a destructive action. The ported HR screens deleted
// on a single click with no confirmation.
export function ConfirmButton({
  trigger,
  title,
  description,
  confirmLabel = "Delete",
  action,
  successMessage = "Done",
}: {
  trigger: React.ReactNode;
  title: string;
  description?: string;
  confirmLabel?: string;
  action: () => Promise<ActionResult>;
  successMessage?: string;
}) {
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<span>{trigger}</span>} nativeButton={false} />
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {description && <DialogDescription>{description}</DialogDescription>}
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)} disabled={pending}>
            Cancel
          </Button>
          <Button
            variant="destructive"
            disabled={pending}
            onClick={() =>
              startTransition(async () => {
                const result = await action();
                if (result.ok) {
                  toast.success(successMessage);
                  setOpen(false);
                } else {
                  toast.error(result.error);
                }
              })
            }
          >
            {pending ? "Working…" : confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// A month/date/select control that writes one search param and keeps the rest.
export function useSetSearchParam() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  return (patch: Record<string, string | undefined>) => {
    const params = new URLSearchParams(searchParams.toString());
    for (const [k, v] of Object.entries(patch)) {
      if (v === undefined || v === "") params.delete(k);
      else params.set(k, v);
    }
    const qs = params.toString();
    router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
  };
}

const MONTH_VALUE_RE = /^(\d{4})-(0[1-9]|1[0-2])$/;

function shiftMonth(month: string, delta: number): string {
  const [y, m] = month.split("-").map(Number);
  const idx = y * 12 + (m - 1) + delta;
  return `${Math.floor(idx / 12)}-${String((idx % 12) + 1).padStart(2, "0")}`;
}

// Keeps the typed/picked value locally so the field doesn't snap back while the
// server re-renders, and only navigates once the value is a complete month.
export function MonthPicker({ id, value, param = "month", label = "Month", max }: { id: string; value: string; param?: string; label?: string; max?: string }) {
  const setParam = useSetSearchParam();
  const [draft, setDraft] = useState(value);
  const [seen, setSeen] = useState(value);
  const [pending, startTransition] = useTransition();
  if (seen !== value) {
    setSeen(value);
    setDraft(value);
  }

  const valid = (v: string) => {
    const match = MONTH_VALUE_RE.exec(v);
    return !!match && Number(match[1]) >= 2000 && (!max || v <= max);
  };
  const go = (v: string) => {
    setDraft(v);
    if (valid(v) && v !== value) startTransition(() => setParam({ [param]: v }));
  };
  const base = valid(draft) ? draft : value;

  return (
    <div className="flex items-center gap-2" aria-busy={pending}>
      <Label htmlFor={id}>{label}</Label>
      <Button type="button" variant="outline" size="icon-sm" aria-label="Previous month" onClick={() => go(shiftMonth(base, -1))}>
        <ChevronLeft className="h-4 w-4" />
      </Button>
      <Input id={id} type="month" className="w-40" value={draft} max={max} onChange={(e) => go(e.target.value)} />
      <Button type="button" variant="outline" size="icon-sm" aria-label="Next month" disabled={!!max && base >= max} onClick={() => go(shiftMonth(base, 1))}>
        <ChevronRight className="h-4 w-4" />
      </Button>
      {pending && <span className="text-xs text-muted-foreground">Loading…</span>}
    </div>
  );
}
