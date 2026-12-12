"use client";

// Phase 4e (unification roadmap) — Loan detail.
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatInr } from "@/lib/accounting/money";
import { LOAN_STATUS_VARIANT, LOAN_TRANSACTION_TYPE_LABELS } from "@/modules/accounting/badges";
import type { LoanDetail } from "@/modules/accounting/queries";
import { RecordRepaymentDialog, RecordFeeDialog, RecordTopUpDialog, CancelRepaymentButton, CancelLoanTransactionButton, CancelLoanButton } from "./loan-detail-actions";

type Account = { id: string; code: string; name: string };

export function LoanDetailView({ detail, accounts }: { detail: LoanDetail; accounts: Account[] }) {
  const { loan, loanAccountCode, loanAccountName, repayments, transactions, outstanding } = detail;
  const isActive = loan.status === "ACTIVE";
  const nextInstallment = (repayments.filter((r) => !r.cancelledAt).length) + 1;

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <Link href="/accounting/loans" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="size-4" /> Back to Loans
      </Link>

      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h1 className="text-2xl font-semibold">{loan.lenderName}</h1>
          <p className="text-sm text-muted-foreground">
            {loanAccountCode} {loanAccountName} · {new Date(loan.startDate).toLocaleDateString("en-IN")}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Badge variant={LOAN_STATUS_VARIANT[loan.status] ?? "secondary"}>{loan.status}</Badge>
          {isActive && <CancelLoanButton loanId={loan.id} disabled={repayments.some((r) => !r.cancelledAt)} />}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
        <div className="rounded-md border p-3">
          <p className="text-xs text-muted-foreground">Principal</p>
          <p className="tabular-nums font-medium">{formatInr(loan.principal)}</p>
        </div>
        <div className="rounded-md border p-3">
          <p className="text-xs text-muted-foreground">EMI</p>
          <p className="tabular-nums font-medium">{formatInr(loan.emiAmount)}</p>
        </div>
        <div className="rounded-md border p-3">
          <p className="text-xs text-muted-foreground">Rate</p>
          <p className="tabular-nums font-medium">{loan.annualRatePercent}%</p>
        </div>
        <div className="rounded-md border p-3">
          <p className="text-xs text-muted-foreground">Outstanding</p>
          <p className="tabular-nums font-medium">{formatInr(outstanding)}</p>
        </div>
      </div>

      {isActive && (
        <div className="flex flex-wrap gap-2">
          <RecordRepaymentDialog loanId={loan.id} nextInstallment={nextInstallment} accounts={accounts} />
          <RecordFeeDialog loanId={loan.id} accounts={accounts} />
          <RecordTopUpDialog loanId={loan.id} accounts={accounts} />
        </div>
      )}

      <div>
        <h2 className="mb-2 text-sm font-semibold text-muted-foreground">Repayments</h2>
        {repayments.length === 0 ? (
          <p className="text-sm text-muted-foreground">No instalments recorded yet.</p>
        ) : (
          <Card>
            <CardContent className="p-0">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>#</TableHead>
                    <TableHead>Date</TableHead>
                    <TableHead className="text-right">Principal</TableHead>
                    <TableHead className="text-right">Interest</TableHead>
                    <TableHead className="text-right">Total</TableHead>
                    <TableHead />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {repayments.map((r) => (
                    <TableRow key={r.id} className={r.cancelledAt ? "opacity-50" : ""}>
                      <TableCell>{r.installmentNumber}</TableCell>
                      <TableCell className="text-xs text-muted-foreground">{new Date(r.paidDate).toLocaleDateString("en-IN")}</TableCell>
                      <TableCell className="text-right tabular-nums">{formatInr(r.principalPortion)}</TableCell>
                      <TableCell className="text-right tabular-nums">{formatInr(r.interestPortion)}</TableCell>
                      <TableCell className="text-right tabular-nums">{formatInr(r.totalPaid)}</TableCell>
                      <TableCell className="text-right">
                        {r.cancelledAt ? <span className="text-xs text-muted-foreground">Cancelled</span> : <CancelRepaymentButton repaymentId={r.id} loanId={loan.id} />}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        )}
      </div>

      {transactions.length > 0 && (
        <div>
          <h2 className="mb-2 text-sm font-semibold text-muted-foreground">Fees, charges &amp; top-ups</h2>
          <div className="space-y-1">
            {transactions.map((t) => (
              <div key={t.id} className={`flex items-center justify-between rounded-md border px-3 py-2 text-sm ${t.cancelledAt ? "opacity-50" : ""}`}>
                <span>{LOAN_TRANSACTION_TYPE_LABELS[t.type] ?? t.type}</span>
                <span className="text-xs text-muted-foreground">{new Date(t.txnDate).toLocaleDateString("en-IN")}</span>
                <span className="tabular-nums">{formatInr(t.amount)}</span>
                {t.cancelledAt ? <span className="text-xs text-muted-foreground">Cancelled</span> : <CancelLoanTransactionButton loanTransactionId={t.id} loanId={loan.id} />}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
