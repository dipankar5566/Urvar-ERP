import { notFound } from "next/navigation";
import { requireCapability } from "@/lib/session";
import { getOrderDetail } from "@/modules/quotations/queries";
import { getInvoicesForOrder } from "@/modules/accounting/queries";
import { OrderDetailView } from "./order-detail-view";

export default async function OrderDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireCapability("sales");
  const { id } = await params;
  const detail = await getOrderDetail(id);
  if (!detail) notFound();

  // Phase 4b: invoices raised against this order (crm.SalesInvoice.orderId),
  // shown read-only here — creating one happens in the accounting module.
  const invoices = await getInvoicesForOrder(id);

  return <OrderDetailView detail={detail} hasCrmIdentity={!!user.crmUserId} invoices={invoices} />;
}
