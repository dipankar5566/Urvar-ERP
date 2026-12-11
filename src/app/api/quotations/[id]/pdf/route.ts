// File download — reserved for API routes per AGENTS.md's unification
// standing rules (everything else in this module is a Server Action).
// GET /api/quotations/[id]/pdf -> the same PDF a rep would email, so what
// gets attached and what gets downloaded can never drift apart.
import { requireCapability } from "@/lib/session";
import { buildPdfData } from "@/modules/quotations/actions";
import { renderQuotationPdf } from "@/modules/quotations/pdf";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  await requireCapability("sales");
  const { id } = await params;

  const pdfData = await buildPdfData(id);
  const buffer = await renderQuotationPdf(pdfData);

  return new Response(new Uint8Array(buffer), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="${pdfData.quotationNumber}.pdf"`,
    },
  });
}
