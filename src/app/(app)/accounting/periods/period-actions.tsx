"use client";

// Ported from D:\urvar-crm\src\app\(dashboard)\accounting\periods\period-actions.tsx.
// CRM gates Reopen/Lock/Close Books on SUPER_ADMIN (vs. a lesser
// "accounting approve" role); ERP's "accounts" capability has no such
// split (admin-only, see lib/permissions.ts), so every action is always
// shown here.
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { closePeriod, reopenPeriod, lockPeriod, openFinancialYear, closeBooks } from "@/modules/accounting/actions";

type Status = "OPEN" | "CLOSED" | "LOCKED";
type Result = { ok: true } | { ok: false; error: string };

export function PeriodRowActions({ periodId, label, status }: { periodId: string; label: string; status: Status }) {
  const [pending, start] = useTransition();

  const run = (fn: () => Promise<Result>, ok: string) =>
    start(async () => {
      const result = await fn();
      if (!result.ok) toast.error(result.error);
      else toast.success(ok);
    });

  if (status === "LOCKED") {
    return <span className="text-xs text-muted-foreground">Sealed</span>;
  }

  return (
    <div className="flex justify-end gap-2">
      {status === "OPEN" ? (
        <Button size="sm" variant="outline" disabled={pending} onClick={() => run(() => closePeriod(periodId), `${label} closed.`)}>
          Close
        </Button>
      ) : (
        <Button size="sm" variant="outline" disabled={pending} onClick={() => run(() => reopenPeriod(periodId), `${label} reopened.`)}>
          Reopen
        </Button>
      )}
      {status === "CLOSED" && (
        <Button
          size="sm"
          variant="ghost"
          disabled={pending}
          onClick={() => {
            const warning = `Lock ${label} permanently?\n\nNothing will ever be able to post into it or reopen it. Only do this once the GST returns for this period have been filed.`;
            if (!window.confirm(warning)) return;
            run(() => lockPeriod(periodId), `${label} locked.`);
          }}
        >
          Lock
        </Button>
      )}
    </div>
  );
}

export function CloseBooksButton({ financialYear, label }: { financialYear: number; label: string }) {
  const [pending, start] = useTransition();

  return (
    <Button
      size="sm"
      variant="outline"
      disabled={pending}
      onClick={() => {
        const warning = `Close the books for FY ${label}?\n\nEvery period in this year will be locked permanently — nothing will ever be able to post into it or reopen it again. Only do this once every period has been reviewed and closed.`;
        if (!window.confirm(warning)) return;
        start(async () => {
          const result = await closeBooks(financialYear);
          if (!result.ok) toast.error(result.error);
          else toast.success(`FY ${label} closed.`);
        });
      }}
    >
      Close Books
    </Button>
  );
}

export function OpenYearButton({ financialYear, label }: { financialYear: number; label: string }) {
  const [pending, start] = useTransition();
  const [done, setDone] = useState(false);

  if (done) return null;

  return (
    <Button
      size="sm"
      disabled={pending}
      onClick={() =>
        start(async () => {
          const result = await openFinancialYear(financialYear);
          if (!result.ok) {
            toast.error(result.error);
          } else {
            toast.success(`FY ${label} opened.`);
            setDone(true);
          }
        })
      }
    >
      Open FY {label}
    </Button>
  );
}
