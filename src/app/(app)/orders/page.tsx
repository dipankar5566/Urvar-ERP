import { requireCapability } from "@/lib/session";
import { getOrders } from "@/modules/quotations/queries";
import { OrdersView } from "./orders-view";

export default async function OrdersPage() {
  await requireCapability("sales");
  const orders = await getOrders();
  return <OrdersView orders={orders} />;
}
