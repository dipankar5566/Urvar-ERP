// Phase 4e (unification roadmap) — Stock valuation detail.
import { notFound } from "next/navigation";
import { requireCapability } from "@/lib/session";
import { getStockValuationDetail } from "@/modules/accounting/queries";
import { StockValuationDetailView } from "./stock-valuation-detail-view";

export default async function StockValuationDetailPage({ params }: { params: Promise<{ id: string }> }) {
  await requireCapability("accounts");
  const { id } = await params;
  const detail = await getStockValuationDetail(id);
  if (!detail) notFound();

  return <StockValuationDetailView detail={detail} />;
}
