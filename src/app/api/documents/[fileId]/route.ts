// Ported from D:\urvar-crm\src\app\api\documents\[fileId]\route.ts. CRM
// gates this by a per-module scope system (lead/customer/quotation/etc.
// visibility); ERP has no equivalent, so this uses the module's flat
// "sales" capability instead — any sales user may view any document, same
// simplification as /api/voice/recordings/[recordingSid].
import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { crmFiles } from "@/db/crm-schema";
import { requireCapability } from "@/lib/session";
import { readDocument } from "@/lib/documents";

export async function GET(_req: Request, { params }: { params: Promise<{ fileId: string }> }) {
  const { fileId } = await params;
  await requireCapability("sales");

  const file = (
    await db.select({ fileName: crmFiles.fileName, mimeType: crmFiles.mimeType }).from(crmFiles).where(eq(crmFiles.id, fileId))
  )[0];
  if (!file) {
    return new NextResponse("Not found", { status: 404 });
  }

  let bytes: Buffer;
  try {
    bytes = await readDocument(fileId, file.mimeType);
  } catch {
    // Row exists but the file is gone — a restore, or a failed write. Not
    // something the caller can act on, so report it as missing.
    return new NextResponse("Not found", { status: 404 });
  }

  return new NextResponse(new Uint8Array(bytes), {
    status: 200,
    headers: {
      "Content-Type": file.mimeType,
      // Quoted and stripped of quotes/newlines: fileName is user-supplied,
      // and it is only ever used here, in a header, never as a path.
      "Content-Disposition": `inline; filename="${file.fileName.replace(/["\r\n]/g, "")}"`,
      "Content-Length": String(bytes.length),
    },
  });
}
