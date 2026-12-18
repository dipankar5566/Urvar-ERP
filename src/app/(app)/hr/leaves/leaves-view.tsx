"use client";

import { Plus, Trash2 } from "lucide-react";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { FormDialog, NativeSelect } from "@/components/form-dialog";
import { fmtQty } from "@/lib/format";
import { saveLeave, deleteLeave, saveHoliday, deleteHoliday } from "@/modules/hr/actions";
import { LEAVE_TYPES, type Holiday } from "@/modules/hr/types";
import { LEAVE_STATUS_BADGE } from "@/modules/hr/badges";
import type { LeaveRow } from "@/modules/hr/queries";
import { ConfirmButton, HrPageHeader } from "../hr-shared";

export function LeavesView({
  employees,
  leaves,
  holidays,
}: {
  employees: { id: string; name: string }[];
  leaves: LeaveRow[];
  holidays: Holiday[];
}) {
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
                    <TableCell className="text-right">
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
        <CardHeader className="flex flex-row items-center justify-between gap-3">
          <CardTitle>Holidays</CardTitle>
          <HolidayDialog trigger={<Button size="sm"><Plus className="mr-1 h-4 w-4" />Add Holiday</Button>} />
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
                  <TableCell className="text-right">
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
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}

function LeaveDialog({ employees, trigger }: { employees: { id: string; name: string }[]; trigger: React.ReactNode }) {
  return (
    <FormDialog trigger={trigger} title="Add Leave" action={saveLeave}>
      <div className="space-y-2">
        <Label htmlFor="l-employee">Employee</Label>
        <NativeSelect id="l-employee" name="employeeId" required defaultValue="">
          <option value="" disabled>Select…</option>
          {employees.map((e) => (
            <option key={e.id} value={e.id}>{e.name}</option>
          ))}
        </NativeSelect>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-2">
          <Label htmlFor="l-start">Start date</Label>
          <Input id="l-start" name="startDate" type="date" required />
        </div>
        <div className="space-y-2">
          <Label htmlFor="l-end">End date</Label>
          <Input id="l-end" name="endDate" type="date" required />
        </div>
      </div>
      <div className="space-y-2">
        <Label htmlFor="l-type">Leave type</Label>
        <NativeSelect id="l-type" name="leaveType" required defaultValue="">
          <option value="" disabled>Select…</option>
          {Object.entries(LEAVE_TYPES).map(([code, t]) => (
            <option key={code} value={code}>{t.label} ({code})</option>
          ))}
        </NativeSelect>
      </div>
      <div className="space-y-2">
        <Label htmlFor="l-notes">Notes</Label>
        <Textarea id="l-notes" name="notes" />
      </div>
    </FormDialog>
  );
}

function HolidayDialog({ trigger }: { trigger: React.ReactNode }) {
  return (
    <FormDialog trigger={trigger} title="Add Holiday" action={saveHoliday}>
      <div className="space-y-2">
        <Label htmlFor="h-date">Date</Label>
        <Input id="h-date" name="date" type="date" required />
      </div>
      <div className="space-y-2">
        <Label htmlFor="h-name">Name</Label>
        <Input id="h-name" name="name" required />
      </div>
    </FormDialog>
  );
}
