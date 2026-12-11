"use client";

// Ported from D:\urvar-crm\src\app\(dashboard)\accounting\journal\journal-actions.tsx.
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { reverseManualEntryAction } from "@/modules/accounting/actions";

export function ReverseEntryButton({ entryId }: { entryId: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");

  function submit() {
    start(async () => {
      const result = await reverseManualEntryAction({ entryId, reason });
      if (!result.ok) {
        toast.error(result.error);
      } else {
        toast.success("Entry reversed.");
        setOpen(false);
        setReason("");
        router.refresh();
      }
    });
  }

  if (!open) {
    return (
      <Button size="xs" variant="outline" onClick={() => setOpen(true)}>
        Reverse
      </Button>
    );
  }

  return (
    <div className="flex items-center gap-2">
      <Input autoFocus placeholder="Reason for reversal" value={reason} onChange={(e) => setReason(e.target.value)} className="h-7 w-48 text-xs" />
      <Button size="xs" variant="destructive" disabled={pending || reason.trim().length < 3} onClick={submit}>
        {pending ? "Reversing…" : "Confirm"}
      </Button>
      <Button size="xs" variant="ghost" onClick={() => setOpen(false)}>
        Cancel
      </Button>
    </div>
  );
}
