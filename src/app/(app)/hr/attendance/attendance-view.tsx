"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { FormDialog, NativeSelect } from "@/components/form-dialog";
import { markAttendance, markAttendanceBulk, clearAttendance } from "@/modules/hr/actions";
import { LEAVE_TYPES } from "@/modules/hr/types";
import { effLabel } from "@/modules/hr/badges";
import type { AttendanceDayRow } from "@/modules/hr/queries";
import { HrPageHeader, useSetSearchParam } from "../hr-shared";

export function AttendanceView({ date, today, rows }: { date: string; today: string; rows: AttendanceDayRow[] }) {
  const setParam = useSetSearchParam();
  const [bulkPending, startBulk] = useTransition();
  const unmarked = rows.filter((r) => !r.notYetJoined && r.eff.kind === "unmarked").length;

  function markAllPresent() {
    startBulk(async () => {
      const result = await markAttendanceBulk(date);
      if (result.ok) toast.success(`Marked ${unmarked} present`);
      else toast.error(result.error);
    });
  }

  return (
    <div className="space-y-4">
      <HrPageHeader title="Attendance" description="Mark each employee for the chosen day. Approved leave, holidays and weekly offs apply automatically.">
        <div className="flex items-center gap-2">
          <Label htmlFor="att-date">Date</Label>
          <Input
            id="att-date"
            type="date"
            className="w-40"
            value={date}
            max={today}
            onChange={(e) => e.target.value && setParam({ date: e.target.value })}
          />
          {date !== today && (
            <Button size="sm" variant="ghost" onClick={() => setParam({ date: undefined })}>
              Today
            </Button>
          )}
        </div>
      </HrPageHeader>
      <div className="flex flex-wrap items-center gap-3 text-sm text-muted-foreground">
        <span>{unmarked === 0 ? "Everyone is accounted for on this day." : `${unmarked} not marked yet.`}</span>
        {unmarked > 0 && (
          <Button size="sm" disabled={bulkPending} onClick={markAllPresent}>
            {bulkPending ? "Marking…" : `Mark all unmarked as Present (${unmarked})`}
          </Button>
        )}
        <Link href={`/hr/reports?month=${date.slice(0, 7)}`} className="underline">
          Month register
        </Link>
      </div>
      <ul className="divide-y rounded-lg border" aria-label="Employees">
        {rows.map((r) => {
          const label = r.notYetJoined ? { text: "Not yet joined", variant: "outline" as const } : effLabel(r.eff);
          return (
            <li key={r.employeeId} className="flex flex-col gap-2 p-3 lg:flex-row lg:items-center lg:justify-between" data-employee={r.employeeId}>
              <div className="flex items-center justify-between gap-3 lg:w-72 lg:justify-start">
                <Link href={`/hr/employees/${r.employeeId}?tab=attendance&month=${date.slice(0, 7)}`} className="font-medium hover:underline">
                  {r.employeeName}
                </Link>
                <Badge variant={label.variant}>{label.text}</Badge>
              </div>
              {!r.notYetJoined && <AttendanceMarker row={r} date={date} />}
            </li>
          );
        })}
        {rows.length === 0 && <li className="p-6 text-center text-sm text-muted-foreground">No employees on this day.</li>}
      </ul>
    </div>
  );
}

function AttendanceMarker({ row, date }: { row: AttendanceDayRow; date: string }) {
  const [pending, startTransition] = useTransition();
  const [notes, setNotes] = useState(row.marked?.notes ?? "");
  const m = row.marked;
  const employeeId = row.employeeId;

  function mark(status: string, extra?: Record<string, string>) {
    startTransition(async () => {
      const fd = new FormData();
      fd.set("employeeId", employeeId);
      fd.set("date", date);
      fd.set("status", status);
      fd.set("notes", notes);
      for (const [k, v] of Object.entries(extra ?? {})) fd.set(k, v);
      const result = await markAttendance(fd);
      if (result.ok) toast.success("Marked");
      else toast.error(result.error);
    });
  }

  function clear() {
    startTransition(async () => {
      const result = await clearAttendance(employeeId, date);
      if (result.ok) {
        setNotes("");
        toast.success("Mark cleared");
      } else toast.error(result.error);
    });
  }

  const is = (status: string, shift?: string) => m?.status === status && (shift === undefined || m.shift === shift);
  const pick = (active: boolean) => (active ? "default" : "outline");

  return (
    <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
      <div className="flex flex-wrap gap-1">
        <Button size="sm" variant={pick(is("present", "full"))} aria-pressed={is("present", "full")} disabled={pending} onClick={() => mark("present", { shift: "full" })}>Full</Button>
        <Button size="sm" variant={pick(is("present", "morning"))} aria-pressed={is("present", "morning")} disabled={pending} onClick={() => mark("present", { shift: "morning" })}>Morning</Button>
        <Button size="sm" variant={pick(is("present", "afternoon"))} aria-pressed={is("present", "afternoon")} disabled={pending} onClick={() => mark("present", { shift: "afternoon" })}>Afternoon</Button>
        <Button size="sm" variant={pick(is("absent"))} aria-pressed={is("absent")} disabled={pending} onClick={() => mark("absent")}>Absent</Button>
        <FormDialog
          trigger={<Button size="sm" variant={pick(is("on_leave"))} aria-pressed={is("on_leave")}>Leave</Button>}
          title="Mark Leave"
          action={markAttendance}
          submitLabel="Mark"
        >
          <input type="hidden" name="employeeId" value={employeeId} />
          <input type="hidden" name="date" value={date} />
          <input type="hidden" name="status" value="on_leave" />
          <div className="space-y-2">
            <Label htmlFor={`leave-type-${employeeId}`}>Leave type</Label>
            <NativeSelect id={`leave-type-${employeeId}`} name="leaveType" required defaultValue={m?.status === "on_leave" ? (m.leaveType ?? "") : ""}>
              <option value="" disabled>Select…</option>
              {Object.entries(LEAVE_TYPES).map(([code, t]) => (
                <option key={code} value={code}>{t.label} ({code})</option>
              ))}
            </NativeSelect>
          </div>
          <div className="space-y-2">
            <Label htmlFor={`leave-notes-${employeeId}`}>Note</Label>
            <Input id={`leave-notes-${employeeId}`} name="notes" defaultValue={m?.notes ?? ""} />
          </div>
        </FormDialog>
        {m && (
          <Button size="sm" variant="ghost" disabled={pending} onClick={clear}>
            Clear mark
          </Button>
        )}
      </div>
      <Input
        aria-label={`Note for ${row.employeeName}`}
        className="sm:w-48"
        placeholder="Note (optional)"
        value={notes}
        onChange={(e) => setNotes(e.target.value)}
      />
    </div>
  );
}
