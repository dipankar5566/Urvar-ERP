"use server";

import { randomUUID } from "crypto";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { eq, and } from "drizzle-orm";
import { db, type Tx } from "@/db";
import {
  crmPipelines,
  crmPipelineStageHistory,
  crmLeadActivities,
  crmFollowUps,
  crmTasks,
  crmNotifications,
} from "@/db/crm-schema";
import { requireCapability } from "@/lib/session";
import { atomic, writeAudit } from "@/lib/ledger";
import { PIPELINE_STAGES } from "@/modules/sales/types";
import type { ActionResult } from "@/modules/masters/actions";

function fail(e: unknown): ActionResult {
  return { ok: false, error: e instanceof Error ? e.message : "Something went wrong" };
}

// Every mutation here needs the acting ERP user mapped to a crm."User" row
// (Phase 3a) so activities/history can attribute a real person. An ERP-native
// admin created before that mapping runs (or never run as part of Phase 3a)
// has no crmUserId yet — fail clearly rather than writing a null/garbage id.
async function requireCrmIdentity() {
  const user = await requireCapability("sales");
  if (!user.crmUserId) {
    throw new Error("Your account isn't linked to a CRM identity yet — ask an admin to run the Phase 3a user migration");
  }
  return { ...user, crmUserId: user.crmUserId };
}

const stageSchema = z.enum(PIPELINE_STAGES);

