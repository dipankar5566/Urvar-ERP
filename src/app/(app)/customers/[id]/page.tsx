import { notFound } from "next/navigation";
import { requireCapability } from "@/lib/session";
import { getCustomerDetail } from "@/modules/customers/queries";
import { getOpenFieldVisit } from "@/modules/field-visits/queries";
import { CustomerDetailView } from "./customer-detail-view";

export default async function CustomerDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireCapability("sales");
  const { id } = await params;
  const detail = await getCustomerDetail(id);
  if (!detail) notFound();

  const openFieldVisit = user.crmUserId ? await getOpenFieldVisit(user.crmUserId) : null;

  return <CustomerDetailView detail={detail} hasCrmIdentity={!!user.crmUserId} openFieldVisit={openFieldVisit} />;
}
