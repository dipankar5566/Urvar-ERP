"use client";

// Salary dialogs shared by /hr/payments and the employee page. Hand-built
// (PODialog pattern) where they need live derived state; FormDialog where a
// plain form is enough.

import { useEffect, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { FormDialog, NativeSelect } from "@/components/form-dialog";
import { fmtMoney, fmtQty } from "@/lib/format";
import { localDateISO } from "@/lib/dates";
import { recordSalary, payBalance, voidInstalment, updateSalaryRecord, previewSalary } from "@/modules/hr/actions";
import { PAYMENT_MODES, PAYMENT_MODE_LABELS, type PaymentMode } from "@/modules/hr/types";
import type { OpenAdvance } from "@/modules/hr/queries";

function ModeSelect({ id, value, onChange }: { id: string; value: PaymentMode; onChange: (m: PaymentMode) => void }) {
  return (
    <NativeSelect id={id} name="mode" value={value} onChange={(e) => onChange(e.target.value as PaymentMode)}>
      {PAYMENT_MODES.map((m) => (
        <option key={m} value={m}>
          {PAYMENT_MODE_LABELS[m]}
        </option>
      ))}
    </NativeSelect>
  );
}

function SummaryRow({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className={`flex justify-between ${strong ? "font-medium" : ""}`}>
      <span className={strong ? "" : "text-muted-foreground"}>{label}</span>
      <span className="tabular-nums">{value}</span>
    </div>
  );
}

export type RecordSalarySeed = {
  employeeId: string;
  employeeName: string;
  monthISO: string;
  unpaidDays: number;
  deductions: number;
  grossSalary: number;
  phoneRecharge: number;
  netSalary: number; // before advances
  openAdvances: OpenAdvance[];
};

// Records a month's salary: the server re-derives every figure from
// attendance; the preview here is the same computation, refreshed as phone
// recharge changes. Amount paid may be less than net (a partial payment —
// the rest is paid later with Pay balance) or 0 (record now, pay later).
export function RecordSalaryDialog({ seed, trigger }: { seed: RecordSalarySeed; trigger: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<span>{trigger}</span>} nativeButton={false} />
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Record salary — {seed.employeeName}, {seed.monthISO}</DialogTitle>
        </DialogHeader>
        {open && <RecordSalaryFields seed={seed} onDone={() => setOpen(false)} />}
      </DialogContent>
    </Dialog>
  );
}

