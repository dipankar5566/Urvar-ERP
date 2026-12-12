"use client";

// Phase 4d (unification roadmap) — Statement import (CSV paste) + line actions.
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { NativeSelect } from "@/components/form-dialog";
import { importBankStatementAction, unmatchStatementLineAction, ignoreStatementLineAction, restoreStatementLineAction, createTransactionFromStatementLineAction } from "@/modules/accounting/actions";

type Bank = { id: string; displayName: string };
type Account = { id: string; code: string; name: string };

/** Parses "date,description,withdrawal,deposit" rows, one per line, header optional. */
function parseCsv(text: string): { txnDate: string; description: string; reference?: string; withdrawal: number; deposit: number }[] {
  return text
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .filter((l) => !/^date\s*,/i.test(l))
    .map((line) => {
      const [date, description, withdrawal, deposit] = line.split(",").map((c) => c.trim());
      return { txnDate: date, description: description || "(no description)", withdrawal: Number(withdrawal) || 0, deposit: Number(deposit) || 0 };
    });
}

export function ImportStatementDialog({ banks, selectedBankId }: { banks: Bank[]; selectedBankId: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [open, setOpen] = useState(false);
  const [bankAccountId, setBankAccountId] = useState(selectedBankId);
  const [csv, setCsv] = useState("");

  function submit() {
    const rows = parseCsv(csv);
    if (rows.length === 0) return toast.error("Paste at least one row: date,description,withdrawal,deposit");
    start(async () => {
      const result = await importBankStatementAction({ bankAccountId, rows });
      if (!result.ok) {
        toast.error(result.error);
      } else {
        toast.success(`Imported ${result.imported} row(s), auto-matched ${result.autoMatched}.`);
        setOpen(false);
        setCsv("");
        router.push(`/accounting/bank-reconciliation?bank=${bankAccountId}`);
        router.refresh();
      }
    });
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<Button />}>Import Statement</DialogTrigger>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Import Bank Statement</DialogTitle>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-2">
            <Label>Bank account</Label>
            <NativeSelect value={bankAccountId} onChange={(e) => setBankAccountId(e.target.value)}>
              {banks.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.displayName}
                </option>
              ))}
            </NativeSelect>
          </div>
          <div className="space-y-2">
            <Label>Rows (one per line: date,description,withdrawal,deposit)</Label>
            <Textarea value={csv} onChange={(e) => setCsv(e.target.value)} rows={8} placeholder={"2026-12-01,ATM withdrawal,500,0\n2026-12-02,Customer transfer,0,15000"} className="font-mono text-xs" />
            <p className="text-xs text-muted-foreground">Dates as YYYY-MM-DD. Exactly one of withdrawal/deposit should be non-zero per row.</p>
          </div>
          <DialogFooter>
            <Button disabled={pending} onClick={submit}>
              {pending ? "Importing…" : "Import"}
            </Button>
          </DialogFooter>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function UnmatchStatementLineButton({ statementLineId }: { statementLineId: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  function submit() {
    start(async () => {
      const result = await unmatchStatementLineAction({ statementLineId });
      if (!result.ok) toast.error(result.error);
      else {
        toast.success("Unmatched.");
        router.refresh();
      }
    });
  }
  return (
    <Button size="xs" variant="outline" disabled={pending} onClick={submit}>
      {pending ? "…" : "Unmatch"}
    </Button>
  );
}

export function IgnoreStatementLineButton({ statementLineId }: { statementLineId: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  function submit() {
    start(async () => {
      const result = await ignoreStatementLineAction({ statementLineId });
      if (!result.ok) toast.error(result.error);
      else {
        toast.success("Ignored.");
        router.refresh();
      }
    });
  }
  return (
    <Button size="xs" variant="outline" disabled={pending} onClick={submit}>
      {pending ? "…" : "Ignore"}
    </Button>
  );
}

export function RestoreStatementLineButton({ statementLineId }: { statementLineId: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  function submit() {
    start(async () => {
      const result = await restoreStatementLineAction({ statementLineId });
      if (!result.ok) toast.error(result.error);
      else {
        toast.success("Restored.");
        router.refresh();
      }
    });
  }
  return (
    <Button size="xs" variant="outline" disabled={pending} onClick={submit}>
      {pending ? "…" : "Restore"}
    </Button>
  );
}

export function CreateTxnFromLineDialog({ statementLineId, isWithdrawal, expenseAccounts, incomeAccounts }: { statementLineId: string; isWithdrawal: boolean; expenseAccounts: Account[]; incomeAccounts: Account[] }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [open, setOpen] = useState(false);
  const accounts = isWithdrawal ? expenseAccounts : incomeAccounts;
  const [accountId, setAccountId] = useState(accounts[0]?.id ?? "");

  function submit() {
    if (!accountId) return toast.error(isWithdrawal ? "Choose an expense account." : "Choose an income account.");
    start(async () => {
      const result = isWithdrawal
        ? await createTransactionFromStatementLineAction({ type: "BANK_CHARGE", statementLineId, expenseAccountId: accountId })
        : await createTransactionFromStatementLineAction({ type: "INTEREST_INCOME", statementLineId, incomeAccountId: accountId });
      if (!result.ok) {
        toast.error(result.error);
      } else {
        toast.success("Posted and matched.");
        setOpen(false);
        router.refresh();
      }
    });
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<Button size="xs" />}>{isWithdrawal ? "Bank Charge" : "Interest"}</DialogTrigger>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>{isWithdrawal ? "Record as a bank charge" : "Record as interest income"}</DialogTitle>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-2">
            <Label>{isWithdrawal ? "Charge to" : "Credit to"}</Label>
            <NativeSelect value={accountId} onChange={(e) => setAccountId(e.target.value)}>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.code} {a.name}
                </option>
              ))}
            </NativeSelect>
          </div>
          <DialogFooter>
            <Button disabled={pending} onClick={submit}>
              {pending ? "Posting…" : "Post"}
            </Button>
          </DialogFooter>
        </div>
      </DialogContent>
    </Dialog>
  );
}
