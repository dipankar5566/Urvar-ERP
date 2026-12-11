"use server";

import { randomUUID } from "crypto";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { eq } from "drizzle-orm";
import { db, type Tx } from "@/db";
import { crmFieldVisits, crmLeadActivities } from "@/db/crm-schema";
import { requireCapability } from "@/lib/session";
import { atomic, writeAudit } from "@/lib/ledger";
import { getOpenFieldVisit } from "@/modules/field-visits/queries";
import type { ActionResult } from "@/modules/masters/actions";

function fail(e: unknown): { ok: false; error: string } {
  return { ok: false, error: e instanceof Error ? e.message : "Something went wrong" };
}

async function requireCrmIdentity() {
  const user = await requireCapability("sales");
  if (!user.crmUserId) {
    throw new Error("Your account isn't linked to a CRM identity yet — ask an admin to run the Phase 3a user migration");
  }
  return { ...user, crmUserId: user.crmUserId };
}

const geoSchema = z.object({
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  accuracy: z.number().nonnegative().optional(),
});

const checkInSchema = z
  .object({
    leadId: z.string().trim().optional(),
    customerId: z.string().trim().optional(),
    notes: z.string().trim().optional(),
  })
  .merge(geoSchema)
  .refine((v) => v.leadId || v.customerId, { message: "A field visit needs a lead or a customer" });

export async function checkInFieldVisit(
  input: z.infer<typeof checkInSchema>
): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  try {
    const user = await requireCrmIdentity();
    const data = checkInSchema.parse(input);

    const existingOpen = await getOpenFieldVisit(user.crmUserId);
    if (existingOpen) return { ok: false, error: "You already have an open field visit — check out of it first" };

    let visitId = "";
    await atomic(async (tx: Tx) => {
      visitId = randomUUID();
      const now = new Date().toISOString();

      await tx.insert(crmFieldVisits).values({
        id: visitId,
        leadId: data.leadId ?? null,
        customerId: data.customerId ?? null,
        userId: user.crmUserId,
        checkInAt: now,
        checkInLat: data.lat,
        checkInLng: data.lng,
        checkInAccuracy: data.accuracy ?? null,
        checkOutAt: null,
        checkOutLat: null,
        checkOutLng: null,
        checkOutAccuracy: null,
        notes: data.notes ?? null,
        createdAt: now,
        updatedAt: now,
      });

      if (data.leadId) {
        await tx.insert(crmLeadActivities).values({
          id: randomUUID(),
          leadId: data.leadId,
          type: "NOTE",
          description: `Field visit checked in${data.notes ? `: ${data.notes}` : "."}`,
          createdById: user.crmUserId,
          createdAt: now,
        });
      }

      await writeAudit(tx, {
        actorId: user.id,
        action: "sales.field_visit_checkin",
        entity: "crm.FieldVisit",
        after: { visitId, leadId: data.leadId, customerId: data.customerId, lat: data.lat, lng: data.lng },
      });
    });

    revalidatePath("/field-visits");
    if (data.leadId) revalidatePath(`/sales/${data.leadId}`);
    if (data.customerId) revalidatePath(`/customers/${data.customerId}`);
    return { ok: true, id: visitId };
  } catch (e) {
    return fail(e);
  }
}

const checkOutSchema = geoSchema.extend({
  notes: z.string().trim().optional(),
});

export async function checkOutFieldVisit(visitId: string, input: z.infer<typeof checkOutSchema>): Promise<ActionResult> {
  try {
    const user = await requireCrmIdentity();
    const data = checkOutSchema.parse(input);

    await atomic(async (tx: Tx) => {
      const existing = (await tx.select().from(crmFieldVisits).where(eq(crmFieldVisits.id, visitId)))[0];
      if (!existing) throw new Error("Field visit not found");
      if (existing.checkOutAt) throw new Error("This visit is already checked out");
      if (existing.userId !== user.crmUserId) throw new Error("You can only check out of your own field visit");

      const now = new Date().toISOString();
      const notes = existing.notes && data.notes ? `${existing.notes}\n${data.notes}` : data.notes ?? existing.notes;

      await tx
        .update(crmFieldVisits)
        .set({
          checkOutAt: now,
          checkOutLat: data.lat,
          checkOutLng: data.lng,
          checkOutAccuracy: data.accuracy ?? null,
          notes,
          updatedAt: now,
        })
        .where(eq(crmFieldVisits.id, visitId));

      await writeAudit(tx, {
        actorId: user.id,
        action: "sales.field_visit_checkout",
        entity: "crm.FieldVisit",
        before: { checkOutAt: null },
        after: { visitId, lat: data.lat, lng: data.lng },
      });
    });

    revalidatePath("/field-visits");
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}
