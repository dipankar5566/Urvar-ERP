// Phase 4b (unification roadmap) — Sales Invoice detail.
import { notFound } from "next/navigation";
import { requireCapability } from "@/lib/session";
import { getOpenInvoicesForCustomer, getReceiptDepositAccountOptions, getSalesInvoiceDetail } from "@/modules/accounting/queries";
import { InvoiceDetailView } from "./invoice-detail-view";

export default async function InvoiceDetailPage({ params }: { params: Promise<{ id: string }> }) {
  await requireCapability("accounts");
  const { id } = await params;
  const detail = await getSalesInvoiceDetail(id);
  if (!detail) notFound();

  const [openInvoices, depositAccounts] = await Promise.all([getOpenInvoicesForCustomer(detail.invoice.customerId), getReceiptDepositAccountOptions()]);

  return <InvoiceDetailView detail={detail} openInvoices={openInvoices.filter((inv) => inv.id !== detail.invoice.id)} depositAccounts={depositAccounts} />;
}
