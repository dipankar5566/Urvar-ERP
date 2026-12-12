// Phase 4c (unification roadmap) — Purchase Invoice detail.
import { notFound } from "next/navigation";
import { requireCapability } from "@/lib/session";
import { getOpenPurchaseInvoicesForSupplier, getSupplierPaymentAccountOptions, getPurchaseInvoiceDetail } from "@/modules/accounting/queries";
import { PurchaseInvoiceDetailView } from "./purchase-invoice-detail-view";

export default async function PurchaseInvoiceDetailPage({ params }: { params: Promise<{ id: string }> }) {
  await requireCapability("accounts");
  const { id } = await params;
  const detail = await getPurchaseInvoiceDetail(id);
  if (!detail) notFound();

  const [openInvoices, paymentAccounts] = await Promise.all([getOpenPurchaseInvoicesForSupplier(detail.invoice.supplierId), getSupplierPaymentAccountOptions()]);

  return <PurchaseInvoiceDetailView detail={detail} openInvoices={openInvoices.filter((inv) => inv.id !== detail.invoice.id)} paymentAccounts={paymentAccounts} />;
}
