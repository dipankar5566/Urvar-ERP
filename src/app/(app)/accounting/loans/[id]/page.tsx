// Phase 4e (unification roadmap) — Loan detail.
import { notFound } from "next/navigation";
import { requireCapability } from "@/lib/session";
import { getLoanDetail, getPaymentAccountOptions } from "@/modules/accounting/queries";
import { LoanDetailView } from "./loan-detail-view";

export default async function LoanDetailPage({ params }: { params: Promise<{ id: string }> }) {
  await requireCapability("accounts");
  const { id } = await params;
  const detail = await getLoanDetail(id);
  if (!detail) notFound();
  const accounts = await getPaymentAccountOptions();

  return <LoanDetailView detail={detail} accounts={accounts} />;
}
