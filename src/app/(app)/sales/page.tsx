import { requireCapability } from "@/lib/session";
import { getPipelineBoard, getLeads, getNotifications, getUnreadNotificationCount } from "@/modules/sales/queries";
import { getSalesProductsWithLink, getErpProductOptions } from "@/modules/sales/product-queries";
import { SalesView } from "./sales-view";

export default async function SalesPage(props: PageProps<"/sales">) {
  const user = await requireCapability("sales");
  const sp = await props.searchParams;
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
  const initialTab = one(sp.tab) ?? "pipeline";
  const status = one(sp.status);

  const [board, leads, notifications, unreadCount, salesProducts, erpProducts] = await Promise.all([
    getPipelineBoard(),
    getLeads(status ? { status } : undefined),
    user.crmUserId ? getNotifications(user.crmUserId) : Promise.resolve([]),
    user.crmUserId ? getUnreadNotificationCount(user.crmUserId) : Promise.resolve(0),
    getSalesProductsWithLink(),
    getErpProductOptions(),
  ]);

  return (
    <SalesView
      board={board}
      leads={leads}
      notifications={notifications}
      unreadCount={unreadCount}
      hasCrmIdentity={!!user.crmUserId}
      initialTab={initialTab}
      salesProducts={salesProducts}
      erpProducts={erpProducts}
    />
  );
}
