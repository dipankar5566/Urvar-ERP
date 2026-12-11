import { notFound } from "next/navigation";
import { requireCapability } from "@/lib/session";
import { getCustomerDetail } from "@/modules/customers/queries";
import { CustomerDetailView } from "./customer-detail-view";

export default async function CustomerDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireCapability("sales");
  const { id } = await params;
  const detail = await getCustomerDetail(id);
  if (!detail) notFound();

  return <CustomerDetailView detail={detail} hasCrmIdentity={!!user.crmUserId} />;
}
