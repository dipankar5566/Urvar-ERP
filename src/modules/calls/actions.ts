"use server";

import { randomUUID } from "crypto";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { crmCalls, crmLeadActivities } from "@/db/crm-schema";
import { requireCapability } from "@/lib/session";
import { atomic, writeAudit } from "@/lib/ledger";
import type { Tx } from "@/db";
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

// Manual call logging only (provider: "MANUAL") — a rep made the call on
// their own phone and records it after the fact. Click-to-call via Plivo's
// browser SDK (provider: "PLIVO", automatic Call row creation from the
// answer webhook) is a separate, not-yet-built increment — see the
// unification roadmap's Phase 3d notes; it needs real Plivo
// infrastructure (plivo/plivo-browser-sdk, 3 signature-validated webhook
// routes) that can't be verified against a scratch environment the way
// everything else in this repo is.
const logCallSchema = z
  .object({
    leadId: z.string().trim().optional(),
    customerId: z.string().trim().optional(),
    direction: z.enum(["INBOUND", "OUTBOUND"]),
    outcome: z.enum([
      "CONNECTED", "NOT_REACHABLE", "BUSY", "INTERESTED", "FOLLOW_UP_REQUIRED",
      "QUOTATION_REQUESTED", "CONVERTED", "WRONG_NUMBER", "TRANSFERRED_TO_HUMAN",
    ]).optional(),
    durationSeconds: z.coerce.number().int().nonnegative().optional(),
    notes: z.string().trim().optional(),
  })
  .refine((v) => v.leadId || v.customerId, { message: "A call needs a lead or a customer" });

export async function logCall(input: z.infer<typeof logCallSchema>): Promise<ActionResult> {
  try {
    const user = await requireCrmIdentity();
    const data = logCallSchema.parse(input);

    await atomic(async (tx: Tx) => {
      const callId = randomUUID();
      const now = new Date().toISOString();

      await tx.insert(crmCalls).values({
        id: callId,
        leadId: data.leadId ?? null,
        customerId: data.customerId ?? null,
        userId: user.crmUserId,
        direction: data.direction,
        outcome: data.outcome ?? null,
        durationSeconds: data.durationSeconds ?? null,
        notes: data.notes ?? null,
        calledAt: now,
        createdAt: now,
        provider: "MANUAL",
        providerCallSid: null,
        providerStatus: null,
        recordingUrl: null,
        recordingSid: null,
        fromNumber: null,
        toNumber: null,
      });

      if (data.leadId) {
        await tx.insert(crmLeadActivities).values({
          id: randomUUID(),
          leadId: data.leadId,
          type: "CALL_LOGGED",
          description: `${data.direction === "OUTBOUND" ? "Called" : "Received call from"} — ${data.outcome ?? "no outcome recorded"}${data.notes ? `: ${data.notes}` : "."}`,
          createdById: user.crmUserId,
          createdAt: now,
        });
      }

      await writeAudit(tx, {
        actorId: user.id,
        action: "sales.log_call",
        entity: "crm.Call",
        after: { callId, leadId: data.leadId, customerId: data.customerId, direction: data.direction, outcome: data.outcome },
      });
    });

    revalidatePath("/calls");
    if (data.leadId) revalidatePath(`/sales/${data.leadId}`);
    if (data.customerId) revalidatePath(`/customers/${data.customerId}`);
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}
