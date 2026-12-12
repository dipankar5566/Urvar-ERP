"use client";

// Phase 4e (unification roadmap) — Fixed asset detail actions: post
// depreciation, dispose, and the two cancel flows.
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { NativeSelect } from "@/components/form-dialog";
import { postDepreciationAction, disposeFixedAssetAction, cancelDepreciationEntryAction, cancelFixedAssetAction } from "@/modules/accounting/actions";

type Account = { id: string; code: string; name: string };

export function PostDepreciationDialog({ fixedAssetId }: { fixedAssetId: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [open, setOpen] = useState(false);
  const currentCalendarYear = new Date().getFullYear();
  const [financialYear, setFinancialYear] = useState(String(currentCalendarYear));
  const [runDate, setRunDate] = useState(() => new Date().toISOString().slice(0, 10));

  function submit() {
    if (!financialYear) return toast.error("Enter the financial year.");
    start(async () => {
      const result = await postDepreciationAction({ fixedAssetId, financialYear: Number(financialYear), runDate });
      if (!result.ok) {
        toast.error(result.error);
      } else {
        toast.success("Depreciation posted.");
        setOpen(false);
        router.refresh();
      }
    });
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<Button size="sm" />}>Post Depreciation</DialogTrigger>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>Post Depreciation</DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-2">
            <Label>Financial year</Label>
            <Input type="number" value={financialYear} onChange={(e) => setFinancialYear(e.target.value)} />
          </div>
          <div className="space-y-2">
            <Label>Run date</Label>
            <Input type="date" value={runDate} onChange={(e) => setRunDate(e.target.value)} />
          </div>
        </div>
        <DialogFooter>
          <Button disabled={pending} onClick={submit}>
            {pending ? "Posting…" : "Post"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function DisposeAssetDialog({ fixedAssetId, proceedsAccounts }: { fixedAssetId: string; proceedsAccounts: Account[] }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [open, setOpen] = useState(false);
  const [disposalDate, setDisposalDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [proceeds, setProceeds] = useState("0");
  const [proceedsAccountId, setProceedsAccountId] = useState(proceedsAccounts[0]?.id ?? "");
  const [notes, setNotes] = useState("");

  function submit() {
    const proceedsNum = Number(proceeds) || 0;
    if (proceedsNum > 0 && !proceedsAccountId) return toast.error("Select which account the proceeds landed in.");
    start(async () => {
      const result = await disposeFixedAssetAction({
        fixedAssetId,
        disposalDate,
        proceeds: proceedsNum,
        proceedsAccountId: proceedsNum > 0 ? proceedsAccountId : undefined,
        notes: notes || undefined,
      });
      if (!result.ok) {
        toast.error(result.error);
      } else {
        toast.success("Asset disposed.");
        setOpen(false);
        router.refresh();
      }
    });
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<Button size="sm" variant="outline" />}>Dispose</DialogTrigger>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>Dispose Asset</DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-2">
            <Label>Disposal date</Label>
            <Input type="date" value={disposalDate} onChange={(e) => setDisposalDate(e.target.value)} />
          </div>
          <div className="space-y-2">
            <Label>Proceeds (0 if scrapped)</Label>
            <Input type="number" min="0" step="0.01" value={proceeds} onChange={(e) => setProceeds(e.target.value)} />
          </div>
          {Number(proceeds) > 0 && (
            <div className="space-y-2">
              <Label>Proceeds landed in</Label>
              <NativeSelect value={proceedsAccountId} onChange={(e) => setProceedsAccountId(e.target.value)}>
                {proceedsAccounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.code} {a.name}
                  </option>
                ))}
              </NativeSelect>
            </div>
          )}
          <div className="space-y-2">
            <Label>Notes (optional)</Label>
            <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} />
          </div>
        </div>
        <DialogFooter>
          <Button disabled={pending} onClick={submit}>
            {pending ? "Saving…" : "Dispose"}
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
      <Button size="xs" variant="destructive" disabled={pending || reason.trim().length < 3} onClick={() => start(async () => onConfirm(reason))}>
        {pending ? "…" : "Confirm"}
      </Button>
      <Button size="xs" variant="ghost" onClick={() => setOpen(false)}>
        Back
      </Button>
    </div>
  );
}

export function CancelDepreciationEntryButton({ depreciationEntryId, fixedAssetId }: { depreciationEntryId: string; fixedAssetId: string }) {
  const router = useRouter();
  return (
    <ReasonButton
      label="Cancel"
      onConfirm={async (reason) => {
        const result = await cancelDepreciationEntryAction({ depreciationEntryId, fixedAssetId, reason });
        if (!result.ok) toast.error(result.error);
        else {
          toast.success("Depreciation entry cancelled.");
          router.refresh();
        }
      }}
    />
  );
}

export function CancelFixedAssetButton({ fixedAssetId, disabled }: { fixedAssetId: string; disabled?: boolean }) {
  const router = useRouter();
  return (
    <ReasonButton
      label="Cancel Asset"
      disabled={disabled}
      onConfirm={async (reason) => {
        const result = await cancelFixedAssetAction({ fixedAssetId, reason });
        if (!result.ok) toast.error(result.error);
        else {
          toast.success("Fixed asset cancelled.");
          router.push("/accounting/fixed-assets");
          router.refresh();
        }
      }}
    />
  );
}
