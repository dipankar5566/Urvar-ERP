"use client";

// Phase 4d (unification roadmap) — Other Income capture + approve/reject/cancel.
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
import { createOtherIncomeAction, approveOtherIncomeAction, rejectOtherIncomeAction, cancelOtherIncomeAction } from "@/modules/accounting/actions";

type CategoryAccount = { id: string; code: string; name: string };
type DepositAccount = { id: string; code: string; name: string };

export function NewOtherIncomeDialog({ categories, depositAccounts }: { categories: CategoryAccount[]; depositAccounts: DepositAccount[] }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [open, setOpen] = useState(false);

  const [incomeDate, setIncomeDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [categoryAccountId, setCategoryAccountId] = useState(categories[0]?.id ?? "");
  const [payerName, setPayerName] = useState("");
  const [description, setDescription] = useState("");
  const [method, setMethod] = useState("CASH");
  const [depositAccountId, setDepositAccountId] = useState(depositAccounts[0]?.id ?? "");
  const [amount, setAmount] = useState("");
  const [isGstApplicable, setIsGstApplicable] = useState(false);

  function submit() {
    if (!payerName.trim()) return toast.error("A payer is required.");
    if (!categoryAccountId) return toast.error("Choose an income category.");
    if (!depositAccountId) return toast.error("Choose a deposit account.");
    if (!amount || Number(amount) <= 0) return toast.error("Enter an amount greater than zero.");

    start(async () => {
      const result = await createOtherIncomeAction({
        incomeDate,
        categoryAccountId,
        payerName,
        description: description || undefined,
        method: method as "CASH" | "BANK_TRANSFER" | "UPI" | "CHEQUE" | "CARD" | "OTHER",
        depositAccountId,
        amount: Number(amount),
        isGstApplicable,
      });
      if (!result.ok) {
        toast.error(result.error);
      } else {
        toast.success("Income entry submitted for approval.");
        setOpen(false);
        setPayerName("");
        setAmount("");
        router.refresh();
      }
    });
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<Button />}>New Entry</DialogTrigger>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>New Other Income Entry</DialogTitle>
        </DialogHeader>
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-2">
              <Label>Date</Label>
              <Input type="date" value={incomeDate} onChange={(e) => setIncomeDate(e.target.value)} />
            </div>
            <div className="space-y-2">
              <Label>Amount</Label>
              <Input type="number" min="0" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} />
            </div>
            <div className="space-y-2 col-span-2">
              <Label>Payer</Label>
              <Input value={payerName} onChange={(e) => setPayerName(e.target.value)} />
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
              <Label>Deposit to</Label>
              <NativeSelect value={depositAccountId} onChange={(e) => setDepositAccountId(e.target.value)} disabled={method === "CHEQUE"}>
                {depositAccounts.map((a) => (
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
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={isGstApplicable} onChange={(e) => setIsGstApplicable(e.target.checked)} /> GST applicable (output tax owed)
          </label>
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

export function ApproveOtherIncomeButton({ otherIncomeId }: { otherIncomeId: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();

  function submit() {
    start(async () => {
      const result = await approveOtherIncomeAction({ otherIncomeId });
      if (!result.ok) {
        toast.error(result.error);
      } else {
        toast.success("Entry approved and posted.");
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

export function RejectOtherIncomeButton({ otherIncomeId }: { otherIncomeId: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");

  function submit() {
    start(async () => {
      const result = await rejectOtherIncomeAction({ otherIncomeId, reason });
      if (!result.ok) {
        toast.error(result.error);
      } else {
        toast.success("Entry rejected.");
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

export function CancelOtherIncomeButton({ otherIncomeId }: { otherIncomeId: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");

  function submit() {
    start(async () => {
      const result = await cancelOtherIncomeAction({ otherIncomeId, reason });
      if (!result.ok) {
        toast.error(result.error);
      } else {
        toast.success("Entry cancelled.");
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
