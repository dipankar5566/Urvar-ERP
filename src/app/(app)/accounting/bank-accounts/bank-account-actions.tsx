"use client";

// Phase 4d (unification roadmap) — Bank Account create + activate/deactivate.
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { NativeSelect } from "@/components/form-dialog";
import { createBankAccountAction, setBankAccountActiveAction } from "@/modules/accounting/actions";

type UnlinkedLedger = { id: string; code: string; name: string };

export function NewBankAccountDialog({ unlinkedLedgers }: { unlinkedLedgers: UnlinkedLedger[] }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [open, setOpen] = useState(false);

  const [mode, setMode] = useState<"new" | "existing">(unlinkedLedgers.length > 0 ? "existing" : "new");
  const [existingLedgerAccountId, setExistingLedgerAccountId] = useState(unlinkedLedgers[0]?.id ?? "");
  const [displayName, setDisplayName] = useState("");
  const [bankName, setBankName] = useState("");
  const [accountNumber, setAccountNumber] = useState("");
  const [ifsc, setIfsc] = useState("");
  const [openingBalance, setOpeningBalance] = useState("");
  const [openingDate, setOpeningDate] = useState(() => new Date().toISOString().slice(0, 10));

  function submit() {
    if (!displayName.trim()) return toast.error("Give this bank account a display name.");
    start(async () => {
      const result = await createBankAccountAction({
        displayName,
        bankName: bankName || undefined,
        accountNumber: accountNumber || undefined,
        ifsc: ifsc || undefined,
        openingBalance: mode === "new" && openingBalance ? Number(openingBalance) : undefined,
        openingDate: mode === "new" && openingBalance ? openingDate : undefined,
        existingLedgerAccountId: mode === "existing" ? existingLedgerAccountId : undefined,
      });
      if (!result.ok) {
        toast.error(result.error);
      } else {
        toast.success("Bank account added.");
        setOpen(false);
        setDisplayName("");
        router.refresh();
      }
    });
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<Button />}>New Bank Account</DialogTrigger>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>New Bank Account</DialogTitle>
        </DialogHeader>
        <div className="space-y-4">
          {unlinkedLedgers.length > 0 && (
            <div className="flex gap-2 text-sm">
              <Button size="xs" variant={mode === "existing" ? "default" : "outline"} onClick={() => setMode("existing")}>
                Attach to existing ledger
              </Button>
              <Button size="xs" variant={mode === "new" ? "default" : "outline"} onClick={() => setMode("new")}>
                Create new ledger
              </Button>
            </div>
          )}
          {mode === "existing" && unlinkedLedgers.length > 0 && (
            <div className="space-y-2">
              <Label>Ledger account</Label>
              <NativeSelect value={existingLedgerAccountId} onChange={(e) => setExistingLedgerAccountId(e.target.value)}>
                {unlinkedLedgers.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.code} {l.name}
                  </option>
                ))}
              </NativeSelect>
              <p className="text-xs text-muted-foreground">Its balance comes from existing postings — no opening balance is entered here.</p>
            </div>
          )}
          <div className="space-y-2">
            <Label>Display name</Label>
            <Input value={displayName} onChange={(e) => setDisplayName(e.target.value)} placeholder="e.g. HDFC Current Account" />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-2">
              <Label>Bank name (optional)</Label>
              <Input value={bankName} onChange={(e) => setBankName(e.target.value)} />
            </div>
            <div className="space-y-2">
              <Label>Account number (optional)</Label>
              <Input value={accountNumber} onChange={(e) => setAccountNumber(e.target.value)} />
            </div>
            <div className="space-y-2">
              <Label>IFSC (optional)</Label>
              <Input value={ifsc} onChange={(e) => setIfsc(e.target.value.toUpperCase())} />
            </div>
          </div>
          {mode === "new" && (
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-2">
                <Label>Opening balance (optional)</Label>
                <Input type="number" step="0.01" value={openingBalance} onChange={(e) => setOpeningBalance(e.target.value)} />
              </div>
              <div className="space-y-2">
                <Label>As of</Label>
                <Input type="date" value={openingDate} onChange={(e) => setOpeningDate(e.target.value)} />
              </div>
            </div>
          )}
          <DialogFooter>
            <Button disabled={pending} onClick={submit}>
              {pending ? "Saving…" : "Save"}
            </Button>
          </DialogFooter>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function SetBankAccountActiveButton({ bankAccountId, isActive }: { bankAccountId: string; isActive: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();

  function submit() {
    start(async () => {
      const result = await setBankAccountActiveAction({ bankAccountId, isActive: !isActive });
      if (!result.ok) {
        toast.error(result.error);
      } else {
        toast.success(isActive ? "Deactivated." : "Activated.");
        router.refresh();
      }
    });
  }

  return (
    <Button size="xs" variant="outline" disabled={pending} onClick={submit}>
      {pending ? "…" : isActive ? "Deactivate" : "Activate"}
    </Button>
  );
}
