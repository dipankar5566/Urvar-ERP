import { and, eq, desc, gte, lte } from "drizzle-orm";
import { db } from "@/db";
import { crmQuotations, crmQuotationItems, crmProducts, crmLeads, crmCustomers, crmOrders, crmOrderItems, crmUsers } from "@/db/crm-schema";

export async function getQuotations(filter?: { status?: string }) {
  const conditions = [];
  if (filter?.status) conditions.push(eq(crmQuotations.status, filter.status as (typeof crmQuotations.status)["_"]["data"]));

  return db
    .select({
      id: crmQuotations.id,
      quotationNumber: crmQuotations.quotationNumber,
      status: crmQuotations.status,
      totalAmount: crmQuotations.totalAmount,
      sentAt: crmQuotations.sentAt,
      createdAt: crmQuotations.createdAt,
      leadName: crmLeads.name,
      customerName: crmCustomers.name,
      createdByName: crmUsers.name,
    })
    .from(crmQuotations)
    .leftJoin(crmLeads, eq(crmLeads.id, crmQuotations.leadId))
    .leftJoin(crmCustomers, eq(crmCustomers.id, crmQuotations.customerId))
    .leftJoin(crmUsers, eq(crmUsers.id, crmQuotations.createdById))
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(desc(crmQuotations.createdAt))
    .limit(300);
}

export type QuotationRow = Awaited<ReturnType<typeof getQuotations>>[number];

export async function getQuotationDetail(quotationId: string) {
  const quotation = (
    await db
      .select({
        quotation: crmQuotations,
        leadName: crmLeads.name,
        leadNumber: crmLeads.leadNumber,
        customerName: crmCustomers.name,
        customerNumber: crmCustomers.customerNumber,
        createdByName: crmUsers.name,
      })
      .from(crmQuotations)
      .leftJoin(crmLeads, eq(crmLeads.id, crmQuotations.leadId))
      .leftJoin(crmCustomers, eq(crmCustomers.id, crmQuotations.customerId))
      .leftJoin(crmUsers, eq(crmUsers.id, crmQuotations.createdById))
      .where(eq(crmQuotations.id, quotationId))
  )[0];
  if (!quotation) return null;

  const items = await db
    .select({ item: crmQuotationItems, product: crmProducts })
    .from(crmQuotationItems)
    .innerJoin(crmProducts, eq(crmProducts.id, crmQuotationItems.productId))
    .where(eq(crmQuotationItems.quotationId, quotationId));

  const order = (await db.select().from(crmOrders).where(eq(crmOrders.quotationId, quotationId)))[0] ?? null;

  return { ...quotation, items, order };
}

export type QuotationDetail = NonNullable<Awaited<ReturnType<typeof getQuotationDetail>>>;

// ---------- Orders ----------

export async function getOrders(filter?: { status?: string; from?: string; to?: string }) {
  const conditions = [];
  if (filter?.status) conditions.push(eq(crmOrders.status, filter.status as (typeof crmOrders.status)["_"]["data"]));
  if (filter?.from) conditions.push(gte(crmOrders.orderedAt, filter.from));
  if (filter?.to) conditions.push(lte(crmOrders.orderedAt, filter.to));

  return db
    .select({
      id: crmOrders.id,
      orderNumber: crmOrders.orderNumber,
      status: crmOrders.status,
      paymentStatus: crmOrders.paymentStatus,
      totalAmount: crmOrders.totalAmount,
      state: crmOrders.state,
      district: crmOrders.district,
      orderedAt: crmOrders.orderedAt,
      customerName: crmCustomers.name,
      customerNumber: crmCustomers.customerNumber,
    })
    .from(crmOrders)
    .innerJoin(crmCustomers, eq(crmCustomers.id, crmOrders.customerId))
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(desc(crmOrders.orderedAt))
    .limit(300);
}

export type OrderRow = Awaited<ReturnType<typeof getOrders>>[number];

export async function getOrderDetail(orderId: string) {
  const order = (
    await db
      .select({
        order: crmOrders,
        customerName: crmCustomers.name,
        customerNumber: crmCustomers.customerNumber,
        quotationNumber: crmQuotations.quotationNumber,
      })
      .from(crmOrders)
      .innerJoin(crmCustomers, eq(crmCustomers.id, crmOrders.customerId))
      .leftJoin(crmQuotations, eq(crmQuotations.id, crmOrders.quotationId))
      .where(eq(crmOrders.id, orderId))
  )[0];
  if (!order) return null;

  const items = await db.select().from(crmOrderItems).where(eq(crmOrderItems.orderId, orderId)).orderBy(crmOrderItems.lineNumber);

  return { ...order, items };
}

export type OrderDetail = NonNullable<Awaited<ReturnType<typeof getOrderDetail>>>;

export async function getActiveProducts() {
  return db.select().from(crmProducts).where(eq(crmProducts.isActive, true)).orderBy(crmProducts.name);
}
