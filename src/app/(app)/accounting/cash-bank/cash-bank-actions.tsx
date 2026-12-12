"use client";

// Phase 4d (unification roadmap) — Cash/Bank transaction capture + cancel.
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { NativeSelect } from "@/components/form-dialog";
import { CASH_BANK_TYPE_LABELS } from "@/modules/accounting/badges";
import { createCashBankTransactionAction, cancelCashBankTransactionAction } from "@/modules/accounting/actions";

type Account = { id: string; code: string; name: string };
type TxnType = "DEPOSIT" | "WITHDRAWAL" | "TRANSFER" | "BANK_CHARGE" | "INTEREST_INCOME" | "CASH_ADJUSTMENT" | "BANK_ADJ_INCREASE" | "BANK_ADJ_DECREASE";

export function NewCashBankTransactionDialog({ accounts, expenseAccounts, incomeAccounts }: { accounts: Account[]; expenseAccounts: Account[]; incomeAccounts: Account[] }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [open, setOpen] = useState(false);

  const [type, setType] = useState<TxnType>("DEPOSIT");
  const [txnDate, setTxnDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [amount, setAmount] = useState("");
  const [accountId, setAccountId] = useState(accounts[0]?.id ?? "");
  const [secondAccountId, setSecondAccountId] = useState(accounts[1]?.id ?? accounts[0]?.id ?? "");
  const [expenseAccountId, setExpenseAccountId] = useState(expenseAccounts[0]?.id ?? "");
  const [incomeAccountId, setIncomeAccountId] = useState(incomeAccounts[0]?.id ?? "");
  const [direction, setDirection] = useState<"SHORTAGE" | "OVERAGE">("SHORTAGE");
  const [reference, setReference] = useState("");

  function submit() {
    if (!amount || Number(amount) <= 0) return toast.error("Enter an amount greater than zero.");
    start(async () => {
      const base = { txnDate, amount: Number(amount), reference: reference || undefined };
      let result;
      switch (type) {
        case "DEPOSIT":
        case "WITHDRAWAL":
          result = await createCashBankTransactionAction({ ...base, type, bankAccountId: accountId });
          break;
        case "TRANSFER":
          if (accountId === secondAccountId) {
            toast.error("Pick two different accounts.");
            return;
          }
          result = await createCashBankTransactionAction({ ...base, type: "TRANSFER", fromAccountId: accountId, toAccountId: secondAccountId });
          break;
        case "BANK_CHARGE":
          result = await createCashBankTransactionAction({ ...base, type: "BANK_CHARGE", bankAccountId: accountId, expenseAccountId });
          break;
        case "INTEREST_INCOME":
          result = await createCashBankTransactionAction({ ...base, type: "INTEREST_INCOME", bankAccountId: accountId, incomeAccountId });
          break;
        case "CASH_ADJUSTMENT":
          result = await createCashBankTransactionAction({ ...base, type: "CASH_ADJUSTMENT", direction });
          break;
        case "BANK_ADJ_INCREASE":
        case "BANK_ADJ_DECREASE":
          result = await createCashBankTransactionAction({ ...base, type, bankAccountId: accountId });
          break;
      }
      if (!result.ok) {
        toast.error(result.error);
      } else {
        toast.success("Recorded and posted.");
        setOpen(false);
        setAmount("");
        router.refresh();
      }
    });
  }

  const needsTwoAccounts = type === "TRANSFER";
  const needsOneAccount = type !== "CASH_ADJUSTMENT";
  const needsExpenseAccount = type === "BANK_CHARGE";
  const needsIncomeAccount = type === "INTEREST_INCOME";
  const needsDirection = type === "CASH_ADJUSTMENT";

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<Button />}>New Transaction</DialogTrigger>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>New Cash/Bank Transaction</DialogTitle>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-2">
            <Label>Type</Label>
            <NativeSelect value={type} onChange={(e) => setType(e.target.value as TxnType)}>
              {Object.entries(CASH_BANK_TYPE_LABELS).map(([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
            </NativeSelect>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-2">
              <Label>Date</Label>
              <Input type="date" value={txnDate} onChange={(e) => setTxnDate(e.target.value)} />
            </div>
            <div className="space-y-2">
              <Label>Amount</Label>
              <Input type="number" min="0" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} />
            </div>
          </div>
          {needsOneAccount && (
            <div className="space-y-2">
              <Label>{needsTwoAccounts ? "From account" : "Account"}</Label>
              <NativeSelect value={accountId} onChange={(e) => setAccountId(e.target.value)}>
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.code} {a.name}
                  </option>
                ))}
              </NativeSelect>
            </div>
          )}
          {needsTwoAccounts && (
            <div className="space-y-2">
              <Label>To account</Label>
              <NativeSelect value={secondAccountId} onChange={(e) => setSecondAccountId(e.target.value)}>
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.code} {a.name}
                  </option>
                ))}
              </NativeSelect>
            </div>
          )}
          {needsExpenseAccount && (
            <div className="space-y-2">
              <Label>Charge to</Label>
              <NativeSelect value={expenseAccountId} onChange={(e) => setExpenseAccountId(e.target.value)}>
                {expenseAccounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.code} {a.name}
                  </option>
                ))}
              </NativeSelect>
            </div>
          )}
          {needsIncomeAccount && (
            <div className="space-y-2">
              <Label>Credit to</Label>
              <NativeSelect value={incomeAccountId} onChange={(e) => setIncomeAccountId(e.target.value)}>
                {incomeAccounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.code} {a.name}
                  </option>
                ))}
              </NativeSelect>
            </div>
          )}
          {needsDirection && (
            <div className="space-y-2">
              <Label>Direction</Label>
              <NativeSelect value={direction} onChange={(e) => setDirection(e.target.value as "SHORTAGE" | "OVERAGE")}>
                <option value="SHORTAGE">Shortage (less cash than expected)</option>
                <option value="OVERAGE">Overage (more cash than expected)</option>
              </NativeSelect>
            </div>
          )}
          <div className="space-y-2">
            <Label>Reference (optional)</Label>
            <Input value={reference} onChange={(e) => setReference(e.target.value)} />
          </div>
          <DialogFooter>
            <Button disabled={pending} onClick={submit}>
              {pending ? "Saving…" : "Post"}
            </Button>
          </DialogFooter>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function CancelCashBankTransactionButton({ transactionId }: { transactionId: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");

  function submit() {
    start(async () => {
      const result = await cancelCashBankTransactionAction({ transactionId, reason });
      if (!result.ok) {
        toast.error(result.error);
      } else {
        toast.success("Cancelled.");
        setOpen(false);
        router.refresh();
      }
    });
  }

  if (!open) {
    return (
      <Button size="xs" variant="outline" onClick={() => setOpen(true)}>
        Cancel
      </Button>
    );
  }
  return (
    <div className="flex items-center justify-end gap-1">
      <Input autoFocus placeholder="Reason" value={reason} onChange={(e) => setReason(e.target.value)} className="h-7 w-32 text-xs" />
      <Button size="xs" variant="destructive" disabled={pending || reason.trim().length < 3} onClick={submit}>
        {pending ? "…" : "Confirm"}
      </Button>
      <Button size="xs" variant="ghost" onClick={() => setOpen(false)}>
        Back
      </Button>
    </div>
  );
}
