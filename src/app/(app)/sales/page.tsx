import { requireCapability } from "@/lib/session";
import { getPipelineBoard, getLeads, getNotifications, getUnreadNotificationCount } from "@/modules/sales/queries";
import { SalesView } from "./sales-view";

export default async function SalesPage() {
  const user = await requireCapability("sales");

  const [board, leads, notifications, unreadCount] = await Promise.all([
    getPipelineBoard(),
    getLeads(),
    user.crmUserId ? getNotifications(user.crmUserId) : Promise.resolve([]),
    user.crmUserId ? getUnreadNotificationCount(user.crmUserId) : Promise.resolve(0),
  ]);

  return <SalesView board={board} leads={leads} notifications={notifications} unreadCount={unreadCount} hasCrmIdentity={!!user.crmUserId} />;
}
