// Ported from D:\urvar-crm\src\lib\accounting\numbering.ts, adapted to
// Drizzle's raw sql`` execute (same pattern as the existing lib/numbering.ts
// advance() helper). Shares the same public.crm_document_series table (moved
// out of the crm schema by migration 0011 — Phase 6 of the unification
// roadmap, NOT yet applied to the live database) that ERP's own numbering.ts
// already uses for LOT/PO/LEAD/etc. — the document_type strings here
// (JOURNAL, SALES_INVOICE, ...) never collide with ERP's own, so both live
// in the same table without conflict.
//
// Gapless, per-financial-year document numbering. GST Rule 46(b) requires a
// consecutive serial number unique within a financial year; `UPDATE ...
// RETURNING` takes a row-level write lock for the duration of the enclosing
// transaction, so two concurrent invoices serialise here and each gets its
// own number — no retry loop, no gap.
//
// Separator is "/" rather than the "-" ERP's own LOT/PO/LEAD numbers use,
// because INV/2026-27/0001 is the form Indian invoices are written in and
// because it keeps statutory documents visually distinct from CRM-origin
// document numbers.
import { randomUUID } from "crypto";
import { sql } from "drizzle-orm";
import type { DbOrTx } from "@/db";
import { financialYearLabel } from "./fiscal";

export const DOCUMENT_TYPES = {
  JOURNAL: "JOURNAL",
  SALES_INVOICE: "SALES_INVOICE",
  RECEIPT: "RECEIPT",
  CREDIT_NOTE: "CREDIT_NOTE",
  DEBIT_NOTE: "DEBIT_NOTE",
  SUPPLIER_PAYMENT: "SUPPLIER_PAYMENT",
  EXPENSE: "EXPENSE",
  OTHER_INCOME: "OTHER_INCOME",
} as const;

export type DocumentType = (typeof DOCUMENT_TYPES)[keyof typeof DOCUMENT_TYPES];

/** Defaults used when a series has to be created on first use. */
const DEFAULT_PREFIX: Record<DocumentType, string> = {
  JOURNAL: "JV",
  SALES_INVOICE: "INV",
  RECEIPT: "RCT",
  CREDIT_NOTE: "CRN",
  DEBIT_NOTE: "DBN",
  SUPPLIER_PAYMENT: "SPY",
  EXPENSE: "EXP",
  OTHER_INCOME: "OIN",
};

export type AllocateArgs = {
  companyId: string;
  documentType: DocumentType;
  financialYear: number;
  fyStartMonth?: number;
};

type AdvancedRow = { allocated: number; prefix: string; padding: number };

async function advance(tx: DbOrTx, companyId: string, documentType: string, financialYear: number): Promise<AdvancedRow | null> {
  const result = await tx.execute(sql`
    UPDATE public.crm_document_series
       SET next_number = next_number + 1, updated_at = NOW()
     WHERE company_id = ${companyId} AND document_type = ${documentType} AND financial_year = ${financialYear}
    RETURNING (next_number - 1)::int AS allocated, prefix, padding
  `);
  return (result.rows[0] as AdvancedRow | undefined) ?? null;
}

/**
 * Reserve the next number in a series and return the formatted document
 * number. MUST be called inside the same transaction that inserts the
 * document, so an aborted insert releases the number rather than burning it.
 */
export async function allocateDocumentNumber(tx: DbOrTx, { companyId, documentType, financialYear, fyStartMonth = 4 }: AllocateArgs): Promise<string> {
  let row = await advance(tx, companyId, documentType, financialYear);

  if (!row) {
    // First document of this type this financial year. Create the series,
    // tolerating a concurrent creator, then advance for real.
    await tx.execute(sql`
      INSERT INTO public.crm_document_series
        (id, company_id, document_type, financial_year, prefix, padding, next_number, created_at, updated_at)
      VALUES (${randomUUID()}, ${companyId}, ${documentType}, ${financialYear}, ${DEFAULT_PREFIX[documentType]}, 4, 1, NOW(), NOW())
      ON CONFLICT (company_id, document_type, financial_year) DO NOTHING
    `);
    row = await advance(tx, companyId, documentType, financialYear);
  }

  if (!row) {
    throw new Error(`Could not allocate a ${documentType} number for FY ${financialYear}.`);
  }

  const serial = String(row.allocated).padStart(row.padding, "0");
  return `${row.prefix}/${financialYearLabel(financialYear, fyStartMonth)}/${serial}`;
}

/**
 * What the next number *would* be, without consuming it. For showing a
 * preview on a draft form — never for assigning a number, since by the time
 * the form is submitted another user may have taken it.
 */
export async function peekNextNumber(tx: DbOrTx, { companyId, documentType, financialYear, fyStartMonth = 4 }: AllocateArgs): Promise<string> {
  const result = await tx.execute(sql`
    SELECT prefix, padding, next_number FROM public.crm_document_series
    WHERE company_id = ${companyId} AND document_type = ${documentType} AND financial_year = ${financialYear}
  `);
  const series = result.rows[0] as { prefix: string; padding: number; next_number: number } | undefined;
  const prefix = series?.prefix ?? DEFAULT_PREFIX[documentType];
  const padding = series?.padding ?? 4;
  const next = series?.next_number ?? 1;
  return `${prefix}/${financialYearLabel(financialYear, fyStartMonth)}/${String(next).padStart(padding, "0")}`;
}
