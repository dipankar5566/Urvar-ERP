import { notFound } from "next/navigation";
import { and, asc, eq, isNull, ne, or } from "drizzle-orm";
import { db } from "@/db";
import { formulas, workflowTemplates, warehouses, users, items } from "@/db/schema";
import { requireUser } from "@/lib/session";
import { getOrderDetail } from "@/modules/production/queries";
import { getBedsWithAvailability, getOrderBedIds } from "@/modules/layout/queries";
import { OrderDetailView } from "./order-detail-view";

export default async function OrderDetailPage(props: PageProps<"/production/[id]">) {
  const user = await requireUser();
  const { id } = await props.params;
  const orderId = Number(id);
  const detail = await getOrderDetail(orderId);
  if (!detail) notFound();

  const bedOptions = await getBedsWithAvailability(orderId);
  const assignedBedIds = await getOrderBedIds(orderId);

  const productId = detail.order.productId;
  const editOptions = {
    formulas: await db
      .select({ id: formulas.id, name: formulas.name })
      .from(formulas)
      .where(and(eq(formulas.productId, productId), eq(formulas.active, true))),
    templates: await db
      .select({ id: workflowTemplates.id, name: workflowTemplates.name })
      .from(workflowTemplates)
      .where(
        and(
          eq(workflowTemplates.active, true),
          or(isNull(workflowTemplates.productId), eq(workflowTemplates.productId, productId))
        )
      ),
    warehouses: await db
      .select({ id: warehouses.id, name: warehouses.name })
      .from(warehouses)
      .where(eq(warehouses.active, true)),
    supervisors: await db
      .select({ id: users.id, name: users.name })
      .from(users)
      .where(eq(users.active, true))
      .orderBy(asc(users.name)),
  };
  const issuableItems = await db
    .select({ id: items.id, name: items.name, uom: items.uom })
    .from(items)
    .where(and(eq(items.active, true), ne(items.category, "finished_good")))
    .orderBy(asc(items.name));

  return (
    <OrderDetailView
      detail={detail}
      bedOptions={bedOptions}
      assignedBedIds={assignedBedIds}
      user={user}
      editOptions={editOptions}
      issuableItems={issuableItems}
    />
  );
}