function RecordSalaryFields({ seed, onDone }: { seed: RecordSalarySeed; onDone: () => void }) {
  const [pending, startTransition] = useTransition();
  const [phone, setPhone] = useState(String(seed.phoneRecharge || 0));
  const [preview, setPreview] = useState({ unpaidDays: seed.unpaidDays, deductions: seed.deductions, grossSalary: seed.grossSalary, netSalary: seed.netSalary });
  // Advances given on or before the month's end are recovered by default
  // (any day-of-month compares <= "-31"); later ones can be ticked by hand.
  const [ticked, setTicked] = useState<Set<number>>(
    () => new Set(seed.openAdvances.filter((a) => a.givenDate <= `${seed.monthISO}-31`).map((a) => a.id))
  );
  const advanceOf = (set: Set<number>) => seed.openAdvances.filter((a) => set.has(a.id)).reduce((s, a) => s + a.amount, 0);
  const netAfter = (net: number, set: Set<number>) => Math.max(0, Math.round((net - advanceOf(set)) * 100) / 100);
  const [amount, setAmount] = useState(() => String(netAfter(seed.netSalary, ticked)));
  const [paidDate, setPaidDate] = useState(localDateISO());
  const [mode, setMode] = useState<PaymentMode>("cash");
  const [reference, setReference] = useState("");
  const [notes, setNotes] = useState("");
  const [loading, setLoading] = useState(false);
  const firstRun = useRef(true);
  const tickedRef = useRef(ticked);

  useEffect(() => {
    if (firstRun.current) {
      firstRun.current = false;
      return;
    }
    const value = Number(phone) || 0;
    const t = setTimeout(async () => {
      setLoading(true);
      const result = await previewSalary(seed.employeeId, seed.monthISO, value);
      setLoading(false);
      if (result.ok) {
        setPreview(result.data);
        setAmount(String(netAfter(result.data.netSalary, tickedRef.current)));
      } else {
        toast.error(result.error);
      }
    }, 300);
    return () => clearTimeout(t);
  }, [phone, seed.employeeId, seed.monthISO]);

  function toggleAdvance(id: number) {
    const next = new Set(ticked);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setTicked(next);
    tickedRef.current = next;
    setAmount(String(netAfter(preview.netSalary, next)));
  }

  const advanceTotal = advanceOf(ticked);
  const advancesTooMuch = advanceTotal > preview.netSalary + 0.005;
  const netPayable = netAfter(preview.netSalary, ticked);
  const amountNum = Number(amount) || 0;
  const balance = Math.max(0, netPayable - amountNum);

  function submit() {
    const fd = new FormData();
    fd.set("employeeId", seed.employeeId);
    fd.set("workMonth", seed.monthISO);
    fd.set("paidDate", paidDate);
    fd.set("phoneRecharge", phone || "0");
    fd.set("amountPaid", amount || "0");
    fd.set("mode", mode);
    fd.set("reference", reference);
    fd.set("notes", notes);
    for (const id of ticked) fd.append("advanceIds", String(id));
    startTransition(async () => {
      const result = await recordSalary(fd);
      if (result.ok) {
        toast.success(balance > 0 ? `Salary recorded — ${fmtMoney(balance)} still owed` : "Salary recorded and paid");
        onDone();
      } else {
        toast.error(result.error);
      }
    });
  }

  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <div className="space-y-2">
        <Label htmlFor="rs-phone">Phone recharge</Label>
        <Input id="rs-phone" type="number" min={0} step="0.01" value={phone} onChange={(e) => setPhone(e.target.value)} />
      </div>
      <div className="space-y-1 rounded-md border p-3 text-sm">
        <SummaryRow label="Gross salary" value={fmtMoney(preview.grossSalary)} />
        <SummaryRow label={`Unpaid days (${fmtQty(preview.unpaidDays)})`} value={`− ${fmtMoney(preview.deductions)}`} />
        <SummaryRow label="Phone recharge" value={fmtMoney(Number(phone) || 0)} />
        {advanceTotal > 0 && <SummaryRow label="Advances recovered" value={`− ${fmtMoney(advanceTotal)}`} />}
        <SummaryRow label={loading ? "Net salary (updating…)" : "Net salary"} value={fmtMoney(netPayable)} strong />
      </div>
      {seed.openAdvances.length > 0 && (
        <fieldset className="space-y-1 rounded-md border p-3 text-sm">
          <legend className="px-1 text-xs text-muted-foreground">Open advances — tick to recover from this salary</legend>
          {seed.openAdvances.map((a) => (
            <label key={a.id} className="flex items-center gap-2">
              <input type="checkbox" checked={ticked.has(a.id)} onChange={() => toggleAdvance(a.id)} aria-label={`Recover advance of ${a.amount} given ${a.givenDate}`} />
              <span className="flex-1">
                {a.givenDate}
                {a.reference ? ` · ${a.reference}` : ""}
              </span>
              <span className="tabular-nums">{fmtMoney(a.amount)}</span>
            </label>
          ))}
          {advancesTooMuch && <p className="pt-1 text-xs text-destructive">Selected advances exceed this month&apos;s salary — untick some.</p>}
        </fieldset>
      )}
      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-2">
          <Label htmlFor="rs-amount">Amount paid now</Label>
          <Input id="rs-amount" type="number" min={0} max={netPayable} step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} required />
        </div>
        <div className="space-y-2">
          <Label htmlFor="rs-date">Date</Label>
          <Input id="rs-date" type="date" max={localDateISO()} value={paidDate} onChange={(e) => setPaidDate(e.target.value)} required />
        </div>
      </div>
      {amountNum > 0 && (
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-2">
            <Label htmlFor="rs-mode">Mode</Label>
            <ModeSelect id="rs-mode" value={mode} onChange={setMode} />
          </div>
          <div className="space-y-2">
            <Label htmlFor="rs-ref">Reference (UTR / cheque no.)</Label>
            <Input id="rs-ref" value={reference} onChange={(e) => setReference(e.target.value)} />
          </div>
        </div>
      )}
      <p className="text-xs text-muted-foreground">
        {balance > 0
          ? `${fmtMoney(balance)} will remain as balance — pay it later with “Pay balance”.`
          : "Paid in full."}
      </p>
      <div className="space-y-2">
        <Label htmlFor="rs-notes">Notes</Label>
        <Textarea id="rs-notes" value={notes} onChange={(e) => setNotes(e.target.value)} />
      </div>
      <DialogFooter>
        <Button type="submit" disabled={pending || loading || advancesTooMuch}>
          {pending ? "Saving…" : "Record salary"}
        </Button>
      </DialogFooter>
    </form>
  );
}

export type PayBalanceTarget = {
  id: number;
  employeeName: string;
  workMonth: string;
  netSalary: number;
  amountPaid: number;
  balance: number;
  dueDate: string | null;
};

export function PayBalanceDialog({ payment, trigger }: { payment: PayBalanceTarget; trigger: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<span>{trigger}</span>} nativeButton={false} />
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Pay balance — {payment.employeeName}, {payment.workMonth}</DialogTitle>
        </DialogHeader>
        {open && <PayBalanceFields payment={payment} onDone={() => setOpen(false)} />}
      </DialogContent>
    </Dialog>
  );
}

