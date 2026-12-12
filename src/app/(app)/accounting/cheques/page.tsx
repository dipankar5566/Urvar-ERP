// Phase 4d (unification roadmap) — Cheques in transit.
import { requireCapability } from "@/lib/session";
import { getCheques, getBankAccounts } from "@/modules/accounting/queries";
import { CHEQUE_STATUS_VARIANT } from "@/modules/accounting/badges";
import { formatInr } from "@/lib/accounting/money";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { TransferChequeButton, ReopenChequeButton } from "./cheque-actions";

export default async function ChequesPage() {
  await requireCapability("accounts");
  const [{ cheques, total }, banks] = await Promise.all([getCheques(1), getBankAccounts()]);
  const bankLedgers = banks.map((b) => ({ id: b.bank.ledgerAccountId, code: b.ledgerCode, name: b.ledgerName }));

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">Cheques</h1>
        <p className="text-sm text-muted-foreground">
          {total === 0 ? "No cheques recorded yet — one opens automatically when a receipt or supplier payment uses the Cheque method." : `${total} cheque${total === 1 ? "" : "s"}.`}
        </p>
      </div>

      {cheques.length === 0 ? (
        <Card>
          <CardContent className="py-12 text-center text-sm text-muted-foreground">Nothing in transit.</CardContent>
        </Card>
      ) : (
        <Card>
          <CardContent className="p-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Cheque #</TableHead>
                  <TableHead>Direction</TableHead>
                  <TableHead>Date</TableHead>
                  <TableHead className="text-right">Amount</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="w-56" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {cheques.map((c) => (
                  <TableRow key={c.id}>
                    <TableCell className="font-mono">{c.chequeNumber ?? "—"}</TableCell>
                    <TableCell className="text-muted-foreground">{c.direction === "RECEIVED" ? "Received" : "Issued"}</TableCell>
                    <TableCell className="text-xs text-muted-foreground">{new Date(c.chequeDate).toLocaleDateString("en-IN")}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatInr(c.amount)}</TableCell>
                    <TableCell>
                      <Badge variant={CHEQUE_STATUS_VARIANT[c.status] ?? "secondary"}>{c.status}</Badge>
                    </TableCell>
                    <TableCell className="text-right">
                      {c.status === "OPEN" && <TransferChequeButton chequeId={c.id} direction={c.direction} bankLedgers={bankLedgers} />}
                      {(c.status === "DEPOSITED" || c.status === "CLEARED") && <ReopenChequeButton chequeId={c.id} />}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
