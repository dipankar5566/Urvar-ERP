// Phase 4e (unification roadmap) — Loan register.
import Link from "next/link";
import { requireCapability } from "@/lib/session";
import { getLoans, getDepositAccountOptions } from "@/modules/accounting/queries";
import { LOAN_STATUS_VARIANT } from "@/modules/accounting/badges";
import { formatInr } from "@/lib/accounting/money";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { NewLoanDialog } from "./loan-actions";

export default async function LoansPage() {
  await requireCapability("accounts");
  const [loans, disburseAccounts] = await Promise.all([getLoans(), getDepositAccountOptions()]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h1 className="text-2xl font-semibold">Loans</h1>
          <p className="text-sm text-muted-foreground">{loans.length === 0 ? "No loans recorded yet." : `${loans.length} loan${loans.length === 1 ? "" : "s"}.`}</p>
        </div>
        <NewLoanDialog disburseAccounts={disburseAccounts} />
      </div>

      {loans.length === 0 ? (
        <Card>
          <CardContent className="py-12 text-center text-sm text-muted-foreground">Record a loan to get started.</CardContent>
        </Card>
      ) : (
        <Card>
          <CardContent className="p-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Lender</TableHead>
                  <TableHead>Account</TableHead>
                  <TableHead className="text-right">Principal</TableHead>
                  <TableHead className="text-right">EMI</TableHead>
                  <TableHead className="text-right">Outstanding</TableHead>
                  <TableHead>Status</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {loans.map((l) => (
                  <TableRow key={l.loan.id}>
                    <TableCell>
                      <Link href={`/accounting/loans/${l.loan.id}`} className="underline">
                        {l.loan.lenderName}
                      </Link>
                    </TableCell>
                    <TableCell className="font-mono text-muted-foreground">
                      {l.loanAccountCode} {l.loanAccountName}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{formatInr(l.loan.principal)}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatInr(l.loan.emiAmount)}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatInr(l.outstanding)}</TableCell>
                    <TableCell>
                      <Badge variant={LOAN_STATUS_VARIANT[l.loan.status] ?? "secondary"}>{l.loan.status}</Badge>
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
