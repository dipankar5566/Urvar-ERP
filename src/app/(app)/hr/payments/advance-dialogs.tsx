"use client";

// Salary advance dialogs + table, shared by /hr/payments and the employee
// page (new file for HR redesign Release 2 — imported by payments-view.tsx and
// employee-detail-view.tsx).

import { useState } from "react";
import { Ban } from "lucide-react";
import { FormDialog, NativeSelect } from "@/components/form-dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { fmtMoney } from "@/lib/format";
import { localDateISO } from "@/lib/dates";
import { recordAdvance, voidAdvance } from "@/modules/hr/actions";
import { PAYMENT_MODES, PAYMENT_MODE_LABELS, type PaymentMode } from "@/modules/hr/types";
import type { AdvanceRow } from "@/modules/hr/queries";

// Pass `employees` to let the user pick one, or `employee` to lock the dialog
// to a single person (the employee page).
export function GiveAdvanceDialog({
  trigger,
  employees,
  employee,
}: {
  trigger: React.ReactNode;
  employees?: { id: string; name: string }[];
  employee?: { id: string; name: string };
}) {
  const [mode, setMode] = useState<PaymentMode>("cash");
  return (
    <FormDialog
      trigger={trigger}
      title={employee ? `Give advance — ${employee.name}` : "Give salary advance"}
      action={recordAdvance}
      submitLabel="Give advance"
    >
      {employee ? (
        <input type="hidden" name="employeeId" value={employee.id} />
      ) : (
        <div className="space-y-2">
          <Label htmlFor="adv-emp">Employee</Label>
          <NativeSelect id="adv-emp" name="employeeId" defaultValue="" required>
            <option value="" disabled>
              Select employee…
            </option>
            {(employees ?? []).map((e) => (
              <option key={e.id} value={e.id}>
                {e.name}
              </option>
            ))}
          </NativeSelect>
        </div>
      )}
      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-2">
          <Label htmlFor="adv-amount">Amount</Label>
          <Input id="adv-amount" name="amount" type="number" min={0.01} step="0.01" required />
        </div>
        <div className="space-y-2">
          <Label htmlFor="adv-date">Date given</Label>
          <Input id="adv-date" name="givenDate" type="date" max={localDateISO()} defaultValue={localDateISO()} required />
        </div>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-2">
          <Label htmlFor="adv-mode">Mode</Label>
          <NativeSelect id="adv-mode" name="mode" value={mode} onChange={(e) => setMode(e.target.value as PaymentMode)}>
            {PAYMENT_MODES.map((m) => (
              <option key={m} value={m}>
                {PAYMENT_MODE_LABELS[m]}
              </option>
            ))}
          </NativeSelect>
        </div>
        <div className="space-y-2">
          <Label htmlFor="adv-ref">Reference</Label>
          <Input id="adv-ref" name="reference" />
        </div>
      </div>
      <div className="space-y-2">
        <Label htmlFor="adv-notes">Notes</Label>
        <Textarea id="adv-notes" name="notes" />
      </div>
      <p className="text-xs text-muted-foreground">
        The advance stays open until you record that employee&apos;s salary and tick it there — it is then deducted from that month&apos;s net.
      </p>
    </FormDialog>
  );
}

export function VoidAdvanceDialog({ advanceId, label, trigger }: { advanceId: number; label: string; trigger: React.ReactNode }) {
  return (
    <FormDialog trigger={trigger} title="Void advance" action={voidAdvance} submitLabel="Void advance">
      <input type="hidden" name="advanceId" value={advanceId} />
      <p className="text-sm text-muted-foreground">{label}. It stays in the history, struck through, and is never recovered from salary.</p>
      <div className="space-y-2">
        <Label htmlFor={`void-adv-reason-${advanceId}`}>Reason</Label>
        <Input id={`void-adv-reason-${advanceId}`} name="reason" required minLength={3} />
      </div>
    </FormDialog>
  );
}

export function AdvanceTable({ advances, showEmployee }: { advances: AdvanceRow[]; showEmployee?: boolean }) {
  if (advances.length === 0) {
    return <p className="py-6 text-center text-sm text-muted-foreground">No advances yet.</p>;
  }
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Date</TableHead>
          {showEmployee && <TableHead>Employee</TableHead>}
          <TableHead className="text-right">Amount</TableHead>
          <TableHead>Mode</TableHead>
          <TableHead>Reference</TableHead>
          <TableHead>Status</TableHead>
          <TableHead></TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {advances.map((a) => {
          const voided = !!a.voidedAt;
          const open = !voided && !a.recoveredPaymentId;
          return (
            <TableRow key={a.id} className={voided ? "text-muted-foreground" : ""}>
              <TableCell className={voided ? "line-through" : ""}>{a.givenDate}</TableCell>
              {showEmployee && <TableCell>{a.employeeName}</TableCell>}
              <TableCell className={`text-right tabular-nums ${voided ? "line-through" : "font-medium"}`}>{fmtMoney(a.amount)}</TableCell>
              <TableCell>{PAYMENT_MODE_LABELS[a.mode]}</TableCell>
              <TableCell className="max-w-48 truncate" title={a.notes || a.reference}>
                {voided ? <span className="text-xs">Voided: {a.voidReason}</span> : a.reference || "—"}
              </TableCell>
              <TableCell>
                {voided ? (
                  <Badge variant="outline">Voided</Badge>
                ) : open ? (
                  <Badge variant="default">Open</Badge>
                ) : (
                  <Badge variant="secondary">Recovered · {a.recoveredMonth}</Badge>
                )}
              </TableCell>
              <TableCell className="text-right">
                {open && (
                  <VoidAdvanceDialog
                    advanceId={a.id}
                    label={`${fmtMoney(a.amount)} advance to ${a.employeeName} on ${a.givenDate}`}
                    trigger={
                      <Button size="icon" variant="ghost" aria-label={`Void advance of ${a.amount} to ${a.employeeName} on ${a.givenDate}`}>
                        <Ban className="h-4 w-4" />
                      </Button>
                    }
                  />
                )}
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}
