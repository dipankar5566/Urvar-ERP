import { eq, desc, and, isNull } from "drizzle-orm";
import { db } from "@/db";
import { crmFieldVisits, crmLeads, crmCustomers, crmUsers } from "@/db/crm-schema";

export async function getOpenFieldVisit(crmUserId: string) {
  return (
    await db
      .select()
      .from(crmFieldVisits)
      .where(and(eq(crmFieldVisits.userId, crmUserId), isNull(crmFieldVisits.checkOutAt)))
  )[0] ?? null;
}

export async function getFieldVisits() {
  return db
    .select({
      visit: crmFieldVisits,
      leadName: crmLeads.name,
      customerName: crmCustomers.name,
      userName: crmUsers.name,
    })
    .from(crmFieldVisits)
    .leftJoin(crmLeads, eq(crmLeads.id, crmFieldVisits.leadId))
    .leftJoin(crmCustomers, eq(crmCustomers.id, crmFieldVisits.customerId))
    .leftJoin(crmUsers, eq(crmUsers.id, crmFieldVisits.userId))
    .orderBy(desc(crmFieldVisits.checkInAt))
    .limit(200);
}

export type FieldVisitRow = Awaited<ReturnType<typeof getFieldVisits>>[number];
