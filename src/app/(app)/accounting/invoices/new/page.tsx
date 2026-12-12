// Phase 4b (unification roadmap) — New Sales Invoice. Follows the Journal
// module's /new page convention (journal/new/page.tsx).
import { requireCapability } from "@/lib/session";
import { getInvoiceableOrders } from "@/modules/accounting/queries";
import { InvoiceForm } from "./invoice-form";

export default async function NewInvoicePage() {
  await requireCapability("accounts");
  const orders = await getInvoiceableOrders();

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">New Sales Invoice</h1>
        <p className="text-sm text-muted-foreground">Invoices every line of the chosen order&apos;s remaining uninvoiced quantity in full, priced through the GST tax engine.</p>
      </div>
      <InvoiceForm orders={orders} />
    </div>
  );
}
