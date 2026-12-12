"use client";

// Phase 4c (unification roadmap) — Purchase Invoice detail.
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatInr } from "@/lib/accounting/money";
import { INVOICE_STATUS_VARIANT, RECEIPT_STATUS_VARIANT } from "@/modules/accounting/badges";
import type { PurchaseInvoiceDetail } from "@/modules/accounting/queries";
import { PostInvoiceButton, CancelInvoiceButton, RecordPaymentDialog, SetVendorStateForm } from "./purchase-invoice-detail-actions";

type OpenInvoice = { id: string; invoiceNumber: string; invoiceDate: string; outstanding: string };
type PaymentAccount = { id: string; code: string; name: string };

export function PurchaseInvoiceDetailView({
  detail,
  openInvoices,
  paymentAccounts,
}: {
  detail: PurchaseInvoiceDetail;
  openInvoices: OpenInvoice[];
  paymentAccounts: PaymentAccount[];
}) {
  const { invoice, supplierName, vendorId, vendorState, items, allocations, purchaseOrder, lot, outstanding } = detail;
  const isDraft = invoice.status === "DRAFT";
  const cancellable = invoice.status !== "CANCELLED";
  const canPay = !isDraft && cancellable && Number(outstanding) > 0;
  const lineBased = items.length > 0 && items.every((i) => !!i.hsnCode);
  const needsVendorState = isDraft && !vendorState;

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <Link href="/accounting/purchase-invoices" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="size-4" /> Back to Purchase Invoices
      </Link>

      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h1 className="text-2xl font-semibold">{invoice.invoiceNumber}</h1>
          <p className="text-sm text-muted-foreground">
            {supplierName} · {new Date(invoice.invoiceDate).toLocaleDateString("en-IN")}
          </p>
          {purchaseOrder && (
            <p className="mt-1 text-xs text-muted-foreground">
              From PO <span className="font-mono">{purchaseOrder.poNo}</span>
            </p>
          )}
          {lot && (
            <p className="mt-1 text-xs text-muted-foreground">
              From goods receipt <span className="font-mono">{lot.lotNo}</span>
            </p>
          )}
        </div>
        <div className="flex items-center gap-2">
          <Badge variant={INVOICE_STATUS_VARIANT[invoice.status] ?? "secondary"}>{invoice.status.replaceAll("_", " ")}</Badge>
          {isDraft && !needsVendorState && <PostInvoiceButton invoiceId={invoice.id} />}
          {cancellable && <CancelInvoiceButton invoiceId={invoice.id} />}
        </div>
      </div>

      {needsVendorState && vendorId != null && (
        <div>
          <p className="mb-1 text-xs text-muted-foreground">{supplierName} has no state on file yet — required before this invoice can be posted (it decides CGST+SGST vs IGST).</p>
          <SetVendorStateForm vendorId={vendorId} />
        </div>
      )}

      <Card>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Description</TableHead>
                <TableHead>HSN</TableHead>
                <TableHead className="text-right">Qty</TableHead>
                <TableHead className="text-right">Rate</TableHead>
                <TableHead className="text-right">Line Total</TableHead>
                {lineBased && <TableHead className="text-right">Tax</TableHead>}
              </TableRow>
            </TableHeader>
            <TableBody>
              {items.map((item) => (
                <TableRow key={item.id}>
                  <TableCell>{item.description}</TableCell>
                  <TableCell className="text-muted-foreground">{item.hsnCode ?? "—"}</TableCell>
                  <TableCell className="text-right tabular-nums">{item.quantity}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatInr(item.unitPrice)}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatInr(item.lineTotal)}</TableCell>
                  {lineBased && (
                    <TableCell className="text-right tabular-nums text-muted-foreground">
                      {item.cgstAmount ? formatInr(Number(item.cgstAmount) + Number(item.sgstAmount ?? 0) + Number(item.igstAmount ?? 0) + Number(item.cessAmount ?? 0)) : "—"}
                    </TableCell>
                  )}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <div className="ml-auto w-64 space-y-1 text-sm">
        <div className="flex justify-between">
          <span className="text-muted-foreground">Subtotal</span>
          <span className="tabular-nums">{formatInr(invoice.subtotal)}</span>
        </div>
        {Number(invoice.cgstAmount) > 0 && (
          <div className="flex justify-between">
            <span className="text-muted-foreground">CGST</span>
            <span className="tabular-nums">{formatInr(invoice.cgstAmount)}</span>
          </div>
        )}
        {Number(invoice.sgstAmount) > 0 && (
          <div className="flex justify-between">
            <span className="text-muted-foreground">SGST</span>
            <span className="tabular-nums">{formatInr(invoice.sgstAmount)}</span>
          </div>
        )}
        {Number(invoice.igstAmount) > 0 && (
          <div className="flex justify-between">
            <span className="text-muted-foreground">IGST</span>
            <span className="tabular-nums">{formatInr(invoice.igstAmount)}</span>
          </div>
        )}
        {isDraft && (
          <div className="flex justify-between text-muted-foreground">
            <span>Tax (header)</span>
            <span className="tabular-nums">{formatInr(invoice.taxAmount)}</span>
          </div>
        )}
        <div className="flex justify-between border-t pt-1 font-semibold">
          <span>Total</span>
          <span className="tabular-nums">{formatInr(invoice.totalAmount)}</span>
        </div>
        {!isDraft && invoice.status !== "CANCELLED" && (
          <div className="flex justify-between text-muted-foreground">
            <span>Outstanding</span>
            <span className="tabular-nums">{formatInr(outstanding)}</span>
          </div>
        )}
      </div>

      {canPay && (
        <div className="flex justify-end">
          <RecordPaymentDialog supplierId={invoice.supplierId} primaryInvoice={{ id: invoice.id, invoiceNumber: invoice.invoiceNumber, outstanding }} otherOpenInvoices={openInvoices} paymentAccounts={paymentAccounts} />
        </div>
      )}

      {allocations.length > 0 && (
        <div>
          <h2 className="mb-2 text-sm font-semibold text-muted-foreground">Payments</h2>
          <div className="space-y-1">
            {allocations.map((a) => (
              <div key={a.id} className="flex items-center justify-between rounded-md border px-3 py-2 text-sm">
                <span className="font-mono">{a.paymentNumber}</span>
                <span className="text-xs text-muted-foreground">{new Date(a.paymentDate).toLocaleDateString("en-IN")}</span>
                <Badge variant={RECEIPT_STATUS_VARIANT[a.paymentStatus] ?? "secondary"}>{a.paymentStatus}</Badge>
                <span className="tabular-nums">{formatInr(a.amount)}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
