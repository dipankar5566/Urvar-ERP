// Phase 4b (unification roadmap) — Sales Invoices list.
import Link from "next/link";
import { requireCapability } from "@/lib/session";
import { getSalesInvoices } from "@/modules/accounting/queries";
import { INVOICE_STATUS_VARIANT } from "@/modules/accounting/badges";
import { formatInr } from "@/lib/accounting/money";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

export default async function InvoicesPage({
  searchParams,
}: {
  searchParams: Promise<{ page?: string; status?: string; from?: string; to?: string; overdue?: string }>;
}) {
  await requireCapability("accounts");
  const sp = await searchParams;
  const pageNum = Math.max(1, Number(sp.page) || 1);
  const filter = { status: sp.status, from: sp.from, to: sp.to, overdue: sp.overdue === "1" };
  const hasFilter = !!(filter.status || filter.from || filter.to || filter.overdue);
  const { invoices, total, pageSize } = await getSalesInvoices(pageNum, filter);
  const filterQuery: Record<string, string> = {};
  if (filter.status) filterQuery.status = filter.status;
  if (filter.from) filterQuery.from = filter.from;
  if (filter.to) filterQuery.to = filter.to;
  if (filter.overdue) filterQuery.overdue = "1";
  const pageHref = (p: number) => `/accounting/invoices?${new URLSearchParams({ ...filterQuery, page: String(p) }).toString()}`;

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-semibold">Sales Invoices</h1>
          <p className="text-sm text-muted-foreground">{total === 0 ? "No invoices raised yet." : `${total} invoice${total === 1 ? "" : "s"}.`}</p>
        </div>
        <Button size="sm" render={<Link href="/accounting/invoices/new" />} nativeButton={false}>
          Create Invoice
        </Button>
      </div>

      {hasFilter && (
        <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
          Filtered
          {filter.status && (
            <span>
              · status <span className="font-medium text-foreground">{filter.status}</span>
            </span>
          )}
          {(filter.from || filter.to) && (
            <span>
              · {filter.from ?? "…"} to {filter.to ?? "…"}
            </span>
          )}
          {filter.overdue && <span className="font-medium text-foreground">· overdue</span>}
          <Link href="/accounting/invoices" className="underline">
            Clear filter
          </Link>
        </div>
      )}

      {invoices.length === 0 ? (
        <Card>
          <CardContent className="py-12 text-center text-sm text-muted-foreground">Raise an invoice from a confirmed order to get started.</CardContent>
        </Card>
      ) : (
        <Card>
          <CardContent className="p-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Invoice #</TableHead>
                  <TableHead>Customer</TableHead>
                  <TableHead>Order</TableHead>
                  <TableHead>Date</TableHead>
                  <TableHead className="text-right">Total</TableHead>
                  <TableHead>Status</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {invoices.map((inv) => (
                  <TableRow key={inv.id}>
                    <TableCell className="font-mono">
                      <Link href={`/accounting/invoices/${inv.id}`} className="hover:underline">
                        {inv.invoiceNumber}
                      </Link>
                    </TableCell>
                    <TableCell>{inv.customerName}</TableCell>
                    <TableCell className="text-muted-foreground">{inv.orderNumber ?? "—"}</TableCell>
                    <TableCell className="text-xs text-muted-foreground">{new Date(inv.invoiceDate).toLocaleDateString("en-IN")}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatInr(inv.totalAmount)}</TableCell>
                    <TableCell>
                      <Badge variant={INVOICE_STATUS_VARIANT[inv.status] ?? "secondary"}>{inv.status.replaceAll("_", " ")}</Badge>
                    </TableCell>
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
