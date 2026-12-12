// Phase 4d (unification roadmap) — Bank Accounts master.
import { requireCapability } from "@/lib/session";
import { getBankAccounts, getUnlinkedBankLedgers } from "@/modules/accounting/queries";
import { formatInr } from "@/lib/accounting/money";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { NewBankAccountDialog, SetBankAccountActiveButton } from "./bank-account-actions";

export default async function BankAccountsPage() {
  await requireCapability("accounts");
  const [banks, unlinkedLedgers] = await Promise.all([getBankAccounts(), getUnlinkedBankLedgers()]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h1 className="text-2xl font-semibold">Bank Accounts</h1>
          <p className="text-sm text-muted-foreground">{banks.length === 0 ? "No bank accounts on file yet." : `${banks.length} bank account${banks.length === 1 ? "" : "s"}.`}</p>
        </div>
        <NewBankAccountDialog unlinkedLedgers={unlinkedLedgers} />
      </div>

      {banks.length === 0 ? (
        <Card>
          <CardContent className="py-12 text-center text-sm text-muted-foreground">Add a bank account to get started.</CardContent>
        </Card>
      ) : (
        <Card>
          <CardContent className="p-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Display name</TableHead>
                  <TableHead>Ledger</TableHead>
                  <TableHead>Account #</TableHead>
                  <TableHead>IFSC</TableHead>
                  <TableHead className="text-right">Opening balance</TableHead>
                  <TableHead>Active</TableHead>
                  <TableHead className="w-24" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {banks.map((b) => (
                  <TableRow key={b.bank.id}>
                    <TableCell>{b.bank.displayName}</TableCell>
                    <TableCell className="text-muted-foreground">
                      {b.ledgerCode} {b.ledgerName}
                    </TableCell>
                    <TableCell className="text-muted-foreground">{b.bank.accountNumber ?? "—"}</TableCell>
                    <TableCell className="text-muted-foreground">{b.bank.ifsc ?? "—"}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatInr(b.bank.openingBalance)}</TableCell>
                    <TableCell>
                      <Badge variant={b.bank.isActive ? "default" : "secondary"}>{b.bank.isActive ? "Active" : "Inactive"}</Badge>
                    </TableCell>
                    <TableCell className="text-right">
                      <SetBankAccountActiveButton bankAccountId={b.bank.id} isActive={b.bank.isActive} />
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
