"use client";

// Ported from D:\urvar-crm\src\app\(dashboard)\leads\[leadId]\call-button.tsx,
// minus the AI Assist checkbox (Phase 5 scope) and generalized to accept
// either a lead or a customer target, like LogCallWidget alongside it.
import { useTransition } from "react";
import { Phone } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useCall } from "@/components/calling/call-provider";
import { initiateCall } from "@/modules/calls/actions";

export function CallButton({
  leadId,
  customerId,
  name,
  className,
}: {
  leadId?: string;
  customerId?: string;
  name: string;
  className?: string;
}) {
  const { startCall, status, deviceReady } = useCall();
  const [pending, startTransition] = useTransition();

  function handleClick() {
    startTransition(async () => {
      const target = leadId ? { leadId } : { customerId: customerId! };
      const result = await initiateCall(target);
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      startCall({ callId: result.id, leadId, leadName: leadId ? name : undefined, customerId, customerName: customerId ? name : undefined });
    });
  }

  return (
    <Button variant="outline" size="sm" className={cn(className)} onClick={handleClick} disabled={pending || status !== "idle" || !deviceReady}>
      <Phone className="mr-1 size-4" /> {pending ? "Connecting…" : "Call"}
    </Button>
  );
}
