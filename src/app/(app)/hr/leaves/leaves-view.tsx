"use client";

import { Fragment, useRef, useState, useTransition } from "react";
import { Check, Pencil, Plus, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { FormDialog, NativeSelect } from "@/components/form-dialog";
import { fmtQty } from "@/lib/format";
import { saveLeave, deleteLeave, setLeaveStatus, previewLeave, saveHoliday, deleteHoliday } from "@/modules/hr/actions";
import { LEAVE_TYPES, type Holiday } from "@/modules/hr/types";
import { LEAVE_STATUS_BADGE } from "@/modules/hr/badges";
import type { LeaveRow } from "@/modules/hr/queries";
import { ConfirmButton, HrPageHeader, useSetSearchParam } from "../hr-shared";

export function LeavesView({
  employees,
  leaves,
  holidays,
  year,
  yearOptions,
}: {
  employees: { id: string; name: string }[];
  leaves: LeaveRow[];
  holidays: Holiday[];
  year: string;
  yearOptions: string[];
}) {
  const setParam = useSetSearchParam();
  return (
    <div className="space-y-6">
      <HrPageHeader title="Leaves & Holidays" description="Approved leave and company holidays apply to attendance and salary automatically." />

      <Card>
        <CardHeader className="flex flex-row items-center justify-between gap-3">
          <CardTitle>Leaves</CardTitle>
          <LeaveDialog employees={employees} trigger={<Button size="sm"><Plus className="mr-1 h-4 w-4" />Add Leave</Button>} />
        </CardHeader>
        <CardContent className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Employee</TableHead>
                <TableHead>Dates</TableHead>
                <TableHead>Type</TableHead>
                <TableHead className="text-right">Days</TableHead>
                <TableHead>Status</TableHead>
                <TableHead></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {leaves.map((l) => {
                const b = LEAVE_STATUS_BADGE[l.status];
                return (
                  <TableRow key={l.id}>
                    <TableCell>{l.employeeName}</TableCell>
                    <TableCell>{l.startDate === l.endDate ? l.startDate : `${l.startDate} → ${l.endDate}`}</TableCell>
                    <TableCell>{LEAVE_TYPES[l.leaveType]?.label ?? l.leaveType}</TableCell>
                    <TableCell className="text-right tabular-nums">{fmtQty(l.days)}</TableCell>
                    <TableCell><Badge variant={b.variant}>{b.label}</Badge></TableCell>
                    <TableCell>
                      <div className="flex justify-end gap-1">
                        {l.status === "pending" && <LeaveDecision leave={l} />}
                        <LeaveDialog
                          employees={employees}
                          leave={l}
                          trigger={
                            <Button size="icon" variant="ghost" aria-label={`Edit leave for ${l.employeeName}`}>
                              <Pencil className="h-4 w-4" />
                            </Button>
                          }
                        />
                        <ConfirmButton
                          title={`Delete this leave for ${l.employeeName}?`}
                          description={`${l.startDate} → ${l.endDate}. Attendance and salary for those days will be re-derived without it.`}
                          action={() => deleteLeave(l.id)}
                          successMessage="Leave deleted"
                          trigger={
                            <Button size="icon" variant="ghost" aria-label={`Delete leave for ${l.employeeName}`}>
                              <Trash2 className="h-4 w-4" />
                            </Button>
                          }
                        />
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}
              {leaves.length === 0 && (
                <TableRow>
                  <TableCell colSpan={6} className="py-6 text-center text-sm text-muted-foreground">No leave recorded.</TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3">
          <CardTitle>Holidays</CardTitle>
          <div className="flex items-center gap-2">
            <Label htmlFor="holiday-year">Year</Label>
            <NativeSelect id="holiday-year" className="w-28" value={year} onChange={(e) => setParam({ year: e.target.value })}>
              <option value="all">All years</option>
              {yearOptions.map((y) => (
                <option key={y} value={y}>{y}</option>
              ))}
            </NativeSelect>
            <HolidayDialog defaultYear={year} trigger={<Button size="sm"><Plus className="mr-1 h-4 w-4" />Add Holiday</Button>} />
          </div>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Date</TableHead>
                <TableHead>Name</TableHead>
                <TableHead></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {holidays.map((h) => (
                <TableRow key={h.id}>
                  <TableCell>{h.date}</TableCell>
                  <TableCell>{h.name}</TableCell>
                  <TableCell>
                    <div className="flex justify-end gap-1">
                      <HolidayDialog
                        holiday={h}
                        defaultYear={year}
                        trigger={
                          <Button size="icon" variant="ghost" aria-label={`Edit ${h.name}`}>
                            <Pencil className="h-4 w-4" />
                          </Button>
                        }
                      />
                      <ConfirmButton
                        title={`Delete holiday “${h.name}”?`}
                        action={() => deleteHoliday(h.id)}
                        successMessage="Holiday deleted"
                        trigger={
                          <Button size="icon" variant="ghost" aria-label={`Delete ${h.name}`}>
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        }
                      />
                    </div>
                  </TableCell>
                </TableRow>
              ))}
              {holidays.length === 0 && (
                <TableRow>
                  <TableCell colSpan={3} className="py-6 text-center text-sm text-muted-foreground">
                    No holidays {year === "all" ? "recorded" : `in ${year}`}.
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}

function LeaveDecision({ leave }: { leave: LeaveRow }) {
  const [pending, startTransition] = useTransition();
  function decide(status: "approved" | "rejected") {
    startTransition(async () => {
      const result = await setLeaveStatus(leave.id, status);
      if (result.ok) toast.success(status === "approved" ? "Leave approved" : "Leave rejected");
      else toast.error(result.error);
    });
  }
  return (
    <>
      <Button size="sm" variant="outline" disabled={pending} onClick={() => decide("approved")} aria-label={`Approve leave for ${leave.employeeName}`}>
        <Check className="mr-1 h-4 w-4" />Approve
      </Button>
      <Button size="sm" variant="outline" disabled={pending} onClick={() => decide("rejected")} aria-label={`Reject leave for ${leave.employeeName}`}>
        <X className="mr-1 h-4 w-4" />Reject
      </Button>
    </>
  );
}

type Preview = { overlaps: { id: number; startDate: string; endDate: string; leaveType: string; status: string }[]; quota: number | null; used: number; year: string };

// Whole days between two dates, half a day per day for a Half Day leave —
// the same default the server applies when `days` is left blank.
function autoDays(leaveType: string, start: string, end: string): number | null {
  if (!start || !end || end < start) return null;
  const n = Math.round((new Date(end).getTime() - new Date(start).getTime()) / 86_400_000) + 1;
  return (leaveType === "HD" ? 0.5 : 1) * n;
}

// Add (no leave) or edit. Days fill themselves from the dates until the admin
// types over them; the balance and overlap hints come from previewLeave().
function LeaveDialog({ employees, leave, trigger }: { employees: { id: string; name: string }[]; leave?: LeaveRow; trigger: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const [employeeId, setEmployeeId] = useState(leave?.employeeId ?? "");
  const [startDate, setStartDate] = useState(leave?.startDate ?? "");
  const [endDate, setEndDate] = useState(leave?.endDate ?? "");
  const [leaveType, setLeaveType] = useState(leave?.leaveType ?? "");
  const [daysText, setDaysText] = useState(leave ? String(leave.days) : "");
  const [daysTouched, setDaysTouched] = useState(
    leave ? autoDays(leave.leaveType, leave.startDate, leave.endDate) !== leave.days : false
  );
  const [allowOverlap, setAllowOverlap] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const seq = useRef(0);

  const auto = autoDays(leaveType, startDate, endDate);
  const days = daysTouched ? Number(daysText) : (auto ?? 0);

  function refresh(next: { employeeId: string; startDate: string; endDate: string; leaveType: string }) {
    const n = ++seq.current;
    if (!next.employeeId || !next.startDate || !next.endDate || !next.leaveType || next.endDate < next.startDate) {
      setPreview(null);
      return;
    }
    previewLeave({ ...next, excludeId: leave?.id }).then((r) => {
      if (n !== seq.current) return; // a newer edit superseded this one
      setPreview(r.ok ? r.data : null);
      setAllowOverlap(false);
    });
  }

  function change(patch: Partial<{ employeeId: string; startDate: string; endDate: string; leaveType: string }>) {
    const next = { employeeId, startDate, endDate, leaveType, ...patch };
    if (patch.employeeId !== undefined) setEmployeeId(patch.employeeId);
    if (patch.startDate !== undefined) setStartDate(patch.startDate);
    if (patch.endDate !== undefined) setEndDate(patch.endDate);
    if (patch.leaveType !== undefined) setLeaveType(patch.leaveType);
    refresh(next);
  }

  function handleOpenChange(o: boolean) {
    setOpen(o);
    if (o && leave) refresh({ employeeId, startDate, endDate, leaveType });
  }

  function submit(formData: FormData) {
    startTransition(async () => {
      const result = await saveLeave(formData);
      if (result.ok) {
        toast.success(leave ? "Leave updated" : "Leave added");
        setOpen(false);
      } else toast.error(result.error);
    });
  }

  const remaining = preview && preview.quota !== null ? preview.quota - preview.used - days : null;

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogTrigger render={<span>{trigger}</span>} nativeButton={false} />
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{leave ? "Edit Leave" : "Add Leave"}</DialogTitle>
        </DialogHeader>
        <form action={submit} className="space-y-4">
          {leave && <input type="hidden" name="id" value={leave.id} />}
          <div className="space-y-2">
            <Label htmlFor="l-employee">Employee</Label>
            <NativeSelect id="l-employee" name="employeeId" required value={employeeId} onChange={(e) => change({ employeeId: e.target.value })}>
              <option value="" disabled>Select…</option>
              {employees.map((e) => (
                <option key={e.id} value={e.id}>{e.name}</option>
              ))}
            </NativeSelect>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-2">
              <Label htmlFor="l-start">Start date</Label>
              <Input id="l-start" name="startDate" type="date" required value={startDate} onChange={(e) => change({ startDate: e.target.value, ...(endDate < e.target.value ? { endDate: e.target.value } : {}) })} />
            </div>
            <div className="space-y-2">
              <Label htmlFor="l-end">End date</Label>
              <Input id="l-end" name="endDate" type="date" required value={endDate} min={startDate || undefined} onChange={(e) => change({ endDate: e.target.value })} />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-2">
              <Label htmlFor="l-type">Leave type</Label>
              <NativeSelect id="l-type" name="leaveType" required value={leaveType} onChange={(e) => change({ leaveType: e.target.value })}>
                <option value="" disabled>Select…</option>
                {Object.entries(LEAVE_TYPES).map(([code, t]) => (
                  <option key={code} value={code}>{t.label} ({code})</option>
                ))}
              </NativeSelect>
            </div>
            <div className="space-y-2">
              <Label htmlFor="l-days">Days</Label>
              <Input
                id="l-days"
                name="days"
                type="number"
                min={0}
                step="0.5"
                value={daysTouched ? daysText : auto === null ? "" : String(auto)}
                onChange={(e) => {
                  setDaysTouched(true);
                  setDaysText(e.target.value);
                }}
              />
            </div>
          </div>
          <div className="space-y-2">
            <Label htmlFor="l-status">Status</Label>
            <NativeSelect id="l-status" name="status" defaultValue={leave?.status ?? "approved"}>
              <option value="approved">Approved</option>
              <option value="pending">Pending</option>
              <option value="rejected">Rejected</option>
            </NativeSelect>
          </div>
          {preview && preview.quota !== null && (
            <p className={`text-sm ${remaining !== null && remaining < 0 ? "text-destructive" : "text-muted-foreground"}`} data-testid="leave-balance">
              {LEAVE_TYPES[leaveType]?.label ?? leaveType} {preview.year}: {fmtQty(preview.used)} of {fmtQty(preview.quota)} used, {fmtQty(Math.abs(remaining ?? 0))}{" "}
              {remaining !== null && remaining < 0 ? "over quota with this leave" : "left after this leave"}.
            </p>
          )}
          {preview && preview.quota === null && leaveType && (
            <p className="text-sm text-muted-foreground" data-testid="leave-balance">
              {LEAVE_TYPES[leaveType]?.label ?? leaveType} has no yearly quota ({fmtQty(preview.used)} days taken in {preview.year}).
            </p>
          )}
          {preview && preview.overlaps.length > 0 && (
            <div className="rounded-lg border border-warning/50 bg-warning/10 p-3 text-sm" role="alert" data-testid="leave-overlap">
              <p className="font-medium text-warning">Overlaps existing leave</p>
              <ul className="mt-1 list-disc pl-5">
                {preview.overlaps.map((o) => (
                  <li key={o.id}>
                    {o.startDate === o.endDate ? o.startDate : `${o.startDate} → ${o.endDate}`} · {o.leaveType} · {o.status}
                  </li>
                ))}
              </ul>
              <label className="mt-2 flex items-center gap-2">
                <input type="checkbox" name="allowOverlap" value="1" checked={allowOverlap} onChange={(e) => setAllowOverlap(e.target.checked)} />
                Save anyway (keep both)
              </label>
            </div>
          )}
          <div className="space-y-2">
            <Label htmlFor="l-notes">Notes</Label>
            <Textarea id="l-notes" name="notes" defaultValue={leave?.notes ?? ""} />
          </div>
          <DialogFooter>
            <Button type="submit" disabled={pending}>
              {pending ? "Saving…" : "Save"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function HolidayDialog({ holiday, defaultYear, trigger }: { holiday?: Holiday; defaultYear: string; trigger: React.ReactNode }) {
  return (
    <FormDialog trigger={trigger} title={holiday ? "Edit Holiday" : "Add Holiday"} action={saveHoliday}>
      {/* Remount when the saved values change, or Base UI warns about a moving defaultValue. */}
      <Fragment key={holiday ? `${holiday.date}|${holiday.name}` : "new"}>
      {holiday && <input type="hidden" name="id" value={holiday.id} />}
      <div className="space-y-2">
        <Label htmlFor={`h-date-${holiday?.id ?? "new"}`}>Date</Label>
        <Input
          id={`h-date-${holiday?.id ?? "new"}`}
          name="date"
          type="date"
          required
          defaultValue={holiday?.date}
          min={defaultYear === "all" ? undefined : `${defaultYear}-01-01`}
          max={defaultYear === "all" ? undefined : `${defaultYear}-12-31`}
        />
      </div>
      <div className="space-y-2">
        <Label htmlFor={`h-name-${holiday?.id ?? "new"}`}>Name</Label>
        <Input id={`h-name-${holiday?.id ?? "new"}`} name="name" required defaultValue={holiday?.name} />
      </div>
      </Fragment>
    </FormDialog>
  );
}
