"use client";

// Embeddable GPS check-in/check-out control, used on both the Lead and
// Customer detail pages (a field visit can target either). One open visit
// per user at a time is enforced server-side; `openVisit` (the current
// user's own open visit, if any) tells this widget which of three states
// to render: no open visit (Check In), an open visit for THIS target
// (Check Out), or an open visit for something else (disabled notice).
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { MapPin, LogOut } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { getCurrentPosition, GeolocationUnavailable } from "@/lib/geolocation";
import { checkInFieldVisit, checkOutFieldVisit } from "@/modules/field-visits/actions";
import type { FieldVisit } from "@/modules/field-visits/types";

export function FieldVisitWidget({
  leadId,
  customerId,
  openVisit,
}: {
  leadId?: string;
  customerId?: string;
  openVisit: FieldVisit | null;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [notes, setNotes] = useState("");

  const isThisTarget = openVisit && ((leadId && openVisit.leadId === leadId) || (customerId && openVisit.customerId === customerId));

  function handleCheckIn() {
    startTransition(async () => {
      try {
        const pos = await getCurrentPosition();
        const result = await checkInFieldVisit({
          leadId,
          customerId,
          lat: pos.latitude,
          lng: pos.longitude,
          accuracy: pos.accuracy,
          notes: notes || undefined,
        });
        if (!result.ok) {
          toast.error(result.error);
          return;
        }
        toast.success("Checked in");
        setNotes("");
        router.refresh();
      } catch (e) {
        toast.error(e instanceof GeolocationUnavailable ? e.message : "Could not check in");
      }
    });
  }

  function handleCheckOut() {
    if (!openVisit) return;
    startTransition(async () => {
      try {
        const pos = await getCurrentPosition();
        const result = await checkOutFieldVisit(openVisit.id, {
          lat: pos.latitude,
          lng: pos.longitude,
          accuracy: pos.accuracy,
          notes: notes || undefined,
        });
        if (!result.ok) {
          toast.error(result.error);
          return;
        }
        toast.success("Checked out");
        setNotes("");
        router.refresh();
      } catch (e) {
        toast.error(e instanceof GeolocationUnavailable ? e.message : "Could not check out");
      }
    });
  }

  if (openVisit && !isThisTarget) {
    return <p className="text-xs text-muted-foreground">You have an open field visit elsewhere — check out of it before starting a new one.</p>;
  }

  return (
    <div className="flex flex-col gap-2 rounded-md border p-3">
      <Textarea
        placeholder={isThisTarget ? "Notes (optional, appended on check-out)" : "Notes (optional)"}
        value={notes}
        onChange={(e) => setNotes(e.target.value)}
        className="min-h-9"
        disabled={pending}
      />
      {isThisTarget ? (
        <Button size="sm" variant="outline" onClick={handleCheckOut} disabled={pending}>
          <LogOut className="mr-1 size-4" /> Check Out
        </Button>
      ) : (
        <Button size="sm" onClick={handleCheckIn} disabled={pending}>
          <MapPin className="mr-1 size-4" /> Check In
        </Button>
      )}
    </div>
  );
}
