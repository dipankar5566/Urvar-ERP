// Supervisor "My Tasks" — everything due on the floor today, derived on read
// (no task table): active stages from order_stages, and bed maintenance due
// dates from getBedLayout(), the same computation the site map uses.
// Scoped to orders the user supervises; admins see every order.

import { and, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { productionOrders, orderStages, products, orderBeds, beds } from "@/db/schema";
import { getBedLayout } from "@/modules/layout/queries";
import { MAINTENANCE_TASK_TYPES } from "@/modules/layout/types";
import type { SessionUser } from "@/lib/session";

export async function getMyTasks(user: SessionUser) {
  const orders = await db
    .select({
      id: productionOrders.id,
      orderNo: productionOrders.orderNo,
      productName: products.name,
    })
    .from(productionOrders)
    .innerJoin(products, eq(productionOrders.productId, products.id))
    .where(
      and(
        eq(productionOrders.status, "in_progress"),
        user.role === "admin" ? undefined : eq(productionOrders.supervisorId, user.id)
      )
    );
  const orderById = new Map(orders.map((o) => [o.id, o]));
  const orderIds = [...orderById.keys()];
  if (orderIds.length === 0) return { stages: [], maintenance: [] };

  // Local midnight on this server — "today" for readings and due dates.
  const now = new Date();
  const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const endOfDay = startOfDay + 86_400_000;

  const stageRows = await db
    .select({
      id: orderStages.id,
      orderId: orderStages.orderId,
      name: orderStages.name,
      seq: orderStages.seq,
      requiresReadings: orderStages.requiresReadings,
      // Correlated on the literal "order_stages.id": in a join-less select
      // Drizzle renders ${orderStages.id} unqualified, and a bare "id" inside
      // the subquery would bind to stage_readings.id instead.
      readingCount: sql<number>`(SELECT count(*) FROM stage_readings sr WHERE sr.order_stage_id = order_stages.id)`.mapWith(Number),
      // Epoch ms straight from Postgres: a raw timestamptz subquery comes back
      // from node-postgres as a Date, not the string parseStoredDate expects.
      lastReadingMs: sql<number | null>`(SELECT extract(epoch FROM max(sr.recorded_at)) * 1000 FROM stage_readings sr WHERE sr.order_stage_id = order_stages.id)`.mapWith((v) => (v === null ? null : Number(v))),
    })
    .from(orderStages)
    .where(and(inArray(orderStages.orderId, orderIds), eq(orderStages.status, "in_progress")));

  const bedRows = await db
    .select({ orderId: orderBeds.orderId, id: beds.id, code: beds.code })
    .from(orderBeds)
    .innerJoin(beds, eq(orderBeds.bedId, beds.id))
    .where(inArray(orderBeds.orderId, orderIds));

  const stages = stageRows
    .map((s) => {
      const order = orderById.get(s.orderId)!;
      const lastMs = s.lastReadingMs;
      return {
        ...s,
        orderNo: order.orderNo,
        productName: order.productName,
        readingToday: lastMs !== null && lastMs >= startOfDay,
        beds: bedRows.filter((b) => b.orderId === s.orderId).map((b) => ({ id: b.id, code: b.code })),
      };
    })
    // Stages still owing today's reading first.
    .sort(
      (a, b) =>
        Number(b.requiresReadings && !b.readingToday) - Number(a.requiresReadings && !a.readingToday) ||
        a.orderId - b.orderId
    );

  const layout = await getBedLayout();
  const maintenance = layout.beds
    .filter((b) => b.occupant && orderById.has(b.occupant.orderId))
    .flatMap((b) =>
      MAINTENANCE_TASK_TYPES.map((task) => {
        const m = b.occupant!.maintenance[task];
        return {
          bedId: b.id,
          bedCode: b.code,
          orderNo: b.occupant!.orderNo,
          task,
          nextDueAt: m.nextDueAt,
          overdue: m.overdue,
          dueMs: new Date(m.nextDueAt).getTime(),
        };
      })
    )
    .filter((t) => t.overdue || t.dueMs < endOfDay)
    .sort((a, b) => a.dueMs - b.dueMs);

  return { stages, maintenance };
}

export type MyTasks = Awaited<ReturnType<typeof getMyTasks>>;
