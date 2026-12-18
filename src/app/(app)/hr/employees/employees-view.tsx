"use client";

import { Fragment, useState } from "react";
import Link from "next/link";
import { Plus, FileText, Search } from "lucide-react";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { FormDialog, NativeSelect } from "@/components/form-dialog";
import { fmtMoney } from "@/lib/format";
import { saveEmployee } from "@/modules/hr/actions";
import { WEEKDAYS } from "@/modules/hr/types";
import type { EmployeeDetail, EmployeeListRow } from "@/modules/hr/queries";
import { HrPageHeader } from "../hr-shared";

export function EmployeesView({
  employees,
  users,
  owedByEmployee,
}: {
  employees: EmployeeListRow[];
  users: { id: number; name: string }[];
  owedByEmployee: Record<string, number>;
}) {
  const [q, setQ] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const needle = q.trim().toLowerCase();
  const shown = employees
    .filter((e) => statusFilter === "all" || e.status === statusFilter)
    .filter((e) => !needle || [e.id, e.name, e.role, e.phone].some((v) => v?.toLowerCase().includes(needle)));

  return (
    <div className="space-y-4">
      <HrPageHeader title="Employees" description="Open an employee for their profile, attendance, leave and payments.">
        <EmployeeDialog users={users} trigger={<Button size="sm"><Plus className="mr-1 h-4 w-4" />Add Employee</Button>} />
      </HrPageHeader>
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative w-full max-w-xs">
          <Search className="pointer-events-none absolute left-2.5 top-2 h-4 w-4 text-muted-foreground" />
          <Label htmlFor="emp-search" className="sr-only">Search employees</Label>
          <Input id="emp-search" className="pl-8" placeholder="Search name, ID, role, phone" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <Label htmlFor="emp-status" className="sr-only">Status</Label>
        <NativeSelect id="emp-status" className="w-36" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
          <option value="all">All statuses</option>
          <option value="active">Active</option>
          <option value="exited">Exited</option>
        </NativeSelect>
      </div>
      <div className="overflow-x-auto rounded-lg border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>ID</TableHead>
              <TableHead>Name</TableHead>
              <TableHead>Role</TableHead>
              <TableHead>Weekly Off</TableHead>
              <TableHead className="text-right">Basic Salary</TableHead>
              <TableHead>Join Date</TableHead>
              <TableHead>Phone</TableHead>
              <TableHead className="text-right">Salary owed</TableHead>
              <TableHead></TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {shown.map((e) => (
              <TableRow key={e.id}>
                <TableCell className="font-mono text-xs">{e.id}</TableCell>
                <TableCell>
                  <Link href={`/hr/employees/${e.id}`} className="font-medium hover:underline">
                    {e.name}
                  </Link>
                  {e.status === "exited" && (
                    <Badge variant="outline" className="ml-2">
                      Exited {e.exitDate}
                    </Badge>
                  )}
                </TableCell>
                <TableCell>{e.role || "—"}</TableCell>
                <TableCell>{e.weeklyOff ?? "—"}</TableCell>
                <TableCell className="text-right tabular-nums">{fmtMoney(e.basicSalary)}</TableCell>
                <TableCell>{e.joinDate}</TableCell>
                <TableCell>{e.phone || "—"}</TableCell>
                <TableCell className={`text-right tabular-nums ${owedByEmployee[e.id] ? "font-medium text-warning" : "text-muted-foreground"}`}>
                  {owedByEmployee[e.id] ? fmtMoney(owedByEmployee[e.id]) : "—"}
                </TableCell>
                <TableCell>
                  <div className="flex justify-end gap-1">
                    <Link href={`/hr/employees/${e.id}`} className={buttonVariants({ variant: "outline", size: "sm" })}>
                      Open
                    </Link>
                    <Link
                      href={`/hr/${e.id}/contract`}
                      target="_blank"
                      aria-label={`Contract for ${e.name}`}
                      className={buttonVariants({ variant: "ghost", size: "icon" })}
                    >
                      <FileText className="h-4 w-4" />
                    </Link>
                  </div>
                </TableCell>
              </TableRow>
            ))}
            {shown.length === 0 && (
              <TableRow>
                <TableCell colSpan={9} className="py-6 text-center text-sm text-muted-foreground">
                  No employees match.
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}

// Add (no employee) or edit (a decrypted EmployeeDetail — only the employee
// page loads one, so the list never decrypts PII).
export function EmployeeDialog({ employee, users, trigger }: { employee?: EmployeeDetail; users: { id: number; name: string }[]; trigger: React.ReactNode }) {
  return (
    <FormDialog trigger={trigger} title={employee ? "Edit Employee" : "Add Employee"} action={saveEmployee}>
      {/* Remount when the saved values change, or Base UI warns about a moving defaultValue. */}
      <Fragment key={employee ? JSON.stringify(employee) : "new"}>
      {employee && <input type="hidden" name="id" value={employee.id} />}
      <div className="space-y-2">
        <Label htmlFor="e-name">Name</Label>
        <Input id="e-name" name="name" defaultValue={employee?.name} required />
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-2">
          <Label htmlFor="e-role">Role</Label>
          <Input id="e-role" name="role" defaultValue={employee?.role ?? ""} />
        </div>
        <div className="space-y-2">
          <Label htmlFor="e-weekly-off">Weekly off</Label>
          <NativeSelect id="e-weekly-off" name="weeklyOff" defaultValue={employee?.weeklyOff ?? ""}>
            <option value="">None</option>
            {WEEKDAYS.map((w) => (
              <option key={w} value={w}>{w}</option>
            ))}
          </NativeSelect>
        </div>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-2">
          <Label htmlFor="e-basic">Basic salary</Label>
          <Input id="e-basic" name="basicSalary" type="number" min={0} step="0.01" defaultValue={employee?.basicSalary ?? 0} required />
        </div>
        <div className="space-y-2">
          <Label htmlFor="e-join">Join date</Label>
          <Input id="e-join" name="joinDate" type="date" defaultValue={employee?.joinDate} required />
        </div>
      </div>
      <div className="space-y-2">
        <Label htmlFor="e-phone">Phone</Label>
        <Input id="e-phone" name="phone" defaultValue={employee?.phone ?? ""} />
      </div>
      <div className="space-y-2">
        <Label htmlFor="e-address">Address</Label>
        <Textarea id="e-address" name="address" defaultValue={employee?.address ?? ""} />
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-2">
          <Label htmlFor="e-aadhaar">Aadhaar</Label>
          <Input id="e-aadhaar" name="aadhaar" defaultValue={employee?.aadhaar ?? ""} />
        </div>
        <div className="space-y-2">
          <Label htmlFor="e-pan">PAN</Label>
          <Input id="e-pan" name="pan" defaultValue={employee?.pan ?? ""} />
        </div>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-2">
          <Label htmlFor="e-bank-account">Bank account</Label>
          <Input id="e-bank-account" name="bankAccount" defaultValue={employee?.bankAccount ?? ""} />
        </div>
        <div className="space-y-2">
          <Label htmlFor="e-ifsc">IFSC</Label>
          <Input id="e-ifsc" name="bankIfsc" defaultValue={employee?.bankIfsc ?? ""} />
        </div>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-2">
          <Label htmlFor="e-status">Status</Label>
          <NativeSelect id="e-status" name="status" defaultValue={employee?.status ?? "active"}>
            <option value="active">Active</option>
            <option value="exited">Exited</option>
          </NativeSelect>
        </div>
        <div className="space-y-2">
          <Label htmlFor="e-exit">Exit date (if exited)</Label>
          <Input id="e-exit" name="exitDate" type="date" defaultValue={employee?.exitDate ?? ""} />
        </div>
      </div>
      <div className="space-y-2">
        <Label htmlFor="e-user">Linked ERP login (optional)</Label>
        <NativeSelect id="e-user" name="userId" defaultValue={employee?.userId ? String(employee.userId) : ""}>
          <option value="">None</option>
          {users.map((u) => (
            <option key={u.id} value={u.id}>{u.name}</option>
          ))}
        </NativeSelect>
      </div>
      </Fragment>
    </FormDialog>
  );
}
