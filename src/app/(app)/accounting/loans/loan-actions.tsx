"use client";

// Phase 4e (unification roadmap) — New Loan dialog.
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { NativeSelect } from "@/components/form-dialog";
import { createLoanAction } from "@/modules/accounting/actions";

type Account = { id: string; code: string; name: string };

export function NewLoanDialog({ disburseAccounts }: { disburseAccounts: Account[] }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [open, setOpen] = useState(false);

  const [lenderName, setLenderName] = useState("");
  const [lenderReference, setLenderReference] = useState("");
  const [disbursedToAccountId, setDisbursedToAccountId] = useState(disburseAccounts[0]?.id ?? "");
  const [principal, setPrincipal] = useState("");
  const [annualRatePercent, setAnnualRatePercent] = useState("");
  const [tenureMonths, setTenureMonths] = useState("");
  const [startDate, setStartDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [emiAmount, setEmiAmount] = useState("");
  const [notes, setNotes] = useState("");

  function submit() {
    if (!lenderName.trim()) return toast.error("A lender name is required.");
    if (!disbursedToAccountId) return toast.error("Choose where the loan was disbursed to.");
    if (!principal || Number(principal) <= 0) return toast.error("Enter a principal greater than zero.");
    if (!tenureMonths || Number(tenureMonths) <= 0) return toast.error("Enter a tenure in months.");
    if (!emiAmount || Number(emiAmount) <= 0) return toast.error("Enter an EMI amount greater than zero.");

    start(async () => {
      const result = await createLoanAction({
        lenderName,
        lenderReference: lenderReference || undefined,
        disbursedToAccountId,
        principal: Number(principal),
        annualRatePercent: Number(annualRatePercent) || 0,
        tenureMonths: Number(tenureMonths),
        startDate,
        emiAmount: Number(emiAmount),
        notes: notes || undefined,
      });
      if (!result.ok) {
        toast.error(result.error);
      } else {
        toast.success("Loan recorded and disbursement posted.");
        setOpen(false);
        router.push(`/accounting/loans/${result.loanId}`);
      }
    });
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<Button />}>New Loan</DialogTrigger>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>New Loan</DialogTitle>
        </DialogHeader>
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-2 col-span-2">
            <Label>Lender</Label>
            <Input value={lenderName} onChange={(e) => setLenderName(e.target.value)} />
          </div>
          <div className="space-y-2 col-span-2">
            <Label>Lender reference (optional)</Label>
            <Input value={lenderReference} onChange={(e) => setLenderReference(e.target.value)} />
          </div>
          <div className="space-y-2 col-span-2">
            <Label>Disbursed to</Label>
            <NativeSelect value={disbursedToAccountId} onChange={(e) => setDisbursedToAccountId(e.target.value)}>
              {disburseAccounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.code} {a.name}
                </option>
              ))}
            </NativeSelect>
          </div>
          <div className="space-y-2">
            <Label>Principal</Label>
            <Input type="number" min="0" step="0.01" value={principal} onChange={(e) => setPrincipal(e.target.value)} />
          </div>
          <div className="space-y-2">
            <Label>Start date</Label>
            <Input type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} />
          </div>
          <div className="space-y-2">
            <Label>Annual rate %</Label>
            <Input type="number" min="0" step="0.001" value={annualRatePercent} onChange={(e) => setAnnualRatePercent(e.target.value)} />
          </div>
          <div className="space-y-2">
            <Label>Tenure (months)</Label>
            <Input type="number" min="1" step="1" value={tenureMonths} onChange={(e) => setTenureMonths(e.target.value)} />
          </div>
          <div className="space-y-2 col-span-2">
            <Label>EMI amount</Label>
            <Input type="number" min="0" step="0.01" value={emiAmount} onChange={(e) => setEmiAmount(e.target.value)} />
          </div>
          <div className="space-y-2 col-span-2">
            <Label>Notes (optional)</Label>
            <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} />
          </div>
        </div>
        <DialogFooter>
          <Button disabled={pending} onClick={submit}>
            {pending ? "Saving…" : "Create Loan"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
