// Ported from D:\urvar-crm\src\app\(dashboard)\purchases\actions.ts's
// extraction helpers, split into their own module (unification roadmap
// Phase 4c) — mirrors src/lib/lead-document-extract.ts's own split for the
// same reason: the Server Action stays thin, the parsing logic is testable
// on its own.
import { extractFromDocument, type ExtractField } from "./sarvam-vision";

const INVOICE_FIELDS: ExtractField[] = [
  { name: "supplierName", description: "Name of the supplier or vendor issuing this invoice" },
  { name: "supplierGst", description: "The supplier's GST identification number" },
  { name: "supplierPhone", description: "The supplier's contact phone number" },
  { name: "invoiceNumber", description: "The invoice number printed on the document" },
  { name: "invoiceDate", description: "Invoice date in YYYY-MM-DD format" },
  { name: "subtotal", description: "Subtotal before tax, digits only" },
  { name: "taxAmount", description: "Total tax or GST amount, digits only" },
  { name: "totalAmount", description: "Final invoice total payable, digits only" },
  {
    name: "lineItems",
    description: "Every product line on the invoice as a JSON array. Each element must be an object with keys: description, quantity, unitPrice, lineTotal. Use digits only for the three numeric values.",
  },
];

export type ExtractedPurchaseInvoiceLine = {
  description: string;
  quantity: number;
  unitPrice: number;
  lineTotal: number;
  /** Never extracted by OCR — filled in by hand on review. Empty means
   * "line tax unavailable" at posting (see purchase-invoicing.ts). */
  hsnCode: string;
};

export type ExtractedPurchaseInvoice = {
  supplierName: string;
  supplierGst: string;
  supplierPhone: string;
  invoiceNumber: string;
  invoiceDate: string;
  subtotal: number;
  taxAmount: number;
  totalAmount: number;
  lines: ExtractedPurchaseInvoiceLine[];
  pagesProcessed: number | null;
};

const PLACEHOLDER = /^(n\/?a|none|nil|not (mentioned|provided|given|specified|available)|unknown|-+)$/i;

function text(value: unknown): string {
  if (value === null || value === undefined || typeof value === "object") return "";
  const trimmed = String(value).trim();
  return PLACEHOLDER.test(trimmed) ? "" : trimmed;
}

/** Amounts come back as "₹ 1,23,456.00", "1234.56" or a number. */
function parseMoney(value: unknown): number {
  const cleaned = text(value).replace(/[^\d.]/g, "");
  const parsed = Number.parseFloat(cleaned);
  return Number.isFinite(parsed) ? parsed : 0;
}

/** Line items may arrive as a real array or as a JSON string. */
function parseLines(value: unknown): ExtractedPurchaseInvoiceLine[] {
  let raw: unknown = value;
  if (typeof raw === "string") {
    try {
      raw = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(raw)) return [];

  return raw
    .map((entry) => {
      const row = entry as Record<string, unknown>;
      return { description: text(row.description), quantity: parseMoney(row.quantity), unitPrice: parseMoney(row.unitPrice), lineTotal: parseMoney(row.lineTotal), hsnCode: "" };
    })
    .filter((line) => line.description !== "");
}

/** Reads a supplier invoice and returns what it says. Records nothing. */
export async function extractPurchaseInvoiceFromDocument(file: File, language = "en-IN"): Promise<ExtractedPurchaseInvoice> {
  const { fields, pagesProcessed } = await extractFromDocument(file, INVOICE_FIELDS, language);

  return {
    supplierName: text(fields.supplierName),
    supplierGst: text(fields.supplierGst),
    supplierPhone: text(fields.supplierPhone),
    invoiceNumber: text(fields.invoiceNumber),
    invoiceDate: text(fields.invoiceDate),
    subtotal: parseMoney(fields.subtotal),
    taxAmount: parseMoney(fields.taxAmount),
    totalAmount: parseMoney(fields.totalAmount),
    lines: parseLines(fields.lineItems),
    pagesProcessed,
  };
}
