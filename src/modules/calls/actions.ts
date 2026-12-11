"use server";

import { randomUUID } from "crypto";
import { revalidatePath } from "next/cache";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { crmCalls, crmLeadActivities, crmLeads, crmCustomers } from "@/db/crm-schema";
import { requireCapability } from "@/lib/session";
import { atomic, writeAudit } from "@/lib/ledger";
import type { Tx } from "@/db";
import type { ActionResult } from "@/modules/masters/actions";
import { CALL_OUTCOMES } from "@/modules/calls/types";

function fail(e: unknown): { ok: false; error: string } {
  return { ok: false, error: e instanceof Error ? e.message : "Something went wrong" };
}

// initiateCall's id is the crm.Call uuid (text), which the shared
// ActionResult's `id?: number` can't carry — a local result type, same as
// every other actions.ts in this repo keeping its own `fail()`.
type CallActionResult = { ok: true; id: string } | { ok: false; error: string };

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
// answer webhook — see initiateCall/completeVoiceCall below) can't be
// exercised by this repo's scratch-clone verify scripts the way everything
// else is, since it needs a real Plivo call to land on a signature-checked
// webhook; it's verified by direct logic/signature testing of the routes
// instead (see .claude/skills/verify/SKILL.md).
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

/**
 * Creates a pending Call row for an in-browser Plivo call. The browser only
 * ever passes back this row's id — the actual phone number is resolved
 * server-side in the answer_url webhook, never trusted from the client.
 * No AI-assist opt-in here (Phase 5 scope, see db/crm-schema.ts comment).
 */
export async function initiateCall(target: { leadId: string } | { customerId: string }): Promise<CallActionResult> {
  try {
    const user = await requireCrmIdentity();

    if ("leadId" in target) {
      const lead = (await db.select({ id: crmLeads.id }).from(crmLeads).where(eq(crmLeads.id, target.leadId)))[0];
      if (!lead) return { ok: false, error: "Lead not found" };

      const callId = randomUUID();
      const now = new Date().toISOString();
      await db.insert(crmCalls).values({
        id: callId,
        leadId: target.leadId,
        customerId: null,
        userId: user.crmUserId,
        direction: "OUTBOUND",
        outcome: null,
        durationSeconds: null,
        notes: null,
        calledAt: now,
        createdAt: now,
        provider: "PLIVO",
        providerCallSid: null,
        providerStatus: null,
        recordingUrl: null,
        recordingSid: null,
        fromNumber: null,
        toNumber: null,
      });
      return { ok: true, id: callId };
    }

    const customer = (await db.select({ id: crmCustomers.id }).from(crmCustomers).where(eq(crmCustomers.id, target.customerId)))[0];
    if (!customer) return { ok: false, error: "Customer not found" };

    const callId = randomUUID();
    const now = new Date().toISOString();
    await db.insert(crmCalls).values({
      id: callId,
      leadId: null,
      customerId: target.customerId,
      userId: user.crmUserId,
      direction: "OUTBOUND",
      outcome: null,
      durationSeconds: null,
      notes: null,
      calledAt: now,
      createdAt: now,
      provider: "PLIVO",
      providerCallSid: null,
      providerStatus: null,
      recordingUrl: null,
      recordingSid: null,
      fromNumber: null,
      toNumber: null,
    });
    return { ok: true, id: callId };
  } catch (e) {
    return fail(e) as CallActionResult;
  }
}

const callOutcomeUpdateSchema = z.object({
  outcome: z.enum(CALL_OUTCOMES),
  notes: z.string().trim().optional(),
});

/** Called after hangup once the rep picks the final outcome/notes. */
export async function completeVoiceCall(callId: string, input: z.infer<typeof callOutcomeUpdateSchema>): Promise<ActionResult> {
  try {
    const user = await requireCrmIdentity();
    const data = callOutcomeUpdateSchema.parse(input);
    let leadId: string | null = null;
    let customerId: string | null = null;

    await atomic(async (tx: Tx) => {
      const existing = (await tx.select().from(crmCalls).where(eq(crmCalls.id, callId)))[0];
      if (!existing) throw new Error("Call not found");
      leadId = existing.leadId;
      customerId = existing.customerId;

      const now = new Date().toISOString();
      await tx.update(crmCalls).set({ outcome: data.outcome, notes: data.notes ?? null }).where(eq(crmCalls.id, callId));

      if (existing.leadId) {
        await tx.insert(crmLeadActivities).values({
          id: randomUUID(),
          leadId: existing.leadId,
          type: "CALL_LOGGED",
          description: `Outbound call (Plivo) — ${data.outcome.replaceAll("_", " ")}.`,
          createdById: user.crmUserId,
          createdAt: now,
        });
      }

      await writeAudit(tx, {
        actorId: user.id,
        action: "sales.complete_voice_call",
        entity: "crm.Call",
        after: { callId, outcome: data.outcome, notes: data.notes },
      });
    });

    revalidatePath("/calls");
    revalidatePath("/dashboard");
    if (leadId) revalidatePath(`/sales/${leadId}`);
    if (customerId) revalidatePath(`/customers/${customerId}`);
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}
