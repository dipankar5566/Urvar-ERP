// Phase 4d (unification roadmap) — Cash/Bank catch-all transactions.
import { requireCapability } from "@/lib/session";
import { getCashBankTransactions, getDepositAccountOptions, getExpenseCategoryAccounts, getIncomeCategoryAccounts } from "@/modules/accounting/queries";
import { CASH_BANK_TYPE_LABELS } from "@/modules/accounting/badges";
import { formatInr } from "@/lib/accounting/money";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { NewCashBankTransactionDialog, CancelCashBankTransactionButton } from "./cash-bank-actions";

export default async function CashBankPage() {
  await requireCapability("accounts");
  const [{ transactions, total }, bankAndCashAccounts, expenseAccounts, incomeAccounts] = await Promise.all([
    getCashBankTransactions(1),
    getDepositAccountOptions(),
    getExpenseCategoryAccounts(),
    getIncomeCategoryAccounts(),
  ]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h1 className="text-2xl font-semibold">Cash / Bank</h1>
          <p className="text-sm text-muted-foreground">
            {total === 0 ? "Nothing recorded yet." : `${total} transaction${total === 1 ? "" : "s"}.`} Deposits, withdrawals, transfers, bank charges, interest and cash-count corrections not already captured by a receipt, expense or supplier payment.
          </p>
        </div>
        <NewCashBankTransactionDialog accounts={bankAndCashAccounts} expenseAccounts={expenseAccounts} incomeAccounts={incomeAccounts} />
      </div>

      {transactions.length === 0 ? (
        <Card>
          <CardContent className="py-12 text-center text-sm text-muted-foreground">Record a deposit, withdrawal, transfer, or adjustment to get started.</CardContent>
        </Card>
      ) : (
        <Card>
          <CardContent className="p-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Type</TableHead>
                  <TableHead>Date</TableHead>
                  <TableHead>Reference</TableHead>
                  <TableHead className="text-right">Amount</TableHead>
                  <TableHead className="w-24" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {transactions.map((t) => (
                  <TableRow key={t.txn.id}>
                    <TableCell>{CASH_BANK_TYPE_LABELS[t.txn.type] ?? t.txn.type}</TableCell>
                    <TableCell className="text-xs text-muted-foreground">{new Date(t.txn.txnDate).toLocaleDateString("en-IN")}</TableCell>
                    <TableCell className="text-muted-foreground">{t.txn.reference ?? "—"}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatInr(t.txn.amount)}</TableCell>
                    <TableCell className="text-right">
                      {t.txn.cancelledAt ? <Badge variant="destructive">Cancelled</Badge> : <CancelCashBankTransactionButton transactionId={t.txn.id} />}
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
