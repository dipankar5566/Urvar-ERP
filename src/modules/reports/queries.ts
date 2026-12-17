// Phase 3e (unification roadmap) — sales reports. Mirrors D:\urvar-crm's own
// src/lib/reports.ts, scoped down: CRM's RBAC splits report visibility by
// territory/own/all; ERP has none of that (the plan's own standing decision
// is that every "sales" user is an admin), so every query here always sees
// everything — no scopedWhere, no territory joins.
import { and, count, desc, eq, gte, inArray, isNull, lte, sum } from "drizzle-orm";
import { db } from "@/db";
import { crmLeads, crmOrders, crmQuotations, crmQuotationItems, crmProducts, crmUsers, crmCustomers } from "@/db/crm-schema";
import { users } from "@/db/schema";
import { localDateISO } from "@/lib/dates";
import { addDays, toInstantRange } from "@/modules/dashboard/period";

export type ReportFilters = { from: string; to: string; state: string | null; repId: string | null };

/** `from`/`to` are `YYYY-MM-DD` date-only strings off an `<input type="date">`
 * (or a dashboard drill-down link). `toInstantRange()` — the same function
 * the dashboard's own date-range filter uses — turns them into IST
 * start/end-of-day instants, so a report's totals match the dashboard card
 * that linked to it exactly. (Previously this pinned UTC calendar-day
 * boundaries instead, which could be off by the IST offset from what the
 * dashboard period actually covers.) */
export function parseReportFilters(params: { from?: string; to?: string; state?: string; repId?: string }): ReportFilters {
  const today = localDateISO();
  const from = params.from || addDays(today, -30);
  const to = params.to || today;
  const { start, end } = toInstantRange({ from, to });
  return {
    from: start.toISOString(),
    to: end.toISOString(),
    state: params.state || null,
    repId: params.repId || null,
  };
}

async function repNameMap(ids: (string | null)[]): Promise<Map<string, string>> {
  const unique = [...new Set(ids.filter((id): id is string => !!id))];
  if (unique.length === 0) return new Map();
  const reps = await db.select({ id: crmUsers.id, name: crmUsers.name }).from(crmUsers).where(inArray(crmUsers.id, unique));
  return new Map(reps.map((r) => [r.id, r.name]));
}

export async function getLeadsReport(filters: ReportFilters) {
  const clauses = [isNull(crmLeads.deletedAt), gte(crmLeads.createdAt, filters.from), lte(crmLeads.createdAt, filters.to)];
  if (filters.state) clauses.push(eq(crmLeads.state, filters.state));
  if (filters.repId) clauses.push(filters.repId === "UNASSIGNED" ? isNull(crmLeads.assignedToId) : eq(crmLeads.assignedToId, filters.repId));
  const where = and(...clauses);

  const [byStatus, totalRow, leads] = await Promise.all([
    db.select({ status: crmLeads.status, count: count() }).from(crmLeads).where(where).groupBy(crmLeads.status),
    db.select({ count: count(), totalValue: sum(crmLeads.estimatedValue) }).from(crmLeads).where(where),
    db
      .select({
        leadNumber: crmLeads.leadNumber,
        name: crmLeads.name,
        companyName: crmLeads.companyName,
        phone: crmLeads.phone,
        state: crmLeads.state,
        district: crmLeads.district,
        source: crmLeads.source,
        status: crmLeads.status,
        estimatedValue: crmLeads.estimatedValue,
        createdAt: crmLeads.createdAt,
        assignedToId: crmLeads.assignedToId,
      })
      .from(crmLeads)
      .where(where)
      .orderBy(desc(crmLeads.createdAt))
      .limit(1000),
  ]);

  const repMap = await repNameMap(leads.map((l) => l.assignedToId));
  return {
    byStatus,
    totalCount: totalRow[0]?.count ?? 0,
    totalValue: Number(totalRow[0]?.totalValue ?? 0),
    leads: leads.map((l) => ({ ...l, assignedToName: l.assignedToId ? repMap.get(l.assignedToId) ?? "Unknown" : "Unassigned" })),
  };
}

export async function getOrdersReport(filters: ReportFilters) {
  const clauses = [gte(crmOrders.orderedAt, filters.from), lte(crmOrders.orderedAt, filters.to)];
  if (filters.state) clauses.push(eq(crmOrders.state, filters.state));
  const where = and(...clauses);

  const [byState, byStatus, totalRow, orders] = await Promise.all([
    db.select({ state: crmOrders.state, totalValue: sum(crmOrders.totalAmount), count: count() }).from(crmOrders).where(where).groupBy(crmOrders.state),
    db.select({ status: crmOrders.status, count: count() }).from(crmOrders).where(where).groupBy(crmOrders.status),
    db.select({ count: count(), totalValue: sum(crmOrders.totalAmount) }).from(crmOrders).where(where),
    db
      .select({
        orderNumber: crmOrders.orderNumber,
        state: crmOrders.state,
        district: crmOrders.district,
        status: crmOrders.status,
        paymentStatus: crmOrders.paymentStatus,
        totalAmount: crmOrders.totalAmount,
        orderedAt: crmOrders.orderedAt,
        customerName: crmCustomers.name,
        customerNumber: crmCustomers.customerNumber,
      })
      .from(crmOrders)
      .innerJoin(crmCustomers, eq(crmCustomers.id, crmOrders.customerId))
      .where(where)
      .orderBy(desc(crmOrders.orderedAt))
      .limit(1000),
  ]);

  return {
    byState: byState.map((r) => ({ state: r.state, totalValue: Number(r.totalValue ?? 0), count: r.count })),
    byStatus,
    totalCount: totalRow[0]?.count ?? 0,
    totalValue: Number(totalRow[0]?.totalValue ?? 0),
    orders,
  };
}

