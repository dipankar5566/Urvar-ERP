"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Plus, Trash2 } from "lucide-react";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { NativeSelect } from "@/components/form-dialog";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { fmtMoney } from "@/lib/format";
import { fmtDateTime } from "@/lib/dates";
import { createQuotation, type QuotationFormInput } from "@/modules/quotations/actions";
import { QUOTATION_STATUS_LABELS, QUOTATION_STATUS_VARIANT } from "@/modules/quotations/badges";
import type { QuotationRow } from "@/modules/quotations/queries";
import type { Product } from "@/modules/quotations/types";
import type { CustomerRow } from "@/modules/customers/queries";
import type { LeadRow } from "@/modules/sales/queries";

function money(v: string): string {
  return fmtMoney(Number(v));
}

type LineDraft = { productId: string; description: string; quantity: string; unitPrice: string; discountPercent: string };

function makeLine(products: Product[]): LineDraft {
  const product = products[0];
  return { productId: product?.id ?? "", description: "", quantity: "1", unitPrice: product?.mrp ?? "0", discountPercent: "0" };
}

function NewQuotationDialog({ products, customers, leads }: { products: Product[]; customers: CustomerRow[]; leads: LeadRow[] }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const [targetType, setTargetType] = useState<"customer" | "lead">("customer");
  const [customerId, setCustomerId] = useState(customers[0]?.id ?? "");
  const [leadId, setLeadId] = useState(leads[0]?.id ?? "");
  const [discountPercent, setDiscountPercent] = useState("0");
  const [freightAmount, setFreightAmount] = useState("0");
  const [termsAndConditions, setTermsAndConditions] = useState("");
  const [validUntil, setValidUntil] = useState("");
  const [lines, setLines] = useState<LineDraft[]>([makeLine(products)]);

  function updateLine(idx: number, patch: Partial<LineDraft>) {
    setLines((prev) => prev.map((l, i) => (i === idx ? { ...l, ...patch } : l)));
  }

  function setLineProduct(idx: number, productId: string) {
    const product = products.find((p) => p.id === productId);
    updateLine(idx, { productId, unitPrice: product?.mrp ?? "0" });
  }

  function addLine() {
    setLines((prev) => [...prev, makeLine(products)]);
  }

  function removeLine(idx: number) {
    setLines((prev) => prev.filter((_, i) => i !== idx));
  }

  const estimatedSubtotal = lines.reduce((sum, l) => {
    const qty = Number(l.quantity) || 0;
    const price = Number(l.unitPrice) || 0;
    const disc = Number(l.discountPercent) || 0;
    return sum + qty * price * (1 - disc / 100);
  }, 0);

  function reset() {
    setLines([makeLine(products)]);
    setDiscountPercent("0");
    setFreightAmount("0");
    setTermsAndConditions("");
    setValidUntil("");
  }

  function submit() {
    const input: QuotationFormInput = {
      customerId: targetType === "customer" ? customerId : undefined,
      leadId: targetType === "lead" ? leadId : undefined,
      validUntil: validUntil || undefined,
      discountPercent,
      freightAmount,
      termsAndConditions: termsAndConditions || undefined,
      items: lines.map((l) => ({
        productId: l.productId,
        description: l.description || undefined,
        quantity: l.quantity,
        unitPrice: l.unitPrice,
        discountPercent: l.discountPercent,
      })),
    };
    startTransition(async () => {
      const result = await createQuotation(input);
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      toast.success("Quotation created");
      setOpen(false);
      reset();
      router.push(`/quotations/${result.id}`);
    });
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) reset();
      }}
    >
      <DialogTrigger render={<Button size="sm" />}>
        <Plus className="mr-1 size-4" /> New Quotation
      </DialogTrigger>
      <DialogContent className="max-h-[85vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>New Quotation</DialogTitle>
        </DialogHeader>

        <div className="flex flex-col gap-4">
          <div className="flex gap-4">
            <label className="flex items-center gap-2 text-sm">
              <input type="radio" checked={targetType === "customer"} onChange={() => setTargetType("customer")} /> For a Customer
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input type="radio" checked={targetType === "lead"} onChange={() => setTargetType("lead")} /> For a Lead
            </label>
          </div>

          {targetType === "customer" ? (
            <NativeSelect value={customerId} onChange={(e) => setCustomerId(e.target.value)}>
              {customers.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.customerNumber} — {c.name}
                </option>
              ))}
            </NativeSelect>
          ) : (
            <NativeSelect value={leadId} onChange={(e) => setLeadId(e.target.value)}>
              {leads.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.leadNumber} — {l.name}
                </option>
              ))}
            </NativeSelect>
          )}

          <div>
            <Label className="mb-2 block">Items</Label>
            <div className="flex flex-col gap-2">
              {lines.map((line, idx) => (
                <div key={idx} className="grid grid-cols-12 gap-2">
                  <NativeSelect className="col-span-4" value={line.productId} onChange={(e) => setLineProduct(idx, e.target.value)}>
                    {products.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} ({p.sku})
                      </option>
                    ))}
                  </NativeSelect>
                  <Input
                    className="col-span-2"
                    type="number"
                    min="0.01"
                    step="0.01"
                    placeholder="Qty"
                    value={line.quantity}
                    onChange={(e) => updateLine(idx, { quantity: e.target.value })}
                  />
                  <Input
                    className="col-span-2"
                    type="number"
                    min="0"
                    step="0.01"
                    placeholder="Unit Price"
                    value={line.unitPrice}
                    onChange={(e) => updateLine(idx, { unitPrice: e.target.value })}
                  />
                  <Input
                    className="col-span-2"
                    type="number"
                    min="0"
                    max="100"
                    placeholder="Disc %"
                    value={line.discountPercent}
                    onChange={(e) => updateLine(idx, { discountPercent: e.target.value })}
                  />
                  <Button
                    type="button"
                    variant="outline"
                    size="icon"
                    className="col-span-2"
                    onClick={() => removeLine(idx)}
                    disabled={lines.length === 1}
                  >
                    <Trash2 className="size-4" />
                  </Button>
                </div>
              ))}
            </div>
            <Button type="button" variant="outline" size="sm" className="mt-2" onClick={addLine}>
              <Plus className="mr-1 size-4" /> Add item
            </Button>
          </div>

          <div className="grid grid-cols-3 gap-3">
            <div>
              <Label>Discount %</Label>
              <Input type="number" min="0" max="100" value={discountPercent} onChange={(e) => setDiscountPercent(e.target.value)} />
            </div>
            <div>
              <Label>Freight</Label>
              <Input type="number" min="0" value={freightAmount} onChange={(e) => setFreightAmount(e.target.value)} />
            </div>
            <div>
              <Label>Valid Until</Label>
              <Input type="date" value={validUntil} onChange={(e) => setValidUntil(e.target.value)} />
            </div>
          </div>

          <div>
            <Label>Terms &amp; Conditions</Label>
            <Textarea value={termsAndConditions} onChange={(e) => setTermsAndConditions(e.target.value)} className="min-h-16" />
          </div>

          <p className="text-sm text-muted-foreground">Estimated subtotal (before overall discount/tax/freight): {fmtMoney(estimatedSubtotal)}</p>
        </div>

        <DialogFooter>
          <Button onClick={submit} disabled={pending}>
            Create Quotation
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function QuotationsView({
  quotations,
  products,
  customers,
  leads,
  hasCrmIdentity,
  activeStatus,
}: {
  quotations: QuotationRow[];
  products: Product[];
  customers: CustomerRow[];
  leads: LeadRow[];
  hasCrmIdentity: boolean;
  activeStatus?: string;
}) {
  return (
    <div>
      <div className="mb-4 flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-semibold">Quotations</h1>
          <p className="text-sm text-muted-foreground">Ported from CRM — unification roadmap Phase 3c.</p>
        </div>
        {hasCrmIdentity && <NewQuotationDialog products={products} customers={customers} leads={leads} />}
      </div>

      {activeStatus && (
        <div className="mb-3 flex items-center gap-2 text-sm text-muted-foreground">
          Filtered by status: <span className="font-medium text-foreground">{activeStatus}</span>
          <Link href="/quotations" className="underline">
            Clear filter
          </Link>
        </div>
      )}

      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Quotation #</TableHead>
            <TableHead>For</TableHead>
            <TableHead>Status</TableHead>
            <TableHead>Created By</TableHead>
            <TableHead className="text-right">Total</TableHead>
            <TableHead>Created</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {quotations.map((q) => (
            <TableRow key={q.id} className="cursor-pointer" onClick={() => (window.location.href = `/quotations/${q.id}`)}>
              <TableCell>
                <Link href={`/quotations/${q.id}`} className="hover:underline">
                  {q.quotationNumber}
                </Link>
              </TableCell>
              <TableCell>{q.customerName ?? q.leadName ?? "—"}</TableCell>
              <TableCell>
                <Badge variant={QUOTATION_STATUS_VARIANT[q.status]}>{QUOTATION_STATUS_LABELS[q.status]}</Badge>
              </TableCell>
              <TableCell>{q.createdByName ?? "—"}</TableCell>
              <TableCell className="text-right">{money(q.totalAmount)}</TableCell>
              <TableCell>{fmtDateTime(q.createdAt)}</TableCell>
            </TableRow>
          ))}
          {quotations.length === 0 && (
            <TableRow>
              <TableCell colSpan={6} className="text-center text-muted-foreground">
                No quotations yet.
              </TableCell>
            </TableRow>
          )}
        </TableBody>
      </Table>
    </div>
  );
}
