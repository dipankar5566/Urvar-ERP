"use client";

import Link from "next/link";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { fmtDateTime } from "@/lib/dates";
import type { FieldVisitRow } from "@/modules/field-visits/queries";

function duration(checkInAt: string, checkOutAt: string | null): string {
  if (!checkOutAt) return "—";
  const ms = new Date(checkOutAt).getTime() - new Date(checkInAt).getTime();
  const mins = Math.round(ms / 60000);
  if (mins < 60) return `${mins} min`;
  return `${Math.floor(mins / 60)}h ${mins % 60}m`;
}

export function FieldVisitsView({ visits }: { visits: FieldVisitRow[] }) {
  return (
    <div>
      <div className="mb-4">
        <h1 className="text-2xl font-semibold">Field Visits</h1>
        <p className="text-sm text-muted-foreground">GPS-logged rep visits — check in/out from a Lead or Customer page.</p>
      </div>

      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Rep</TableHead>
            <TableHead>For</TableHead>
            <TableHead>Checked In</TableHead>
            <TableHead>Checked Out</TableHead>
            <TableHead>Duration</TableHead>
            <TableHead>Notes</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {visits.map(({ visit, leadName, customerName, userName }) => (
            <TableRow key={visit.id}>
              <TableCell>{userName ?? "—"}</TableCell>
              <TableCell>
                {visit.leadId && (
                  <Link href={`/sales/${visit.leadId}`} className="hover:underline">
                    {leadName}
                  </Link>
                )}
                {visit.customerId && (
                  <Link href={`/customers/${visit.customerId}`} className="hover:underline">
                    {customerName}
                  </Link>
                )}
              </TableCell>
              <TableCell>{fmtDateTime(visit.checkInAt)}</TableCell>
              <TableCell>
                {visit.checkOutAt ? fmtDateTime(visit.checkOutAt) : <Badge variant="secondary">Open</Badge>}
              </TableCell>
              <TableCell>{duration(visit.checkInAt, visit.checkOutAt)}</TableCell>
              <TableCell className="max-w-xs truncate text-sm text-muted-foreground">{visit.notes ?? "—"}</TableCell>
            </TableRow>
          ))}
          {visits.length === 0 && (
            <TableRow>
              <TableCell colSpan={6} className="text-center text-muted-foreground">
                No field visits yet.
              </TableCell>
            </TableRow>
          )}
        </TableBody>
      </Table>
    </div>
  );
}
