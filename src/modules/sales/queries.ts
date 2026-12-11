import { eq, and, desc, asc, ilike, or, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  crmLeads,
  crmPipelines,
  crmPipelineStageHistory,
  crmLeadActivities,
  crmFollowUps,
  crmTasks,
  crmNotifications,
  crmUsers,
} from "@/db/crm-schema";

// ---------- Pipeline board ----------

export async function getPipelineBoard() {
  const rows = await db
    .select({
      leadId: crmLeads.id,
      leadNumber: crmLeads.leadNumber,
      name: crmLeads.name,
      companyName: crmLeads.companyName,
      phone: crmLeads.phone,
      estimatedValue: crmLeads.estimatedValue,
      stage: crmPipelines.stage,
      enteredStageAt: crmPipelines.enteredStageAt,
      assignedToName: crmUsers.name,
    })
    .from(crmPipelines)
    .innerJoin(crmLeads, eq(crmLeads.id, crmPipelines.leadId))
    .leftJoin(crmUsers, eq(crmUsers.id, crmLeads.assignedToId))
    .where(sql`${crmLeads.deletedAt} is null`)
    .orderBy(asc(crmPipelines.enteredStageAt));
  return rows;
}

export type PipelineCard = Awaited<ReturnType<typeof getPipelineBoard>>[number];

// ---------- Leads list ----------

export async function getLeads(filter?: { search?: string; status?: string }) {
  const conditions = [sql`${crmLeads.deletedAt} is null`];
  if (filter?.status) conditions.push(eq(crmLeads.status, filter.status as (typeof crmLeads.status)["_"]["data"]));
  if (filter?.search?.trim()) {
    const term = `%${filter.search.trim()}%`;
    conditions.push(or(ilike(crmLeads.name, term), ilike(crmLeads.phone, term), ilike(crmLeads.leadNumber, term))!);
  }

  return db
    .select({
      id: crmLeads.id,
      leadNumber: crmLeads.leadNumber,
      name: crmLeads.name,
      companyName: crmLeads.companyName,
      phone: crmLeads.phone,
      state: crmLeads.state,
      status: crmLeads.status,
      source: crmLeads.source,
      estimatedValue: crmLeads.estimatedValue,
      assignedToName: crmUsers.name,
      createdAt: crmLeads.createdAt,
    })
    .from(crmLeads)
    .leftJoin(crmUsers, eq(crmUsers.id, crmLeads.assignedToId))
    .where(and(...conditions))
    .orderBy(desc(crmLeads.createdAt))
    .limit(200);
}

export type LeadRow = Awaited<ReturnType<typeof getLeads>>[number];

// ---------- Lead detail ----------

export async function getLeadDetail(leadId: string) {
  const lead = (
    await db
      .select({ lead: crmLeads, assignedToName: crmUsers.name })
      .from(crmLeads)
      .leftJoin(crmUsers, eq(crmUsers.id, crmLeads.assignedToId))
      .where(eq(crmLeads.id, leadId))
  )[0];
  if (!lead) return null;

  const pipeline = (await db.select().from(crmPipelines).where(eq(crmPipelines.leadId, leadId)))[0] ?? null;

  const stageHistory = pipeline
    ? await db
        .select({ history: crmPipelineStageHistory, movedByName: crmUsers.name })
        .from(crmPipelineStageHistory)
        .leftJoin(crmUsers, eq(crmUsers.id, crmPipelineStageHistory.movedById))
        .where(eq(crmPipelineStageHistory.pipelineId, pipeline.id))
        .orderBy(desc(crmPipelineStageHistory.movedAt))
    : [];

  const activities = await db
    .select({ activity: crmLeadActivities, createdByName: crmUsers.name })
    .from(crmLeadActivities)
    .leftJoin(crmUsers, eq(crmUsers.id, crmLeadActivities.createdById))
    .where(eq(crmLeadActivities.leadId, leadId))
    .orderBy(desc(crmLeadActivities.createdAt));

  const followUps = await db
    .select({ followUp: crmFollowUps, assignedToName: crmUsers.name })
    .from(crmFollowUps)
    .leftJoin(crmUsers, eq(crmUsers.id, crmFollowUps.assignedToId))
    .where(eq(crmFollowUps.leadId, leadId))
    .orderBy(desc(crmFollowUps.dueAt));

  const tasks = await db
    .select({ task: crmTasks, assignedToName: crmUsers.name })
    .from(crmTasks)
    .leftJoin(crmUsers, eq(crmUsers.id, crmTasks.assignedToId))
    .where(eq(crmTasks.relatedLeadId, leadId))
    .orderBy(desc(crmTasks.createdAt));

  return { ...lead, pipeline, stageHistory, activities, followUps, tasks };
}

export type LeadDetail = NonNullable<Awaited<ReturnType<typeof getLeadDetail>>>;

// ---------- Notifications ----------

export async function getNotifications(crmUserId: string, limit = 20) {
  return db
    .select()
    .from(crmNotifications)
    .where(eq(crmNotifications.userId, crmUserId))
    .orderBy(desc(crmNotifications.createdAt))
    .limit(limit);
}

export async function getUnreadNotificationCount(crmUserId: string): Promise<number> {
  const result = await db
    .select({ n: sql<number>`count(*)` })
    .from(crmNotifications)
    .where(and(eq(crmNotifications.userId, crmUserId), eq(crmNotifications.isRead, false)));
  return Number(result[0]?.n ?? 0);
}
