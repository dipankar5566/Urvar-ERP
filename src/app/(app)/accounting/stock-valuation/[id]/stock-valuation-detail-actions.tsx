"use client";

// Phase 4e (unification roadmap) — Stock valuation detail actions: post,
// delete draft, cancel.
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { postStockValuationAction, deleteStockValuationDraftAction, cancelStockValuationAction } from "@/modules/accounting/actions";

export function PostValuationButton({ valuationId }: { valuationId: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();

  function submit() {
    start(async () => {
      const result = await postStockValuationAction({ valuationId });
      if (!result.ok) {
        toast.error(result.error);
      } else {
        toast.success("Stock valuation posted.");
        router.refresh();
      }
    });
  }

  return (
    <Button size="sm" disabled={pending} onClick={submit}>
      {pending ? "Posting…" : "Post"}
    </Button>
  );
}

export function DeleteDraftButton({ valuationId }: { valuationId: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [open, setOpen] = useState(false);

  function submit() {
    start(async () => {
      const result = await deleteStockValuationDraftAction({ valuationId });
      if (!result.ok) {
        toast.error(result.error);
      } else {
        toast.success("Draft deleted.");
        router.push("/accounting/stock-valuation");
        router.refresh();
      }
    });
  }

  if (!open) {
    return (
      <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
        Delete Draft
      </Button>
    );
  }
  return (
    <div className="flex items-center gap-1">
      <span className="text-xs text-muted-foreground">Delete this draft?</span>
      <Button size="xs" variant="destructive" disabled={pending} onClick={submit}>
        {pending ? "…" : "Confirm"}
      </Button>
      <Button size="xs" variant="ghost" onClick={() => setOpen(false)}>
        Back
      </Button>
    </div>
  );
}

export function CancelValuationButton({ valuationId }: { valuationId: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");

  function submit() {
    start(async () => {
      const result = await cancelStockValuationAction({ valuationId, reason });
      if (!result.ok) {
        toast.error(result.error);
      } else {
        toast.success("Valuation cancelled.");
        setOpen(false);
        router.refresh();
      }
    });
  }

  if (!open) {
    return (
      <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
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
