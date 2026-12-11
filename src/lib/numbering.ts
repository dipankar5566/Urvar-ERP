// Sequential document numbers: LOT-2607-001, PO-2607-002, ...
// Batch numbers: UV-VC-260707-01
//
// nextDocNumber() is built on crm."DocumentSeries" (unification roadmap
// Phase 3a) — a row-locked `UPDATE ... RETURNING` takes a row-level write
// lock for the duration of the enclosing transaction, so two concurrent
// callers serialise here and each gets its own number. This replaces the old
// `COUNT(*)+1` scheme, which wasn't gapless (a deleted row shifts it) and
// wasn't safe under concurrency (two concurrent saves could read the same
// count and collide) — a real bug in `procurement/actions.ts` and
// `production/actions.ts`, which deliberately don't wrap their mutations in
// `atomic()` (see AGENTS.md).
//
// crm.DocumentSeries is keyed on (companyId, documentType, financialYear)
// with a prefix/padding/nextNumber per row (ported from D:\urvar-crm, which
// still uses it for its own financial-year-numbered documents like
// INV/2026-27/0001). ERP's own prefixes (LOT/PO/CAPA/TRF/PUR) don't have a
// financial year — they reset every calendar month — so `financialYear`
// here is reused as a generic per-period bucket key (YYMM as an integer,
// e.g. 2612), not an actual financial year. The column doesn't care; its
// only job is uniqueness alongside companyId/documentType.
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
  const result = await tx.execute(sql`SELECT id FROM crm."Company" LIMIT 1`);
  const row = result.rows[0] as { id: string } | undefined;
  if (!row) throw new Error("No crm.Company row found — has the Phase 2 cutover run?");
  return row.id;
}

async function advance(
  tx: DbOrTx,
  company: string,
  documentType: string,
  periodKey: number
): Promise<SeriesRow | null> {
  const result = await tx.execute(sql`
    UPDATE crm."DocumentSeries"
       SET "nextNumber" = "nextNumber" + 1, "updatedAt" = NOW()
     WHERE "companyId" = ${company} AND "documentType" = ${documentType} AND "financialYear" = ${periodKey}
    RETURNING ("nextNumber" - 1)::int AS allocated, prefix, padding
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
    // tolerating a concurrent creator, then advance for real. id/updatedAt
    // are supplied here because Prisma normally generates cuid()/@updatedAt
    // in the app, not the database (see AGENTS.md).
    await tx.execute(sql`
      INSERT INTO crm."DocumentSeries"
        (id, "companyId", "documentType", "financialYear", prefix, padding, "nextNumber", "createdAt", "updatedAt")
      VALUES (${randomUUID()}, ${company}, ${prefix}, ${periodKey}, ${prefix}, ${PADDING}, 1, NOW(), NOW())
      ON CONFLICT ("companyId", "documentType", "financialYear") DO NOTHING
    `);
    row = await advance(tx, company, prefix, periodKey);
  }
  if (!row) throw new Error(`Could not allocate a ${prefix} number for ${period}`);

  return `${row.prefix}-${period}-${String(row.allocated).padStart(row.padding, "0")}`;
}

// CRM's own LD-/CUST-/QT-/ORD- numbering (D:\urvar-crm\src\lib\id-sequences.ts)
// still runs on COUNT(*)+1 as of this writing — not yet migrated onto
// DocumentSeries on the CRM side (see AGENTS.md's standing rules; tracked as
// "not done yet" in the unification plan). The first time ERP mints one of
// these numbers it must not collide with CRM's own count-based numbers, so
// unlike nextDocNumber (which always starts a fresh period at 1 — ERP's own
// LOT/PO/etc. never had pre-existing numbers in a DocumentSeries row), each
// of these series seeds its very first row from the highest number CRM's
// table already has for that year, not from 1. Shared by Lead/Quotation/
// Order, which are all year-keyed (LD-YYYY-####, QT-YYYY-####,
// ORD-YYYY-####) — Customer's CUST-#### has no year, so it stays separate
// below rather than forcing a fourth shape into this helper.
async function seedYearKeyedNumber(tx: DbOrTx, table: string, column: string, prefix: string, year: number): Promise<number> {
  const pattern = `${prefix}-${year}-%`;
  const result = await tx.execute(sql`
    SELECT COALESCE(MAX(SUBSTRING(${sql.raw(`"${column}"`)} FROM '[0-9]+$')::int), 0) AS "maxN"
    FROM crm.${sql.raw(`"${table}"`)} WHERE ${sql.raw(`"${column}"`)} LIKE ${pattern}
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
      INSERT INTO crm."DocumentSeries"
        (id, "companyId", "documentType", "financialYear", prefix, padding, "nextNumber", "createdAt", "updatedAt")
      VALUES (${randomUUID()}, ${company}, ${documentType}, ${year}, ${prefix}, ${padding}, ${seed + 1}, NOW(), NOW())
      ON CONFLICT ("companyId", "documentType", "financialYear") DO NOTHING
    `);
    row = await advance(tx, company, documentType, year);
  }
  if (!row) throw new Error(`Could not allocate a ${documentType} number for ${year}`);

  return `${row.prefix}-${year}-${String(row.allocated).padStart(row.padding, "0")}`;
}

export async function nextLeadNumber(tx: DbOrTx, date = new Date()): Promise<string> {
  return nextYearKeyedCrmNumber(tx, "LEAD", "Lead", "leadNumber", "LD", 4, date);
}

export async function nextQuotationNumber(tx: DbOrTx, date = new Date()): Promise<string> {
  return nextYearKeyedCrmNumber(tx, "QUOTATION", "Quotation", "quotationNumber", "QT", 4, date);
}

export async function nextOrderNumber(tx: DbOrTx, date = new Date()): Promise<string> {
  return nextYearKeyedCrmNumber(tx, "ORDER", "Order", "orderNumber", "ORD", 4, date);
}

// customerNumber has no year component (CUST-####, not CUST-YYYY-####,
// per D:\urvar-crm\src\lib\id-sequences.ts's generateCustomerNumber) —
// financialYear is a fixed bucket here, not an actual period, same trick
// ERP's own prefixes use for YYMM in nextDocNumber above. Seeded from CRM's
// existing highest number for the same reason nextLeadNumber is.
const CUSTOMER_SERIES_PERIOD = 0;

async function seedCustomerNumber(tx: DbOrTx): Promise<number> {
  const result = await tx.execute(sql`
    SELECT COALESCE(MAX(SUBSTRING("customerNumber" FROM '[0-9]+$')::int), 0) AS "maxN"
    FROM crm."Customer" WHERE "customerNumber" LIKE 'CUST-%'
  `);
  return Number((result.rows[0] as { maxN: number | string }).maxN);
}

export async function nextCustomerNumber(tx: DbOrTx): Promise<string> {
  const company = await companyId(tx);

  let row = await advance(tx, company, "CUSTOMER", CUSTOMER_SERIES_PERIOD);
  if (!row) {
    const seed = await seedCustomerNumber(tx);
    await tx.execute(sql`
      INSERT INTO crm."DocumentSeries"
        (id, "companyId", "documentType", "financialYear", prefix, padding, "nextNumber", "createdAt", "updatedAt")
      VALUES (${randomUUID()}, ${company}, 'CUSTOMER', ${CUSTOMER_SERIES_PERIOD}, 'CUST', 4, ${seed + 1}, NOW(), NOW())
      ON CONFLICT ("companyId", "documentType", "financialYear") DO NOTHING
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
