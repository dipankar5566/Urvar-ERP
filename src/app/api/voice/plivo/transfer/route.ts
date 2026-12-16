// Ported from D:\urvar-crm\src\app\api\voice\plivo\transfer\route.ts
// (Phase 5 release 2, unification roadmap), adapted to Drizzle. Closes the
// gap release 1's crm-tools.ts explicitly flagged: transfer_to_human was
// schema-present but this route didn't exist yet.
//
// repId here is ERP's own numeric users.id — voice-agent/tools/crm-tools.ts
// already resolves it from the lead's crm.User assignee before calling
// plivoClient.calls.transfer() with this route as the alegUrl, so no second
// crm-user-id -> erp-user-id lookup happens here. One deliberate deviation
// from CRM's original: `transferredToUserId` is a crm.User id everywhere
// else in this schema, but gets ERP's numeric id (stringified) here instead
// — nothing currently reads this field back, so the inconsistency is purely
// informational; flagged rather than silently introduced.
import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { crmCalls, crmFollowUps, crmLeadActivities, crmLeads } from "@/db/crm-schema";
import { getPlivoQueryParams, getPlivoRequestUrl, getOrCreateEndpoint, isValidPlivoSignature, parsePlivoFormBody, plivo } from "@/lib/plivo";

function xml(response: ReturnType<typeof plivo.Response>) {
  return new NextResponse(response.toXML(), {
    headers: { "Content-Type": "text/xml" },
  });
}

/**
 * Live-transfer target for the transfer_to_human tool
 * (voice-agent/tools/crm-tools.ts calls plivoClient.calls.transfer() with
 * this route as the alegUrl). Reuses getOrCreateEndpoint + addDial exactly
 * like the existing human-initiated call flow (answer/route.ts) rings a
 * rep's SIP Endpoint.
 *
 * Hit twice per transfer: once with no DialBLegStatus (the initial redirect
 * — build the <Dial>), and again as the Dial's own `action` callback once
 * it completes, carrying DialBLegStatus — if that isn't "answer", degrade
 * to a voicemail-style message and flag the call for a callback rather
 * than silently dropping the lead.
 */
export async function POST(req: NextRequest) {
  const formParams = await parsePlivoFormBody(req);
  const url = getPlivoRequestUrl(req);
  if (!isValidPlivoSignature(req, url, formParams)) {
    return new NextResponse("Forbidden", { status: 403 });
  }

  const params = { ...formParams, ...getPlivoQueryParams(req) };
  const callId = params.callId;
  const repId = params.repId ? Number(params.repId) : null;
  const origin = new URL(url).origin;

  const response = plivo.Response();
  const callRows = callId ? await db.select().from(crmCalls).where(eq(crmCalls.id, callId)) : [];
  const call = callRows[0] ?? null;

  // Every hit and every decision is logged — the whole point of this route
  // existing is that an earlier version of it (CRM's own) had none, which is
  // exactly why a real "lead told 'connecting you now' then left holding"
  // failure could never be traced.
  console.log(
    `[transfer] callId=${callId ?? "none"} repId=${repId ?? "none"} DialBLegStatus=${params.DialBLegStatus ?? "-"} call=${call ? "found" : "missing"}`,
  );

  if (!call || !call.leadId) {
    console.warn(`[transfer] no Call row or no leadId for callId=${callId ?? "none"} — hanging up`);
    response.addHangup({});
    return xml(response);
  }

  const isPostDialCallback = "DialBLegStatus" in params;
  const dialSucceeded = params.DialBLegStatus === "answer";

  if (isPostDialCallback && !dialSucceeded) {
    console.warn(
      `[transfer] rep did not answer for callId=${call.id} (DialBLegStatus=${params.DialBLegStatus ?? "-"}) — apologising and flagging a callback`,
    );
    response.addSpeak("Sorry, our team is unavailable right now. We will call you back soon.");
    response.addHangup({});

    const leadRows = await db.select({ assignedToId: crmLeads.assignedToId }).from(crmLeads).where(eq(crmLeads.id, call.leadId));
    const assignedToId = leadRows[0]?.assignedToId ?? process.env.AI_CALL_FALLBACK_USER_ID ?? null;
    if (assignedToId) {
      const now = new Date().toISOString();
      const followUpId = crypto.randomUUID();
      await db.insert(crmFollowUps).values({
        id: followUpId,
        leadId: call.leadId,
        assignedToId,
        priority: "HIGH",
        status: "PENDING",
        dueAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
        notes: "AI call transfer to human went unanswered — needs a callback.",
        createdAt: now,
        updatedAt: now,
      });
      await db.update(crmCalls).set({ outcome: "TRANSFERRED_TO_HUMAN", followUpId }).where(eq(crmCalls.id, call.id));
      await db.insert(crmLeadActivities).values({
        id: crypto.randomUUID(),
        leadId: call.leadId,
        type: "CALL_LOGGED",
        description: "AI call transfer to human went unanswered — flagged for callback.",
        createdById: assignedToId,
        metadata: { callId: call.id },
        createdAt: now,
      });
    }
    return xml(response);
  }

  if (isPostDialCallback && dialSucceeded) {
    // Dial completed successfully — nothing further to do, the rep and
    // lead are now talking directly.
    console.log(`[transfer] rep answered for callId=${call.id} — lead and rep are connected`);
    return xml(response);
  }

  if (!repId) {
    console.warn(`[transfer] no repId in the request for callId=${call.id} — apologising and hanging up`);
    response.addSpeak("Sorry, no representative is available. Goodbye.");
    response.addHangup({});
    return xml(response);
  }

  const { username } = await getOrCreateEndpoint(repId);
  await db.update(crmCalls).set({ transferredToUserId: String(repId) }).where(eq(crmCalls.id, call.id));
  console.log(`[transfer] dialling rep=${repId} endpoint=${username} for callId=${call.id}, 30s timeout`);

  const dial = response.addDial({
    action: `${origin}/api/voice/plivo/transfer?callId=${call.id}&repId=${repId}`,
    timeout: 30,
  });
  dial.addUser(`sip:${username}@phone.plivo.com`, {});

  return xml(response);
}
