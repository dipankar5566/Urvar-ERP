"use client";

// Manual call-logging dialog, embeddable on both Lead and Customer detail
// pages, for a call the rep made on their own phone and records after the
// fact. Click-to-call via Plivo is CallButton (src/components/call-button.tsx),
// rendered alongside this on both detail pages.
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Phone } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { NativeSelect } from "@/components/form-dialog";
import { Dialog, DialogClose, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { logCall } from "@/modules/calls/actions";
import { CALL_DIRECTIONS, CALL_OUTCOMES } from "@/modules/calls/types";
import { CALL_OUTCOME_LABELS } from "@/modules/calls/badges";

export function LogCallWidget({ leadId, customerId }: { leadId?: string; customerId?: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const [direction, setDirection] = useState<(typeof CALL_DIRECTIONS)[number]>("OUTBOUND");
  const [outcome, setOutcome] = useState<string>("");
  const [durationMinutes, setDurationMinutes] = useState("");
  const [notes, setNotes] = useState("");

  function reset() {
    setDirection("OUTBOUND");
    setOutcome("");
    setDurationMinutes("");
    setNotes("");
  }

  function submit() {
    startTransition(async () => {
      const result = await logCall({
        leadId,
        customerId,
        direction,
        outcome: (outcome || undefined) as (typeof CALL_OUTCOMES)[number] | undefined,
        durationSeconds: durationMinutes ? Math.round(Number(durationMinutes) * 60) : undefined,
        notes: notes || undefined,
      });
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      toast.success("Call logged");
      setOpen(false);
      reset();
      router.refresh();
    });
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) reset();
      }}
    >
      <DialogTrigger render={<Button size="sm" variant="outline" />}>
        <Phone className="mr-1 size-4" /> Log a Call
      </DialogTrigger>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Log a Call</DialogTitle>
        </DialogHeader>
        <div className="flex flex-col gap-3">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label>Direction</Label>
              <NativeSelect value={direction} onChange={(e) => setDirection(e.target.value as (typeof CALL_DIRECTIONS)[number])}>
                <option value="OUTBOUND">Outbound</option>
                <option value="INBOUND">Inbound</option>
              </NativeSelect>
            </div>
            <div>
              <Label>Duration (minutes)</Label>
              <Input type="number" min="0" value={durationMinutes} onChange={(e) => setDurationMinutes(e.target.value)} />
            </div>
          </div>
          <div>
            <Label>Outcome</Label>
            <NativeSelect value={outcome} onChange={(e) => setOutcome(e.target.value)}>
              <option value="">—</option>
              {CALL_OUTCOMES.map((o) => (
                <option key={o} value={o}>
                  {CALL_OUTCOME_LABELS[o]}
                </option>
              ))}
            </NativeSelect>
          </div>
          <div>
            <Label>Notes</Label>
            <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} className="min-h-16" />
          </div>
        </div>
        <DialogFooter>
          <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
          <Button onClick={submit} disabled={pending}>
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
