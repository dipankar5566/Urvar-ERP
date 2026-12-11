// Phase 4a (unification roadmap) — New Journal Entry. Ported from
// D:\urvar-crm\src\app\(dashboard)\accounting\journal\new\page.tsx.
// Supplier party-linkage is deferred to Phase 4c (vendors merge) — see
// manual-entry-form.tsx.
import { requireCapability } from "@/lib/session";
import { getPostableAccounts, getCustomerPartyOptions } from "@/modules/accounting/queries";
import { ManualEntryForm } from "./manual-entry-form";

export default async function NewJournalEntryPage() {
  await requireCapability("accounts");

  const [accounts, customers] = await Promise.all([getPostableAccounts(), getCustomerPartyOptions()]);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">New Journal Entry</h1>
        <p className="text-sm text-muted-foreground">A raw double-entry posting for anything not covered by a guided form. Debits must equal credits exactly.</p>
      </div>
      <ManualEntryForm accounts={accounts} customers={customers} />
    </div>
  );
}
