// Ported from D:\urvar-crm\src\app\api\voice\recordings\[recordingSid]\route.ts.
// CRM gated this by its own fine-grained scope system (own/team/all); ERP
// has no equivalent per-row scoping for calls, so this uses the module's
// flat capability check instead — any "sales" user may read any recording.
import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { crmCalls } from "@/db/crm-schema";
import { requireCapability } from "@/lib/session";
import { readRecordingFile } from "@/lib/call-recordings";

export async function GET(req: Request, { params }: { params: Promise<{ recordingSid: string }> }) {
  const { recordingSid } = await params;
  await requireCapability("sales");

  const call = (await db.select({ id: crmCalls.id }).from(crmCalls).where(eq(crmCalls.recordingSid, recordingSid)))[0];
  if (!call) {
    return new NextResponse("Not found", { status: 404 });
  }

  let file: Buffer;
  try {
    file = await readRecordingFile(recordingSid);
  } catch {
    return new NextResponse("Not found", { status: 404 });
  }

  const range = req.headers.get("range");
  if (range) {
    const match = /bytes=(\d+)-(\d+)?/.exec(range);
    const start = match?.[1] ? Number(match[1]) : 0;
    const end = match?.[2] ? Number(match[2]) : file.length - 1;
    const chunk = file.subarray(start, end + 1);
    return new NextResponse(new Uint8Array(chunk), {
      status: 206,
      headers: {
        "Content-Type": "audio/mpeg",
        "Content-Range": `bytes ${start}-${end}/${file.length}`,
        "Accept-Ranges": "bytes",
        "Content-Length": String(chunk.length),
      },
    });
  }

  return new NextResponse(new Uint8Array(file), {
    status: 200,
    headers: {
      "Content-Type": "audio/mpeg",
      "Content-Disposition": `inline; filename="${recordingSid}.mp3"`,
      "Accept-Ranges": "bytes",
      "Content-Length": String(file.length),
    },
  });
}
