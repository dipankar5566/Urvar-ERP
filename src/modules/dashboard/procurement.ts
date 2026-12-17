// "Procurement" dashboard section (unification roadmap Phase 5, Release 4) —
// gated on the "purchasing" capability (admin + store), same as sections.ts
// already lists it. Value received comes from `lots` (receivedDate, rate),
// scoped to PO-linked lots only (poLineId not null) and rate not null —
// AGENTS.md: a lot with no recorded rate is unknown cost, never zero, so it
// is simply excluded from the sum rather than silently undercounting it.
// Never sums `qty`/`receivedQty` across items — different items have
// different units (kg/ton/bag/...).
import { and, inArray, isNotNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { lots, purchaseOrders } from "@/db/schema";
import type { DateSpan } from "./period";

const OPEN_STATUSES = ["draft", "approved", "partially_received"] as const;

export async function getProcurementSummary(cur: DateSpan, prev: DateSpan, today: string) {
  const [byStatus, [counts], [valueRow]] = await Promise.all([
    db
      .select({ status: purchaseOrders.status, count: sql<string>`count(*)` })
      .from(purchaseOrders)
      .where(inArray(purchaseOrders.status, OPEN_STATUSES))
      .groupBy(purchaseOrders.status),
    db
      .select({
        draftsAwaitingApproval: sql<string>`count(*) filter (where ${purchaseOrders.status} = 'draft')`,
        overdueDeliveries: sql<string>`count(*) filter (where ${purchaseOrders.status} in ('approved', 'partially_received') and ${purchaseOrders.expectedDeliveryDate} is not null and ${purchaseOrders.expectedDeliveryDate} < ${today})`,
      })
      .from(purchaseOrders),
    db
      .select({
        valueCur: sql<string>`coalesce(sum(${lots.receivedQty} * ${lots.rate}) filter (where ${lots.receivedDate} between ${cur.from} and ${cur.to}), 0)`,
        valuePrev: sql<string>`coalesce(sum(${lots.receivedQty} * ${lots.rate}) filter (where ${lots.receivedDate} between ${prev.from} and ${prev.to}), 0)`,
      })
      .from(lots)
      .where(and(isNotNull(lots.poLineId), isNotNull(lots.rate))),
  ]);

  return {
    openByStatus: byStatus.map((r) => ({ status: r.status, count: Number(r.count) })),
    draftsAwaitingApproval: Number(counts.draftsAwaitingApproval),
    overdueDeliveries: Number(counts.overdueDeliveries),
    valueReceivedCur: Number(valueRow.valueCur),
    valueReceivedPrev: Number(valueRow.valuePrev),
  };
}
export type ProcurementSummary = Awaited<ReturnType<typeof getProcurementSummary>>;
