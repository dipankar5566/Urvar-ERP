"use client";

import { useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { ArrowLeft, Download, Mail } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { fmtMoney } from "@/lib/format";
import { fmtDateTime } from "@/lib/dates";
import { updateQuotationStatus, emailQuotation } from "@/modules/quotations/actions";
import { QUOTATION_STATUS_LABELS, QUOTATION_STATUS_VARIANT } from "@/modules/quotations/badges";
import type { QuotationDetail } from "@/modules/quotations/queries";

function money(v: string): string {
  return fmtMoney(Number(v));
}

export function QuotationDetailView({ detail, hasCrmIdentity }: { detail: QuotationDetail; hasCrmIdentity: boolean }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const { quotation, leadName, leadNumber, customerName, customerNumber, createdByName, items, order } = detail;

  function setStatus(status: "SENT" | "ACCEPTED" | "REJECTED") {
    startTransition(async () => {
      const result = await updateQuotationStatus(quotation.id, status);
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      toast.success(`Quotation ${status.toLowerCase()}`);
      if (result.orderId) router.push(`/orders/${result.orderId}`);
      else router.refresh();
    });
  }

  function sendEmail() {
    startTransition(async () => {
      const result = await emailQuotation(quotation.id);
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      toast.success("Emailed");
    });
  }

  return (
    <div className="mx-auto max-w-4xl">
      <Link href="/quotations" className="mb-4 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="size-4" /> Back to Quotations
      </Link>

      <div className="mb-4 flex items-start justify-between">
        <div>
          <h1 className="text-2xl font-semibold">{quotation.quotationNumber}</h1>
          <p className="text-sm text-muted-foreground">
            For {customerName ?? leadName ?? "—"} {customerNumber ?? leadNumber ? `(${customerNumber ?? leadNumber})` : ""} · Created by{" "}
            {createdByName ?? "—"} · {fmtDateTime(quotation.createdAt)}
          </p>
          {order && (
            <p className="mt-1 text-xs text-muted-foreground">
              Converted to order{" "}
              <Link href={`/orders/${order.id}`} className="underline">
                {order.orderNumber}
              </Link>
            </p>
          )}
        </div>
        <Badge variant={QUOTATION_STATUS_VARIANT[quotation.status]}>{QUOTATION_STATUS_LABELS[quotation.status]}</Badge>
      </div>

      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Product</TableHead>
            <TableHead className="text-right">Qty</TableHead>
            <TableHead className="text-right">Unit Price</TableHead>
            <TableHead className="text-right">Disc %</TableHead>
            <TableHead className="text-right">Line Total</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {items.map(({ item, product }) => (
            <TableRow key={item.id}>
              <TableCell>
                {product.name} <span className="text-muted-foreground">({product.sku})</span>
              </TableCell>
              <TableCell className="text-right">
                {item.quantity} {product.unit}
              </TableCell>
              <TableCell className="text-right">{money(item.unitPrice)}</TableCell>
              <TableCell className="text-right">{item.discountPercent}%</TableCell>
              <TableCell className="text-right">{money(item.lineTotal)}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>

      <div className="mt-4 ml-auto w-64 text-sm">
        <div className="flex justify-between py-1">
          <span>Subtotal</span>
          <span>{money(quotation.subtotal)}</span>
        </div>
        <div className="flex justify-between py-1">
          <span>Discount ({quotation.discountPercent}%)</span>
          <span>-{money(quotation.discountAmount)}</span>
        </div>
        <div className="flex justify-between py-1">
          <span>Tax (GST)</span>
          <span>{money(quotation.taxAmount)}</span>
        </div>
        <div className="flex justify-between py-1">
          <span>Freight</span>
          <span>{money(quotation.freightAmount)}</span>
        </div>
        <div className="flex justify-between border-t py-2 font-semibold">
          <span>Total</span>
          <span>{money(quotation.totalAmount)}</span>
        </div>
      </div>

      <div className="mt-6 flex flex-wrap gap-2">
        <a href={`/api/quotations/${quotation.id}/pdf`} target="_blank" rel="noreferrer">
          <Button variant="outline" size="sm">
            <Download className="mr-1 size-4" /> Download PDF
          </Button>
        </a>
        {hasCrmIdentity && (
          <>
            <Button variant="outline" size="sm" onClick={sendEmail} disabled={pending}>
              <Mail className="mr-1 size-4" /> Email
            </Button>
            {quotation.status === "DRAFT" && (
              <Button size="sm" onClick={() => setStatus("SENT")} disabled={pending}>
                Mark as Sent
              </Button>
            )}
            {quotation.status === "SENT" && (
              <>
                <Button size="sm" onClick={() => setStatus("ACCEPTED")} disabled={pending}>
                  Accept (creates Order)
                </Button>
                <Button variant="outline" size="sm" onClick={() => setStatus("REJECTED")} disabled={pending}>
                  Reject
                </Button>
              </>
            )}
          </>
        )}
      </div>
    </div>
  );
}
