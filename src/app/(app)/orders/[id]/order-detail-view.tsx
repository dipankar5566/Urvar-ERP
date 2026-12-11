"use client";

import { useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { ArrowLeft } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { NativeSelect } from "@/components/form-dialog";
import { fmtMoney } from "@/lib/format";
import { fmtDateTime } from "@/lib/dates";
import { updateOrderStatus } from "@/modules/quotations/actions";
import { ORDER_STATUSES, PAYMENT_STATUSES } from "@/modules/quotations/types";
import { ORDER_STATUS_LABELS, ORDER_STATUS_VARIANT, PAYMENT_STATUS_LABELS, PAYMENT_STATUS_VARIANT } from "@/modules/quotations/badges";
import type { OrderDetail } from "@/modules/quotations/queries";

function money(v: string): string {
  return fmtMoney(Number(v));
}

export function OrderDetailView({ detail, hasCrmIdentity }: { detail: OrderDetail; hasCrmIdentity: boolean }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const { order, customerName, customerNumber, quotationNumber, items } = detail;

  function setStatus(patch: { status?: typeof order.status; paymentStatus?: typeof order.paymentStatus }) {
    startTransition(async () => {
      const result = await updateOrderStatus(order.id, patch);
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      toast.success("Updated");
      router.refresh();
    });
  }

  return (
    <div className="mx-auto max-w-4xl">
      <Link href="/orders" className="mb-4 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="size-4" /> Back to Orders
      </Link>

      <div className="mb-4 flex items-start justify-between">
        <div>
          <h1 className="text-2xl font-semibold">{order.orderNumber}</h1>
          <p className="text-sm text-muted-foreground">
            {customerName} ({customerNumber}) · {order.district}, {order.state} · Ordered {fmtDateTime(order.orderedAt)}
          </p>
          {quotationNumber && (
            <p className="mt-1 text-xs text-muted-foreground">
              From quotation{" "}
              <Link href={`/quotations/${order.quotationId}`} className="underline">
                {quotationNumber}
              </Link>
            </p>
          )}
        </div>
        <div className="text-right">
          <Badge variant={ORDER_STATUS_VARIANT[order.status]}>{ORDER_STATUS_LABELS[order.status]}</Badge>
          <div className="mt-1">
            <Badge variant={PAYMENT_STATUS_VARIANT[order.paymentStatus]}>{PAYMENT_STATUS_LABELS[order.paymentStatus]}</Badge>
          </div>
        </div>
      </div>

      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>#</TableHead>
            <TableHead>Description</TableHead>
            <TableHead className="text-right">Qty</TableHead>
            <TableHead className="text-right">Unit Price</TableHead>
            <TableHead className="text-right">Line Total</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {items.map((item) => (
            <TableRow key={item.id}>
              <TableCell>{item.lineNumber}</TableCell>
              <TableCell>{item.description}</TableCell>
              <TableCell className="text-right">{item.quantity}</TableCell>
              <TableCell className="text-right">{money(item.unitPrice)}</TableCell>
              <TableCell className="text-right">{money(item.lineTotal)}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>

      <div className="mt-4 ml-auto w-48 border-t pt-2 text-right text-sm font-semibold">Total: {money(order.totalAmount)}</div>

      {hasCrmIdentity && (
        <div className="mt-6 grid grid-cols-2 gap-4 sm:w-96">
          <div>
            <label className="mb-1 block text-xs text-muted-foreground">Order Status</label>
            <NativeSelect
              value={order.status}
              onChange={(e) => setStatus({ status: e.target.value as typeof order.status })}
              disabled={pending}
            >
              {ORDER_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {ORDER_STATUS_LABELS[s]}
                </option>
              ))}
            </NativeSelect>
          </div>
          <div>
            <label className="mb-1 block text-xs text-muted-foreground">Payment Status</label>
            <NativeSelect
              value={order.paymentStatus}
              onChange={(e) => setStatus({ paymentStatus: e.target.value as typeof order.paymentStatus })}
              disabled={pending}
            >
              {PAYMENT_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {PAYMENT_STATUS_LABELS[s]}
                </option>
              ))}
            </NativeSelect>
          </div>
        </div>
      )}
    </div>
  );
}
