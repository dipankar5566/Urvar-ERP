// Ported from D:\urvar-crm\src\lib\accounting\ledger-accounts.ts, adapted
// to Drizzle. Uses ERP's own writeAudit()/atomic() in place of CRM's
// logAudit()/$transaction, same as posting.ts — see that file's header
// comment on the actorId/postedById split.
import { randomUUID } from "crypto";
import { and, desc, eq, sum } from "drizzle-orm";
import { atomic, writeAudit } from "@/lib/ledger";
import type { DbOrTx, Tx } from "@/db";
import { crmAccountMappings, crmJournalEntries, crmJournalLines, crmLedgerAccounts } from "@/db/crm-schema";
import { defaultNormalBalance, type LedgerAccountTypeName, type NormalBalanceName } from "./chart-of-accounts";
import { toAmountString } from "./money";

/**
 * The only module outside ERP's own scripts permitted to write
 * crm.LedgerAccount — the same "one owner per table" discipline posting.ts
 * enforces for JournalEntry/JournalLine. The chart already exists live
 * (seeded by CRM); this module is for the rare new account an accountant
 * adds later (e.g. a new bank account, a loan account), not a seed path.
 */
export class LedgerAccountError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LedgerAccountError";
  }
}

const CODE_PATTERN = /^\d{4}$/;

export type CreateLedgerAccountInput = {
  code: string;
  name: string;
  type: LedgerAccountTypeName;
  parentCode: string;
  normalBalance?: NormalBalanceName;
  isPostable?: boolean;
  description?: string | null;
};

/** Create a new account under an existing group. */
export async function createLedgerAccount(input: CreateLedgerAccountInput, existingTx?: Tx): Promise<{ accountId: string; code: string }> {
  const run = async (tx: Tx): Promise<{ accountId: string; code: string }> => {
    const code = input.code.trim();
    if (!CODE_PATTERN.test(code)) {
      throw new LedgerAccountError(`"${code}" is not a valid account code — codes are exactly four digits.`);
    }
    const name = input.name.trim();
    if (!name) throw new LedgerAccountError("An account needs a name.");

    const existing = (await tx.select({ name: crmLedgerAccounts.name }).from(crmLedgerAccounts).where(eq(crmLedgerAccounts.code, code)))[0];
    if (existing) throw new LedgerAccountError(`Account code ${code} is already in use (${existing.name}).`);

    const parent = (await tx.select().from(crmLedgerAccounts).where(eq(crmLedgerAccounts.code, input.parentCode)))[0];
    if (!parent) throw new LedgerAccountError(`Parent account ${input.parentCode} does not exist.`);
    if (parent.isPostable) {
      throw new LedgerAccountError(`${parent.code} ${parent.name} is not a grouping account — accounts can only be created under a non-postable parent, or postings to the parent and its new sibling would double-count.`);
    }
    if (parent.type !== input.type) {
      throw new LedgerAccountError(`${parent.code} ${parent.name} is a ${parent.type} group — a ${input.type} account cannot live under it.`);
    }

    const accountId = randomUUID();
    const now = new Date().toISOString();
    await tx.insert(crmLedgerAccounts).values({
      id: accountId,
      code,
      name,
      type: input.type,
      normalBalance: input.normalBalance ?? defaultNormalBalance(input.type),
      parentId: parent.id,
      isPostable: input.isPostable ?? true,
      isSystem: false,
      isActive: true,
      description: input.description?.trim() || null,
      createdAt: now,
      updatedAt: now,
    });

    return { accountId, code };
  };

  if (existingTx) return run(existingTx);
  return atomic(run);
}

export type CreateLedgerAccountForActionInput = CreateLedgerAccountInput & { actorId: number };

/** Server Action wrapper: creates the account and writes the audit entry. */
export async function createLedgerAccountAudited(input: CreateLedgerAccountForActionInput): Promise<{ accountId: string; code: string }> {
  return atomic(async (tx) => {
    const result = await createLedgerAccount(input, tx);
    await writeAudit(tx, {
      actorId: input.actorId,
      action: "accounting.create_account",
      entity: "crm.LedgerAccount",
      after: { code: result.code, name: input.name, type: input.type, parentCode: input.parentCode },
    });
    return result;
  });
}

/**
 * Rename or re-describe an account. Always allowed, regardless of posting
 * history — names may be edited by an accountant.
 */
