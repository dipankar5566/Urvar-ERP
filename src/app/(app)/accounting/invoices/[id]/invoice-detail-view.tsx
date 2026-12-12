"use client";

// Phase 4b (unification roadmap) — Sales Invoice detail.
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatInr } from "@/lib/accounting/money";
import { INVOICE_STATUS_VARIANT, RECEIPT_STATUS_VARIANT } from "@/modules/accounting/badges";
import type { SalesInvoiceDetail } from "@/modules/accounting/queries";
import { CancelInvoiceButton, CreateCreditNoteDialog, RecordReceiptDialog } from "./invoice-detail-actions";

type OpenInvoice = { id: string; invoiceNumber: string; invoiceDate: string; outstanding: string };
type DepositAccount = { id: string; code: string; name: string };

export function InvoiceDetailView({
  detail,
  openInvoices,
  depositAccounts,
}: {
  detail: SalesInvoiceDetail;
  openInvoices: OpenInvoice[];
  depositAccounts: DepositAccount[];
}) {
  const { invoice, customerName, customerNumber, orderNumber, items, allocations, creditNotes, dispatches, outstanding } = detail;
  const cancellable = invoice.status !== "CANCELLED";
  const canReceive = cancellable && Number(outstanding) > 0;
  const canCredit = cancellable;

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <Link href="/accounting/invoices" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="size-4" /> Back to Invoices
      </Link>

      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h1 className="text-2xl font-semibold">{invoice.invoiceNumber}</h1>
          <p className="text-sm text-muted-foreground">
            {customerName} ({customerNumber}) · {new Date(invoice.invoiceDate).toLocaleDateString("en-IN")}
            {invoice.dueDate && <> · due {new Date(invoice.dueDate).toLocaleDateString("en-IN")}</>}
          </p>
          {orderNumber && (
            <p className="mt-1 text-xs text-muted-foreground">
              From order{" "}
              <Link href={`/orders/${invoice.orderId}`} className="underline">
                {orderNumber}
              </Link>
            </p>
          )}
        </div>
        <div className="flex items-center gap-2">
          <Badge variant={INVOICE_STATUS_VARIANT[invoice.status] ?? "secondary"}>{invoice.status.replaceAll("_", " ")}</Badge>
          {cancellable && <CancelInvoiceButton invoiceId={invoice.id} />}
        </div>
      </div>

      <Card>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>#</TableHead>
                <TableHead>Description</TableHead>
                <TableHead>HSN</TableHead>
                <TableHead className="text-right">Qty</TableHead>
                <TableHead className="text-right">Rate</TableHead>
                <TableHead className="text-right">Taxable</TableHead>
                <TableHead className="text-right">Tax</TableHead>
                <TableHead className="text-right">Line Total</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {items.map((item) => (
                <TableRow key={item.id}>
                  <TableCell>{item.lineNumber}</TableCell>
                  <TableCell>{item.description}</TableCell>
                  <TableCell className="text-muted-foreground">{item.hsnCode ?? "—"}</TableCell>
                  <TableCell className="text-right tabular-nums">
                    {item.quantity} {item.unit}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{formatInr(item.unitPrice)}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatInr(item.taxableValue)}</TableCell>
                  <TableCell className="text-right tabular-nums text-muted-foreground">{formatInr(Number(item.cgstAmount) + Number(item.sgstAmount) + Number(item.igstAmount) + Number(item.cessAmount))}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatInr(item.lineTotal)}</TableCell>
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
        {Number(invoice.freightAmount) > 0 && (
          <div className="flex justify-between">
            <span className="text-muted-foreground">Freight</span>
            <span className="tabular-nums">{formatInr(invoice.freightAmount)}</span>
          </div>
        )}
        {Number(invoice.discountAmount) > 0 && (
          <div className="flex justify-between">
            <span className="text-muted-foreground">Discount</span>
            <span className="tabular-nums">−{formatInr(invoice.discountAmount)}</span>
          </div>
        )}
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
        {Number(invoice.roundOff) !== 0 && (
          <div className="flex justify-between">
            <span className="text-muted-foreground">Round off</span>
            <span className="tabular-nums">{formatInr(invoice.roundOff)}</span>
          </div>
        )}
        <div className="flex justify-between border-t pt-1 font-semibold">
          <span>Total</span>
          <span className="tabular-nums">{formatInr(invoice.totalAmount)}</span>
        </div>
        {invoice.status !== "CANCELLED" && (
          <div className="flex justify-between text-muted-foreground">
            <span>Outstanding</span>
            <span className="tabular-nums">{formatInr(outstanding)}</span>
          </div>
        )}
      </div>

      {(canReceive || canCredit) && (
        <div className="flex justify-end gap-2">
          {canCredit && <CreateCreditNoteDialog invoiceId={invoice.id} />}
          {canReceive && <RecordReceiptDialog customerId={invoice.customerId} primaryInvoice={{ id: invoice.id, invoiceNumber: invoice.invoiceNumber, outstanding }} otherOpenInvoices={openInvoices} depositAccounts={depositAccounts} />}
        </div>
      )}

      {allocations.length > 0 && (
        <div>
          <h2 className="mb-2 text-sm font-semibold text-muted-foreground">Receipts</h2>
          <div className="space-y-1">
            {allocations.map((a) => (
              <div key={a.id} className="flex items-center justify-between rounded-md border px-3 py-2 text-sm">
                <span className="font-mono">{a.receiptNumber}</span>
                <span className="text-xs text-muted-foreground">{new Date(a.receiptDate).toLocaleDateString("en-IN")}</span>
                <Badge variant={RECEIPT_STATUS_VARIANT[a.receiptStatus] ?? "secondary"}>{a.receiptStatus}</Badge>
                <span className="tabular-nums">{formatInr(a.amount)}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {creditNotes.length > 0 && (
        <div>
          <h2 className="mb-2 text-sm font-semibold text-muted-foreground">Credit Notes</h2>
          <div className="space-y-1">
            {creditNotes.map((c) => (
              <div key={c.id} className="flex items-center justify-between rounded-md border px-3 py-2 text-sm">
                <span className="font-mono">{c.creditNoteNumber}</span>
                <span className="text-xs text-muted-foreground">{new Date(c.noteDate).toLocaleDateString("en-IN")}</span>
                {c.cancelledAt && <Badge variant="destructive">CANCELLED</Badge>}
                <span className="tabular-nums">{formatInr(c.totalAmount)}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {dispatches.length > 0 && (
        <div>
          <h2 className="mb-2 text-sm font-semibold text-muted-foreground">Linked Dispatches</h2>
          <p className="mb-2 text-xs text-muted-foreground">Batch dispatches whose challan/invoice reference names this invoice number.</p>
          <div className="space-y-1">
            {dispatches.map((d) => (
              <div key={d.id} className="flex items-center justify-between rounded-md border px-3 py-2 text-sm">
                <span className="font-mono">{d.batchNo}</span>
                <span className="text-muted-foreground">{d.vehicleNo ?? "—"}</span>
                <span className="tabular-nums">
                  {d.qty} {d.uom}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
