import { requireCapability } from "@/lib/session";
import { getOrders } from "@/modules/quotations/queries";
import { toInstantRange } from "@/modules/dashboard/period";
import { OrdersView } from "./orders-view";

export default async function OrdersPage(props: PageProps<"/orders">) {
  await requireCapability("sales");
  const sp = await props.searchParams;
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
  const status = one(sp.status);
  const from = one(sp.from);
  const to = one(sp.to);
  // from/to are plain YYYY-MM-DD dates off the dashboard's drill-down links —
  // toInstantRange() turns the "to" day into its full IST end-of-day instant
  // so the filtered row count matches the card's own period exactly.
  const instants = from && to ? toInstantRange({ from, to }) : undefined;
  const orders = await getOrders({ status, from: instants?.start.toISOString(), to: instants?.end.toISOString() });
  return <OrdersView orders={orders} activeFilter={{ status, from, to }} />;
}
