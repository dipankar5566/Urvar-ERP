import { requireCapability } from "@/lib/session";
import { getQuotations, getActiveProducts } from "@/modules/quotations/queries";
import { getCustomers } from "@/modules/customers/queries";
import { getLeads } from "@/modules/sales/queries";
import { QuotationsView } from "./quotations-view";

export default async function QuotationsPage() {
  const user = await requireCapability("sales");
  const [quotations, products, customers, leads] = await Promise.all([
    getQuotations(),
    getActiveProducts(),
    getCustomers(),
    getLeads(),
  ]);
  return <QuotationsView quotations={quotations} products={products} customers={customers} leads={leads} hasCrmIdentity={!!user.crmUserId} />;
}
