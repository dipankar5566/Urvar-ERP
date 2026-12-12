"use client";

// Phase 4b (unification roadmap) — New Sales Invoice form.
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { NativeSelect } from "@/components/form-dialog";
import { fmtMoney } from "@/lib/format";
import { createInvoiceFromOrderAction } from "@/modules/accounting/actions";

type OrderOption = { id: string; orderNumber: string; customerName: string; totalAmount: string; orderedAt: string };

export function InvoiceForm({ orders }: { orders: OrderOption[] }) {
  const router = useRouter();
  const [pending, start] = useTransition();

  const [orderId, setOrderId] = useState(orders[0]?.id ?? "");
  const [dueDate, setDueDate] = useState("");
  const [freightAmount, setFreightAmount] = useState("");
  const [discountAmount, setDiscountAmount] = useState("");
  const [notes, setNotes] = useState("");

  if (orders.length === 0) {
    return (
      <Card>
        <CardContent className="py-12 text-center text-sm text-muted-foreground">No order has an uninvoiced line right now.</CardContent>
      </Card>
    );
  }

  function submit() {
    if (!orderId) return toast.error("Choose an order.");
    start(async () => {
      const result = await createInvoiceFromOrderAction({
        orderId,
        dueDate: dueDate || undefined,
        freightAmount: freightAmount ? Number(freightAmount) : undefined,
        discountAmount: discountAmount ? Number(discountAmount) : undefined,
        notes: notes || undefined,
      });
      if (!result.ok) {
        toast.error(result.error);
      } else {
        toast.success("Invoice posted.");
        router.push(`/accounting/invoices/${result.invoiceId}`);
      }
    });
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Invoice details</CardTitle>
      </CardHeader>
      <CardContent className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-2 sm:col-span-2">
          <Label>Order</Label>
          <NativeSelect value={orderId} onChange={(e) => setOrderId(e.target.value)}>
            {orders.map((o) => (
              <option key={o.id} value={o.id}>
                {o.orderNumber} — {o.customerName} ({fmtMoney(Number(o.totalAmount))})
              </option>
            ))}
          </NativeSelect>
        </div>
        <div className="space-y-2">
          <Label htmlFor="dueDate">Due date (optional)</Label>
          <Input id="dueDate" type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
        </div>
        <div />
        <div className="space-y-2">
          <Label htmlFor="freight">Freight (optional)</Label>
          <Input id="freight" type="number" min="0" step="0.01" value={freightAmount} onChange={(e) => setFreightAmount(e.target.value)} />
        </div>
        <div className="space-y-2">
          <Label htmlFor="discount">Discount (optional)</Label>
          <Input id="discount" type="number" min="0" step="0.01" value={discountAmount} onChange={(e) => setDiscountAmount(e.target.value)} />
        </div>
        <div className="space-y-2 sm:col-span-2">
          <Label htmlFor="notes">Notes (optional)</Label>
          <Textarea id="notes" value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} />
        </div>
        <div className="flex justify-end sm:col-span-2">
          <Button onClick={submit} disabled={pending}>
            {pending ? "Posting…" : "Create & Post Invoice"}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
