import { notFound } from "next/navigation";
import { requireCapability } from "@/lib/session";
import { getQuotationDetail } from "@/modules/quotations/queries";
import { QuotationDetailView } from "./quotation-detail-view";

export default async function QuotationDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireCapability("sales");
  const { id } = await params;
  const detail = await getQuotationDetail(id);
  if (!detail) notFound();

  return <QuotationDetailView detail={detail} hasCrmIdentity={!!user.crmUserId} />;
}
