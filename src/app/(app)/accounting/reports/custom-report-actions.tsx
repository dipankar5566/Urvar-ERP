"use client";

// Phase 4f part 4 — save/delete for the custom-report builder. The only
// client JS on an otherwise pure-server-rendered reports page, same
// useTransition + toast convention as every other accounting action.
import { useRef, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { saveCustomReportAction, deleteCustomReportAction } from "@/modules/accounting/actions";

export function SaveCustomReportForm({
  columns,
  transactionTypes,
  partyContains,
  minAmount,
  maxAmount,
}: {
  columns: string[];
  transactionTypes: string[];
  partyContains: string;
  minAmount: string;
  maxAmount: string;
}) {
  const [pending, start] = useTransition();
  const nameRef = useRef<HTMLInputElement>(null);
  const router = useRouter();

  return (
    <form
      className="flex flex-wrap items-end gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        const name = nameRef.current?.value.trim();
        if (!name) return;
        if (columns.length === 0) {
          toast.error("Pick at least one column first.");
          return;
        }
        start(async () => {
          const result = await saveCustomReportAction({ name, columns, transactionTypes, partyContains, minAmount, maxAmount });
          if (!result.ok) toast.error(result.error);
          else {
            toast.success(`"${name}" saved.`);
            if (nameRef.current) nameRef.current.value = "";
            router.refresh();
          }
        });
      }}
    >
      <input ref={nameRef} type="text" placeholder="Name this report" className="h-9 rounded-md border bg-background px-2 text-sm" />
      <Button type="submit" size="sm" disabled={pending}>
        Save
      </Button>
    </form>
  );
}

export function DeleteSavedReportButton({ id }: { id: string }) {
  const [pending, start] = useTransition();
  const router = useRouter();

  return (
    <Button
      type="button"
      size="sm"
      variant="ghost"
      disabled={pending}
      onClick={() =>
        start(async () => {
          const result = await deleteCustomReportAction({ id });
          if (!result.ok) toast.error(result.error);
          else {
            toast.success("Deleted.");
            router.refresh();
          }
        })
      }
    >
      Delete
    </Button>
  );
}
