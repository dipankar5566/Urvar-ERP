// Sequential document numbers: LOT-2607-001, PO-2607-002, ...
// Batch numbers: UV-VC-260707-01
//
// nextDocNumber() is built on crm_document_series (unification roadmap
// Phase 3a; the table itself was renamed out of a transitional `crm` schema
// into `public` by the Phase 6 rename — see AGENTS.md's unification section)
// — a row-locked `UPDATE ... RETURNING` takes a row-level write lock for the
// duration of the enclosing transaction, so two concurrent callers serialise
// here and each gets its own number. This replaces the old `COUNT(*)+1`
// scheme, which wasn't gapless (a deleted row shifts it) and wasn't safe
// under concurrency (two concurrent saves could read the same count and
// collide) — a real bug in `procurement/actions.ts` and `production/
// actions.ts`, which deliberately don't wrap their mutations in `atomic()`
// (see AGENTS.md).
//
// crm_document_series is keyed on (company_id, document_type, financial_year)
// with a prefix/padding/next_number per row (originally ported from
// D:\urvar-crm, which used it for its own financial-year-numbered documents
// like INV/2026-27/0001, before that app was retired). ERP's own prefixes
// (LOT/PO/CAPA/TRF/PUR) don't have a financial year — they reset every
// calendar month — so `financial_year` here is reused as a generic
// per-period bucket key (YYMM as an integer, e.g. 2612), not an actual
// financial year. The column doesn't care; its only job is uniqueness
// alongside company_id/document_type.
//
// Must still be called inside an atomic() transaction where one exists, so a
// rolled-back insert releases the number rather than burning it — the row
// lock prevents duplicate numbers either way, this is about gaps, not safety.
import { randomUUID } from "crypto";
import { sql } from "drizzle-orm";
import type { DbOrTx } from "@/db";

function yymm(date = new Date()): string {
  return `${String(date.getFullYear()).slice(2)}${String(date.getMonth() + 1).padStart(2, "0")}`;
}

function yymmdd(date = new Date()): string {
  return `${yymm(date)}${String(date.getDate()).padStart(2, "0")}`;
}

type ErpPrefix = "LOT" | "PO" | "CAPA" | "TRF" | "PUR";
const PADDING = 3;

type SeriesRow = { allocated: number; prefix: string; padding: number };

async function companyId(tx: DbOrTx): Promise<string> {
  const result = await tx.execute(sql`SELECT id FROM crm_company LIMIT 1`);
  const row = result.rows[0] as { id: string } | undefined;
  if (!row) throw new Error("No crm_company row found — has the Phase 2 cutover run?");
  return row.id;
}

async function advance(
  tx: DbOrTx,
  company: string,
  documentType: string,
  periodKey: number
): Promise<SeriesRow | null> {
  const result = await tx.execute(sql`
    UPDATE crm_document_series
       SET next_number = next_number + 1, updated_at = NOW()
     WHERE company_id = ${company} AND document_type = ${documentType} AND financial_year = ${periodKey}
    RETURNING (next_number - 1)::int AS allocated, prefix, padding
  `);
  return (result.rows[0] as SeriesRow | undefined) ?? null;
}

export async function nextDocNumber(tx: DbOrTx, prefix: ErpPrefix, date = new Date()): Promise<string> {
  const period = yymm(date);
  const periodKey = Number(period);
  const company = await companyId(tx);

  let row = await advance(tx, company, prefix, periodKey);
  if (!row) {
    // First document of this type this month — create the series row,
    // tolerating a concurrent creator, then advance for real. id/updated_at
    // are supplied here because Prisma normally generates cuid()/@updatedAt
    // in the app, not the database (see AGENTS.md) — a habit the Phase 6
    // rename kept even though Prisma itself is gone, since nothing else here
    // sets a default for these columns.
    await tx.execute(sql`
      INSERT INTO crm_document_series
        (id, company_id, document_type, financial_year, prefix, padding, next_number, created_at, updated_at)
      VALUES (${randomUUID()}, ${company}, ${prefix}, ${periodKey}, ${prefix}, ${PADDING}, 1, NOW(), NOW())
      ON CONFLICT (company_id, document_type, financial_year) DO NOTHING
    `);
    row = await advance(tx, company, prefix, periodKey);
  }
  if (!row) throw new Error(`Could not allocate a ${prefix} number for ${period}`);

  return `${row.prefix}-${period}-${String(row.allocated).padStart(row.padding, "0")}`;
}

