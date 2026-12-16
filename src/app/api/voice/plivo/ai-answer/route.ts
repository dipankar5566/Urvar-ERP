// Ported from D:\urvar-crm\src\app\api\voice\plivo\ai-answer\route.ts
// (Phase 5 release 2, unification roadmap), adapted to Drizzle against
// crmCalls instead of Prisma.
import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { crmCalls } from "@/db/crm-schema";
import { getPlivoQueryParams, getPlivoRequestUrl, isValidPlivoSignature, parsePlivoFormBody, plivo } from "@/lib/plivo";

function xml(response: ReturnType<typeof plivo.Response>) {
  return new NextResponse(response.toXML(), {
    headers: { "Content-Type": "text/xml" },
  });
}

/**
 * Answer webhook for AI_AUTONOMOUS calls — REST-initiated via
 * `dialAiCall`'s `plivoClient.calls.create()`, so callId travels directly
 * in this URL's query string (no browser SDK / X-PH-CallId here). XML is
 * <Speak> (recording consent) -> <Record> -> bidirectional <Stream>. No
 * <Dial> — the AI is the far end.
 */
export async function POST(req: NextRequest) {
  const formParams = await parsePlivoFormBody(req);
  const url = getPlivoRequestUrl(req);
  if (!isValidPlivoSignature(req, url, formParams)) {
    return new NextResponse("Forbidden", { status: 403 });
  }

  const params = { ...formParams, ...getPlivoQueryParams(req) };
  const callId = params.callId;
  console.log(`[ai-answer] hit for callId=${callId}, CallUUID=${params.CallUUID}, params=${JSON.stringify(params).slice(0, 300)}`);

  const response = plivo.Response();

  const callRows = callId ? await db.select().from(crmCalls).where(eq(crmCalls.id, callId)) : [];
  const call = callRows[0] ?? null;
  const voiceAgentUrl = process.env.VOICE_AGENT_PUBLIC_URL;

  // Single-use authorization, same reasoning as answer/route.ts.
  if (!call || call.provider !== "PLIVO" || call.callMode !== "AI_AUTONOMOUS" || call.providerCallSid) {
    console.log(
      `[ai-answer] rejected: call=${!!call}, provider=${call?.provider}, callMode=${call?.callMode}, existingProviderCallSid=${call?.providerCallSid}`,
    );
    response.addSpeak("Sorry, this call could not be authorized. Goodbye.");
    response.addHangup({});
    return xml(response);
  }

  await db.update(crmCalls).set({ providerCallSid: params.CallUUID || null }).where(eq(crmCalls.id, call.id));

  if (!voiceAgentUrl) {
    console.log("[ai-answer] VOICE_AGENT_PUBLIC_URL is not set — falling back to hangup");
    response.addSpeak("Sorry, the AI calling service is not available right now. Goodbye.");
    response.addHangup({});
    return xml(response);
  }

  const origin = new URL(url).origin;
  // Kept short deliberately: this <Speak> blocks, and every second of it is
  // dead air before <Stream> can open and the AI can greet.
  response.addSpeak("This call is recorded for quality purposes.");
  // recordSession is load-bearing, not a nicety — see CRM's own comment
  // history: a plain <Record> runs in the FOREGROUND and holds the XML
  // queue until it finishes, so <Stream> below would never open in time.
  // recordSession records the whole session in the background instead, so
  // execution falls straight through to <Stream>.
  response.addRecord({
    action: `${origin}/api/voice/plivo/recording?callId=${call.id}`,
    callbackUrl: `${origin}/api/voice/plivo/recording?callId=${call.id}`,
    callbackMethod: "POST",
    redirect: "false",
    recordSession: true,
    maxLength: 1800,
    fileFormat: "mp3",
  });
  // Bidirectional streaming: Plivo requires audioTrack to stay "inbound"
  // (the default) whenever bidirectional is true.
  const streamUrl = `${voiceAgentUrl}/plivo-stream?callId=${call.id}`;
  response.addStream(streamUrl, {
    bidirectional: true,
    contentType: "audio/x-l16;rate=16000",
    keepCallAlive: true,
  });

  const xmlBody = response.toXML();
  console.log(`[ai-answer] returning XML with stream=${streamUrl}: ${xmlBody}`);
  return new NextResponse(xmlBody, { headers: { "Content-Type": "text/xml" } });
}
