"use client";

import Link from "next/link";
import { Download } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/form-dialog";
import { PrintButton } from "@/components/print-button";
import type { AttendanceRegister, DuesReport, EmployeeAttendanceReport, LeaveSummary, SalaryRegister } from "@/modules/hr/reports";
import { HrPageHeader, MonthPicker, useSetSearchParam } from "../hr-shared";
import { DuesTable, EmployeeAttendanceTable, LeaveSummaryTable, RegisterTable, SalaryRegisterTable } from "./report-tables";
import { REPORT_KEYS, REPORT_LABELS, type ReportKey } from "./report-keys";

export type ReportData =
  | { report: "register"; value: AttendanceRegister }
  | { report: "employee"; value: EmployeeAttendanceReport | null }
  | { report: "salary"; value: SalaryRegister }
  | { report: "leaves"; value: LeaveSummary }
  | { report: "dues"; value: DuesReport };

const DESCRIPTIONS: Record<ReportKey, (p: { month: string; year: string; from: string; to: string }) => string> = {
  register: (p) => `Every employee, every day of ${p.month}, with totals.`,
  employee: (p) => `One employee, day by day, ${p.from} to ${p.to}.`,
  salary: (p) => `Calculated against recorded salary for ${p.month}.`,
  leaves: (p) => `Approved leave used against yearly quota, ${p.year}.`,
  dues: (p) => `Outstanding balances by age, and payments made ${p.from} to ${p.to}.`,
};

export function ReportsView({
  data,
  month,
  year,
  from,
  to,
  employeeId,
  employees,
  today,
}: {
  data: ReportData;
  month: string;
  year: string;
  from: string;
  to: string;
  employeeId: string;
  employees: { id: string; name: string }[];
  today: string;
}) {
  const setParam = useSetSearchParam();
  const report = data.report;

  const carry = new URLSearchParams({ month, year, from, to });
  if (employeeId) carry.set("employee", employeeId);
  const exportParams = new URLSearchParams(carry);
  exportParams.set("report", report);

  return (
    <div className="hr-register space-y-4">
      <HrPageHeader title="HR Reports" description={DESCRIPTIONS[report]({ month, year, from, to })}>
        <div className="flex flex-wrap items-center gap-2 print:hidden">
          {report === "register" && <PrintButton />}
          <a href={`/api/hr/export?${exportParams.toString()}`} className={buttonVariants({ variant: "outline", size: "sm" })}>
            <Download className="mr-1 h-4 w-4" />
            Export .xlsx
          </a>
        </div>
      </HrPageHeader>

      <nav aria-label="Reports" className="flex flex-wrap gap-1 print:hidden">
        {REPORT_KEYS.map((key) => {
          const params = new URLSearchParams(carry);
          params.set("report", key);
          const active = key === report;
          return (
            <Link
              key={key}
              href={`/hr/reports?${params.toString()}`}
              aria-current={active ? "page" : undefined}
              className={buttonVariants({ variant: active ? "default" : "outline", size: "sm" })}
            >
              {REPORT_LABELS[key]}
            </Link>
          );
        })}
      </nav>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 print:hidden">
        {(report === "register" || report === "salary") && <MonthPicker id="report-month" value={month} />}
        {report === "leaves" && (
          <div className="flex items-center gap-2">
            <Label htmlFor="report-year">Year</Label>
            <Input
              id="report-year"
              type="number"
              className="w-28"
              min={2000}
              max={2100}
              value={year}
              onChange={(e) => /^\d{4}$/.test(e.target.value) && setParam({ year: e.target.value })}
            />
          </div>
        )}
        {report === "employee" && (
          <div className="flex items-center gap-2">
            <Label htmlFor="report-employee">Employee</Label>
            <NativeSelect id="report-employee" className="w-56" value={employeeId} onChange={(e) => setParam({ employee: e.target.value })}>
              {employees.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.name}
                </option>
              ))}
            </NativeSelect>
          </div>
        )}
        {(report === "employee" || report === "dues") && (
          <>
            <div className="flex items-center gap-2">
              <Label htmlFor="report-from">From</Label>
              <Input id="report-from" type="date" className="w-40" value={from} max={to} onChange={(e) => e.target.value && setParam({ from: e.target.value })} />
            </div>
            <div className="flex items-center gap-2">
              <Label htmlFor="report-to">To</Label>
              <Input id="report-to" type="date" className="w-40" value={to} min={from} onChange={(e) => e.target.value && setParam({ to: e.target.value })} />
            </div>
          </>
        )}
        {report === "salary" && <span className="text-xs text-muted-foreground">As of {today}</span>}
      </div>

      {data.report === "register" && <RegisterTable data={data.value} />}
      {data.report === "employee" && <EmployeeAttendanceTable data={data.value} />}
      {data.report === "salary" && <SalaryRegisterTable data={data.value} />}
      {data.report === "leaves" && <LeaveSummaryTable data={data.value} />}
      {data.report === "dues" && <DuesTable data={data.value} />}
    </div>
  );
}