export async function getQuotationsReport(filters: ReportFilters) {
  const where = and(gte(crmQuotations.createdAt, filters.from), lte(crmQuotations.createdAt, filters.to));

  const [byStatus, topProductRows, quotations] = await Promise.all([
    db.select({ status: crmQuotations.status, count: count(), totalValue: sum(crmQuotations.totalAmount) }).from(crmQuotations).where(where).groupBy(crmQuotations.status),
    db
      .select({ productId: crmQuotationItems.productId, totalValue: sum(crmQuotationItems.lineTotal), totalQuantity: sum(crmQuotationItems.quantity) })
      .from(crmQuotationItems)
      .innerJoin(crmQuotations, eq(crmQuotations.id, crmQuotationItems.quotationId))
      .where(where)
      .groupBy(crmQuotationItems.productId)
      .orderBy(desc(sum(crmQuotationItems.lineTotal)))
      .limit(10),
    db
      .select({
        quotationNumber: crmQuotations.quotationNumber,
        status: crmQuotations.status,
        totalAmount: crmQuotations.totalAmount,
        createdAt: crmQuotations.createdAt,
        leadName: crmLeads.name,
        customerName: crmCustomers.name,
        createdByName: crmUsers.name,
      })
      .from(crmQuotations)
      .leftJoin(crmLeads, eq(crmLeads.id, crmQuotations.leadId))
      .leftJoin(crmCustomers, eq(crmCustomers.id, crmQuotations.customerId))
      .leftJoin(crmUsers, eq(crmUsers.id, crmQuotations.createdById))
      .where(where)
      .orderBy(desc(crmQuotations.createdAt))
      .limit(1000),
  ]);

  const productIds = topProductRows.map((p) => p.productId);
  const products = productIds.length ? await db.select({ id: crmProducts.id, name: crmProducts.name }).from(crmProducts).where(inArray(crmProducts.id, productIds)) : [];
  const productMap = new Map(products.map((p) => [p.id, p.name]));

  return {
    byStatus: byStatus.map((r) => ({ status: r.status, count: r.count, totalValue: Number(r.totalValue ?? 0) })),
    totalValue: byStatus.reduce((sum2, r) => sum2 + Number(r.totalValue ?? 0), 0),
    topProducts: topProductRows.map((p) => ({ productName: productMap.get(p.productId) ?? "Unknown", totalValue: Number(p.totalValue ?? 0), totalQuantity: Number(p.totalQuantity ?? 0) })),
    quotations,
  };
}

/** Leads created, and leads won, per assigned rep in range — derived purely
 * from actual lead assignments (same as CRM's own version), not from the
 * admin user list, so a rep with zero activity in range doesn't clutter it. */
export async function getRepLeaderboard(filters: ReportFilters) {
  const clauses = [isNull(crmLeads.deletedAt), gte(crmLeads.createdAt, filters.from), lte(crmLeads.createdAt, filters.to)];
  if (filters.state) clauses.push(eq(crmLeads.state, filters.state));
  const where = and(...clauses);

  const [totals, won] = await Promise.all([
    db.select({ assignedToId: crmLeads.assignedToId, count: count() }).from(crmLeads).where(where).groupBy(crmLeads.assignedToId),
    db.select({ assignedToId: crmLeads.assignedToId, count: count() }).from(crmLeads).where(and(where, eq(crmLeads.status, "WON"))).groupBy(crmLeads.assignedToId),
  ]);

  const wonMap = new Map(won.map((w) => [w.assignedToId, w.count]));
  const repIds = totals.map((t) => t.assignedToId).filter((id): id is string => !!id);
  const repMap = await repNameMap(repIds);

  return totals
    .filter((t) => t.assignedToId)
    .map((t) => ({
      repId: t.assignedToId as string,
      repName: repMap.get(t.assignedToId as string) ?? "Unknown",
      totalLeads: t.count,
      wonLeads: wonMap.get(t.assignedToId) ?? 0,
    }))
    .sort((a, b) => b.wonLeads - a.wonLeads);
}

/** Options for the "Rep" filter dropdown — every admin with a CRM identity,
 * same set the reminder-cron's stale-lead escalation already notifies. */
export async function getRepOptions() {
  return db
    .select({ id: crmUsers.id, name: crmUsers.name })
    .from(users)
    .innerJoin(crmUsers, eq(users.crmUserId, crmUsers.id))
    .where(eq(users.role, "admin"))
    .orderBy(crmUsers.name);
}

/** Options for the "State" filter dropdown — distinct states actually
 * present in lead data, rather than a hardcoded Indian-states list. */
export async function getStateOptions(): Promise<string[]> {
  const rows = await db.selectDistinct({ state: crmLeads.state }).from(crmLeads).orderBy(crmLeads.state);
  return rows.map((r) => r.state);
}
