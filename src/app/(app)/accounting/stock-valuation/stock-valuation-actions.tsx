"use client";

// Phase 4e (unification roadmap) — New Stock Valuation dialog.
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { NativeSelect } from "@/components/form-dialog";
import { createStockValuationAction } from "@/modules/accounting/actions";

type Period = { id: string; label: string };
type Product = { id: string; sku: string; name: string; linkedToErp: number | null };

type LineDraft = { productId: string; quantityOnHand: string; unitCost: string };
const emptyLine = (): LineDraft => ({ productId: "", quantityOnHand: "", unitCost: "" });

export function NewStockValuationDialog({ periods, products }: { periods: Period[]; products: Product[] }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [open, setOpen] = useState(false);

  const [periodId, setPeriodId] = useState(periods[0]?.id ?? "");
  const [valuationDate, setValuationDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [notes, setNotes] = useState("");
  const [lines, setLines] = useState<LineDraft[]>([emptyLine()]);

  function updateLine(idx: number, patch: Partial<LineDraft>) {
    setLines((prev) => prev.map((l, i) => (i === idx ? { ...l, ...patch } : l)));
  }

  function submit() {
    if (!periodId) return toast.error("Choose a financial period.");
    const validLines = lines.filter((l) => l.productId);
    if (validLines.length === 0) return toast.error("Add at least one product line.");

    start(async () => {
      const result = await createStockValuationAction({
        periodId,
        valuationDate,
        lines: validLines.map((l) => ({
          productId: l.productId,
          quantityOnHand: l.quantityOnHand ? Number(l.quantityOnHand) : undefined,
          unitCost: l.unitCost ? Number(l.unitCost) : undefined,
        })),
        notes: notes || undefined,
      });
      if (!result.ok) {
        toast.error(result.error);
      } else {
        toast.success("Stock valuation created as a draft.");
        setOpen(false);
        router.push(`/accounting/stock-valuation/${result.valuationId}`);
      }
    });
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<Button />}>New Valuation</DialogTrigger>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>New Stock Valuation</DialogTitle>
        </DialogHeader>
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-2">
              <Label>Financial period</Label>
              <NativeSelect value={periodId} onChange={(e) => setPeriodId(e.target.value)}>
                {periods.length === 0 && <option value="">— every period already has a valuation —</option>}
                {periods.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </NativeSelect>
            </div>
            <div className="space-y-2">
              <Label>Valuation date</Label>
              <Input type="date" value={valuationDate} onChange={(e) => setValuationDate(e.target.value)} />
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <Label>Product lines</Label>
              <Button type="button" variant="outline" size="sm" onClick={() => setLines([...lines, emptyLine()])}>
                <Plus className="mr-1 h-3.5 w-3.5" /> Line
              </Button>
            </div>
            {lines.map((line, idx) => {
              const product = products.find((p) => p.id === line.productId);
              const isLinked = product?.linkedToErp != null;
              return (
                <div key={idx} className="space-y-1 rounded-md border p-2">
                  <div className="flex items-center gap-2">
                    <NativeSelect className="flex-1" value={line.productId} onChange={(e) => updateLine(idx, { productId: e.target.value })}>
                      <option value="">— choose a product —</option>
                      {products.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.sku} — {p.name}
                          {p.linkedToErp == null ? " (unlinked)" : ""}
                        </option>
                      ))}
                    </NativeSelect>
                    <Button type="button" variant="ghost" size="icon-sm" aria-label="Remove line" disabled={lines.length === 1} onClick={() => setLines(lines.filter((_, i) => i !== idx))}>
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                  <div className="flex items-center gap-2">
                    <Input
                      className="flex-1"
                      type="number"
                      min="0"
                      step="any"
                      placeholder={isLinked ? "Qty (leave blank to auto-fill from stock)" : "Qty on hand (required — not linked to an ERP item)"}
                      value={line.quantityOnHand}
                      onChange={(e) => updateLine(idx, { quantityOnHand: e.target.value })}
                    />
                    <Input
                      className="flex-1"
                      type="number"
                      min="0"
                      step="any"
                      placeholder="Unit cost (leave blank to use weighted average)"
                      value={line.unitCost}
                      onChange={(e) => updateLine(idx, { unitCost: e.target.value })}
                    />
                  </div>
                </div>
              );
            })}
          </div>

          <div className="space-y-2">
            <Label>Notes (optional)</Label>
            <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} />
          </div>
        </div>
        <DialogFooter>
          <Button disabled={pending} onClick={submit}>
            {pending ? "Saving…" : "Save as Draft"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
