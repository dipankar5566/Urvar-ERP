"use client";

// Phase 4e (unification roadmap) — Loan detail actions: repayment, fee,
// top-up, and the three cancel flows.
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { NativeSelect } from "@/components/form-dialog";
import {
  recordLoanRepaymentAction,
  recordLoanFeeAction,
  recordLoanTopUpAction,
  cancelLoanRepaymentAction,
  cancelLoanTransactionAction,
  cancelLoanAction,
} from "@/modules/accounting/actions";

type Account = { id: string; code: string; name: string };

export function RecordRepaymentDialog({ loanId, nextInstallment, accounts }: { loanId: string; nextInstallment: number; accounts: Account[] }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [open, setOpen] = useState(false);
  const [paidDate, setPaidDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [paidFromAccountId, setPaidFromAccountId] = useState(accounts[0]?.id ?? "");

  function submit() {
    if (!paidFromAccountId) return toast.error("Choose which account this was paid from.");
    start(async () => {
      const result = await recordLoanRepaymentAction({ loanId, installmentNumber: nextInstallment, paidDate, paidFromAccountId });
      if (!result.ok) {
        toast.error(result.error);
      } else {
        toast.success(`Instalment ${nextInstallment} recorded.`);
        setOpen(false);
        router.refresh();
      }
    });
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<Button size="sm" />}>Record Repayment</DialogTrigger>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>Record Instalment {nextInstallment}</DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-2">
            <Label>Date</Label>
            <Input type="date" value={paidDate} onChange={(e) => setPaidDate(e.target.value)} />
          </div>
          <div className="space-y-2">
            <Label>Paid from</Label>
            <NativeSelect value={paidFromAccountId} onChange={(e) => setPaidFromAccountId(e.target.value)}>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.code} {a.name}
                </option>
              ))}
            </NativeSelect>
          </div>
        </div>
        <DialogFooter>
          <Button disabled={pending} onClick={submit}>
            {pending ? "Saving…" : "Record"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function RecordFeeDialog({ loanId, accounts }: { loanId: string; accounts: Account[] }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [open, setOpen] = useState(false);
  const [type, setType] = useState<"PROCESSING_FEE" | "CHARGES">("PROCESSING_FEE");
  const [txnDate, setTxnDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [amount, setAmount] = useState("");
  const [paymentAccountId, setPaymentAccountId] = useState(accounts[0]?.id ?? "");

  function submit() {
    if (!amount || Number(amount) <= 0) return toast.error("Enter an amount greater than zero.");
    if (!paymentAccountId) return toast.error("Choose which account this was paid from.");
    start(async () => {
      const result = await recordLoanFeeAction({ loanId, type, txnDate, amount: Number(amount), paymentAccountId });
      if (!result.ok) {
        toast.error(result.error);
      } else {
        toast.success("Recorded.");
        setOpen(false);
        setAmount("");
        router.refresh();
      }
    });
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<Button size="sm" variant="outline" />}>Record Fee / Charge</DialogTrigger>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>Processing Fee / Charges</DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-2">
            <Label>Type</Label>
            <NativeSelect value={type} onChange={(e) => setType(e.target.value as "PROCESSING_FEE" | "CHARGES")}>
              <option value="PROCESSING_FEE">Processing Fee</option>
              <option value="CHARGES">Charges</option>
            </NativeSelect>
          </div>
          <div className="space-y-2">
            <Label>Date</Label>
            <Input type="date" value={txnDate} onChange={(e) => setTxnDate(e.target.value)} />
          </div>
          <div className="space-y-2">
            <Label>Amount</Label>
            <Input type="number" min="0" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} />
          </div>
          <div className="space-y-2">
            <Label>Paid from</Label>
            <NativeSelect value={paymentAccountId} onChange={(e) => setPaymentAccountId(e.target.value)}>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.code} {a.name}
                </option>
              ))}
            </NativeSelect>
          </div>
        </div>
        <DialogFooter>
          <Button disabled={pending} onClick={submit}>
            {pending ? "Saving…" : "Record"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function RecordTopUpDialog({ loanId, accounts }: { loanId: string; accounts: Account[] }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [open, setOpen] = useState(false);
  const [txnDate, setTxnDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [amount, setAmount] = useState("");
  const [receivingAccountId, setReceivingAccountId] = useState(accounts[0]?.id ?? "");

  function submit() {
    if (!amount || Number(amount) <= 0) return toast.error("Enter an amount greater than zero.");
    if (!receivingAccountId) return toast.error("Choose where the top-up landed.");
    start(async () => {
      const result = await recordLoanTopUpAction({ loanId, txnDate, amount: Number(amount), receivingAccountId });
      if (!result.ok) {
        toast.error(result.error);
      } else {
        toast.success("Top-up recorded.");
        setOpen(false);
        setAmount("");
        router.refresh();
      }
    });
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<Button size="sm" variant="outline" />}>Record Top-up</DialogTrigger>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>Top-up</DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-2">
            <Label>Date</Label>
            <Input type="date" value={txnDate} onChange={(e) => setTxnDate(e.target.value)} />
          </div>
          <div className="space-y-2">
            <Label>Amount</Label>
            <Input type="number" min="0" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} />
          </div>
          <div className="space-y-2">
            <Label>Received into</Label>
            <NativeSelect value={receivingAccountId} onChange={(e) => setReceivingAccountId(e.target.value)}>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.code} {a.name}
                </option>
              ))}
            </NativeSelect>
          </div>
        </div>
        <DialogFooter>
          <Button disabled={pending} onClick={submit}>
            {pending ? "Saving…" : "Record"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ReasonButton({ label, onConfirm, disabled }: { label: string; onConfirm: (reason: string) => void; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [pending, start] = useTransition();

  if (!open) {
    return (
      <Button size="xs" variant="outline" disabled={disabled} onClick={() => setOpen(true)}>
        {label}
      </Button>
    );
  }
  return (
    <div className="flex items-center gap-1">
      <Input autoFocus placeholder="Reason" value={reason} onChange={(e) => setReason(e.target.value)} className="h-7 w-32 text-xs" />
      <Button
        size="xs"
        variant="destructive"
        disabled={pending || reason.trim().length < 3}
        onClick={() => start(async () => onConfirm(reason))}
      >
        {pending ? "…" : "Confirm"}
      </Button>
      <Button size="xs" variant="ghost" onClick={() => setOpen(false)}>
        Back
      </Button>
    </div>
  );
}

export function CancelRepaymentButton({ repaymentId, loanId }: { repaymentId: string; loanId: string }) {
  const router = useRouter();
  return (
    <ReasonButton
      label="Cancel"
      onConfirm={async (reason) => {
        const result = await cancelLoanRepaymentAction({ repaymentId, loanId, reason });
        if (!result.ok) toast.error(result.error);
        else {
          toast.success("Repayment cancelled.");
          router.refresh();
        }
      }}
    />
  );
}

export function CancelLoanTransactionButton({ loanTransactionId, loanId }: { loanTransactionId: string; loanId: string }) {
  const router = useRouter();
  return (
    <ReasonButton
      label="Cancel"
      onConfirm={async (reason) => {
        const result = await cancelLoanTransactionAction({ loanTransactionId, loanId, reason });
        if (!result.ok) toast.error(result.error);
        else {
          toast.success("Cancelled.");
          router.refresh();
        }
      }}
    />
  );
}

export function CancelLoanButton({ loanId, disabled }: { loanId: string; disabled?: boolean }) {
  const router = useRouter();
  return (
    <ReasonButton
      label="Cancel Loan"
      disabled={disabled}
      onConfirm={async (reason) => {
        const result = await cancelLoanAction({ loanId, reason });
        if (!result.ok) toast.error(result.error);
        else {
          toast.success("Loan cancelled.");
          router.push("/accounting/loans");
          router.refresh();
        }
      }}
    />
  );
}
