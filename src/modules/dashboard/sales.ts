// Admin-only "Sales & pipeline" dashboard section (unification roadmap
// Phase 5, Release 3). Reads crm.* tables directly via Drizzle, same style
// as src/modules/sales/queries.ts and financial-reports.ts — CRM's own RBAC
// is dropped on migration (src/lib/permissions.ts), so nothing here filters
// by assignedToId; every admin sees every lead/quotation/order.
import { and, notInArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { crmLeads, crmOrders, crmQuotations } from "@/db/crm-schema";
import { money } from "@/lib/accounting/money";
import { toInstantRange, type DateSpan } from "./period";

function bounds(span: DateSpan) {
  const { start, end } = toInstantRange(span);
  return { from: start.toISOString(), to: end.toISOString() };
}

const NOT_DELETED = sql`${crmLeads.deletedAt} is null`;

/** New leads, won leads, quotation value sent/accepted, and orders booked — one query per table, FILTERed by the current/previous period. */
export async function getSalesKpis(cur: DateSpan, prev: DateSpan) {
  const c = bounds(cur);
  const p = bounds(prev);

  const [[leadsRow], [quoteRow], [orderRow]] = await Promise.all([
    db
      .select({
        newLeadsCur: sql<string>`count(*) filter (where ${crmLeads.createdAt} between ${c.from} and ${c.to})`,
        newLeadsPrev: sql<string>`count(*) filter (where ${crmLeads.createdAt} between ${p.from} and ${p.to})`,
        wonLeadsCur: sql<string>`count(*) filter (where ${crmLeads.status} = 'WON' and ${crmLeads.convertedAt} between ${c.from} and ${c.to})`,
        wonLeadsPrev: sql<string>`count(*) filter (where ${crmLeads.status} = 'WON' and ${crmLeads.convertedAt} between ${p.from} and ${p.to})`,
      })
      .from(crmLeads)
      .where(NOT_DELETED),
    db
      .select({
        sentValueCur: sql<string>`coalesce(sum(${crmQuotations.totalAmount}) filter (where ${crmQuotations.sentAt} between ${c.from} and ${c.to}), 0)`,
        sentValuePrev: sql<string>`coalesce(sum(${crmQuotations.totalAmount}) filter (where ${crmQuotations.sentAt} between ${p.from} and ${p.to}), 0)`,
        acceptedValueCur: sql<string>`coalesce(sum(${crmQuotations.totalAmount}) filter (where ${crmQuotations.status} = 'ACCEPTED' and ${crmQuotations.respondedAt} between ${c.from} and ${c.to}), 0)`,
        acceptedValuePrev: sql<string>`coalesce(sum(${crmQuotations.totalAmount}) filter (where ${crmQuotations.status} = 'ACCEPTED' and ${crmQuotations.respondedAt} between ${p.from} and ${p.to}), 0)`,
      })
      .from(crmQuotations),
    db
      .select({
        bookedValueCur: sql<string>`coalesce(sum(${crmOrders.totalAmount}) filter (where ${crmOrders.status} != 'CANCELLED' and ${crmOrders.orderedAt} between ${c.from} and ${c.to}), 0)`,
        bookedValuePrev: sql<string>`coalesce(sum(${crmOrders.totalAmount}) filter (where ${crmOrders.status} != 'CANCELLED' and ${crmOrders.orderedAt} between ${p.from} and ${p.to}), 0)`,
        bookedCountCur: sql<string>`count(*) filter (where ${crmOrders.status} != 'CANCELLED' and ${crmOrders.orderedAt} between ${c.from} and ${c.to})`,
        bookedCountPrev: sql<string>`count(*) filter (where ${crmOrders.status} != 'CANCELLED' and ${crmOrders.orderedAt} between ${p.from} and ${p.to})`,
      })
      .from(crmOrders),
  ]);

  return {
    newLeadsCur: Number(leadsRow.newLeadsCur),
    newLeadsPrev: Number(leadsRow.newLeadsPrev),
    wonLeadsCur: Number(leadsRow.wonLeadsCur),
    wonLeadsPrev: Number(leadsRow.wonLeadsPrev),
    quotationsSentValueCur: money(quoteRow.sentValueCur),
    quotationsSentValuePrev: money(quoteRow.sentValuePrev),
    quotationsAcceptedValueCur: money(quoteRow.acceptedValueCur),
    quotationsAcceptedValuePrev: money(quoteRow.acceptedValuePrev),
    ordersBookedValueCur: money(orderRow.bookedValueCur),
    ordersBookedValuePrev: money(orderRow.bookedValuePrev),
    ordersBookedCountCur: Number(orderRow.bookedCountCur),
    ordersBookedCountPrev: Number(orderRow.bookedCountPrev),
  };
}

export type SalesKpis = Awaited<ReturnType<typeof getSalesKpis>>;

/** Open leads (not WON/LOST, not deleted) grouped by status, with their estimated value. */
export async function getOpenPipeline() {
  const rows = await db
    .select({
      status: crmLeads.status,
      count: sql<string>`count(*)`,
      value: sql<string>`coalesce(sum(${crmLeads.estimatedValue}), 0)`,
    })
    .from(crmLeads)
    .where(and(NOT_DELETED, notInArray(crmLeads.status, ["WON", "LOST"])))
    .groupBy(crmLeads.status);
  return rows.map((r) => ({ status: r.status, count: Number(r.count), value: money(r.value) }));
}
export type OpenPipelineRow = Awaited<ReturnType<typeof getOpenPipeline>>[number];

/** Daily booked order value (CANCELLED excluded) over a span, IST calendar days regardless of session timezone. */
export async function getOrderValueTrend(span: DateSpan) {
  const { from, to } = bounds(span);
  const dateExpr = sql`to_char(${crmOrders.orderedAt} at time zone 'Asia/Kolkata', 'YYYY-MM-DD')`;
  const rows = await db
    .select({
      date: sql<string>`${dateExpr}`,
      value: sql<string>`sum(${crmOrders.totalAmount})`,
    })
    .from(crmOrders)
    .where(sql`${crmOrders.status} != 'CANCELLED' and ${crmOrders.orderedAt} between ${from} and ${to}`)
    .groupBy(dateExpr)
    .orderBy(dateExpr);
  return rows.map((r) => ({ date: r.date, value: Number(r.value) }));
}
export type OrderValueTrendRow = Awaited<ReturnType<typeof getOrderValueTrend>>[number];
