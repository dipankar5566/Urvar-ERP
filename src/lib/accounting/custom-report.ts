// Ported from D:\urvar-crm\src\lib\accounting\custom-report.ts (Phase 4f
// part 4). A user picks columns and filters over the All Transactions
// dataset; saved definitions are per user. Deliberately a thin filter/
// projection over `allTransactionsReport()` — never a separate query — so a
// custom report can never show a figure the All Transactions Report itself
// disagrees with.
//
// Two-id-space pattern: `createdById` is the crm.User id (text), matching
// the live `CustomReportDefinition` table's own FK; ERP's own numeric
// `actorId` is used only for `writeAudit()`, same split every other Phase 4
// lib file uses.
import { randomUUID } from "crypto";
import { eq } from "drizzle-orm";
import { atomic, writeAudit } from "@/lib/ledger";
import type { DbOrTx, Tx } from "@/db";
import { crmCustomReportDefinitions } from "@/db/crm-schema";
import { allTransactionsReport, type AllTransactionsRow } from "./transaction-reports";
import { gt, lt, money, toAmountString, type MoneyInput } from "./money";

export class CustomReportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CustomReportError";
  }
}

export const CUSTOM_REPORT_COLUMNS = [
  { key: "date", label: "Date" },
  { key: "referenceNo", label: "Reference No" },
  { key: "partyName", label: "Party Name" },
  { key: "categoryName", label: "Category Name" },
  { key: "transactionType", label: "Type" },
  { key: "total", label: "Total" },
  { key: "paymentType", label: "Payment Type" },
  { key: "paid", label: "Paid" },
  { key: "received", label: "Received" },
  { key: "balance", label: "Balance" },
  { key: "description", label: "Description" },
] as const;

export type CustomReportColumnKey = (typeof CUSTOM_REPORT_COLUMNS)[number]["key"];
const COLUMN_KEYS: readonly string[] = CUSTOM_REPORT_COLUMNS.map((c) => c.key);

export const CUSTOM_REPORT_TRANSACTION_TYPES: AllTransactionsRow["transactionType"][] = ["Sale", "Purchase", "Payment-In", "Payment-Out", "Expense"];

export type CustomReportFilter = {
  /** Empty or omitted = every type. */
  transactionTypes?: string[];
  partyContains?: string | null;
  minAmount?: MoneyInput;
  maxAmount?: MoneyInput;
};

function flattenRow(row: AllTransactionsRow): Record<CustomReportColumnKey, string> {
  return {
    date: new Date(row.date).toLocaleDateString("en-IN"),
    referenceNo: row.referenceNo ?? "",
    partyName: row.partyName ?? "",
    categoryName: row.categoryName ?? "",
    transactionType: row.transactionType,
    total: toAmountString(row.total),
    paymentType: row.paymentType ?? "",
    paid: row.paid ? toAmountString(row.paid) : "",
    received: row.received ? toAmountString(row.received) : "",
    balance: row.balance ? toAmountString(row.balance) : "",
    description: row.description ?? "",
  };
}

/** Only the known, valid keys — a stale saved definition naming a column that no longer exists is dropped silently rather than crashing the report. */
export function sanitizeColumns(columns: string[]): CustomReportColumnKey[] {
  const valid = columns.filter((c): c is CustomReportColumnKey => COLUMN_KEYS.includes(c));
  return valid.length > 0 ? valid : CUSTOM_REPORT_COLUMNS.map((c) => c.key);
}

export type CustomReportResult = {
  columns: { key: CustomReportColumnKey; label: string }[];
  rows: Record<string, string>[];
};

