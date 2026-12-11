// Ported from D:\urvar-crm\src\app\api\voice\plivo\status\route.ts, adapted
// to Drizzle. The Phase 2 AI_AUTONOMOUS fallback branch's comment is kept
// verbatim even though that mode doesn't exist on this ERP port yet — the
// non-Dial hangup shape can still occur for any future non-<Dial> callback.
import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { crmCalls } from "@/db/crm-schema";
import { getPlivoQueryParams, getPlivoRequestUrl, isValidPlivoSignature, parsePlivoFormBody } from "@/lib/plivo";

export async function POST(req: NextRequest) {
  const formParams = await parsePlivoFormBody(req);
  const url = getPlivoRequestUrl(req);
  if (!isValidPlivoSignature(req, url, formParams)) {
    return new NextResponse("Forbidden", { status: 403 });
  }

  const params = { ...formParams, ...getPlivoQueryParams(req) };
  const callId = req.nextUrl.searchParams.get("callId");
  if (!callId) return new NextResponse("Missing callId", { status: 400 });

  // The Dial-level callbackUrl (this is the only call shape this port
  // builds — see answer/route.ts) carries `DialBLegStatus`/
  // `DialBLegDuration`, not Twilio-style `CallStatus`/`CallDuration`
  // (confirmed against a live test call in CRM). Fall back to the
  // documented Plivo hangup fields for any non-Dial callback shape and log
  // the raw params so it can be diagnosed if it ever fires.
  const status = params.DialBLegStatus || params.CallStatus || null;
  const duration = params.DialBLegDuration ?? params.Duration;
  if (!params.DialBLegStatus) {
    console.log(`[status ${callId}] non-Dial hangup callback: ${JSON.stringify(params).slice(0, 500)}`);
  }

  await db
    .update(crmCalls)
    .set({ providerStatus: status, durationSeconds: duration ? Number(duration) : null })
    .where(eq(crmCalls.id, callId));

  return new NextResponse("", { status: 200 });
}