// Before Phase 3a, CRM's own LD-/CUST-/QT-/ORD- numbering (D:\urvar-crm\src\lib\id-sequences.ts,
// now retired along with the rest of that app) ran on COUNT(*)+1 against its
// own tables. The first time ERP started minting these numbers it had to
// not collide with CRM's existing count-based numbers, so unlike
// nextDocNumber (which always starts a fresh period at 1 — ERP's own
// LOT/PO/etc. never had pre-existing numbers in a DocumentSeries row), each
// of these series seeded its very first row from the highest number already
// on record for that year, not from 1 — now historical (any series already
// has a crm_document_series row from that one-time seed), but the seed path
// stays as a defensive fallback in case a series row is ever lost. Shared by
// Lead/Quotation/Order, which are all year-keyed (LD-YYYY-####, QT-YYYY-####,
// ORD-YYYY-####) — Customer's CUST-#### has no year, so it stays separate
// below rather than forcing a fourth shape into this helper.
async function seedYearKeyedNumber(tx: DbOrTx, table: string, column: string, prefix: string, year: number): Promise<number> {
  const pattern = `${prefix}-${year}-%`;
  const result = await tx.execute(sql`
    SELECT COALESCE(MAX(SUBSTRING(${sql.raw(column)} FROM '[0-9]+$')::int), 0) AS "maxN"
    FROM ${sql.raw(table)} WHERE ${sql.raw(column)} LIKE ${pattern}
  `);
  return Number((result.rows[0] as { maxN: number | string }).maxN);
}

async function nextYearKeyedCrmNumber(
  tx: DbOrTx,
  documentType: string,
  table: string,
  column: string,
  prefix: string,
  padding: number,
  date: Date
): Promise<string> {
  const year = date.getFullYear();
  const company = await companyId(tx);

  let row = await advance(tx, company, documentType, year);
  if (!row) {
    const seed = await seedYearKeyedNumber(tx, table, column, prefix, year);
    await tx.execute(sql`
      INSERT INTO crm_document_series
        (id, company_id, document_type, financial_year, prefix, padding, next_number, created_at, updated_at)
      VALUES (${randomUUID()}, ${company}, ${documentType}, ${year}, ${prefix}, ${padding}, ${seed + 1}, NOW(), NOW())
      ON CONFLICT (company_id, document_type, financial_year) DO NOTHING
    `);
    row = await advance(tx, company, documentType, year);
  }
  if (!row) throw new Error(`Could not allocate a ${documentType} number for ${year}`);

  return `${row.prefix}-${year}-${String(row.allocated).padStart(row.padding, "0")}`;
}

export async function nextLeadNumber(tx: DbOrTx, date = new Date()): Promise<string> {
  return nextYearKeyedCrmNumber(tx, "LEAD", "crm_leads", "lead_number", "LD", 4, date);
}

export async function nextQuotationNumber(tx: DbOrTx, date = new Date()): Promise<string> {
  return nextYearKeyedCrmNumber(tx, "QUOTATION", "crm_quotations", "quotation_number", "QT", 4, date);
}

export async function nextOrderNumber(tx: DbOrTx, date = new Date()): Promise<string> {
  return nextYearKeyedCrmNumber(tx, "ORDER", "crm_orders", "order_number", "ORD", 4, date);
}

// customerNumber has no year component (CUST-####, not CUST-YYYY-####,
// per D:\urvar-crm\src\lib\id-sequences.ts's generateCustomerNumber) —
// financialYear is a fixed bucket here, not an actual period, same trick
// ERP's own prefixes use for YYMM in nextDocNumber above. Seeded from CRM's
// existing highest number for the same reason nextLeadNumber is.
const CUSTOMER_SERIES_PERIOD = 0;

async function seedCustomerNumber(tx: DbOrTx): Promise<number> {
  const result = await tx.execute(sql`
    SELECT COALESCE(MAX(SUBSTRING(customer_number FROM '[0-9]+$')::int), 0) AS "maxN"
    FROM crm_customers WHERE customer_number LIKE 'CUST-%'
  `);
  return Number((result.rows[0] as { maxN: number | string }).maxN);
}

export async function nextCustomerNumber(tx: DbOrTx): Promise<string> {
  const company = await companyId(tx);

  let row = await advance(tx, company, "CUSTOMER", CUSTOMER_SERIES_PERIOD);
  if (!row) {
    const seed = await seedCustomerNumber(tx);
    await tx.execute(sql`
      INSERT INTO crm_document_series
        (id, company_id, document_type, financial_year, prefix, padding, next_number, created_at, updated_at)
      VALUES (${randomUUID()}, ${company}, 'CUSTOMER', ${CUSTOMER_SERIES_PERIOD}, 'CUST', 4, ${seed + 1}, NOW(), NOW())
      ON CONFLICT (company_id, document_type, financial_year) DO NOTHING
    `);
    row = await advance(tx, company, "CUSTOMER", CUSTOMER_SERIES_PERIOD);
  }
  if (!row) throw new Error("Could not allocate a customer number");

  return `${row.prefix}-${String(row.allocated).padStart(row.padding, "0")}`;
}

export async function nextBatchNumber(tx: DbOrTx, productCode: string, date = new Date()): Promise<string> {
  const day = yymmdd(date);
  const pattern = `UV-${productCode}-${day}-%`;
  const result = await tx.execute(sql`SELECT COUNT(*) as n FROM batches WHERE batch_no LIKE ${pattern}`);
  const n = Number((result.rows[0] as { n: number | string }).n);
  return `UV-${productCode}-${day}-${String(n + 1).padStart(2, "0")}`;
}
