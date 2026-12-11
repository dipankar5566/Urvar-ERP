import { notFound } from "next/navigation";
import { requireCapability } from "@/lib/session";
import { getOrderDetail } from "@/modules/quotations/queries";
import { OrderDetailView } from "./order-detail-view";

export default async function OrderDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireCapability("sales");
  const { id } = await params;
  const detail = await getOrderDetail(id);
  if (!detail) notFound();

  return <OrderDetailView detail={detail} hasCrmIdentity={!!user.crmUserId} />;
}
