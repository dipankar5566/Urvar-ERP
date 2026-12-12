"use client";

// Phase 4d (unification roadmap) — Cheque transfer (deposit/clear) + reopen.
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/form-dialog";
import { transferChequeAction, reopenChequeAction } from "@/modules/accounting/actions";

type BankLedger = { id: string; code: string; name: string };

export function TransferChequeButton({ chequeId, direction, bankLedgers }: { chequeId: string; direction: "RECEIVED" | "ISSUED"; bankLedgers: BankLedger[] }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [open, setOpen] = useState(false);
  const [bankLedgerAccountId, setBankLedgerAccountId] = useState(bankLedgers[0]?.id ?? "");
  const [transferDate, setTransferDate] = useState(() => new Date().toISOString().slice(0, 10));

  function submit() {
    if (!bankLedgerAccountId) return toast.error("Choose a bank account.");
    start(async () => {
      const result = await transferChequeAction({ chequeId, bankLedgerAccountId, transferDate });
      if (!result.ok) {
        toast.error(result.error);
      } else {
        toast.success(direction === "RECEIVED" ? "Cheque deposited." : "Cheque cleared.");
        setOpen(false);
        router.refresh();
      }
    });
  }

  if (!open) {
    return (
      <Button size="xs" onClick={() => setOpen(true)}>
        {direction === "RECEIVED" ? "Deposit" : "Clear"}
      </Button>
    );
  }
  return (
    <div className="flex items-center justify-end gap-1">
      <NativeSelect value={bankLedgerAccountId} onChange={(e) => setBankLedgerAccountId(e.target.value)} className="h-7 w-32 text-xs">
        {bankLedgers.map((b) => (
          <option key={b.id} value={b.id}>
            {b.code} {b.name}
          </option>
        ))}
      </NativeSelect>
      <Input type="date" value={transferDate} onChange={(e) => setTransferDate(e.target.value)} className="h-7 w-32 text-xs" />
      <Button size="xs" disabled={pending} onClick={submit}>
        {pending ? "…" : "Confirm"}
      </Button>
      <Button size="xs" variant="ghost" onClick={() => setOpen(false)}>
        Back
      </Button>
    </div>
  );
}

export function ReopenChequeButton({ chequeId }: { chequeId: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");

  function submit() {
    start(async () => {
      const result = await reopenChequeAction({ chequeId, reason });
      if (!result.ok) {
        toast.error(result.error);
      } else {
        toast.success("Cheque reopened.");
        setOpen(false);
        router.refresh();
      }
    });
  }

  if (!open) {
    return (
      <Button size="xs" variant="outline" onClick={() => setOpen(true)}>
        Reopen
      </Button>
    );
  }
  return (
    <div className="flex items-center justify-end gap-1">
      <Input autoFocus placeholder="Reason (e.g. bounced)" value={reason} onChange={(e) => setReason(e.target.value)} className="h-7 w-36 text-xs" />
      <Button size="xs" variant="destructive" disabled={pending || reason.trim().length < 3} onClick={submit}>
        {pending ? "…" : "Confirm"}
      </Button>
      <Button size="xs" variant="ghost" onClick={() => setOpen(false)}>
        Back
      </Button>
    </div>
  );
}
