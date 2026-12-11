// Ported from D:\urvar-crm\src\app\api\voice\plivo\recording\route.ts,
// adapted to Drizzle.
import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { crmCalls } from "@/db/crm-schema";
import { getPlivoQueryParams, getPlivoRequestUrl, isValidPlivoSignature, parsePlivoFormBody } from "@/lib/plivo";
import { saveRecordingLocally } from "@/lib/call-recordings";

export async function POST(req: NextRequest) {
  const formParams = await parsePlivoFormBody(req);
  const url = getPlivoRequestUrl(req);
  if (!isValidPlivoSignature(req, url, formParams)) {
    return new NextResponse("Forbidden", { status: 403 });
  }

  const params = { ...formParams, ...getPlivoQueryParams(req) };
  const callId = req.nextUrl.searchParams.get("callId");
  if (!callId) return new NextResponse("Missing callId", { status: 400 });

  // With startOnDialAnswer, Plivo fires an initial callback with duration
  // "-1" before the recording actually finishes — ignore it and wait for
  // the real one. Field names (RecordUrl/RecordingID/RecordingDuration)
  // confirmed against a live test call in CRM.
  if (params.RecordingDuration === "-1") {
    return new NextResponse("", { status: 200 });
  }

  const recordingId = params.RecordingID || null;
  const recordingUrl = params.RecordUrl || null;

  // On download failure, leave `recordingUrl` null rather than falling back
  // to the raw external Plivo URL — the UI only renders our own
  // `/api/voice/recordings/...` path, so a raw URL would silently look like
  // "no recording" with no trace of the failure beyond this log line.
  let savedPath: string | null = null;
  if (recordingId && recordingUrl) {
    try {
      savedPath = await saveRecordingLocally(recordingId, recordingUrl);
    } catch (err) {
      console.error(`Failed to save recording ${recordingId} locally`, err);
    }
  }

  await db.update(crmCalls).set({ recordingUrl: savedPath, recordingSid: recordingId }).where(eq(crmCalls.id, callId));

  return new NextResponse("", { status: 200 });
}
