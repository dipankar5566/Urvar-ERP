"use client";

// Ported from D:\urvar-crm\src\components\calling\active-call-bar.tsx,
// adapted to this repo's dialog convention — NativeSelect
// (src/components/form-dialog.tsx) instead of the unused shadcn Select,
// matching log-call-widget.tsx's outcome picker.
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Mic, MicOff, Phone, PhoneOff } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { NativeSelect } from "@/components/form-dialog";
import { completeVoiceCall } from "@/modules/calls/actions";
import { CALL_OUTCOMES } from "@/modules/calls/types";
import { CALL_OUTCOME_LABELS } from "@/modules/calls/badges";
import { useCall } from "./call-provider";

function formatDuration(seconds: number) {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${s.toString().padStart(2, "0")}`;
}

export function ActiveCallBar() {
  const router = useRouter();
  const { status, activeCall, durationSeconds, isMuted, hangUp, toggleMute, dismiss } = useCall();
  const [pending, startTransition] = useTransition();
  const [outcome, setOutcome] = useState<(typeof CALL_OUTCOMES)[number]>("CONNECTED");
  const [notes, setNotes] = useState("");

  if (status === "idle" || !activeCall) return null;

  function submitOutcome() {
    startTransition(async () => {
      const result = await completeVoiceCall(activeCall!.callId, { outcome, notes: notes || undefined });
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      toast.success("Call logged");
      setOutcome("CONNECTED");
      setNotes("");
      dismiss();
      router.refresh();
    });
  }

  return (
    <div className="fixed bottom-4 right-4 z-50 w-80 rounded-xl border bg-card shadow-lg">
      <div className="flex items-center justify-between border-b px-4 py-2">
        <div>
          <p className="text-sm font-medium">{activeCall.leadName ?? activeCall.customerName ?? "Call"}</p>
          <p className="text-xs text-muted-foreground">
            {status === "connecting" && "Connecting…"}
            {status === "in-progress" && formatDuration(durationSeconds)}
            {status === "wrapping-up" && "Call ended"}
          </p>
        </div>
        {status === "in-progress" && (
          <div className="flex gap-1">
            <Button variant="outline" size="icon" onClick={toggleMute} aria-label="Toggle mute">
              {isMuted ? <MicOff className="size-4" /> : <Mic className="size-4" />}
            </Button>
            <Button variant="destructive" size="icon" onClick={hangUp} aria-label="Hang up">
              <PhoneOff className="size-4" />
            </Button>
          </div>
        )}
        {status === "connecting" && (
          <Button variant="destructive" size="icon" onClick={hangUp} aria-label="Cancel">
            <PhoneOff className="size-4" />
          </Button>
        )}
      </div>

      {status === "wrapping-up" && (
        <div className="flex flex-col gap-2 p-4">
          <div>
            <Label>Outcome</Label>
            <NativeSelect value={outcome} onChange={(e) => setOutcome(e.target.value as (typeof CALL_OUTCOMES)[number])}>
              {CALL_OUTCOMES.map((o) => (
                <option key={o} value={o}>
                  {CALL_OUTCOME_LABELS[o]}
                </option>
              ))}
            </NativeSelect>
          </div>
          <Textarea placeholder="Notes about this call…" value={notes} onChange={(e) => setNotes(e.target.value)} />
          <Button onClick={submitOutcome} disabled={pending} className="w-full">
            <Phone className="size-4" /> {pending ? "Saving…" : "Save Call"}
          </Button>
        </div>
      )}
    </div>
  );
}
