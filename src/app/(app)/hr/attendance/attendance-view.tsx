"use client";

import { useTransition } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { FormDialog, NativeSelect } from "@/components/form-dialog";
import { markAttendance } from "@/modules/hr/actions";
import { LEAVE_TYPES } from "@/modules/hr/types";
import { effLabel } from "@/modules/hr/badges";
import type { AttendanceDayRow } from "@/modules/hr/queries";
import { HrPageHeader, useSetSearchParam } from "../hr-shared";

export function AttendanceView({ date, today, rows }: { date: string; today: string; rows: AttendanceDayRow[] }) {
  const setParam = useSetSearchParam();
  const unmarked = rows.filter((r) => !r.notYetJoined && r.eff.kind === "unmarked").length;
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
      <p className="text-sm text-muted-foreground">
        {unmarked === 0 ? "Everyone is accounted for on this day." : `${unmarked} not marked yet.`}{" "}
        <Link href={`/hr/reports?month=${date.slice(0, 7)}`} className="underline">
          Month register
        </Link>
      </p>
      <div className="overflow-x-auto rounded-lg border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Employee</TableHead>
              <TableHead>Current status</TableHead>
              <TableHead>Mark</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((r) => {
              const label = r.notYetJoined ? { text: "Not yet joined", variant: "outline" as const } : effLabel(r.eff);
              return (
                <TableRow key={r.employeeId}>
                  <TableCell>
                    <Link href={`/hr/employees/${r.employeeId}?tab=attendance&month=${date.slice(0, 7)}`} className="hover:underline">
                      {r.employeeName}
                    </Link>
                  </TableCell>
                  <TableCell>
                    <Badge variant={label.variant}>{label.text}</Badge>
                  </TableCell>
                  <TableCell>{!r.notYetJoined && <AttendanceMarker employeeId={r.employeeId} date={date} />}</TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}

function AttendanceMarker({ employeeId, date }: { employeeId: string; date: string }) {
  const [pending, startTransition] = useTransition();

  function mark(status: string, extra?: Record<string, string>) {
    startTransition(async () => {
      const fd = new FormData();
      fd.set("employeeId", employeeId);
      fd.set("date", date);
      fd.set("status", status);
      for (const [k, v] of Object.entries(extra ?? {})) fd.set(k, v);
      const result = await markAttendance(fd);
      if (result.ok) toast.success("Marked");
      else toast.error(result.error);
    });
  }

  return (
    <div className="flex flex-wrap gap-1">
      <Button size="sm" variant="outline" disabled={pending} onClick={() => mark("present", { shift: "full" })}>Full</Button>
      <Button size="sm" variant="outline" disabled={pending} onClick={() => mark("present", { shift: "morning" })}>Morning</Button>
      <Button size="sm" variant="outline" disabled={pending} onClick={() => mark("present", { shift: "afternoon" })}>Afternoon</Button>
      <Button size="sm" variant="outline" disabled={pending} onClick={() => mark("absent")}>Absent</Button>
      <FormDialog trigger={<Button size="sm" variant="outline">Leave</Button>} title="Mark Leave" action={markAttendance} submitLabel="Mark">
        <input type="hidden" name="employeeId" value={employeeId} />
        <input type="hidden" name="date" value={date} />
        <input type="hidden" name="status" value="on_leave" />
        <div className="space-y-2">
          <Label htmlFor={`leave-type-${employeeId}`}>Leave type</Label>
          <NativeSelect id={`leave-type-${employeeId}`} name="leaveType" required defaultValue="">
            <option value="" disabled>Select…</option>
            {Object.entries(LEAVE_TYPES).map(([code, t]) => (
              <option key={code} value={code}>{t.label} ({code})</option>
            ))}
          </NativeSelect>
        </div>
      </FormDialog>
    </div>
  );
}
