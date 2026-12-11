"use client";

import Link from "next/link";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { fmtMoney } from "@/lib/format";
import { fmtDateTime } from "@/lib/dates";
import { ORDER_STATUS_LABELS, ORDER_STATUS_VARIANT, PAYMENT_STATUS_LABELS, PAYMENT_STATUS_VARIANT } from "@/modules/quotations/badges";
import type { OrderRow } from "@/modules/quotations/queries";

function money(v: string): string {
  return fmtMoney(Number(v));
}

export function OrdersView({ orders }: { orders: OrderRow[] }) {
  return (
    <div>
      <div className="mb-4">
        <h1 className="text-2xl font-semibold">Orders</h1>
        <p className="text-sm text-muted-foreground">Created by quotation acceptance — unification roadmap Phase 3c. CRM never had this page.</p>
      </div>

      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Order #</TableHead>
            <TableHead>Customer</TableHead>
            <TableHead>Location</TableHead>
            <TableHead>Status</TableHead>
            <TableHead>Payment</TableHead>
            <TableHead className="text-right">Total</TableHead>
            <TableHead>Ordered</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {orders.map((o) => (
            <TableRow key={o.id} className="cursor-pointer" onClick={() => (window.location.href = `/orders/${o.id}`)}>
              <TableCell>
                <Link href={`/orders/${o.id}`} className="hover:underline">
                  {o.orderNumber}
                </Link>
              </TableCell>
              <TableCell>
                {o.customerName} <span className="text-muted-foreground">({o.customerNumber})</span>
              </TableCell>
              <TableCell>
                {o.district}, {o.state}
              </TableCell>
              <TableCell>
                <Badge variant={ORDER_STATUS_VARIANT[o.status]}>{ORDER_STATUS_LABELS[o.status]}</Badge>
              </TableCell>
              <TableCell>
                <Badge variant={PAYMENT_STATUS_VARIANT[o.paymentStatus]}>{PAYMENT_STATUS_LABELS[o.paymentStatus]}</Badge>
              </TableCell>
              <TableCell className="text-right">{money(o.totalAmount)}</TableCell>
              <TableCell>{fmtDateTime(o.orderedAt)}</TableCell>
            </TableRow>
          ))}
          {orders.length === 0 && (
            <TableRow>
              <TableCell colSpan={7} className="text-center text-muted-foreground">
                No orders yet.
              </TableCell>
            </TableRow>
          )}
        </TableBody>
      </Table>
    </div>
  );
}
