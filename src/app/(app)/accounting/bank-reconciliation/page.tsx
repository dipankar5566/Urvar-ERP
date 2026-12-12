// Phase 4d (unification roadmap) — Bank statement import + reconciliation.
import { requireCapability } from "@/lib/session";
import { getBankAccounts, getStatementLines, getReconciliationSummary, getExpenseCategoryAccounts, getIncomeCategoryAccounts } from "@/modules/accounting/queries";
import { formatInr } from "@/lib/accounting/money";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ImportStatementDialog, IgnoreStatementLineButton, RestoreStatementLineButton, UnmatchStatementLineButton, CreateTxnFromLineDialog } from "./reconciliation-actions";

const STATUS_VARIANT: Record<string, "default" | "secondary" | "outline" | "destructive"> = { UNMATCHED: "outline", MATCHED: "default", IGNORED: "secondary" };

export default async function BankReconciliationPage({ searchParams }: { searchParams: Promise<{ bank?: string }> }) {
  await requireCapability("accounts");
  const { bank: bankParam } = await searchParams;
  const banks = await getBankAccounts();
  const selectedBankId = bankParam ?? banks[0]?.bank.id;

  if (!selectedBankId) {
    return (
      <div className="space-y-6">
        <h1 className="text-2xl font-semibold">Bank Reconciliation</h1>
        <Card>
          <CardContent className="py-12 text-center text-sm text-muted-foreground">Add a bank account first.</CardContent>
        </Card>
      </div>
    );
  }

  const [lines, summary, expenseAccounts, incomeAccounts] = await Promise.all([
    getStatementLines(selectedBankId),
    getReconciliationSummary(selectedBankId, new Date()),
    getExpenseCategoryAccounts(),
    getIncomeCategoryAccounts(),
  ]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h1 className="text-2xl font-semibold">Bank Reconciliation</h1>
          <p className="text-sm text-muted-foreground">Upload a statement, auto-match it to posted entries, and turn any leftover charge or interest line into a transaction.</p>
        </div>
        <ImportStatementDialog banks={banks.map((b) => ({ id: b.bank.id, displayName: b.bank.displayName }))} selectedBankId={selectedBankId} />
      </div>

      <div className="flex flex-wrap gap-2">
        {banks.map((b) => (
          <a key={b.bank.id} href={`/accounting/bank-reconciliation?bank=${b.bank.id}`} className={`rounded-full border px-3 py-1 text-xs ${b.bank.id === selectedBankId ? "bg-primary text-primary-foreground" : "text-muted-foreground"}`}>
            {b.bank.displayName}
          </a>
        ))}
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Summary as of today</CardTitle>
        </CardHeader>
        <CardContent className="grid grid-cols-2 gap-4 text-sm sm:grid-cols-4">
          <div>
            <p className="text-muted-foreground">Book balance</p>
            <p className="tabular-nums font-semibold">{formatInr(summary.bookBalance)}</p>
          </div>
          <div>
            <p className="text-muted-foreground">Adjusted book balance</p>
            <p className="tabular-nums font-semibold">{formatInr(summary.adjustedBookBalance)}</p>
          </div>
          <div>
            <p className="text-muted-foreground">Unmatched statement lines</p>
            <p className="tabular-nums font-semibold">{summary.unmatchedStatementLines}</p>
          </div>
          <div>
            <p className="text-muted-foreground">Unmatched journal lines</p>
            <p className="tabular-nums font-semibold">{summary.unmatchedJournalLines}</p>
          </div>
        </CardContent>
      </Card>

      {lines.length === 0 ? (
        <Card>
          <CardContent className="py-12 text-center text-sm text-muted-foreground">No statement lines imported for this bank yet.</CardContent>
        </Card>
      ) : (
        <Card>
          <CardContent className="p-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Date</TableHead>
                  <TableHead>Description</TableHead>
                  <TableHead className="text-right">Withdrawal</TableHead>
                  <TableHead className="text-right">Deposit</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="w-56" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {lines.map((l) => (
                  <TableRow key={l.id}>
                    <TableCell className="text-xs text-muted-foreground">{new Date(l.txnDate).toLocaleDateString("en-IN")}</TableCell>
                    <TableCell>{l.description}</TableCell>
                    <TableCell className="text-right tabular-nums">{Number(l.withdrawal) > 0 ? formatInr(l.withdrawal) : "—"}</TableCell>
                    <TableCell className="text-right tabular-nums">{Number(l.deposit) > 0 ? formatInr(l.deposit) : "—"}</TableCell>
                    <TableCell>
                      <Badge variant={STATUS_VARIANT[l.status] ?? "secondary"}>{l.status}</Badge>
                    </TableCell>
                    <TableCell className="text-right">
                      {l.status === "UNMATCHED" && (
                        <div className="flex justify-end gap-1">
                          <CreateTxnFromLineDialog statementLineId={l.id} isWithdrawal={Number(l.withdrawal) > 0} expenseAccounts={expenseAccounts} incomeAccounts={incomeAccounts} />
                          <IgnoreStatementLineButton statementLineId={l.id} />
                        </div>
                      )}
                      {l.status === "MATCHED" && <UnmatchStatementLineButton statementLineId={l.id} />}
                      {l.status === "IGNORED" && <RestoreStatementLineButton statementLineId={l.id} />}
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
