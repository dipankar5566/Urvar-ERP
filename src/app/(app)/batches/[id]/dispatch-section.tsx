"use client";

import { useCan } from "@/components/permissions";
import type { BatchDispatchRow } from "@/modules/batches/queries";
import { fmtQty } from "@/lib/format";
import { fmtDateTime } from "@/lib/dates";
import { Truck } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { FormDialog } from "@/components/form-dialog";
import { markBatchDispatched } from "@/modules/batches/actions";

const DISPATCH_BADGE: Record<string, { label: string; variant: "secondary" | "default" | "outline" }> = {
  in_stock: { label: "In Stock", variant: "outline" },
  partial: { label: "Partially Dispatched", variant: "default" },
  dispatched: { label: "Dispatched", variant: "secondary" },
};

export function DispatchSection({
  batchId,
  qcStatus,
  dispatchStatus,
  uom,
  onHand,
  dispatches,
}: {
  batchId: number;
  qcStatus: string;
  dispatchStatus: string;
  uom: string;
  onHand: number;
  dispatches: BatchDispatchRow[];
}) {
  const badge = DISPATCH_BADGE[dispatchStatus] ?? DISPATCH_BADGE.in_stock;
  const allowed = useCan("dispatch");
  const canDispatch = allowed && qcStatus === "released" && onHand > 1e-9;

  return (
    <Card className="mt-4">
      <CardHeader className="flex flex-row items-center justify-between">
        <CardTitle className="text-base">Dispatch</CardTitle>
        <div className="flex items-center gap-2">
          <Badge variant={badge.variant}>{badge.label}</Badge>
          {canDispatch && (
            <FormDialog
              title="Mark Dispatched"
              action={markBatchDispatched}
              submitLabel="Mark Dispatched"
              trigger={
                <Button size="sm">
                  <Truck className="mr-1 h-3.5 w-3.5" /> Mark Dispatched
                </Button>
              }
            >
              <input type="hidden" name="batchId" value={batchId} />
              <div className="space-y-2">
                <Label htmlFor="dispatch-qty">
                  Quantity ({uom}) — {fmtQty(onHand)} in stock
                </Label>
                <Input id="dispatch-qty" name="qty" type="number" min={0} max={onHand} step="any" required />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-2">
                  <Label htmlFor="dispatch-vehicle">Vehicle no.</Label>
                  <Input id="dispatch-vehicle" name="vehicleNo" />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="dispatch-ref">Challan / invoice no.</Label>
                  <Input id="dispatch-ref" name="referenceNo" />
                </div>
              </div>
              <div className="space-y-2">
                <Label htmlFor="dispatch-remarks">Remarks</Label>
                <Textarea id="dispatch-remarks" name="remarks" rows={2} />
              </div>
            </FormDialog>
          )}
        </div>
      </CardHeader>
      {(dispatches.length > 0 || qcStatus !== "released") && (
        <CardContent className="space-y-2">
          {qcStatus !== "released" && (
            <p className="text-sm text-muted-foreground">Batch must be QC-released before it can be dispatched.</p>
          )}
          {dispatches.map((d) => (
            <div key={d.id} className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 text-sm" data-testid="dispatch-row">
              <span className="font-mono">
                {fmtQty(d.qty)} {d.uom}
              </span>
              {d.referenceNo && <span>Ref {d.referenceNo}</span>}
              {d.vehicleNo && <span className="text-muted-foreground">Vehicle {d.vehicleNo}</span>}
              {d.remarks && <span className="text-muted-foreground">— {d.remarks}</span>}
              <span className="ml-auto text-xs text-muted-foreground">
                {fmtDateTime(d.createdAt)} · {d.byName}
              </span>
            </div>
          ))}
        </CardContent>
      )}
    </Card>
  );
}
