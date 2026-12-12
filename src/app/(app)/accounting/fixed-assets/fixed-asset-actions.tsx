"use client";

// Phase 4e (unification roadmap) — New Fixed Asset dialog.
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { NativeSelect } from "@/components/form-dialog";
import { formatInr } from "@/lib/accounting/money";
import { createFixedAssetAction } from "@/modules/accounting/actions";

type Account = { id: string; code: string; name: string };
type Invoice = { id: string; invoiceNumber: string; subtotal: string; status: string };

export function NewFixedAssetDialog({ categories, paymentAccounts, invoices }: { categories: Account[]; paymentAccounts: Account[]; invoices: Invoice[] }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [open, setOpen] = useState(false);

  const [name, setName] = useState("");
  const [assetAccountId, setAssetAccountId] = useState(categories[0]?.id ?? "");
  const [purchaseDate, setPurchaseDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [cost, setCost] = useState("");
  const [depreciationRatePercent, setDepreciationRatePercent] = useState("");
  const [salvageValue, setSalvageValue] = useState("");
  const [fundedBy, setFundedBy] = useState<"CASH" | "INVOICE">("CASH");
  const [paidFromAccountId, setPaidFromAccountId] = useState(paymentAccounts[0]?.id ?? "");
  const [sourcePurchaseInvoiceId, setSourcePurchaseInvoiceId] = useState(invoices[0]?.id ?? "");

  function submit() {
    if (!name.trim()) return toast.error("An asset needs a name.");
    if (!assetAccountId) return toast.error("Choose an asset category.");
    if (!cost || Number(cost) <= 0) return toast.error("Enter a cost greater than zero.");
    if (fundedBy === "CASH" && !paidFromAccountId) return toast.error("Choose which account this was paid from.");
    if (fundedBy === "INVOICE" && !sourcePurchaseInvoiceId) return toast.error("Choose the source purchase invoice.");

    start(async () => {
      const result = await createFixedAssetAction({
        name,
        assetAccountId,
        purchaseDate,
        cost: Number(cost),
        depreciationRatePercent: Number(depreciationRatePercent) || 0,
        salvageValue: Number(salvageValue) || undefined,
        paidFromAccountId: fundedBy === "CASH" ? paidFromAccountId : undefined,
        sourcePurchaseInvoiceId: fundedBy === "INVOICE" ? sourcePurchaseInvoiceId : undefined,
      });
      if (!result.ok) {
        toast.error(result.error);
      } else {
        toast.success("Fixed asset recorded.");
        setOpen(false);
        router.push(`/accounting/fixed-assets/${result.fixedAssetId}`);
      }
    });
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<Button />}>New Fixed Asset</DialogTrigger>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>New Fixed Asset</DialogTitle>
        </DialogHeader>
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-2 col-span-2">
            <Label>Name</Label>
            <Input value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="space-y-2 col-span-2">
            <Label>Category</Label>
            <NativeSelect value={assetAccountId} onChange={(e) => setAssetAccountId(e.target.value)}>
              {categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.code} {c.name}
                </option>
              ))}
            </NativeSelect>
          </div>
          <div className="space-y-2">
            <Label>Purchase date</Label>
            <Input type="date" value={purchaseDate} onChange={(e) => setPurchaseDate(e.target.value)} />
          </div>
          <div className="space-y-2">
            <Label>Cost</Label>
            <Input type="number" min="0" step="0.01" value={cost} onChange={(e) => setCost(e.target.value)} />
          </div>
          <div className="space-y-2">
            <Label>Depreciation rate %</Label>
            <Input type="number" min="0" max="100" step="0.001" value={depreciationRatePercent} onChange={(e) => setDepreciationRatePercent(e.target.value)} />
          </div>
          <div className="space-y-2">
            <Label>Salvage value (optional)</Label>
            <Input type="number" min="0" step="0.01" value={salvageValue} onChange={(e) => setSalvageValue(e.target.value)} />
          </div>
          <div className="space-y-2 col-span-2">
            <Label>Funded by</Label>
            <NativeSelect value={fundedBy} onChange={(e) => setFundedBy(e.target.value as "CASH" | "INVOICE")}>
              <option value="CASH">Cash / bank</option>
              <option value="INVOICE">An already-posted purchase invoice</option>
            </NativeSelect>
          </div>
          {fundedBy === "CASH" ? (
            <div className="space-y-2 col-span-2">
              <Label>Paid from</Label>
              <NativeSelect value={paidFromAccountId} onChange={(e) => setPaidFromAccountId(e.target.value)}>
                {paymentAccounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.code} {a.name}
                  </option>
                ))}
              </NativeSelect>
            </div>
          ) : (
            <div className="space-y-2 col-span-2">
              <Label>Source purchase invoice</Label>
              <NativeSelect value={sourcePurchaseInvoiceId} onChange={(e) => setSourcePurchaseInvoiceId(e.target.value)}>
                {invoices.length === 0 && <option value="">— none available —</option>}
                {invoices.map((i) => (
                  <option key={i.id} value={i.id}>
                    {i.invoiceNumber} ({formatInr(i.subtotal)})
                  </option>
                ))}
              </NativeSelect>
            </div>
          )}
        </div>
        <DialogFooter>
          <Button disabled={pending} onClick={submit}>
            {pending ? "Saving…" : "Create Asset"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
