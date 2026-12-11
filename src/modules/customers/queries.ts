import { eq, and, desc, ilike, or, isNull } from "drizzle-orm";
import { db } from "@/db";
import { crmCustomers, crmUsers, crmLeads } from "@/db/crm-schema";

export async function getCustomers(filter?: { search?: string; dealerTier?: string }) {
  const conditions = [isNull(crmCustomers.deletedAt)];
  if (filter?.dealerTier) conditions.push(eq(crmCustomers.dealerTier, filter.dealerTier as (typeof crmCustomers.dealerTier)["_"]["data"]));
  if (filter?.search?.trim()) {
    const term = `%${filter.search.trim()}%`;
    conditions.push(
      or(ilike(crmCustomers.name, term), ilike(crmCustomers.phone, term), ilike(crmCustomers.customerNumber, term))!
    );
  }

  return db
    .select({
      id: crmCustomers.id,
      customerNumber: crmCustomers.customerNumber,
      name: crmCustomers.name,
      companyName: crmCustomers.companyName,
      phone: crmCustomers.phone,
      state: crmCustomers.state,
      district: crmCustomers.district,
      customerType: crmCustomers.customerType,
      dealerTier: crmCustomers.dealerTier,
      outstandingAmount: crmCustomers.outstandingAmount,
      assignedToName: crmUsers.name,
      createdAt: crmCustomers.createdAt,
    })
    .from(crmCustomers)
    .leftJoin(crmUsers, eq(crmUsers.id, crmCustomers.assignedToId))
    .where(and(...conditions))
    .orderBy(desc(crmCustomers.createdAt))
    .limit(300);
}

export type CustomerRow = Awaited<ReturnType<typeof getCustomers>>[number];

export async function getCustomerDetail(customerId: string) {
  const row = (
    await db
      .select({ customer: crmCustomers, assignedToName: crmUsers.name })
      .from(crmCustomers)
      .leftJoin(crmUsers, eq(crmUsers.id, crmCustomers.assignedToId))
      .where(eq(crmCustomers.id, customerId))
  )[0];
  if (!row) return null;

  const sourceLead = row.customer.sourceLeadId
    ? (await db.select({ leadNumber: crmLeads.leadNumber }).from(crmLeads).where(eq(crmLeads.id, row.customer.sourceLeadId)))[0]
    : null;

  return { ...row, sourceLeadNumber: sourceLead?.leadNumber ?? null };
}

export type CustomerDetail = NonNullable<Awaited<ReturnType<typeof getCustomerDetail>>>;