export async function runCustomReport(fromDate: Date, toDate: Date, columns: string[], filter: CustomReportFilter, db: DbOrTx): Promise<CustomReportResult> {
  const rows = await allTransactionsReport(fromDate, toDate, db);
  const partyContains = filter.partyContains?.trim().toLowerCase() || null;
  const types = filter.transactionTypes?.filter(Boolean) ?? [];

  const filtered = rows.filter((r) => {
    if (types.length > 0 && !types.includes(r.transactionType)) return false;
    if (partyContains && !(r.partyName ?? "").toLowerCase().includes(partyContains)) return false;
    if (filter.minAmount !== undefined && filter.minAmount !== null && lt(r.total, money(filter.minAmount))) return false;
    if (filter.maxAmount !== undefined && filter.maxAmount !== null && gt(r.total, money(filter.maxAmount))) return false;
    return true;
  });

  const picked = sanitizeColumns(columns);
  const colDefs = CUSTOM_REPORT_COLUMNS.filter((c) => picked.includes(c.key));
  const outRows = filtered.map((r) => {
    const flat = flattenRow(r);
    const out: Record<string, string> = {};
    for (const c of colDefs) out[c.label] = flat[c.key];
    return out;
  });

  return { columns: colDefs.map(({ key, label }) => ({ key, label })), rows: outRows };
}

export type SavedCustomReport = {
  id: string;
  name: string;
  columns: string[];
  transactionTypes: string[];
  partyContains: string | null;
  minAmount: string | null;
  maxAmount: string | null;
  createdAt: string;
};

export async function listCustomReportDefinitions(createdById: string, db: DbOrTx): Promise<SavedCustomReport[]> {
  const rows = await db.select().from(crmCustomReportDefinitions).where(eq(crmCustomReportDefinitions.createdById, createdById)).orderBy(crmCustomReportDefinitions.createdAt);
  return rows
    .map((r) => ({
      id: r.id,
      name: r.name,
      columns: r.columns,
      transactionTypes: r.transactionTypes,
      partyContains: r.partyContains,
      minAmount: r.minAmount ? toAmountString(r.minAmount) : null,
      maxAmount: r.maxAmount ? toAmountString(r.maxAmount) : null,
      createdAt: r.createdAt,
    }))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export async function saveCustomReportDefinition(
  input: { name: string; columns: string[]; transactionTypes: string[]; partyContains?: string | null; minAmount?: MoneyInput; maxAmount?: MoneyInput; createdById: string; actorId: number },
  existingTx?: Tx,
): Promise<{ id: string }> {
  const run = async (tx: Tx): Promise<{ id: string }> => {
    const name = input.name.trim();
    if (!name) throw new CustomReportError("Give this report a name.");
    const columns = sanitizeColumns(input.columns);
    const id = randomUUID();
    const now = new Date().toISOString();

    await tx.insert(crmCustomReportDefinitions).values({
      id,
      name,
      columns,
      transactionTypes: input.transactionTypes.filter(Boolean),
      partyContains: input.partyContains?.trim() || null,
      minAmount: input.minAmount !== undefined && input.minAmount !== null ? toAmountString(money(input.minAmount)) : null,
      maxAmount: input.maxAmount !== undefined && input.maxAmount !== null ? toAmountString(money(input.maxAmount)) : null,
      createdById: input.createdById,
      createdAt: now,
      updatedAt: now,
    });

    await writeAudit(tx, { actorId: input.actorId, action: "accounting.save_custom_report", entity: "crm.CustomReportDefinition", after: { id, name, columns } });
    return { id };
  };

  if (existingTx) return run(existingTx);
  return atomic(run);
}

/** Only the definition's own owner may delete it — saved per user, not a shared list anyone can prune. */
export async function deleteCustomReportDefinition(input: { id: string; deletedById: string; actorId: number }, existingTx?: Tx): Promise<void> {
  const run = async (tx: Tx): Promise<void> => {
    const rows = await tx.select().from(crmCustomReportDefinitions).where(eq(crmCustomReportDefinitions.id, input.id));
    const row = rows[0];
    if (!row) throw new CustomReportError("That saved report does not exist.");
    if (row.createdById !== input.deletedById) throw new CustomReportError("You can only delete your own saved reports.");

    await tx.delete(crmCustomReportDefinitions).where(eq(crmCustomReportDefinitions.id, input.id));
    await writeAudit(tx, { actorId: input.actorId, action: "accounting.delete_custom_report", entity: "crm.CustomReportDefinition", before: { id: input.id, name: row.name } });
  };

  if (existingTx) return run(existingTx);
  return atomic(run);
}
