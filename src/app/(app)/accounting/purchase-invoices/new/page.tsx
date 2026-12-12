// Phase 4c (unification roadmap) — Capture a Purchase Invoice (OCR or manual).
import { requireCapability } from "@/lib/session";
import { PurchaseInvoiceForm } from "./purchase-invoice-form";

export default async function NewPurchaseInvoicePage() {
  await requireCapability("accounts");

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">Capture Purchase Invoice</h1>
        <p className="text-sm text-muted-foreground">Scan a supplier invoice or type it in by hand. Saved as a draft — review the numbers, then post it from its detail page.</p>
      </div>
      <PurchaseInvoiceForm />
    </div>
  );
}
