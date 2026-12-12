// Phase 4c (unification roadmap) — Supplier Payments list. Recording a
// payment happens from the purchase invoice it's allocated against
// (/accounting/purchase-invoices/[id]) — this page is the ledger of what's
// already been recorded, plus Cancel.
import Link from "next/link";
import { requireCapability } from "@/lib/session";
import { getSupplierPayments } from "@/modules/accounting/queries";
import { PAYMENT_METHOD_LABELS, RECEIPT_STATUS_VARIANT } from "@/modules/accounting/badges";
import { formatInr } from "@/lib/accounting/money";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { CancelSupplierPaymentButton } from "./supplier-payment-actions";

export default async function SupplierPaymentsPage({ searchParams }: { searchParams: Promise<{ page?: string }> }) {
  await requireCapability("accounts");
  const { page } = await searchParams;
  const pageNum = Math.max(1, Number(page) || 1);
  const { payments, total, pageSize } = await getSupplierPayments(pageNum);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">Supplier Payments</h1>
        <p className="text-sm text-muted-foreground">{total === 0 ? "No payments recorded yet." : `${total} payment${total === 1 ? "" : "s"}. Record one from the purchase invoice it settles.`}</p>
      </div>

      {payments.length === 0 ? (
        <Card>
          <CardContent className="py-12 text-center text-sm text-muted-foreground">Open a posted purchase invoice and use &ldquo;Record Payment&rdquo; to get started.</CardContent>
        </Card>
      ) : (
        <Card>
          <CardContent className="p-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Payment #</TableHead>
                  <TableHead>Supplier</TableHead>
                  <TableHead>Date</TableHead>
                  <TableHead>Method</TableHead>
                  <TableHead>Paid from</TableHead>
                  <TableHead className="text-right">Amount</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="w-24" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {payments.map((p) => (
                  <TableRow key={p.id}>
                    <TableCell className="font-mono">{p.paymentNumber}</TableCell>
                    <TableCell>{p.supplierName}</TableCell>
                    <TableCell className="text-xs text-muted-foreground">{new Date(p.paymentDate).toLocaleDateString("en-IN")}</TableCell>
                    <TableCell className="text-muted-foreground">{PAYMENT_METHOD_LABELS[p.method] ?? p.method}</TableCell>
                    <TableCell className="text-muted-foreground">
                      {p.paymentAccountCode} {p.paymentAccountName}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{formatInr(p.amount)}</TableCell>
                    <TableCell>
                      <Badge variant={RECEIPT_STATUS_VARIANT[p.status] ?? "secondary"}>{p.status}</Badge>
                    </TableCell>
                    <TableCell className="text-right">{p.status === "POSTED" && <CancelSupplierPaymentButton paymentId={p.id} />}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}

      {total > pageSize && (
        <div className="flex items-center justify-between text-sm">
          <span className="text-muted-foreground">
            Page {pageNum} of {Math.ceil(total / pageSize)}
          </span>
          <div className="flex gap-2">
            {pageNum > 1 && (
              <Link className="underline" href={`/accounting/supplier-payments?page=${pageNum - 1}`}>
                Previous
              </Link>
            )}
            {pageNum * pageSize < total && (
              <Link className="underline" href={`/accounting/supplier-payments?page=${pageNum + 1}`}>
                Next
              </Link>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
