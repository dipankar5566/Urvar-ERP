"use client";

import Link from "next/link";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { fmtDateTime } from "@/lib/dates";
import { CALL_OUTCOME_LABELS, CALL_OUTCOME_VARIANT } from "@/modules/calls/badges";
import type { CallRow } from "@/modules/calls/queries";

function duration(seconds: number | null): string {
  if (seconds === null) return "—";
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

export function CallsView({ calls }: { calls: CallRow[] }) {
  return (
    <div>
      <div className="mb-4">
        <h1 className="text-2xl font-semibold">Calls</h1>
        <p className="text-sm text-muted-foreground">
          Manually logged calls — click-to-call via Plivo lands in a later release.
        </p>
      </div>

      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Contact</TableHead>
            <TableHead>Direction</TableHead>
            <TableHead>Outcome</TableHead>
            <TableHead>Duration</TableHead>
            <TableHead>Rep</TableHead>
            <TableHead>Called At</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {calls.map(({ call, leadName, customerName, userName }) => (
            <TableRow key={call.id}>
              <TableCell>
                {call.leadId && (
                  <Link href={`/sales/${call.leadId}`} className="hover:underline">
                    {leadName}
                  </Link>
                )}
                {call.customerId && (
                  <Link href={`/customers/${call.customerId}`} className="hover:underline">
                    {customerName}
                  </Link>
                )}
              </TableCell>
              <TableCell>{call.direction === "OUTBOUND" ? "Outbound" : "Inbound"}</TableCell>
              <TableCell>
                {call.outcome ? <Badge variant={CALL_OUTCOME_VARIANT[call.outcome]}>{CALL_OUTCOME_LABELS[call.outcome]}</Badge> : "—"}
              </TableCell>
              <TableCell>{duration(call.durationSeconds)}</TableCell>
              <TableCell>{userName ?? "—"}</TableCell>
              <TableCell>{fmtDateTime(call.calledAt)}</TableCell>
            </TableRow>
          ))}
          {calls.length === 0 && (
            <TableRow>
              <TableCell colSpan={6} className="text-center text-muted-foreground">
                No calls logged yet.
              </TableCell>
            </TableRow>
          )}
        </TableBody>
      </Table>
    </div>
  );
}
