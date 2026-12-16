// Ported from D:\urvar-crm\src\lib\ai-call-dialer.ts (Phase 5 release 2,
// unification roadmap), adapted to Drizzle against crmCalls/crmLeads.
import { eq, and, isNull } from "drizzle-orm";
import { db } from "@/db";
import { crmCalls, crmLeads } from "@/db/crm-schema";
import { plivoClient } from "@/lib/plivo";
import { toE164 } from "@/lib/phone";

type DialResult = { success: true; id: string } | { error: string };

/**
 * Places a fully autonomous AI outbound call to a lead — callable from a
 * cron context (the backlog sweep below), which has no requireUser()/
 * session to authorize through.
 *
 * Deliberately does its own fresh, unscoped lead lookup rather than
 * trusting a caller's row. Performs no authorization check itself — only
 * trusted server-side callers (the backlog cron sweep, or a future
 * human-initiated dashboard action with its own scoped check) should call
 * this directly.
 */
export async function dialAiCall(leadId: string): Promise<DialResult> {
  const leadRows = await db
    .select({ id: crmLeads.id, phone: crmLeads.phone, doNotCall: crmLeads.doNotCall })
    .from(crmLeads)
    .where(and(eq(crmLeads.id, leadId), isNull(crmLeads.deletedAt)));
  const lead = leadRows[0];
  if (!lead) return { error: "Lead not found or access denied." };
  if (lead.doNotCall) return { error: "This lead is marked do-not-call." };

  const phone = toE164(lead.phone);
  if (!phone) return { error: "Lead has no valid phone number." };

  const callId = crypto.randomUUID();
  const now = new Date().toISOString();
  await db.insert(crmCalls).values({
    id: callId,
    leadId: lead.id,
    userId: null,
    direction: "OUTBOUND",
    provider: "PLIVO",
    callMode: "AI_AUTONOMOUS",
    calledAt: now,
    createdAt: now,
  });

  const appUrl = process.env.NEXT_PUBLIC_APP_URL;
  const callerId = process.env.PLIVO_CALLER_ID;
  if (!appUrl || !callerId) {
    await db.delete(crmCalls).where(eq(crmCalls.id, callId));
    return { error: "Voice calling isn't configured (missing app URL or caller ID)." };
  }

  // Plivo's REST create-call API wants numbers without the leading '+',
  // unlike the E.164 format used in <Dial><Number> elsewhere in this app.
  const strip = (e164: string) => e164.replace(/^\+/, "");

  try {
    const response = await plivoClient.calls.create(
      strip(callerId),
      strip(phone),
      `${appUrl}/api/voice/plivo/ai-answer?callId=${callId}`,
      {
        answerMethod: "POST",
        hangupUrl: `${appUrl}/api/voice/plivo/status?callId=${callId}`,
        hangupMethod: "POST",
      },
    );
    await db.update(crmCalls).set({ toNumber: phone, fromNumber: callerId, providerStatus: response.message }).where(eq(crmCalls.id, callId));
  } catch (err) {
    await db.delete(crmCalls).where(eq(crmCalls.id, callId));
    return { error: err instanceof Error ? err.message : "Failed to place call." };
  }

  return { success: true, id: callId };
}
