// Phase 4b (unification roadmap) — Credit Notes list. Creating one happens
// from the invoice it adjusts (/accounting/invoices/[id]).
import Link from "next/link";
import { requireCapability } from "@/lib/session";
import { getCreditNotes } from "@/modules/accounting/queries";
import { CREDIT_NOTE_REASON_LABELS } from "@/modules/accounting/badges";
import { formatInr } from "@/lib/accounting/money";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { CancelCreditNoteButton } from "./credit-note-actions";

export default async function CreditNotesPage({ searchParams }: { searchParams: Promise<{ page?: string }> }) {
  await requireCapability("accounts");
  const { page } = await searchParams;
  const pageNum = Math.max(1, Number(page) || 1);
  const { creditNotes, total, pageSize } = await getCreditNotes(pageNum);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">Credit Notes</h1>
        <p className="text-sm text-muted-foreground">{total === 0 ? "No credit notes issued yet." : `${total} credit note${total === 1 ? "" : "s"}. Issue one from the invoice it adjusts.`}</p>
      </div>

      {creditNotes.length === 0 ? (
        <Card>
          <CardContent className="py-12 text-center text-sm text-muted-foreground">Open an invoice and use &ldquo;Create Credit Note&rdquo; to get started.</CardContent>
        </Card>
      ) : (
        <Card>
          <CardContent className="p-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Credit Note #</TableHead>
                  <TableHead>Customer</TableHead>
                  <TableHead>Against Invoice</TableHead>
                  <TableHead>Date</TableHead>
                  <TableHead>Reason</TableHead>
                  <TableHead className="text-right">Amount</TableHead>
                  <TableHead className="w-24" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {creditNotes.map((c) => (
                  <TableRow key={c.id}>
                    <TableCell className="font-mono">{c.creditNoteNumber}</TableCell>
                    <TableCell>{c.customerName}</TableCell>
                    <TableCell className="text-muted-foreground">{c.invoiceNumber ?? "—"}</TableCell>
                    <TableCell className="text-xs text-muted-foreground">{new Date(c.noteDate).toLocaleDateString("en-IN")}</TableCell>
                    <TableCell className="text-muted-foreground">{CREDIT_NOTE_REASON_LABELS[c.reason] ?? c.reason}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatInr(c.totalAmount)}</TableCell>
                    <TableCell className="text-right">
                      {c.cancelledAt ? <Badge variant="destructive">CANCELLED</Badge> : <CancelCreditNoteButton creditNoteId={c.id} />}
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
              <Link className="underline" href={`/accounting/credit-notes?page=${pageNum - 1}`}>
                Previous
              </Link>
            )}
            {pageNum * pageSize < total && (
              <Link className="underline" href={`/accounting/credit-notes?page=${pageNum + 1}`}>
                Next
              </Link>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
