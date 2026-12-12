"use client";

// Phase 4c (unification roadmap) — Cancel a posted supplier payment.
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cancelSupplierPaymentAction } from "@/modules/accounting/actions";

export function CancelSupplierPaymentButton({ paymentId }: { paymentId: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");

  function submit() {
    start(async () => {
      const result = await cancelSupplierPaymentAction({ paymentId, reason });
      if (!result.ok) {
        toast.error(result.error);
      } else {
        toast.success("Payment cancelled.");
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
    <div className="flex items-center gap-2">
      <Input autoFocus placeholder="Reason" value={reason} onChange={(e) => setReason(e.target.value)} className="h-7 w-40 text-xs" />
      <Button size="xs" variant="destructive" disabled={pending || reason.trim().length < 3} onClick={submit}>
        {pending ? "…" : "Confirm"}
      </Button>
      <Button size="xs" variant="ghost" onClick={() => setOpen(false)}>
        Back
      </Button>
    </div>
  );
}
