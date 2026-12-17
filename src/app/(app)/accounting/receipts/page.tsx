// Phase 4b (unification roadmap) — Receipts list. Recording a receipt
// happens from the invoice it's allocated against (/accounting/invoices/[id])
// — this page is the ledger of what's already been recorded, plus Cancel.
import Link from "next/link";
import { requireCapability } from "@/lib/session";
import { getReceipts } from "@/modules/accounting/queries";
import { PAYMENT_METHOD_LABELS, RECEIPT_STATUS_VARIANT } from "@/modules/accounting/badges";
import { formatInr } from "@/lib/accounting/money";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { CancelReceiptButton } from "./receipt-actions";

export default async function ReceiptsPage({
  searchParams,
}: {
  searchParams: Promise<{ page?: string; from?: string; to?: string }>;
}) {
  await requireCapability("accounts");
  const sp = await searchParams;
  const pageNum = Math.max(1, Number(sp.page) || 1);
  const filter = { from: sp.from, to: sp.to };
  const hasFilter = !!(filter.from || filter.to);
  const { receipts, total, pageSize } = await getReceipts(pageNum, filter);
  const filterQuery: Record<string, string> = {};
  if (filter.from) filterQuery.from = filter.from;
  if (filter.to) filterQuery.to = filter.to;
  const pageHref = (p: number) => `/accounting/receipts?${new URLSearchParams({ ...filterQuery, page: String(p) }).toString()}`;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">Receipts</h1>
        <p className="text-sm text-muted-foreground">{total === 0 ? "No receipts recorded yet." : `${total} receipt${total === 1 ? "" : "s"}. Record one from the invoice it settles.`}</p>
      </div>

      {hasFilter && (
        <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
          Filtered · {filter.from ?? "…"} to {filter.to ?? "…"}
          <Link href="/accounting/receipts" className="underline">
            Clear filter
          </Link>
        </div>
      )}

      {receipts.length === 0 ? (
        <Card>
          <CardContent className="py-12 text-center text-sm text-muted-foreground">Open an invoice and use &ldquo;Record Receipt&rdquo; to get started.</CardContent>
        </Card>
      ) : (
        <Card>
          <CardContent className="p-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Receipt #</TableHead>
                  <TableHead>Customer</TableHead>
                  <TableHead>Date</TableHead>
                  <TableHead>Method</TableHead>
                  <TableHead>Deposited to</TableHead>
                  <TableHead className="text-right">Amount</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="w-24" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {receipts.map((r) => (
                  <TableRow key={r.id}>
                    <TableCell className="font-mono">{r.receiptNumber}</TableCell>
                    <TableCell>{r.customerName}</TableCell>
                    <TableCell className="text-xs text-muted-foreground">{new Date(r.receiptDate).toLocaleDateString("en-IN")}</TableCell>
                    <TableCell className="text-muted-foreground">{PAYMENT_METHOD_LABELS[r.method] ?? r.method}</TableCell>
                    <TableCell className="text-muted-foreground">
                      {r.depositAccountCode} {r.depositAccountName}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{formatInr(r.amount)}</TableCell>
                    <TableCell>
                      <Badge variant={RECEIPT_STATUS_VARIANT[r.status] ?? "secondary"}>{r.status}</Badge>
                    </TableCell>
                    <TableCell className="text-right">{r.status === "POSTED" && <CancelReceiptButton receiptId={r.id} />}</TableCell>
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
              <Link className="underline" href={pageHref(pageNum - 1)}>
                Previous
              </Link>
            )}
            {pageNum * pageSize < total && (
              <Link className="underline" href={pageHref(pageNum + 1)}>
                Next
              </Link>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
