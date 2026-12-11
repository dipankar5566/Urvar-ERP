"use client";

import { useState, useTransition } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { ArrowLeft, MapPin } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { fmtMoney } from "@/lib/format";
import { fmtDateTime } from "@/lib/dates";
import { updateCustomerLocation } from "@/modules/customers/actions";
import { CUSTOMER_TYPE_LABELS, DEALER_TIER_LABELS, DEALER_TIER_VARIANT } from "@/modules/customers/badges";
import type { CustomerDetail } from "@/modules/customers/queries";
import type { Pin } from "../location-map";
import { FieldVisitWidget } from "@/components/field-visit-widget";
import type { FieldVisit } from "@/modules/field-visits/types";
import { LogCallWidget } from "@/components/log-call-widget";
import { CallButton } from "@/components/call-button";

const LocationMap = dynamic(() => import("../location-map"), {
  ssr: false,
  loading: () => <div className="flex h-full w-full items-center justify-center text-sm text-muted-foreground">Loading map…</div>,
});

function money(v: string | null): string {
  return v === null ? "—" : fmtMoney(Number(v));
}

function LocationEditDialog({ customerId, pin }: { customerId: string; pin: Pin | null }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<Pin | null>(pin);
  const [pending, startTransition] = useTransition();

  function handleSave() {
    if (!draft) return;
    startTransition(async () => {
      const result = await updateCustomerLocation(customerId, draft.lat, draft.lng);
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      toast.success("Location saved");
      setOpen(false);
      router.refresh();
    });
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (o) setDraft(pin);
      }}
    >
      <DialogTrigger render={<Button variant="outline" size="sm" />}>
        <MapPin className="mr-1 size-4" /> {pin ? "Edit location" : "Set location"}
      </DialogTrigger>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Customer Location</DialogTitle>
          <DialogDescription>Click the map to place a pin, or drag the existing marker.</DialogDescription>
        </DialogHeader>
        <div className="h-96 w-full overflow-hidden rounded border">
          <LocationMap value={draft} onChange={setDraft} />
        </div>
        <DialogFooter>
          <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
          <Button onClick={handleSave} disabled={pending || !draft}>
            Save location
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function CustomerDetailView({
  detail,
  hasCrmIdentity,
  openFieldVisit,
}: {
  detail: CustomerDetail;
  hasCrmIdentity: boolean;
  openFieldVisit: FieldVisit | null;
}) {
  const { customer, assignedToName, sourceLeadNumber } = detail;
  const pin: Pin | null = customer.latitude !== null && customer.longitude !== null ? { lat: customer.latitude, lng: customer.longitude } : null;

  return (
    <div className="mx-auto max-w-4xl">
      <Link href="/customers" className="mb-4 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="size-4" /> Back to Customers
      </Link>

      <div className="mb-4 flex items-start justify-between">
        <div>
          <h1 className="text-2xl font-semibold">{customer.name}</h1>
          <p className="text-sm text-muted-foreground">
            {customer.customerNumber} · {customer.phone} · {customer.district}, {customer.state}
          </p>
          {sourceLeadNumber && (
            <p className="mt-1 text-xs text-muted-foreground">
              Converted from lead{" "}
              <Link href={`/sales/${customer.sourceLeadId}`} className="underline">
                {sourceLeadNumber}
              </Link>
            </p>
          )}
        </div>
        <div className="text-right">
          <Badge>{CUSTOMER_TYPE_LABELS[customer.customerType]}</Badge>
          {customer.dealerTier && (
            <div className="mt-1">
              <Badge variant={DEALER_TIER_VARIANT[customer.dealerTier]}>{DEALER_TIER_LABELS[customer.dealerTier]}</Badge>
            </div>
          )}
        </div>
      </div>

      <div className="mb-6 grid grid-cols-2 gap-4 rounded-md border p-4 text-sm sm:grid-cols-4">
        <div>
          <div className="text-xs text-muted-foreground">Assigned To</div>
          <div>{assignedToName ?? "—"}</div>
        </div>
        <div>
          <div className="text-xs text-muted-foreground">Outstanding</div>
          <div>{money(customer.outstandingAmount)}</div>
        </div>
        <div>
          <div className="text-xs text-muted-foreground">Credit Limit</div>
          <div>{money(customer.creditLimit)}</div>
        </div>
        <div>
          <div className="text-xs text-muted-foreground">Territory</div>
          <div>{customer.territoryAssigned ?? "—"}</div>
        </div>
        <div>
          <div className="text-xs text-muted-foreground">GST Number</div>
          <div>{customer.gstNumber ?? "—"}</div>
        </div>
        <div>
          <div className="text-xs text-muted-foreground">Company</div>
          <div>{customer.companyName ?? "—"}</div>
        </div>
        <div>
          <div className="text-xs text-muted-foreground">Email</div>
          <div>{customer.email ?? "—"}</div>
        </div>
        <div>
          <div className="text-xs text-muted-foreground">Created</div>
          <div>{fmtDateTime(customer.createdAt)}</div>
        </div>
      </div>

      {hasCrmIdentity && (
        <div className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-start">
          <div className="flex-1">
            <h2 className="mb-2 font-medium">Field Visit</h2>
            <FieldVisitWidget customerId={customer.id} openVisit={openFieldVisit} />
          </div>
          <div>
            <h2 className="mb-2 font-medium">Calls</h2>
            <div className="flex gap-2">
              <CallButton customerId={customer.id} name={customer.name} />
              <LogCallWidget customerId={customer.id} />
            </div>
          </div>
        </div>
      )}

      <div className="mb-2 flex items-center justify-between">
        <h2 className="font-medium">Location</h2>
        {hasCrmIdentity && <LocationEditDialog customerId={customer.id} pin={pin} />}
      </div>
      <div className="h-80 w-full overflow-hidden rounded border">
        {pin ? (
          <LocationMap value={pin} readOnly />
        ) : (
          <div className="flex h-full items-center justify-center text-sm text-muted-foreground">No location set yet.</div>
        )}
      </div>
    </div>
  );
}