function PayBalanceFields({ payment, onDone }: { payment: PayBalanceTarget; onDone: () => void }) {
  const [pending, startTransition] = useTransition();
  const [amount, setAmount] = useState(String(payment.balance));
  const [paidDate, setPaidDate] = useState(localDateISO());
  const [mode, setMode] = useState<PaymentMode>("cash");
  const [reference, setReference] = useState("");
  const [notes, setNotes] = useState("");
  const remaining = Math.max(0, payment.balance - (Number(amount) || 0));

  function submit() {
    const fd = new FormData();
    fd.set("paymentId", String(payment.id));
    fd.set("amount", amount);
    fd.set("paidDate", paidDate);
    fd.set("mode", mode);
    fd.set("reference", reference);
    fd.set("notes", notes);
    startTransition(async () => {
      const result = await payBalance(fd);
      if (result.ok) {
        toast.success(remaining > 0 ? `Payment saved — ${fmtMoney(remaining)} still owed` : "Balance cleared");
        onDone();
      } else {
        toast.error(result.error);
      }
    });
  }

  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <div className="space-y-1 rounded-md border p-3 text-sm">
        <SummaryRow label="Net salary" value={fmtMoney(payment.netSalary)} />
        <SummaryRow label="Paid so far" value={fmtMoney(payment.amountPaid)} />
        <SummaryRow label={payment.dueDate ? `Balance (due ${payment.dueDate})` : "Balance"} value={fmtMoney(payment.balance)} strong />
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-2">
          <Label htmlFor="pb-amount">Amount</Label>
          <Input id="pb-amount" type="number" min={0.01} max={payment.balance} step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} required />
        </div>
        <div className="space-y-2">
          <Label htmlFor="pb-date">Date</Label>
          <Input id="pb-date" type="date" max={localDateISO()} value={paidDate} onChange={(e) => setPaidDate(e.target.value)} required />
        </div>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-2">
          <Label htmlFor="pb-mode">Mode</Label>
          <ModeSelect id="pb-mode" value={mode} onChange={setMode} />
        </div>
        <div className="space-y-2">
          <Label htmlFor="pb-ref">Reference (UTR / cheque no.)</Label>
          <Input id="pb-ref" value={reference} onChange={(e) => setReference(e.target.value)} />
        </div>
      </div>
      <p className="text-xs text-muted-foreground">
        {remaining > 0 ? `${fmtMoney(remaining)} will still be owed after this.` : "This clears the balance."}
      </p>
      <div className="space-y-2">
        <Label htmlFor="pb-notes">Notes</Label>
        <Textarea id="pb-notes" value={notes} onChange={(e) => setNotes(e.target.value)} />
      </div>
      <DialogFooter>
        <Button type="submit" disabled={pending}>
          {pending ? "Saving…" : "Save payment"}
        </Button>
      </DialogFooter>
    </form>
  );
}

export function VoidInstalmentDialog({ instalmentId, label, trigger }: { instalmentId: number; label: string; trigger: React.ReactNode }) {
  return (
    <FormDialog trigger={trigger} title="Void payment" action={voidInstalment} submitLabel="Void payment">
      <input type="hidden" name="instalmentId" value={instalmentId} />
      <p className="text-sm text-muted-foreground">
        {label}. The payment stays in the history, struck through, and its amount goes back onto the balance.
      </p>
      <div className="space-y-2">
        <Label htmlFor={`void-reason-${instalmentId}`}>Reason</Label>
        <Input id={`void-reason-${instalmentId}`} name="reason" required minLength={3} />
      </div>
    </FormDialog>
  );
}

export function EditSalaryRecordDialog({
  payment,
  trigger,
}: {
  payment: { id: number; employeeName: string; workMonth: string; phoneRecharge: number; notes: string; advanceRecovered: number };
  trigger: React.ReactNode;
}) {
  return (
    <FormDialog trigger={trigger} title={`Edit salary — ${payment.employeeName}, ${payment.workMonth}`} action={updateSalaryRecord}>
      <input type="hidden" name="paymentId" value={payment.id} />
      <div className="space-y-2">
        <Label htmlFor={`esr-phone-${payment.id}`}>Phone recharge</Label>
        <Input key={payment.phoneRecharge} id={`esr-phone-${payment.id}`} name="phoneRecharge" type="number" min={0} step="0.01" defaultValue={payment.phoneRecharge} />
      </div>
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" name="recalculate" className="mt-1" />
        <span>
          Re-calculate from current attendance
          <span className="block text-xs text-muted-foreground">Use after correcting attendance or leave for {payment.workMonth}.</span>
        </span>
      </label>
      {payment.advanceRecovered > 0 && (
        <p className="text-xs text-muted-foreground">
          {fmtMoney(payment.advanceRecovered)} of advances was recovered from this salary and stays deducted.
        </p>
      )}
      <div className="space-y-2">
        <Label htmlFor={`esr-notes-${payment.id}`}>Notes</Label>
        <Textarea key={payment.notes} id={`esr-notes-${payment.id}`} name="notes" defaultValue={payment.notes} />
      </div>
    </FormDialog>
  );
}