export async function moveLeadStage(leadId: string, toStage: string): Promise<ActionResult> {
  try {
    const user = await requireCrmIdentity();
    const stage = stageSchema.parse(toStage);

    await atomic(async (tx: Tx) => {
      const pipeline = (await tx.select().from(crmPipelines).where(eq(crmPipelines.leadId, leadId)))[0];
      if (!pipeline) throw new Error("This lead has no pipeline row");
      const fromStage = pipeline.stage;
      if (fromStage === stage) return;

      const now = new Date().toISOString();
      await tx
        .update(crmPipelines)
        .set({ stage, enteredStageAt: now, updatedAt: now })
        .where(eq(crmPipelines.id, pipeline.id));

      await tx.insert(crmPipelineStageHistory).values({
        id: randomUUID(),
        pipelineId: pipeline.id,
        fromStage,
        toStage: stage,
        movedById: user.crmUserId,
        movedAt: now,
      });

      await tx.insert(crmLeadActivities).values({
        id: randomUUID(),
        leadId,
        type: "STAGE_CHANGE",
        description: `Stage moved from ${fromStage} to ${stage}`,
        createdById: user.crmUserId,
        createdAt: now,
      });

      await writeAudit(tx, {
        actorId: user.id,
        action: "sales.move_lead_stage",
        entity: "crm.Pipeline",
        before: { leadId, stage: fromStage },
        after: { leadId, stage },
      });
    });

    revalidatePath("/sales");
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

const noteSchema = z.object({ leadId: z.string().trim().min(1), note: z.string().trim().min(1, "Note cannot be empty") });

export async function addLeadNote(formData: FormData): Promise<ActionResult> {
  try {
    const user = await requireCrmIdentity();
    const data = noteSchema.parse(Object.fromEntries(formData));

    await atomic(async (tx: Tx) => {
      await tx.insert(crmLeadActivities).values({
        id: randomUUID(),
        leadId: data.leadId,
        type: "NOTE",
        description: data.note,
        createdById: user.crmUserId,
        createdAt: new Date().toISOString(),
      });
      await writeAudit(tx, { actorId: user.id, action: "sales.add_lead_note", entity: "crm.LeadActivity", after: data });
    });

    revalidatePath(`/sales/${data.leadId}`);
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

const followUpSchema = z.object({
  leadId: z.string().trim().min(1),
  dueAt: z.string().trim().min(1, "Due date is required"),
  priority: z.enum(["LOW", "MEDIUM", "HIGH"]).default("MEDIUM"),
  notes: z.string().trim().optional(),
});

export async function createFollowUp(formData: FormData): Promise<ActionResult> {
  try {
    const user = await requireCrmIdentity();
    const raw = Object.fromEntries(formData);
    if (raw.notes === "") delete raw.notes;
    const data = followUpSchema.parse(raw);

    await atomic(async (tx: Tx) => {
      await tx.insert(crmFollowUps).values({
        id: randomUUID(),
        leadId: data.leadId,
        assignedToId: user.crmUserId,
        dueAt: new Date(data.dueAt).toISOString(),
        priority: data.priority,
        status: "PENDING",
        notes: data.notes ?? null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      });
      await writeAudit(tx, { actorId: user.id, action: "sales.create_followup", entity: "crm.FollowUp", after: data });
    });

    revalidatePath(`/sales/${data.leadId}`);
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

export async function completeFollowUp(followUpId: string, leadId: string): Promise<ActionResult> {
  try {
    const user = await requireCrmIdentity();
    await atomic(async (tx: Tx) => {
      await tx
        .update(crmFollowUps)
        .set({ status: "COMPLETED", completedAt: new Date().toISOString(), updatedAt: new Date().toISOString() })
        .where(eq(crmFollowUps.id, followUpId));
      await writeAudit(tx, { actorId: user.id, action: "sales.complete_followup", entity: "crm.FollowUp", after: { followUpId } });
    });
    revalidatePath(`/sales/${leadId}`);
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

const taskSchema = z.object({
  leadId: z.string().trim().min(1),
  title: z.string().trim().min(1, "Title is required"),
  dueAt: z.string().trim().optional(),
  priority: z.enum(["LOW", "MEDIUM", "HIGH"]).default("MEDIUM"),
});

export async function createTask(formData: FormData): Promise<ActionResult> {
  try {
    const user = await requireCrmIdentity();
    const raw = Object.fromEntries(formData);
    if (raw.dueAt === "") delete raw.dueAt;
    const data = taskSchema.parse(raw);

    await atomic(async (tx: Tx) => {
      await tx.insert(crmTasks).values({
        id: randomUUID(),
        title: data.title,
        assignedToId: user.crmUserId,
        assignedById: user.crmUserId,
        relatedLeadId: data.leadId,
        dueAt: data.dueAt ? new Date(data.dueAt).toISOString() : null,
        priority: data.priority,
        status: "OPEN",
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      });
      await tx.insert(crmLeadActivities).values({
        id: randomUUID(),
        leadId: data.leadId,
        type: "TASK_CREATED",
        description: `Task created: ${data.title}`,
        createdById: user.crmUserId,
        createdAt: new Date().toISOString(),
      });
      await writeAudit(tx, { actorId: user.id, action: "sales.create_task", entity: "crm.Task", after: data });
    });

    revalidatePath(`/sales/${data.leadId}`);
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

export async function completeTask(taskId: string, leadId: string): Promise<ActionResult> {
  try {
    const user = await requireCrmIdentity();
    await atomic(async (tx: Tx) => {
      await tx
        .update(crmTasks)
        .set({ status: "DONE", completedAt: new Date().toISOString(), updatedAt: new Date().toISOString() })
        .where(eq(crmTasks.id, taskId));
      await writeAudit(tx, { actorId: user.id, action: "sales.complete_task", entity: "crm.Task", after: { taskId } });
    });
    revalidatePath(`/sales/${leadId}`);
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

export async function markNotificationRead(notificationId: string): Promise<ActionResult> {
  try {
    await requireCapability("sales");
    await db.update(crmNotifications).set({ isRead: true }).where(eq(crmNotifications.id, notificationId));
    revalidatePath("/sales");
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

export async function markAllNotificationsRead(): Promise<ActionResult> {
  try {
    const user = await requireCrmIdentity();
    await db
      .update(crmNotifications)
      .set({ isRead: true })
      .where(and(eq(crmNotifications.userId, user.crmUserId), eq(crmNotifications.isRead, false)));
    revalidatePath("/sales");
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}
