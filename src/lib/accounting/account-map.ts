// Ported from D:\urvar-crm\src\lib\accounting\account-map.ts, adapted to
// Drizzle.
import { inArray } from "drizzle-orm";
import type { DbOrTx } from "@/db";
import { crmAccountMappings, crmLedgerAccounts } from "@/db/crm-schema";

/**
 * Named posting roles, resolved to real ledger accounts through the
 * crm.AccountMapping table.
 *
 * The point is that no account id or account code ever appears at a call
 * site. A posting says "debit AR_TRADE"; which account that is stays a
 * configuration decision an accountant can change without a deploy, and a
 * missing mapping fails loudly rather than silently posting somewhere
 * plausible six months later.
 *
 * Every key the live crm.AccountMapping table actually has (38 rows,
 * confirmed 2026-12-12) is listed here, not just the ones Phase 4a's posting
 * paths use — this is read-only resolution against existing configuration,
 * so there is no cost to declaring the full set CRM itself defines.
 */
export const ACCOUNT_KEYS = [
  "AR_TRADE",
  "AP_TRADE",
  "ADVANCE_FROM_CUSTOMER",
  "ADVANCE_TO_SUPPLIER",
  "SALES_REVENUE",
  "SALES_RETURNS",
  "FREIGHT_RECOVERED",
  "DISCOUNT_ALLOWED",
  "FREIGHT_INWARD",
  "GST_OUTPUT_CGST",
  "GST_OUTPUT_SGST",
  "GST_OUTPUT_IGST",
  "GST_OUTPUT_CESS",
  "GST_INPUT_CGST",
  "GST_INPUT_SGST",
  "GST_INPUT_IGST",
  "GST_INPUT_CESS",
  "CASH_ON_HAND",
  "BANK_DEFAULT",
  "INVENTORY_FINISHED_GOODS",
  "INVENTORY_RAW_MATERIAL",
  "COGS",
  "PURCHASES",
  "ROUND_OFF",
  "OPENING_BALANCE_EQUITY",
  "INTEREST_EXPENSE",
  "ASSET_DISPOSAL_GAIN_LOSS",
  "CASH_SHORT_OVER",
  "CASH_ADJUSTMENT_EQUITY",
  "BANK_ADJUSTMENT_EQUITY",
  "UNDEPOSITED_CHEQUES",
  "UNWITHDRAWN_CHEQUES",
  "LOAN_PROCESSING_FEE",
  "LOAN_CHARGES",
  "TDS_PAYABLE",
  "TCS_PAYABLE",
  "TDS_RECEIVABLE",
  "TCS_RECEIVABLE",
] as const;

export type AccountKey = (typeof ACCOUNT_KEYS)[number];

export type AccountMap = ReadonlyMap<AccountKey, string>;

/**
 * Load every mapping in one query.
 *
 * Deliberately not memoised: an admin may remap an account at runtime, and a
 * stale module-level cache in a long-lived `next start` process would keep
 * posting to the old account with no signal. Postings are rare and this is a
 * single indexed read, so the cache would buy nothing worth that risk.
 */
export async function loadAccountMap(db: DbOrTx): Promise<AccountMap> {
  const rows = await db.select({ key: crmAccountMappings.key, accountId: crmAccountMappings.accountId }).from(crmAccountMappings);
  return new Map(rows.map((r) => [r.key as AccountKey, r.accountId]));
}

/** Resolve one key, or throw naming the key that is missing. */
export function requireAccount(map: AccountMap, key: AccountKey): string {
  const id = map.get(key);
  if (!id) {
    throw new Error(`No ledger account is mapped to "${key}". Check crm.AccountMapping — a missing mapping needs an accountant's decision, not a code change.`);
  }
  return id;
}

export type MappingValidation = {
  ok: boolean;
  missing: AccountKey[];
  /** Mapped to an account that cannot receive postings — a real misconfiguration. */
  notPostable: { key: AccountKey; code: string; name: string }[];
  /** Mapped to an account that has been deactivated. */
  inactive: { key: AccountKey; code: string; name: string }[];
};

/**
 * Check that every key resolves to an active, postable account.
 *
 * Shown on the Chart of Accounts page. A mapping pointing at a parent
 * (non-postable) account is the failure mode worth catching early: it posts
 * fine and quietly double-counts in every rolled-up report.
 */
export async function validateAccountMappings(db: DbOrTx): Promise<MappingValidation> {
  const rows = await db
    .select({ key: crmAccountMappings.key, accountId: crmAccountMappings.accountId })
    .from(crmAccountMappings);

  const accountIds = rows.map((r) => r.accountId);
  const accounts = accountIds.length
    ? await db
        .select({ id: crmLedgerAccounts.id, code: crmLedgerAccounts.code, name: crmLedgerAccounts.name, isPostable: crmLedgerAccounts.isPostable, isActive: crmLedgerAccounts.isActive })
        .from(crmLedgerAccounts)
        .where(inArray(crmLedgerAccounts.id, accountIds))
    : [];
  const accountById = new Map(accounts.map((a) => [a.id, a]));
  const byKey = new Map(rows.map((r) => [r.key as AccountKey, accountById.get(r.accountId)]));

  const missing: AccountKey[] = [];
  const notPostable: MappingValidation["notPostable"] = [];
  const inactive: MappingValidation["inactive"] = [];

  for (const key of ACCOUNT_KEYS) {
    const account = byKey.get(key);
    if (!account) {
      missing.push(key);
      continue;
    }
    if (!account.isPostable) notPostable.push({ key, code: account.code, name: account.name });
    if (!account.isActive) inactive.push({ key, code: account.code, name: account.name });
  }

  return {
    ok: missing.length === 0 && notPostable.length === 0 && inactive.length === 0,
    missing,
    notPostable,
    inactive,
  };
}
