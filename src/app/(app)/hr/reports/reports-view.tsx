"use client";

import Link from "next/link";
import { Download } from "lucide-react";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { buttonVariants } from "@/components/ui/button";
import { effCellClass, effLabel, effShortCode } from "@/modules/hr/badges";
import { WEEKDAYS } from "@/modules/hr/types";
import type { AttendanceGridRow } from "@/modules/hr/queries";
import { HrPageHeader, MonthPicker } from "../hr-shared";

function weekdayInitial(iso: string) {
  const [y, m, d] = iso.split("-").map(Number);
  return WEEKDAYS[new Date(y, m - 1, d).getDay()].slice(0, 2);
}

export function ReportsView({ month, grid }: { month: string; grid: AttendanceGridRow[] }) {
  const days = grid[0]?.days ?? [];
  return (
    <div className="space-y-4">
      <HrPageHeader title="HR Reports" description={`Attendance register for ${month}.`}>
        <MonthPicker id="report-month" value={month} />
        <a href={`/api/hr/export?month=${month}`} className={buttonVariants({ variant: "outline", size: "sm" })}>
          <Download className="mr-1 h-4 w-4" />
          Export .xlsx
        </a>
      </HrPageHeader>
      <div className="overflow-x-auto rounded-lg border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="sticky left-0 z-10 bg-card">Employee</TableHead>
              {days.map((d) => (
                <TableHead key={d.date} className="px-1 text-center text-xs leading-tight">
                  <div>{Number(d.date.slice(-2))}</div>
                  <div className="font-normal text-muted-foreground">{weekdayInitial(d.date)}</div>
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {grid.map((row) => (
              <TableRow key={row.employeeId}>
                <TableCell className="sticky left-0 z-10 bg-card font-medium">
                  <Link href={`/hr/employees/${row.employeeId}?tab=attendance&month=${month}`} className="hover:underline">
                    {row.employeeName}
                  </Link>
                </TableCell>
                {row.days.map((d) => (
                  <TableCell
                    key={d.date}
                    className={`p-0 text-center text-xs ${d.employed ? effCellClass(d.eff) : "bg-muted/40"}`}
                    title={d.employed ? `${d.date}: ${effLabel(d.eff).text}` : `${d.date}: not yet employed`}
                  >
                    <Link href={`/hr/attendance?date=${d.date}`} className="block px-1 py-2">
                      {d.employed ? effShortCode(d.eff) : ""}
                    </Link>
                  </TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      <Legend />
    </div>
  );
}

function Legend() {
  const items: [string, string][] = [
    ["P", "bg-success/20"],
    ["½M / ½A / HD — half day", "bg-warning/20"],
    ["A — absent", "bg-destructive/20"],
    ["Leave code (SL, PL, …)", "bg-chart-4/25"],
    ["LWP — leave without pay", "bg-destructive/10"],
    ["H — holiday", "bg-info/15"],
    ["WO — weekly off", "bg-muted"],
  ];
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
      {items.map(([label, cls]) => (
        <span key={label} className="inline-flex items-center gap-1.5">
          <span className={`inline-block h-3 w-3 rounded-sm border ${cls}`} />
          {label}
        </span>
      ))}
      <span>Blank — not marked. Click a cell to mark that day.</span>
    </div>
  );
}
