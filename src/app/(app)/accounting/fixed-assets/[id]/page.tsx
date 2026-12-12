// Phase 4e (unification roadmap) — Fixed asset detail.
import { notFound } from "next/navigation";
import { requireCapability } from "@/lib/session";
import { getFixedAssetDetail, getDepositAccountOptions } from "@/modules/accounting/queries";
import { FixedAssetDetailView } from "./fixed-asset-detail-view";

export default async function FixedAssetDetailPage({ params }: { params: Promise<{ id: string }> }) {
  await requireCapability("accounts");
  const { id } = await params;
  const detail = await getFixedAssetDetail(id);
  if (!detail) notFound();
  const proceedsAccounts = await getDepositAccountOptions();

  return <FixedAssetDetailView detail={detail} proceedsAccounts={proceedsAccounts} />;
}
