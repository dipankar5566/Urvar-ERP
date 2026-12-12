"use client";

// Phase 4d (unification roadmap) — Expense capture + approve/reject/cancel.
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { NativeSelect } from "@/components/form-dialog";
import { PAYMENT_METHOD_LABELS } from "@/modules/accounting/badges";
import { createExpenseAction, approveExpenseAction, rejectExpenseAction, cancelExpenseAction } from "@/modules/accounting/actions";

type CategoryAccount = { id: string; code: string; name: string };
type PaymentAccount = { id: string; code: string; name: string };

export function NewExpenseDialog({ categories, paymentAccounts }: { categories: CategoryAccount[]; paymentAccounts: PaymentAccount[] }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [open, setOpen] = useState(false);

  const [expenseDate, setExpenseDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [categoryAccountId, setCategoryAccountId] = useState(categories[0]?.id ?? "");
  const [payeeName, setPayeeName] = useState("");
  const [description, setDescription] = useState("");
  const [method, setMethod] = useState("CASH");
  const [paymentAccountId, setPaymentAccountId] = useState(paymentAccounts[0]?.id ?? "");
  const [amount, setAmount] = useState("");
  const [isGstApplicable, setIsGstApplicable] = useState(false);
  const [claimInputCredit, setClaimInputCredit] = useState(false);

  function submit() {
    if (!payeeName.trim()) return toast.error("A payee is required.");
    if (!categoryAccountId) return toast.error("Choose an expense category.");
    if (!paymentAccountId) return toast.error("Choose a payment account.");
    if (!amount || Number(amount) <= 0) return toast.error("Enter an amount greater than zero.");

    start(async () => {
      const result = await createExpenseAction({
        expenseDate,
        categoryAccountId,
        payeeName,
        description: description || undefined,
        method: method as "CASH" | "BANK_TRANSFER" | "UPI" | "CHEQUE" | "CARD" | "OTHER",
        paymentAccountId,
        amount: Number(amount),
        isGstApplicable,
        claimInputCredit,
      });
      if (!result.ok) {
        toast.error(result.error);
      } else {
        toast.success("Expense submitted for approval.");
        setOpen(false);
        setPayeeName("");
        setAmount("");
        router.refresh();
      }
    });
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<Button />}>New Expense</DialogTrigger>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>New Expense</DialogTitle>
        </DialogHeader>
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-2">
              <Label>Date</Label>
              <Input type="date" value={expenseDate} onChange={(e) => setExpenseDate(e.target.value)} />
            </div>
            <div className="space-y-2">
              <Label>Amount</Label>
              <Input type="number" min="0" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} />
            </div>
            <div className="space-y-2 col-span-2">
              <Label>Payee</Label>
              <Input value={payeeName} onChange={(e) => setPayeeName(e.target.value)} />
            </div>
            <div className="space-y-2 col-span-2">
              <Label>Category</Label>
              <NativeSelect value={categoryAccountId} onChange={(e) => setCategoryAccountId(e.target.value)}>
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.code} {c.name}
                  </option>
                ))}
              </NativeSelect>
            </div>
            <div className="space-y-2">
              <Label>Method</Label>
              <NativeSelect value={method} onChange={(e) => setMethod(e.target.value)}>
                {Object.entries(PAYMENT_METHOD_LABELS).map(([k, label]) => (
                  <option key={k} value={k}>
                    {label}
                  </option>
                ))}
              </NativeSelect>
            </div>
            <div className="space-y-2">
              <Label>Paid from</Label>
              <NativeSelect value={paymentAccountId} onChange={(e) => setPaymentAccountId(e.target.value)} disabled={method === "CHEQUE"}>
                {paymentAccounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.code} {a.name}
                  </option>
                ))}
              </NativeSelect>
            </div>
            <div className="space-y-2 col-span-2">
              <Label>Description (optional)</Label>
              <Textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={2} />
            </div>
          </div>
          <div className="flex items-center gap-4 text-sm">
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={isGstApplicable} onChange={(e) => setIsGstApplicable(e.target.checked)} /> GST applicable
            </label>
            {isGstApplicable && (
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={claimInputCredit} onChange={(e) => setClaimInputCredit(e.target.checked)} /> Claim as input credit
              </label>
            )}
          </div>
          <DialogFooter>
            <Button disabled={pending} onClick={submit}>
              {pending ? "Saving…" : "Submit for Approval"}
            </Button>
          </DialogFooter>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function ApproveExpenseButton({ expenseId }: { expenseId: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();

  function submit() {
    start(async () => {
      const result = await approveExpenseAction({ expenseId });
      if (!result.ok) {
        toast.error(result.error);
      } else {
        toast.success("Expense approved and posted.");
        router.refresh();
      }
    });
  }

  return (
    <Button size="xs" disabled={pending} onClick={submit}>
      {pending ? "…" : "Approve"}
    </Button>
  );
}

export function RejectExpenseButton({ expenseId }: { expenseId: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");

  function submit() {
    start(async () => {
      const result = await rejectExpenseAction({ expenseId, reason });
      if (!result.ok) {
        toast.error(result.error);
      } else {
        toast.success("Expense rejected.");
        setOpen(false);
        router.refresh();
      }
    });
  }

  if (!open) {
    return (
      <Button size="xs" variant="outline" onClick={() => setOpen(true)}>
        Reject
      </Button>
    );
  }
  return (
    <div className="flex items-center gap-1">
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

export function CancelExpenseButton({ expenseId }: { expenseId: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");

  function submit() {
    start(async () => {
      const result = await cancelExpenseAction({ expenseId, reason });
      if (!result.ok) {
        toast.error(result.error);
      } else {
        toast.success("Expense cancelled.");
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
    <div className="flex items-center gap-1">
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
