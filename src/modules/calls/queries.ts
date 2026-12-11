import { eq, desc } from "drizzle-orm";
import { db } from "@/db";
import { crmCalls, crmLeads, crmCustomers, crmUsers } from "@/db/crm-schema";

export async function getCalls() {
  return db
    .select({
      call: crmCalls,
      leadName: crmLeads.name,
      customerName: crmCustomers.name,
      userName: crmUsers.name,
    })
    .from(crmCalls)
    .leftJoin(crmLeads, eq(crmLeads.id, crmCalls.leadId))
    .leftJoin(crmCustomers, eq(crmCustomers.id, crmCalls.customerId))
    .leftJoin(crmUsers, eq(crmUsers.id, crmCalls.userId))
    .orderBy(desc(crmCalls.calledAt))
    .limit(300);
}

export type CallRow = Awaited<ReturnType<typeof getCalls>>[number];

export async function getCallsForLead(leadId: string) {
  return db
    .select({ call: crmCalls, userName: crmUsers.name })
    .from(crmCalls)
    .leftJoin(crmUsers, eq(crmUsers.id, crmCalls.userId))
    .where(eq(crmCalls.leadId, leadId))
    .orderBy(desc(crmCalls.calledAt));
}

export async function getCallsForCustomer(customerId: string) {
  return db
    .select({ call: crmCalls, userName: crmUsers.name })
    .from(crmCalls)
    .leftJoin(crmUsers, eq(crmUsers.id, crmCalls.userId))
    .where(eq(crmCalls.customerId, customerId))
    .orderBy(desc(crmCalls.calledAt));
}

export type CallForTarget = Awaited<ReturnType<typeof getCallsForLead>>[number];
