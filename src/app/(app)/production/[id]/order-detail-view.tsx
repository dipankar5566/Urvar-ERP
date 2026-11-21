"use client";

import { useCan } from "@/components/permissions";
import { useTransition, useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import {
  ArrowLeft,
  Play,
  Check,
  CircleDashed,
  Loader2,
  Thermometer,
  Ban,
  PackageCheck,
  MapPin,
  AlertTriangle,
  Pencil,
  Trash2,
  PackagePlus,
  Undo2,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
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
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  startProductionOrder,
  completeProductionOrder,
  cancelProductionOrder,
  updateProductionOrder,
  issueExtraMaterial,
  returnUnusedMaterial,
  updateReading,
  deleteReading,
} from "@/modules/production/actions";
import type { SessionUser } from "@/lib/session";
import { assignBeds } from "@/modules/layout/actions";
import { ReadingDialog, CompleteStageButton } from "../stage-controls";
import type { OrderDetail } from "@/modules/production/queries";
import { STATUS_BADGE } from "@/modules/production/badges";
import { fmtDateTime, localDateTimeInput, parseStoredDate } from "@/lib/dates";
import { fmtQty, fmtPct } from "@/lib/format";

type Option = { id: number; name: string };
export type EditOptions = {
  formulas: Option[];
  templates: Option[];
  warehouses: Option[];
  supervisors: Option[];
};
type IssuableItem = { id: number; name: string; uom: string };

type BedOption = {
  id: number;
  code: string;
  available: boolean;
  occupantOrderNo: string | null;
};

export function OrderDetailView({
  detail,
  bedOptions,
  assignedBedIds,
  user,
  editOptions,
  issuableItems,
}: {
  detail: OrderDetail;
  bedOptions: BedOption[];
  assignedBedIds: number[];
  user: SessionUser;
  editOptions: EditOptions;
  issuableItems: IssuableItem[];
}) {
  const { order, stages, readings, materials, batch } = detail;
  const canProd = useCan("production");
  const stageStatus = new Map(stages.map((s) => [s.id, s.status]));
  const canEditReading = (r: (typeof readings)[number]) =>
    user.role === "admin" || (r.recordedBy === user.id && stageStatus.get(r.orderStageId) === "in_progress");
  const [pending, startTransition] = useTransition();
  const badge = STATUS_BADGE[order.status];
  const activeStage = stages.find((s) => s.status === "in_progress");
  const assignedCodes = bedOptions.filter((b) => assignedBedIds.includes(b.id)).map((b) => b.code);

  function run(fn: () => Promise<{ ok: boolean; error?: string }>, successMsg: string) {
    startTransition(async () => {
      const result = await fn();
      if (result.ok) toast.success(successMsg);
      else toast.error(result.error ?? "Failed");
    });
  }

  return (
    <div className="mx-auto max-w-4xl">
      <Link
        href="/production"
        className="mb-4 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="h-4 w-4" /> Production orders
      </Link>

      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-3">
            <h1 className="text-xl font-semibold">{order.orderNo}</h1>
            <Badge variant={badge.variant}>{badge.label}</Badge>
          </div>
          <p className="mt-1 text-sm text-muted-foreground">
            {order.productName} — {fmtQty(order.targetQty)} {order.uom} · {order.formulaName} ·{" "}
            {order.warehouseName} · Supervisor: {order.supervisorName}
          </p>
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-sm">
            <span className="text-muted-foreground">Beds:</span>
            {assignedCodes.length > 0 ? (
              assignedCodes.map((c) => (
                <Badge key={c} variant="secondary" className="font-mono text-xs">
                  {c}
                </Badge>
              ))
            ) : (
              <span className="text-muted-foreground">none assigned</span>
            )}
            {canProd && (order.status === "draft" || order.status === "in_progress") && (
              <BedAssignDialog
                orderId={order.id}
                bedOptions={bedOptions}
                assignedBedIds={assignedBedIds}
              />
            )}
          </div>
          {order.remarks && <p className="mt-1 text-sm text-muted-foreground">{order.remarks}</p>}
        </div>

        <div className="flex gap-2">
          {canProd && order.status === "draft" && (
            <>
              {user.role === "admin" ? (
                <StartOrderDialog orderId={order.id} orderNo={order.orderNo} />
              ) : (
                <Button
                  size="sm"
                  disabled={pending}
                  onClick={() =>
                    run(() => startProductionOrder(order.id), "Order started — materials issued")
                  }
                >
                  {pending ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : <Play className="mr-1 h-4 w-4" />}
                  Start Production
                </Button>
              )}
              <EditOrderDialog order={order} options={editOptions} />
              <CancelOrderDialog orderId={order.id} orderNo={order.orderNo} inProgress={false} />
            </>
          )}
          {canProd && order.status === "in_progress" && (
            <CancelOrderDialog orderId={order.id} orderNo={order.orderNo} inProgress />
          )}
          {canProd && order.status === "in_progress" && (
            <FormDialog
              title="Complete Production"
              action={completeProductionOrder}
              submitLabel="Complete & Create Batch"
              trigger={
                <Button size="sm">
                  <PackageCheck className="mr-1 h-4 w-4" /> Complete Order
                </Button>
              }
            >
              <input type="hidden" name="orderId" value={order.id} />
              <div className="space-y-2">
                <Label htmlFor="co-qty">
                  Actual output ({order.uom}) — target was {fmtQty(order.targetQty)}
                </Label>
                <Input id="co-qty" name="actualQty" type="number" min={0} step="any" required />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-2">
                  <Label htmlFor="co-labor">Labor cost (optional)</Label>
                  <Input id="co-labor" name="laborCost" type="number" min={0} step="any" />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="co-overhead">Overhead cost (optional)</Label>
                  <Input id="co-overhead" name="overheadCost" type="number" min={0} step="any" />
                </div>
              </div>
              {user.role === "admin" && (
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-2">
                    <Label htmlFor="co-date">Completion / mfg date (optional)</Label>
                    <Input
                      id="co-date"
                      name="completedAt"
                      type="datetime-local"
                      min={order.startedAt ? localDateTimeInput(parseStoredDate(order.startedAt)) : undefined}
                      max={localDateTimeInput()}
                    />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="co-reason">Backdate reason (optional)</Label>
                    <Input id="co-reason" name="backdateReason" />
                  </div>
                </div>
              )}
              <p className="text-xs text-muted-foreground">
                Completing creates the batch, records traceability, and adds finished goods to stock.
                Material cost is calculated automatically from the lots consumed; labor/overhead are
                recorded as entered here.
              </p>
            </FormDialog>
          )}
          {batch && (
            <Link href={`/batches/${batch.id}`}>
              <Button size="sm" variant="outline">
                Batch {batch.batchNo} · {fmtPct(batch.yieldPct)} yield
              </Button>
            </Link>
          )}
        </div>
      </div>

      {/* Stage pipeline */}
      <Card className="mt-6">
        <CardHeader>
          <CardTitle className="text-base">Manufacturing Stages</CardTitle>
        </CardHeader>
        <CardContent>
          <ol className="space-y-1">
            {stages.map((stage) => {
              const stageReadingRows = readings.filter((r) => r.orderStageId === stage.id);
              const isActive = stage.status === "in_progress";
              return (
                <li key={stage.id} className="flex gap-3">
                  <div className="flex flex-col items-center">
                    {stage.status === "completed" ? (
                      <span className="flex h-6 w-6 items-center justify-center rounded-full bg-success text-success-foreground">
                        <Check className="h-3.5 w-3.5" />
                      </span>
                    ) : isActive ? (
                      <span className="flex h-6 w-6 items-center justify-center rounded-full bg-primary text-primary-foreground">
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      </span>
                    ) : (
                      <span className="flex h-6 w-6 items-center justify-center rounded-full border text-muted-foreground">
                        <CircleDashed className="h-3.5 w-3.5" />
                      </span>
                    )}
                    <span className="w-px flex-1 bg-border last:hidden" />
                  </div>
                  <div className={`flex-1 pb-4 ${isActive ? "" : "opacity-80"}`}>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className={`text-sm ${isActive ? "font-semibold" : "font-medium"}`}>
                        {stage.seq}. {stage.name}
                      </span>
                      {stage.requiresReadings && (
                        <Thermometer className="h-3.5 w-3.5 text-muted-foreground" />
                      )}
                      {canProd && isActive && (
                        <div className="ml-auto flex gap-1.5">
                          {stage.requiresReadings && (
                            <ReadingDialog
                              stageId={stage.id}
                              assignedBeds={bedOptions.filter((b) => assignedBedIds.includes(b.id))}
                            />
                          )}
                          <CompleteStageButton
                            stageId={stage.id}
                            stageName={stage.name}
                            missingReadings={stage.requiresReadings && stageReadingRows.length === 0}
                          />
                        </div>
                      )}
                    </div>
                    {stage.completedAt && (
                      <div className="mt-0.5 text-xs text-muted-foreground">
                        Completed {fmtDateTime(stage.completedAt)}
                      </div>
                    )}
                    {stageReadingRows.length > 0 && (
                      <div className="mt-1.5 flex flex-wrap gap-1.5">
                        {stageReadingRows.map((r) => (
                          <Badge
                            key={r.id}
                            variant={r.isDeviation ? "destructive" : "secondary"}
                            className="font-mono text-xs"
                          >
                            {r.isDeviation && <AlertTriangle className="mr-1 h-3 w-3" />}
                            {r.parameter} {r.value}
                            {r.unit ?? ""}
                          </Badge>
                        ))}
                      </div>
                    )}
                  </div>
                </li>
              );
            })}
          </ol>
        </CardContent>
      </Card>

      {/* Materials held by the order */}
      {(materials.length > 0 || order.status === "in_progress") && (
        <Card className="mt-4">
          <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
            <CardTitle className="text-base">Materials Issued</CardTitle>
            {canProd && order.status === "in_progress" && (
              <div className="flex gap-1.5">
                <MaterialDialog
                  mode="issue"
                  orderId={order.id}
                  items={issuableItems.map((i) => ({ ...i, max: null }))}
                />
                <MaterialDialog
                  mode="return"
                  orderId={order.id}
                  items={materials
                    .filter((m) => m.qty > 1e-9)
                    .map((m) => ({ id: m.itemId, name: m.itemName, uom: m.uom, max: m.qty }))}
                />
              </div>
            )}
          </CardHeader>
          <CardContent>
            {materials.length === 0 ? (
              <p className="text-sm text-muted-foreground">Nothing issued yet.</p>
            ) : (
              <div className="space-y-1 text-sm">
                {materials.map((m) => (
                  <div key={m.itemId} className="flex justify-between gap-3">
                    <span>{m.itemName}</span>
                    <span className="font-mono">
                      {fmtQty(m.qty)} {m.uom}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {/* Reading log */}
      {readings.length > 0 && (
        <Card className="mt-4">
          <CardHeader>
            <CardTitle className="text-base">Reading Log</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="space-y-1.5 text-sm">
              {readings.map((r) => (
                <div key={r.id} className="flex flex-wrap items-baseline gap-2">
                  <span className="font-mono text-xs text-muted-foreground">
                    {fmtDateTime(r.recordedAt)}
                  </span>
                  <span className="font-medium capitalize">{r.parameter}</span>
                  <span className="font-mono">
                    {r.value}
                    {r.unit ?? ""}
                  </span>
                  <span className="text-xs text-muted-foreground">by {r.recordedByName}</span>
                  {r.notes && <span className="text-xs text-muted-foreground">— {r.notes}</span>}
                  {r.isDeviation && <Badge variant="destructive" className="text-[10px]">Deviation</Badge>}
                  {canProd && canEditReading(r) && (
                    <span className="ml-auto flex gap-0.5">
                      <EditReadingDialog reading={r} />
                      <DeleteReadingButton readingId={r.id} label={`${r.parameter} ${r.value}${r.unit ?? ""}`} />
                    </span>
                  )}
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}

function EditOrderDialog({
  order,
  options,
}: {
  order: OrderDetail["order"];
  options: EditOptions;
}) {
  return (
    <FormDialog
      title={`Edit ${order.orderNo}`}
      action={updateProductionOrder}
      submitLabel="Save changes"
      trigger={
        <Button size="sm" variant="outline">
          <Pencil className="mr-1 h-4 w-4" /> Edit
        </Button>
      }
    >
      <EditOrderFields order={order} options={options} />
    </FormDialog>
  );
}

// Defaults are frozen when the dialog content mounts (it remounts on every
// open). Otherwise the revalidate after a save changes defaultValue under a
// still-open uncontrolled field — the same Base UI warning QtyInput avoids.
function EditOrderFields({ order: live, options }: { order: OrderDetail["order"]; options: EditOptions }) {
  const [order] = useState(live);
  return (
    <>
      <input type="hidden" name="orderId" value={order.id} />
      <p className="text-sm text-muted-foreground">Product: {order.productName} (can&apos;t be changed)</p>
      <div className="space-y-2">
        <Label htmlFor="eo-formula">Formula</Label>
        <NativeSelect id="eo-formula" name="formulaId" defaultValue={order.formulaId} required>
          {options.formulas.map((f) => (
            <option key={f.id} value={f.id}>
              {f.name}
            </option>
          ))}
        </NativeSelect>
      </div>
      <div className="space-y-2">
        <Label htmlFor="eo-template">Workflow</Label>
        <NativeSelect id="eo-template" name="templateId" defaultValue={order.templateId} required>
          {options.templates.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </NativeSelect>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-2">
          <Label htmlFor="eo-qty">Target quantity</Label>
          <Input id="eo-qty" name="targetQty" type="number" min={0} step="any" required defaultValue={order.targetQty} />
        </div>
        <div className="space-y-2">
          <Label htmlFor="eo-wh">Warehouse</Label>
          <NativeSelect id="eo-wh" name="warehouseId" defaultValue={order.warehouseId} required>
            {options.warehouses.map((w) => (
              <option key={w.id} value={w.id}>
                {w.name}
              </option>
            ))}
          </NativeSelect>
        </div>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-2">
          <Label htmlFor="eo-supervisor">Supervisor</Label>
          <NativeSelect id="eo-supervisor" name="supervisorId" defaultValue={order.supervisorId} required>
            {options.supervisors.map((u) => (
              <option key={u.id} value={u.id}>
                {u.name}
              </option>
            ))}
          </NativeSelect>
        </div>
        <div className="space-y-2">
          <Label htmlFor="eo-shift">Shift</Label>
          <NativeSelect id="eo-shift" name="shift" defaultValue={order.shift}>
            <option value="general">General</option>
            <option value="day">Day</option>
            <option value="night">Night</option>
          </NativeSelect>
        </div>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-2">
          <Label htmlFor="eo-start">Planned start</Label>
          <Input id="eo-start" name="plannedStart" type="date" defaultValue={order.plannedStart ?? ""} />
        </div>
        <div className="space-y-2">
          <Label htmlFor="eo-end">Planned end</Label>
          <Input id="eo-end" name="plannedEnd" type="date" defaultValue={order.plannedEnd ?? ""} />
        </div>
      </div>
      <div className="space-y-2">
        <Label htmlFor="eo-remarks">Remarks</Label>
        <Textarea id="eo-remarks" name="remarks" rows={2} defaultValue={order.remarks ?? ""} />
      </div>
    </>
  );
}

function MaterialDialog({
  mode,
  orderId,
  items,
}: {
  mode: "issue" | "return";
  orderId: number;
  items: { id: number; name: string; uom: string; max: number | null }[];
}) {
  const [itemId, setItemId] = useState<number>(items[0]?.id ?? 0);
  const selected = items.find((i) => i.id === itemId) ?? items[0];
  const issue = mode === "issue";
  return (
    <FormDialog
      title={issue ? "Issue more material" : "Return unused material"}
      action={issue ? issueExtraMaterial : returnUnusedMaterial}
      submitLabel={issue ? "Issue" : "Return"}
      trigger={
        <Button size="sm" variant="outline" disabled={items.length === 0}>
          {issue ? <PackagePlus className="mr-1 h-4 w-4" /> : <Undo2 className="mr-1 h-4 w-4" />}
          {issue ? "Issue more" : "Return unused"}
        </Button>
      }
    >
      <input type="hidden" name="orderId" value={orderId} />
      <div className="space-y-2">
        <Label htmlFor={`mat-${mode}-item`}>Item</Label>
        <NativeSelect
          id={`mat-${mode}-item`}
          name="itemId"
          value={selected?.id ?? ""}
          onChange={(e) => setItemId(Number(e.target.value))}
          required
        >
          {items.map((i) => (
            <option key={i.id} value={i.id}>
              {i.name}
              {i.max !== null ? ` (${fmtQty(i.max)} ${i.uom} issued)` : ""}
            </option>
          ))}
        </NativeSelect>
      </div>
      <div className="space-y-2">
        <Label htmlFor={`mat-${mode}-qty`}>Quantity{selected ? ` (${selected.uom})` : ""}</Label>
        <Input
          id={`mat-${mode}-qty`}
          name="qty"
          type="number"
          min={0}
          step="any"
          max={selected?.max ?? undefined}
          required
        />
      </div>
      <p className="text-xs text-muted-foreground">
        {issue
          ? "Issued oldest-lot-first (FIFO) from this order's warehouse, like Start."
          : "Goes back to the lots this order took it from, newest lot first."}
      </p>
    </FormDialog>
  );
}

function EditReadingDialog({ reading }: { reading: OrderDetail["readings"][number] }) {
  return (
    <FormDialog
      title={`Correct ${reading.parameter} reading`}
      action={updateReading}
      submitLabel="Save"
      trigger={
        <Button size="sm" variant="ghost" className="h-6 w-6 p-0" aria-label="Edit reading">
          <Pencil className="h-3.5 w-3.5" />
        </Button>
      }
    >
      <EditReadingFields reading={reading} />
    </FormDialog>
  );
}

// Frozen at mount for the same reason as EditOrderFields.
function EditReadingFields({ reading: live }: { reading: OrderDetail["readings"][number] }) {
  const [reading] = useState(live);
  return (
    <>
      <input type="hidden" name="readingId" value={reading.id} />
      <div className="space-y-2">
        <Label htmlFor={`er-value-${reading.id}`}>Value{reading.unit ? ` (${reading.unit})` : ""}</Label>
        <Input id={`er-value-${reading.id}`} name="value" type="number" step="any" required defaultValue={reading.value} />
      </div>
      <div className="space-y-2">
        <Label htmlFor={`er-notes-${reading.id}`}>Notes</Label>
        <Textarea id={`er-notes-${reading.id}`} name="notes" rows={2} defaultValue={reading.notes ?? ""} />
      </div>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" name="isDeviation" defaultChecked={reading.isDeviation} /> Flag as deviation
      </label>
    </>
  );
}

function DeleteReadingButton({ readingId, label }: { readingId: number; label: string }) {
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  function confirm() {
    startTransition(async () => {
      const result = await deleteReading(readingId);
      if (result.ok) {
        toast.success("Reading deleted");
        setOpen(false);
      } else {
        toast.error(result.error ?? "Failed");
      }
    });
  }
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger
        render={
          <span>
            <Button size="sm" variant="ghost" className="h-6 w-6 p-0" aria-label="Delete reading">
              <Trash2 className="h-3.5 w-3.5" />
            </Button>
          </span>
        }
        nativeButton={false}
      />
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>Delete reading?</DialogTitle>
        </DialogHeader>
        <p className="text-sm text-muted-foreground">
          {label} will be removed. The deletion is kept in the audit log.
        </p>
        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)} disabled={pending}>
            Keep
          </Button>
          <Button variant="destructive" onClick={confirm} disabled={pending}>
            {pending ? "Deleting…" : "Delete"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// Admin start: same as the one-click start, plus an optional "actual start"
// in the past so the order matches the real production cycle.
function StartOrderDialog({ orderId, orderNo }: { orderId: number; orderNo: string }) {
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const [startedAt, setStartedAt] = useState("");
  const [openedAt, setOpenedAt] = useState("");
  const [reason, setReason] = useState("");

  function onOpenChange(next: boolean) {
    if (next) {
      const nowValue = localDateTimeInput();
      setStartedAt(nowValue);
      setOpenedAt(nowValue);
      setReason("");
    }
    setOpen(next);
  }

  function confirm() {
    startTransition(async () => {
      // Untouched default = a normal start stamped by the server.
      const isNow = !startedAt || startedAt === openedAt;
      const result = await startProductionOrder(
        orderId,
        isNow ? undefined : { startedAt, reason: reason || undefined }
      );
      if (result.ok) {
        toast.success(isNow ? "Order started — materials issued" : "Order started (backdated) — materials issued");
        setOpen(false);
      } else {
        toast.error(result.error ?? "Failed");
      }
    });
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogTrigger
        render={
          <span>
            <Button size="sm">
              <Play className="mr-1 h-4 w-4" /> Start Production
            </Button>
          </span>
        }
        nativeButton={false}
      />
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Start {orderNo}</DialogTitle>
        </DialogHeader>
        <div className="space-y-2">
          <Label htmlFor="so-date">Actual start</Label>
          <Input
            id="so-date"
            type="datetime-local"
            value={startedAt}
            max={localDateTimeInput()}
            onChange={(e) => setStartedAt(e.target.value)}
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="so-reason">Backdate reason (optional)</Label>
          <Input id="so-reason" value={reason} onChange={(e) => setReason(e.target.value)} />
        </div>
        <p className="text-xs text-muted-foreground">
          Raw materials are issued FIFO from current stock. A past start dates the order, its first
          stage, the material issues and the assigned beds (days in bed, maintenance due) from that
          time. Leave as now for a normal start.
        </p>
        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)} disabled={pending}>
            Close
          </Button>
          <Button onClick={confirm} disabled={pending}>
            {pending ? "Starting…" : "Start & issue materials"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function CancelOrderDialog({
  orderId,
  orderNo,
  inProgress,
}: {
  orderId: number;
  orderNo: string;
  inProgress: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();

  function confirm() {
    startTransition(async () => {
      const result = await cancelProductionOrder(orderId);
      if (result.ok) {
        toast.success("Order cancelled — issued materials returned to stock");
        setOpen(false);
      } else {
        toast.error(result.error ?? "Failed");
      }
    });
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger
        render={
          <span>
            <Button size="sm" variant="outline">
              <Ban className="mr-1 h-4 w-4" /> Cancel
            </Button>
          </span>
        }
        nativeButton={false}
      />
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Cancel {orderNo}?</DialogTitle>
        </DialogHeader>
        <p className="text-sm text-muted-foreground">
          Any raw materials issued to this order are returned to the lots they came from.
          {inProgress &&
            " Stage progress is abandoned and assigned beds are freed. Bed-maintenance materials already applied are not returned."}
        </p>
        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)} disabled={pending}>
            Keep order
          </Button>
          <Button variant="destructive" onClick={confirm} disabled={pending}>
            {pending ? "Cancelling…" : "Cancel order"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function BedAssignDialog({
  orderId,
  bedOptions,
  assignedBedIds,
}: {
  orderId: number;
  bedOptions: BedOption[];
  assignedBedIds: number[];
}) {
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const [selected, setSelected] = useState<Set<number>>(new Set(assignedBedIds));

  function toggle(id: number) {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setSelected(next);
  }

  function save() {
    startTransition(async () => {
      const result = await assignBeds(orderId, [...selected]);
      if (result.ok) {
        toast.success("Beds assigned");
        setOpen(false);
      } else {
        toast.error(result.error ?? "Failed");
      }
    });
  }

  const zones = [...new Set(bedOptions.map((b) => b.code.split("-")[0]))];

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger
        render={
          <span>
            <Button size="sm" variant="ghost" className="h-6 px-2 text-xs">
              <MapPin className="mr-1 h-3 w-3" /> Assign
            </Button>
          </span>
        }
        nativeButton={false}
      />
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Assign Beds</DialogTitle>
        </DialogHeader>
        <div className="space-y-4">
          {zones.map((zone) => (
            <div key={zone}>
              <div className="mb-1.5 text-sm font-medium">{zone === "Z1" ? "Zone 1" : "Zone 2"}</div>
              <div className="flex flex-wrap gap-1.5">
                {bedOptions
                  .filter((b) => b.code.startsWith(zone))
                  .map((b) => {
                    const isSelected = selected.has(b.id);
                    const disabled = !b.available;
                    return (
                      <button
                        key={b.id}
                        type="button"
                        disabled={disabled}
                        title={disabled ? `Occupied by ${b.occupantOrderNo}` : b.code}
                        onClick={() => toggle(b.id)}
                        className={`rounded-md border px-2 py-1 font-mono text-xs transition-colors ${
                          disabled
                            ? "cursor-not-allowed border-border bg-muted text-muted-foreground/50 line-through"
                            : isSelected
                              ? "border-success bg-success text-success-foreground"
                              : "border-border hover:bg-accent"
                        }`}
                      >
                        {b.code}
                      </button>
                    );
                  })}
              </div>
            </div>
          ))}
          <p className="text-xs text-muted-foreground">
            {selected.size} bed{selected.size === 1 ? "" : "s"} selected. Struck-out beds are
            occupied by other orders.
          </p>
          <DialogFooter>
            <Button onClick={save} disabled={pending}>
              {pending ? "Saving…" : "Save Assignment"}
            </Button>
          </DialogFooter>
        </div>
      </DialogContent>
    </Dialog>
  );
}
