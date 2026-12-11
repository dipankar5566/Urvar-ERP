import { notFound } from "next/navigation";
import { requireCapability } from "@/lib/session";
import { getLeadDetail } from "@/modules/sales/queries";
import { getOpenFieldVisit } from "@/modules/field-visits/queries";
import { LeadDetailView } from "./lead-detail-view";

export default async function LeadDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireCapability("sales");
  const { id } = await params;
  const detail = await getLeadDetail(id);
  if (!detail) notFound();

  const openFieldVisit = user.crmUserId ? await getOpenFieldVisit(user.crmUserId) : null;

  return <LeadDetailView detail={detail} hasCrmIdentity={!!user.crmUserId} openFieldVisit={openFieldVisit} />;
}
