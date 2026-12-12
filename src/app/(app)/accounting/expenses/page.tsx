// Phase 4d (unification roadmap) — Expenses list + capture.
import Link from "next/link";
import { requireCapability } from "@/lib/session";
import { getExpenses, getExpenseCategoryAccounts, getDepositAccountOptions } from "@/modules/accounting/queries";
import { APPROVAL_STATUS_VARIANT, PAYMENT_METHOD_LABELS } from "@/modules/accounting/badges";
import { formatInr } from "@/lib/accounting/money";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { NewExpenseDialog, ApproveExpenseButton, RejectExpenseButton, CancelExpenseButton } from "./expense-actions";

export default async function ExpensesPage({ searchParams }: { searchParams: Promise<{ page?: string }> }) {
  await requireCapability("accounts");
  const { page } = await searchParams;
  const pageNum = Math.max(1, Number(page) || 1);
  const [{ expenses, total, pageSize }, categories, paymentAccounts] = await Promise.all([getExpenses(pageNum), getExpenseCategoryAccounts(), getDepositAccountOptions()]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h1 className="text-2xl font-semibold">Expenses</h1>
          <p className="text-sm text-muted-foreground">{total === 0 ? "No expenses recorded yet." : `${total} expense${total === 1 ? "" : "s"}.`}</p>
        </div>
        <NewExpenseDialog categories={categories} paymentAccounts={paymentAccounts} />
      </div>

      {expenses.length === 0 ? (
        <Card>
          <CardContent className="py-12 text-center text-sm text-muted-foreground">Capture an expense to get started.</CardContent>
        </Card>
      ) : (
        <Card>
          <CardContent className="p-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Expense #</TableHead>
                  <TableHead>Payee</TableHead>
                  <TableHead>Category</TableHead>
                  <TableHead>Date</TableHead>
                  <TableHead>Method</TableHead>
                  <TableHead className="text-right">Amount</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="w-40" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {expenses.map((e) => (
                  <TableRow key={e.id}>
                    <TableCell className="font-mono">{e.expenseNumber}</TableCell>
                    <TableCell>{e.payeeName}</TableCell>
                    <TableCell className="text-muted-foreground">
                      {e.categoryCode} {e.categoryName}
                    </TableCell>
                    <TableCell className="text-xs text-muted-foreground">{new Date(e.expenseDate).toLocaleDateString("en-IN")}</TableCell>
                    <TableCell className="text-muted-foreground">{PAYMENT_METHOD_LABELS[e.method] ?? e.method}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatInr(e.amount)}</TableCell>
                    <TableCell>
                      <Badge variant={APPROVAL_STATUS_VARIANT[e.status] ?? "secondary"}>{e.status}</Badge>
                    </TableCell>
                    <TableCell className="text-right">
                      <div className="flex justify-end gap-1">
                        {e.status === "SUBMITTED" && (
                          <>
                            <ApproveExpenseButton expenseId={e.id} />
                            <RejectExpenseButton expenseId={e.id} />
                          </>
                        )}
                        {e.status === "APPROVED" && <CancelExpenseButton expenseId={e.id} />}
                      </div>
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
              <Link className="underline" href={`/accounting/expenses?page=${pageNum - 1}`}>
                Previous
              </Link>
            )}
            {pageNum * pageSize < total && (
              <Link className="underline" href={`/accounting/expenses?page=${pageNum + 1}`}>
                Next
              </Link>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
