// Admin-only "Sales & pipeline" dashboard section (unification roadmap
// Phase 5, Release 3). Reads crm.* tables directly via Drizzle, same style
// as src/modules/sales/queries.ts and financial-reports.ts — CRM's own RBAC
// is dropped on migration (src/lib/permissions.ts), so nothing here filters
// by assignedToId; every admin sees every lead/quotation/order.
import { and, desc, eq, notInArray, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  crmCustomers,
  crmLeads,
  crmOrderItems,
  crmOrders,
  crmProducts,
  crmQuotations,
  crmSalesInvoices,
} from "@/db/crm-schema";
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

/**
 * Activity counts for the sales funnel over one span. These are event counts
 * inside the period (leads created, quotations sent, orders booked, invoices
 * posted, orders delivered), not one cohort followed end to end — a step can
 * legitimately exceed the one before it.
 */
export async function getSalesFunnel(span: DateSpan) {
  const { from, to } = bounds(span);
  const [[leads], [quotes], [booked], [invoiced], [delivered]] = await Promise.all([
    db.select({ n: sql<string>`count(*)` }).from(crmLeads).where(sql`${NOT_DELETED} and ${crmLeads.createdAt} between ${from} and ${to}`),
    db.select({ n: sql<string>`count(*)` }).from(crmQuotations).where(sql`${crmQuotations.sentAt} between ${from} and ${to}`),
    db.select({ n: sql<string>`count(*)` }).from(crmOrders).where(sql`${crmOrders.status} != 'CANCELLED' and ${crmOrders.orderedAt} between ${from} and ${to}`),
    db
      .select({ n: sql<string>`count(*)` })
      .from(crmSalesInvoices)
      .where(sql`${crmSalesInvoices.status} in ('POSTED', 'PARTIALLY_PAID', 'PAID') and ${crmSalesInvoices.invoiceDate} between ${from} and ${to}`),
    db.select({ n: sql<string>`count(*)` }).from(crmOrders).where(sql`${crmOrders.status} = 'DELIVERED' and ${crmOrders.deliveredAt} between ${from} and ${to}`),
  ]);
  return {
    leads: Number(leads.n),
    quotationsSent: Number(quotes.n),
    ordersBooked: Number(booked.n),
    invoiced: Number(invoiced.n),
    delivered: Number(delivered.n),
  };
}
export type SalesFunnel = Awaited<ReturnType<typeof getSalesFunnel>>;

/** Top customers by booked order value (CANCELLED excluded) in a span. */
export async function getTopCustomers(span: DateSpan, limit = 5) {
  const { from, to } = bounds(span);
  const total = sql<string>`sum(${crmOrders.totalAmount})`;
  const rows = await db
    .select({ id: crmCustomers.id, name: crmCustomers.name, value: total })
    .from(crmOrders)
    .innerJoin(crmCustomers, eq(crmCustomers.id, crmOrders.customerId))
    .where(sql`${crmOrders.status} != 'CANCELLED' and ${crmOrders.orderedAt} between ${from} and ${to}`)
    .groupBy(crmCustomers.id, crmCustomers.name)
    .orderBy(desc(total))
    .limit(limit);
  return rows.map((r) => ({ id: r.id, name: r.name, value: Number(r.value) }));
}

/** Top products by booked line value (money, never quantity — SKUs have different units). */
export async function getTopProducts(span: DateSpan, limit = 5) {
  const { from, to } = bounds(span);
  const label = sql<string>`coalesce(${crmProducts.name}, ${crmOrderItems.description})`;
  const total = sql<string>`sum(${crmOrderItems.lineTotal})`;
  const rows = await db
    .select({ name: label, value: total })
    .from(crmOrderItems)
    .innerJoin(crmOrders, eq(crmOrders.id, crmOrderItems.orderId))
    .leftJoin(crmProducts, eq(crmProducts.id, crmOrderItems.productId))
    .where(sql`${crmOrders.status} != 'CANCELLED' and ${crmOrders.orderedAt} between ${from} and ${to}`)
    .groupBy(label)
    .orderBy(desc(total))
    .limit(limit);
  return rows.map((r) => ({ name: r.name, value: Number(r.value) }));
}
