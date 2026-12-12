"use client";

// Phase 4c (unification roadmap) — Purchase Invoice capture form. Scan a
// document (Sarvam Vision OCR, same upload pattern as the lead-document
// scan in sales-view.tsx's Import Leads dialog) to pre-fill every field
// below, or just type them in — extraction only proposes, a person
// reviews every number before it's saved.
import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { NativeSelect } from "@/components/form-dialog";
import { extractPurchaseInvoiceAction, createPurchaseInvoiceAction } from "@/modules/accounting/actions";
import type { getLinkablePurchaseOrders, getLinkableLots } from "@/modules/accounting/queries";

type LineDraft = { description: string; quantity: string; unitPrice: string; hsnCode: string };

const emptyLine = (): LineDraft => ({ description: "", quantity: "", unitPrice: "", hsnCode: "" });

export function PurchaseInvoiceForm({
  purchaseOrders,
  lots,
}: {
  purchaseOrders: Awaited<ReturnType<typeof getLinkablePurchaseOrders>>;
  lots: Awaited<ReturnType<typeof getLinkableLots>>;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [scanError, setScanError] = useState<string | null>(null);
  const [fileId, setFileId] = useState<string | null>(null);
  const [pagesProcessed, setPagesProcessed] = useState<number | null>(null);

  const [supplierName, setSupplierName] = useState("");
  const [supplierGstin, setSupplierGstin] = useState("");
  const [supplierPhone, setSupplierPhone] = useState("");
  const [invoiceNumber, setInvoiceNumber] = useState("");
  const [invoiceDate, setInvoiceDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [subtotal, setSubtotal] = useState("");
  const [taxAmount, setTaxAmount] = useState("");
  const [totalAmount, setTotalAmount] = useState("");
  const [notes, setNotes] = useState("");
  const [lines, setLines] = useState<LineDraft[]>([emptyLine()]);
  const [purchaseOrderId, setPurchaseOrderId] = useState("");
  const [lotId, setLotId] = useState("");
  const lotsForPO = lots.filter((l) => l.poId !== null && String(l.poId) === purchaseOrderId);

  function handleScan(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setScanError(null);
    start(async () => {
      const formData = new FormData();
      formData.set("file", file);
      const result = await extractPurchaseInvoiceAction(formData);
      if (!result.ok) {
        setScanError(result.error);
        return;
      }
      const inv = result.invoice;
      setFileId(result.fileId);
      setPagesProcessed(inv.pagesProcessed);
      setSupplierName(inv.supplierName);
      setSupplierGstin(inv.supplierGst);
      setSupplierPhone(inv.supplierPhone);
      setInvoiceNumber(inv.invoiceNumber);
      if (inv.invoiceDate) setInvoiceDate(inv.invoiceDate);
      setSubtotal(inv.subtotal ? String(inv.subtotal) : "");
      setTaxAmount(inv.taxAmount ? String(inv.taxAmount) : "");
      setTotalAmount(inv.totalAmount ? String(inv.totalAmount) : "");
      if (inv.lines.length > 0) {
        setLines(inv.lines.map((l) => ({ description: l.description, quantity: String(l.quantity), unitPrice: String(l.unitPrice), hsnCode: l.hsnCode })));
      }
    });
  }

  function updateLine(idx: number, patch: Partial<LineDraft>) {
    setLines((prev) => prev.map((l, i) => (i === idx ? { ...l, ...patch } : l)));
  }

  function submit() {
    if (!supplierName.trim()) return toast.error("Supplier name is required.");
    if (!invoiceNumber.trim()) return toast.error("Invoice number is required.");
    const validLines = lines.filter((l) => l.description.trim() && l.quantity && l.unitPrice);
    if (validLines.length === 0) return toast.error("Add at least one line item.");

    start(async () => {
      const result = await createPurchaseInvoiceAction({
        supplierName,
        supplierGstin: supplierGstin || undefined,
        supplierPhone: supplierPhone || undefined,
        invoiceNumber,
        invoiceDate,
        subtotal: Number(subtotal) || 0,
        taxAmount: Number(taxAmount) || 0,
        totalAmount: Number(totalAmount) || 0,
        lines: validLines.map((l) => ({ description: l.description, quantity: Number(l.quantity), unitPrice: Number(l.unitPrice), hsnCode: l.hsnCode || undefined })),
        notes: notes || undefined,
        fileId: fileId || undefined,
        purchaseOrderId: purchaseOrderId ? Number(purchaseOrderId) : undefined,
        lotId: lotId ? Number(lotId) : undefined,
      });
      if (!result.ok) {
        toast.error(result.error);
      } else {
        toast.success("Purchase invoice captured as a draft.");
        router.push(`/accounting/purchase-invoices/${result.invoiceId}`);
      }
    });
  }

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Scan a document (optional)</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2">
          <Input ref={fileInputRef} type="file" accept=".pdf,.jpg,.jpeg,.png" onChange={handleScan} disabled={pending} />
          <p className="text-xs text-muted-foreground">A photo or scan of the supplier&apos;s invoice. Extraction can misread it — review every field below before saving.</p>
          {pending && <p className="text-sm text-muted-foreground">Reading document… this can take up to a minute.</p>}
          {scanError && <p className="text-sm text-destructive">{scanError}</p>}
          {fileId && (
            <p className="text-xs text-muted-foreground">
              {pagesProcessed !== null && `${pagesProcessed} page${pagesProcessed === 1 ? "" : "s"} read. `}
              <a href={`/api/documents/${fileId}`} target="_blank" rel="noreferrer" className="underline">
                View the scanned document
              </a>
            </p>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Invoice details</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-2">
            <Label>Supplier name</Label>
            <Input value={supplierName} onChange={(e) => setSupplierName(e.target.value)} />
          </div>
          <div className="space-y-2">
            <Label>Supplier GSTIN (optional)</Label>
            <Input value={supplierGstin} onChange={(e) => setSupplierGstin(e.target.value)} />
          </div>
          <div className="space-y-2">
            <Label>Supplier phone (optional)</Label>
            <Input value={supplierPhone} onChange={(e) => setSupplierPhone(e.target.value)} />
          </div>
          <div />
          <div className="space-y-2">
            <Label>Invoice number</Label>
            <Input value={invoiceNumber} onChange={(e) => setInvoiceNumber(e.target.value)} />
          </div>
          <div className="space-y-2">
            <Label>Invoice date</Label>
            <Input type="date" value={invoiceDate} onChange={(e) => setInvoiceDate(e.target.value)} />
          </div>
          <div className="space-y-2">
            <Label>Subtotal</Label>
            <Input type="number" min="0" step="0.01" value={subtotal} onChange={(e) => setSubtotal(e.target.value)} />
          </div>
          <div className="space-y-2">
            <Label>Tax amount</Label>
            <Input type="number" min="0" step="0.01" value={taxAmount} onChange={(e) => setTaxAmount(e.target.value)} />
          </div>
          <div className="space-y-2">
            <Label>Total amount</Label>
            <Input type="number" min="0" step="0.01" value={totalAmount} onChange={(e) => setTotalAmount(e.target.value)} />
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Link to a PO / goods receipt (optional)</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-2">
            <Label>Purchase order</Label>
            <NativeSelect
              value={purchaseOrderId}
              onChange={(e) => {
                setPurchaseOrderId(e.target.value);
                setLotId("");
              }}
            >
              <option value="">— none —</option>
              {purchaseOrders.map((po) => (
                <option key={po.id} value={po.id}>
                  {po.poNo} — {po.vendorName}
                </option>
              ))}
            </NativeSelect>
          </div>
          <div className="space-y-2">
            <Label>Goods receipt (lot)</Label>
            <NativeSelect value={lotId} onChange={(e) => setLotId(e.target.value)} disabled={!purchaseOrderId}>
              <option value="">— none —</option>
              {lotsForPO.map((lot) => (
                <option key={lot.id} value={lot.id}>
                  {lot.lotNo} ({lot.receivedDate})
                </option>
              ))}
            </NativeSelect>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex-row items-center justify-between">
          <CardTitle className="text-base">Line items</CardTitle>
          <Button type="button" variant="outline" size="sm" onClick={() => setLines([...lines, emptyLine()])}>
            <Plus className="mr-1 h-3.5 w-3.5" /> Line
          </Button>
        </CardHeader>
        <CardContent className="space-y-2">
          {lines.map((line, idx) => (
            <div key={idx} className="flex items-center gap-2">
              <Input className="flex-1" placeholder="Description" value={line.description} onChange={(e) => updateLine(idx, { description: e.target.value })} />
              <Input className="w-20" type="number" min="0" step="any" placeholder="Qty" value={line.quantity} onChange={(e) => updateLine(idx, { quantity: e.target.value })} />
              <Input className="w-24" type="number" min="0" step="any" placeholder="Rate" value={line.unitPrice} onChange={(e) => updateLine(idx, { unitPrice: e.target.value })} />
              <Input className="w-24" placeholder="HSN (opt.)" value={line.hsnCode} onChange={(e) => updateLine(idx, { hsnCode: e.target.value })} />
              <Button type="button" variant="ghost" size="icon-sm" aria-label="Remove line" disabled={lines.length === 1} onClick={() => setLines(lines.filter((_, i) => i !== idx))}>
                <Trash2 className="h-3.5 w-3.5" />
              </Button>
            </div>
          ))}
          <p className="text-xs text-muted-foreground">Add an HSN code to every line to have posting price tax line-by-line through the GST engine instead of splitting the header tax figure proportionally.</p>
        </CardContent>
      </Card>

      <Card>
        <CardContent className="space-y-4 pt-6">
          <div className="space-y-2">
            <Label>Notes (optional)</Label>
            <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} />
          </div>
          <div className="flex justify-end">
            <Button onClick={submit} disabled={pending}>
              {pending ? "Saving…" : "Save as Draft"}
            </Button>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
