"use client";

// Phase 4b (unification roadmap) — Sales Invoice detail actions: cancel,
// record a receipt, create a credit note.
import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { NativeSelect } from "@/components/form-dialog";
import { fmtMoney } from "@/lib/format";
import { autoAllocate } from "@/lib/receipt-allocation";
import { CREDIT_NOTE_REASON_LABELS, PAYMENT_METHOD_LABELS } from "@/modules/accounting/badges";
import { cancelInvoiceAction, createCreditNoteAction, recordReceiptAction } from "@/modules/accounting/actions";

// ---------- Cancel ----------

export function CancelInvoiceButton({ invoiceId }: { invoiceId: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");

  function submit() {
    start(async () => {
      const result = await cancelInvoiceAction({ invoiceId, reason });
      if (!result.ok) {
        toast.error(result.error);
      } else {
        toast.success("Invoice cancelled.");
        setOpen(false);
        router.refresh();
      }
    });
  }

  if (!open) {
    return (
      <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
        Cancel Invoice
      </Button>
    );
  }
  return (
    <div className="flex items-center gap-2">
      <Input autoFocus placeholder="Reason for cancellation" value={reason} onChange={(e) => setReason(e.target.value)} className="h-8 w-56 text-xs" />
      <Button size="sm" variant="destructive" disabled={pending || reason.trim().length < 3} onClick={submit}>
        {pending ? "Cancelling…" : "Confirm"}
      </Button>
      <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>
        Back
      </Button>
    </div>
  );
}

// ---------- Credit note ----------

const CREDIT_NOTE_REASONS = ["SALES_RETURN", "RATE_DIFFERENCE", "SHORTAGE", "POST_SALE_DISCOUNT", "CANCELLATION", "OTHER"] as const;

export function CreateCreditNoteDialog({ invoiceId }: { invoiceId: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [open, setOpen] = useState(false);
  const [noteDate, setNoteDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [reason, setReason] = useState<(typeof CREDIT_NOTE_REASONS)[number]>(CREDIT_NOTE_REASONS[0]);
  const [narration, setNarration] = useState("");

  function submit() {
    start(async () => {
      const result = await createCreditNoteAction({ invoiceId, noteDate, reason, narration: narration || undefined });
      if (!result.ok) {
        toast.error(result.error);
      } else {
        toast.success("Credit note posted.");
        setOpen(false);
        router.refresh();
      }
    });
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<Button size="sm" variant="outline" />} nativeButton={false}>
        Create Credit Note
      </DialogTrigger>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>Create Credit Note</DialogTitle>
        </DialogHeader>
        <div className="space-y-4">
          <p className="text-xs text-muted-foreground">Credits every remaining line of this invoice in full, at the rate it was originally taxed at.</p>
          <div className="space-y-2">
            <Label>Date</Label>
            <Input type="date" value={noteDate} onChange={(e) => setNoteDate(e.target.value)} />
          </div>
          <div className="space-y-2">
            <Label>Reason</Label>
            <NativeSelect value={reason} onChange={(e) => setReason(e.target.value as (typeof CREDIT_NOTE_REASONS)[number])}>
              {CREDIT_NOTE_REASONS.map((r) => (
                <option key={r} value={r}>
                  {CREDIT_NOTE_REASON_LABELS[r]}
                </option>
              ))}
            </NativeSelect>
          </div>
          <div className="space-y-2">
            <Label>Narration (optional)</Label>
            <Textarea value={narration} onChange={(e) => setNarration(e.target.value)} rows={2} />
          </div>
          <DialogFooter>
            <Button disabled={pending} onClick={submit}>
              {pending ? "Posting…" : "Post Credit Note"}
            </Button>
          </DialogFooter>
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ---------- Receipt ----------

type AllocInvoice = { id: string; invoiceNumber: string; outstanding: string };
type DepositAccount = { id: string; code: string; name: string };

export function RecordReceiptDialog({
  customerId,
  primaryInvoice,
  otherOpenInvoices,
  depositAccounts,
}: {
  customerId: string;
  primaryInvoice: AllocInvoice;
  otherOpenInvoices: { id: string; invoiceNumber: string; invoiceDate: string; outstanding: string }[];
  depositAccounts: DepositAccount[];
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [open, setOpen] = useState(false);

  const allInvoices = useMemo<AllocInvoice[]>(() => [primaryInvoice, ...otherOpenInvoices.map((i) => ({ id: i.id, invoiceNumber: i.invoiceNumber, outstanding: i.outstanding }))], [primaryInvoice, otherOpenInvoices]);

  const [receiptDate, setReceiptDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [amount, setAmount] = useState(primaryInvoice.outstanding);
  const [method, setMethod] = useState("CASH");
  const [reference, setReference] = useState("");
  const [depositAccountId, setDepositAccountId] = useState(depositAccounts[0]?.id ?? "");
  const [tdsDeducted, setTdsDeducted] = useState("");
  const [notes, setNotes] = useState("");
  const [allocations, setAllocations] = useState<Record<string, string>>(() => autoAllocate(Number(primaryInvoice.outstanding), allInvoices.map((i) => ({ id: i.id, outstanding: Number(i.outstanding) }))));

  function setAmountAndReallocate(value: string) {
    setAmount(value);
    setAllocations(autoAllocate(Number(value) || 0, allInvoices.map((i) => ({ id: i.id, outstanding: Number(i.outstanding) }))));
  }

  const allocatedTotal = Object.values(allocations).reduce((s, v) => s + (Number(v) || 0), 0);
  const advance = Math.max(0, (Number(amount) || 0) + (Number(tdsDeducted) || 0) - allocatedTotal);

  function submit() {
    if (!depositAccountId) return toast.error("Choose a deposit account.");
    start(async () => {
      const result = await recordReceiptAction({
        customerId,
        receiptDate,
        amount: Number(amount),
        method: method as "CASH" | "BANK_TRANSFER" | "UPI" | "CHEQUE" | "CARD" | "OTHER",
        reference: reference || undefined,
        depositAccountId,
        allocations: Object.entries(allocations)
          .filter(([, v]) => Number(v) > 0)
          .map(([invoiceId, amt]) => ({ invoiceId, amount: Number(amt) })),
        notes: notes || undefined,
        tdsDeducted: tdsDeducted ? Number(tdsDeducted) : undefined,
      });
      if (!result.ok) {
        toast.error(result.error);
      } else {
        toast.success("Receipt posted.");
        setOpen(false);
        router.refresh();
      }
    });
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<Button size="sm" />} nativeButton={false}>
        Record Receipt
      </DialogTrigger>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Record Receipt</DialogTitle>
        </DialogHeader>
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-2">
              <Label>Date</Label>
              <Input type="date" value={receiptDate} onChange={(e) => setReceiptDate(e.target.value)} />
            </div>
            <div className="space-y-2">
              <Label>Amount</Label>
              <Input type="number" min="0" step="0.01" value={amount} onChange={(e) => setAmountAndReallocate(e.target.value)} />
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
              <NativeSelect value={depositAccountId} onChange={(e) => setDepositAccountId(e.target.value)}>
                {depositAccounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.code} {a.name}
                  </option>
                ))}
              </NativeSelect>
            </div>
            <div className="space-y-2 col-span-2">
              <Label>Reference (optional)</Label>
              <Input value={reference} onChange={(e) => setReference(e.target.value)} placeholder="UTR / cheque no. / transaction id" />
            </div>
          </div>

          <div className="space-y-2">
            <Label>Allocate to invoices</Label>
            <div className="space-y-1">
              {allInvoices.map((inv) => (
                <div key={inv.id} className="flex items-center gap-2 text-sm">
                  <span className="flex-1 font-mono">{inv.invoiceNumber}</span>
                  <span className="text-xs text-muted-foreground">of {fmtMoney(Number(inv.outstanding))}</span>
                  <Input
                    className="w-24"
                    type="number"
                    min="0"
                    step="0.01"
                    value={allocations[inv.id] ?? ""}
                    onChange={(e) => setAllocations((prev) => ({ ...prev, [inv.id]: e.target.value }))}
                  />
                </div>
              ))}
            </div>
            <p className="text-xs text-muted-foreground">{advance > 0 ? `${fmtMoney(advance)} will be recorded as an on-account advance.` : "Fully allocated."}</p>
          </div>

          <div className="space-y-2">
            <Label>TDS deducted (optional)</Label>
            <Input type="number" min="0" step="0.01" value={tdsDeducted} onChange={(e) => setTdsDeducted(e.target.value)} />
          </div>
          <div className="space-y-2">
            <Label>Notes (optional)</Label>
            <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} />
          </div>

          <DialogFooter>
            <Button disabled={pending || !amount} onClick={submit}>
              {pending ? "Posting…" : "Post Receipt"}
            </Button>
          </DialogFooter>
        </div>
      </DialogContent>
    </Dialog>
  );
}
