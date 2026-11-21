"use client";

// Stage-level controls shared by the order detail page and the supervisor's
// My Tasks page: record a reading, and mark a stage done.

import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Check, Thermometer } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { FormDialog, NativeSelect } from "@/components/form-dialog";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { completeStage, recordReading } from "@/modules/production/actions";

export function ReadingDialog({
  stageId,
  assignedBeds,
}: {
  stageId: number;
  assignedBeds: { id: number; code: string }[];
}) {
  const [parameter, setParameter] = useState("temperature");
  return (
    <FormDialog
      title="Record Reading"
      action={recordReading}
      submitLabel="Record"
      trigger={
        <Button size="sm" variant="outline">
          <Thermometer className="mr-1 h-3.5 w-3.5" /> Reading
        </Button>
      }
    >
      <input type="hidden" name="stageId" value={stageId} />
      {assignedBeds.length === 1 && <input type="hidden" name="bedId" value={assignedBeds[0].id} />}
      {assignedBeds.length >= 2 && (
        <div className="space-y-2">
          <Label htmlFor="rd-bed">Bed</Label>
          <NativeSelect id="rd-bed" name="bedId" required>
            {assignedBeds.map((b) => (
              <option key={b.id} value={b.id}>
                {b.code}
              </option>
            ))}
          </NativeSelect>
        </div>
      )}
      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-2">
          <Label htmlFor="rd-param">Parameter</Label>
          <NativeSelect
            id="rd-param"
            name="parameter"
            value={parameter}
            onChange={(e) => setParameter(e.target.value)}
          >
            <option value="temperature">Temperature (°C)</option>
            <option value="moisture">Moisture (%)</option>
            <option value="ph">pH</option>
            <option value="turning">Turning (count)</option>
            <option value="other">Other</option>
          </NativeSelect>
        </div>
        <div className="space-y-2">
          <Label htmlFor="rd-value">Value</Label>
          <Input id="rd-value" name="value" type="number" step="any" required />
        </div>
      </div>
      <div className="space-y-2">
        <Label htmlFor="rd-notes">Notes</Label>
        <Textarea id="rd-notes" name="notes" rows={2} />
      </div>
      <div className="flex items-center gap-2">
        <input id="rd-deviation" name="isDeviation" type="checkbox" className="h-4 w-4" />
        <Label htmlFor="rd-deviation" className="font-normal">
          This is a deviation (out of expected range)
        </Label>
      </div>
    </FormDialog>
  );
}

// Marks a stage done. A stage that requires readings but has none gets a
// confirmation first — a warning, not a block (by decision: real sites
// sometimes skip a reading, and the supervisor owns that call).
export function CompleteStageButton({
  stageId,
  stageName,
  missingReadings,
}: {
  stageId: number;
  stageName: string;
  missingReadings: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();

  function complete() {
    startTransition(async () => {
      const result = await completeStage(stageId);
      if (result.ok) {
        toast.success(`${stageName} completed`);
        setOpen(false);
      } else {
        toast.error(result.error ?? "Failed");
      }
    });
  }

  return (
    <>
      <Button
        size="sm"
        variant="outline"
        disabled={pending}
        onClick={() => (missingReadings ? setOpen(true) : complete())}
      >
        <Check className="mr-1 h-3.5 w-3.5" /> Done
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>No readings recorded</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">
            {stageName} requires readings, but none were recorded. Complete it anyway?
          </p>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)} disabled={pending}>
              Go back
            </Button>
            <Button onClick={complete} disabled={pending}>
              {pending ? "Completing…" : "Complete anyway"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