export async function renameLedgerAccount(input: { accountId: string; name: string; description?: string | null; actorId: number }, existingTx?: Tx): Promise<void> {
  const name = input.name.trim();
  if (!name) throw new LedgerAccountError("An account needs a name.");

  const run = async (tx: Tx): Promise<void> => {
    const account = (await tx.select().from(crmLedgerAccounts).where(eq(crmLedgerAccounts.id, input.accountId)))[0];
    if (!account) throw new LedgerAccountError("That account does not exist.");

    await tx.update(crmLedgerAccounts).set({ name, description: input.description?.trim() || null, updatedAt: new Date().toISOString() }).where(eq(crmLedgerAccounts.id, input.accountId));

    await writeAudit(tx, {
      actorId: input.actorId,
      action: "accounting.rename_account",
      entity: "crm.LedgerAccount",
      before: { name: account.name, description: account.description },
      after: { name, description: input.description ?? null },
    });
  };

  if (existingTx) return run(existingTx);
  return atomic(run);
}

/**
 * Activate or deactivate an account. Deactivation is refused whenever hiding
 * the account would hide something real: a system account, a non-zero
 * balance, an active child, or anything else still pointing at it.
 */
export async function setLedgerAccountActive(input: { accountId: string; isActive: boolean; actorId: number }, existingTx?: Tx): Promise<void> {
  const run = async (tx: Tx): Promise<void> => {
    const account = (await tx.select().from(crmLedgerAccounts).where(eq(crmLedgerAccounts.id, input.accountId)))[0];
    if (!account) throw new LedgerAccountError("That account does not exist.");
    if (account.isActive === input.isActive) return;

    if (!input.isActive) {
      if (account.isSystem) {
        throw new LedgerAccountError(`${account.code} ${account.name} is a system account and can never be deactivated — the posting service depends on it existing.`);
      }

      const mapping = (await tx.select({ key: crmAccountMappings.key }).from(crmAccountMappings).where(eq(crmAccountMappings.accountId, account.id)))[0];
      if (mapping) {
        throw new LedgerAccountError(`${account.code} ${account.name} is mapped to the posting role "${mapping.key}" — remap that role to a different account first.`);
      }

      const activeChild = (await tx.select({ id: crmLedgerAccounts.id }).from(crmLedgerAccounts).where(and(eq(crmLedgerAccounts.parentId, account.id), eq(crmLedgerAccounts.isActive, true))))[0];
      if (activeChild) {
        throw new LedgerAccountError(`${account.code} ${account.name} still has active child accounts — deactivate those first.`);
      }

      const agg = (
        await tx
          .select({ debit: sum(crmJournalLines.debit), credit: sum(crmJournalLines.credit) })
          .from(crmJournalLines)
          .innerJoin(crmJournalEntries, eq(crmJournalEntries.id, crmJournalLines.entryId))
          .where(eq(crmJournalLines.accountId, account.id))
      )[0];
      const net = toAmountString(Number(agg?.debit ?? 0) - Number(agg?.credit ?? 0));
      if (net !== "0.00") {
        throw new LedgerAccountError(`${account.code} ${account.name} has a non-zero balance — deactivating it would hide a real amount from every report.`);
      }
    }

    await tx.update(crmLedgerAccounts).set({ isActive: input.isActive, updatedAt: new Date().toISOString() }).where(eq(crmLedgerAccounts.id, account.id));

    await writeAudit(tx, {
      actorId: input.actorId,
      action: input.isActive ? "accounting.activate_account" : "accounting.deactivate_account",
      entity: "crm.LedgerAccount",
      before: { isActive: account.isActive },
      after: { isActive: input.isActive },
    });
  };

  if (existingTx) return run(existingTx);
  return atomic(run);
}

/**
 * The next free code under a parent group, for a form's placeholder.
 * Best-effort only: a concurrent create can still race it, which
 * createLedgerAccount()'s own unique-code check catches.
 */
export async function nextChildCode(parentCode: string, db: DbOrTx): Promise<string> {
  const parent = (await db.select().from(crmLedgerAccounts).where(eq(crmLedgerAccounts.code, parentCode)))[0];
  if (!parent) throw new LedgerAccountError(`Parent account ${parentCode} does not exist.`);

  const children = await db.select({ code: crmLedgerAccounts.code }).from(crmLedgerAccounts).where(eq(crmLedgerAccounts.parentId, parent.id)).orderBy(desc(crmLedgerAccounts.code)).limit(1);
  if (children.length === 0) return `${parentCode.slice(0, 3)}1`;

  return String(Number(children[0].code) + 1);
}
