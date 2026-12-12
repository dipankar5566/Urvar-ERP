// Ported from D:\urvar-crm\src\lib\accounting\bank-accounts.ts, adapted to
// Drizzle (unification roadmap Phase 4d).
import { randomUUID } from "crypto";
import { eq } from "drizzle-orm";
import { atomic, writeAudit } from "@/lib/ledger";
import type { Tx } from "@/db";
import { crmBankAccounts, crmLedgerAccounts } from "@/db/crm-schema";
import { postJournalEntry, reverseJournalEntry } from "./posting";
import { createLedgerAccount, nextChildCode } from "./ledger-accounts";
import { abs, isNegative, isZero, round, type MoneyInput } from "./money";

/**
 * Bank account master.
 *
 * The money still lives on a crm.LedgerAccount under 1120 Bank Accounts —
 * receipts, payments and transfers keep posting to that ledger exactly as
 * before — and BankAccount adds only the identity plus the opening
 * balance, which is posted once against OPENING_BALANCE_EQUITY.
 *
 * `isActive` here is a display flag for pickers; it does not deactivate the
 * ledger, so history and reversals against the account keep working.
 */

export class BankAccountError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BankAccountError";
  }
}

const BANK_GROUP_CODE = "1120";
const IFSC_PATTERN = /^[A-Z]{4}0[A-Z0-9]{6}$/;
const UPI_PATTERN = /^[a-zA-Z0-9._-]{2,256}@[a-zA-Z][a-zA-Z0-9.-]{1,63}$/;
const ACCOUNT_NUMBER_PATTERN = /^[0-9]{6,18}$/;

export type BankAccountDetails = {
  displayName: string;
  bankName?: string | null;
  branch?: string | null;
  accountNumber?: string | null;
  ifsc?: string | null;
  accountHolderName?: string | null;
  upiId?: string | null;
  isOverdraft?: boolean;
  printOnInvoice?: boolean;
};

export type CreateBankAccountInput = BankAccountDetails & {
  /** Signed; negative only for an overdraft account. */
  openingBalance?: MoneyInput;
  openingDate?: Date | null;
  /**
   * Attach details to a bank ledger that already exists (1121, 1122). Its
   * balance came from real postings, so no opening entry is posted and
   * `openingBalance` must be zero/omitted.
   */
  existingLedgerAccountId?: string | null;
  /** crm."User" id — the BankAccount.createdById column. */
  createdById: string;
  /** ERP's own numeric users.id — for writeAudit(), never stored on the row. */
  actorId: number;
};

const clean = (v: string | null | undefined) => (v ?? "").trim() || null;

function normalizeDetails(d: BankAccountDetails) {
  const displayName = d.displayName.trim();
  if (!displayName) throw new BankAccountError("A bank account needs a display name.");

  const ifsc = clean(d.ifsc)?.toUpperCase() ?? null;
  if (ifsc && !IFSC_PATTERN.test(ifsc)) {
    throw new BankAccountError(`"${ifsc}" is not a valid IFSC — 4 letters, a zero, then 6 letters or digits.`);
  }
  const accountNumber = clean(d.accountNumber)?.replace(/\s+/g, "") ?? null;
  if (accountNumber && !ACCOUNT_NUMBER_PATTERN.test(accountNumber)) {
    throw new BankAccountError("An account number is 6 to 18 digits.");
  }
  const upiId = clean(d.upiId);
  if (upiId && !UPI_PATTERN.test(upiId)) throw new BankAccountError(`"${upiId}" is not a valid UPI ID.`);

  return {
    displayName,
    bankName: clean(d.bankName),
    branch: clean(d.branch),
    accountNumber,
    ifsc,
    accountHolderName: clean(d.accountHolderName),
    upiId,
    isOverdraft: d.isOverdraft ?? false,
    printOnInvoice: d.printOnInvoice ?? false,
  };
}

async function assertLinkableBankLedger(tx: Tx, ledgerAccountId: string) {
  const accountRows = await tx.select().from(crmLedgerAccounts).where(eq(crmLedgerAccounts.id, ledgerAccountId));
  const account = accountRows[0];
  if (!account) throw new BankAccountError("That ledger account does not exist.");
  let parentCode: string | null = null;
  if (account.parentId) {
    const parentRows = await tx.select({ code: crmLedgerAccounts.code }).from(crmLedgerAccounts).where(eq(crmLedgerAccounts.id, account.parentId));
    parentCode = parentRows[0]?.code ?? null;
  }
  if (parentCode !== BANK_GROUP_CODE || !account.isPostable) {
    throw new BankAccountError(`${account.code} ${account.name} is not a bank ledger under ${BANK_GROUP_CODE} Bank Accounts.`);
  }
  const linkedRows = await tx.select().from(crmBankAccounts).where(eq(crmBankAccounts.ledgerAccountId, ledgerAccountId));
  if (linkedRows[0]) throw new BankAccountError(`${account.code} ${account.name} already has bank details (${linkedRows[0].displayName}).`);
  return account;
}

/** Post (or re-post) the opening balance. Dr bank / Cr OBE; mirrored for an overdraft. */
async function postOpening(
  tx: Tx,
  bank: { id: string; ledgerAccountId: string; displayName: string },
  amount: ReturnType<typeof round>,
  date: Date,
  revision: number,
  createdById: string,
  actorId: number
) {
  const value = abs(amount);
  const overdrawn = isNegative(amount);
  return postJournalEntry(
    {
      entryDate: date,
      narration: `Opening balance — ${bank.displayName}`,
      sourceType: "OPENING_BALANCE",
      sourceId: bank.id,
      idempotencyKey: `BANK_OPENING:${bank.id}:${revision}`,
      postedById: createdById,
      actorId,
      lines: [
        { accountId: bank.ledgerAccountId, ...(overdrawn ? { credit: value } : { debit: value }) },
        { accountKey: "OPENING_BALANCE_EQUITY", ...(overdrawn ? { debit: value } : { credit: value }) },
      ],
    },
    tx
  );
}

export async function createBankAccount(
  input: CreateBankAccountInput,
  existingTx?: Tx
): Promise<{ bankAccountId: string; ledgerAccountId: string; ledgerCode: string }> {
  const run = async (tx: Tx) => {
    const details = normalizeDetails(input);
    const opening = round(input.openingBalance ?? 0);
    if (isNegative(opening) && !details.isOverdraft) {
      throw new BankAccountError("Only an overdraft account can open with a negative balance.");
    }

    let ledgerAccountId: string;
    let ledgerCode: string;
    const linking = Boolean(input.existingLedgerAccountId);
    if (input.existingLedgerAccountId) {
      if (!isZero(opening)) {
        throw new BankAccountError("An existing bank ledger already carries its balance — leave the opening balance empty.");
      }
      const ledger = await assertLinkableBankLedger(tx, input.existingLedgerAccountId);
      ledgerAccountId = ledger.id;
      ledgerCode = ledger.code;
    } else {
      const code = await nextChildCode(BANK_GROUP_CODE, tx);
      const created = await createLedgerAccount(
        {
          code,
          name: `Bank - ${details.displayName}`,
          type: "ASSET",
          parentCode: BANK_GROUP_CODE,
          description: details.accountNumber ? `A/c ${details.accountNumber}${details.ifsc ? `, IFSC ${details.ifsc}` : ""}` : null,
        },
        tx
      );
      ledgerAccountId = created.accountId;
      ledgerCode = created.code;
    }

    const needsOpening = !isZero(opening);
    if (needsOpening && !input.openingDate) throw new BankAccountError("An opening balance needs an 'as of' date.");

    const bankId = randomUUID();
    const now = new Date().toISOString();
    await tx.insert(crmBankAccounts).values({
      id: bankId,
      ledgerAccountId,
      displayName: details.displayName,
      bankName: details.bankName,
      branch: details.branch,
      accountNumber: details.accountNumber,
      ifsc: details.ifsc,
      accountHolderName: details.accountHolderName,
      upiId: details.upiId,
      isOverdraft: details.isOverdraft,
      printOnInvoice: details.printOnInvoice,
      openingBalance: opening.toFixed(2),
      openingDate: input.openingDate ? input.openingDate.toISOString() : null,
      openingEntryId: null,
      openingRevision: 0,
      linkedExistingLedger: linking,
      isActive: true,
      createdById: input.createdById,
      createdAt: now,
      updatedAt: now,
      statementColumnMap: null,
    });

    if (needsOpening) {
      const posted = await postOpening(tx, { id: bankId, ledgerAccountId, displayName: details.displayName }, opening, input.openingDate!, 1, input.createdById, input.actorId);
      await tx.update(crmBankAccounts).set({ openingEntryId: posted.entryId, openingRevision: 1 }).where(eq(crmBankAccounts.id, bankId));
    }

    await writeAudit(tx, {
      actorId: input.actorId,
      action: "accounting.create_bank_account",
      entity: "crm.BankAccount",
      after: { bankAccountId: bankId, displayName: details.displayName, ledgerCode, openingBalance: opening.toFixed(2), linking },
    });

    return { bankAccountId: bankId, ledgerAccountId, ledgerCode };
  };

  if (existingTx) return run(existingTx);
  return atomic(run);
}

/** Edit identity fields only. Money changes go through `changeOpeningBalance`. */
export async function updateBankAccountDetails(
  input: BankAccountDetails & { bankAccountId: string; updatedById: string; actorId: number },
  existingTx?: Tx
): Promise<void> {
  const run = async (tx: Tx) => {
    const bankRows = await tx.select().from(crmBankAccounts).where(eq(crmBankAccounts.id, input.bankAccountId));
    const bank = bankRows[0];
    if (!bank) throw new BankAccountError("That bank account does not exist.");
    const details = normalizeDetails(input);
    if (!details.isOverdraft && isNegative(bank.openingBalance)) {
      throw new BankAccountError("This account opened overdrawn — change the opening balance before clearing the overdraft flag.");
    }

    await tx
      .update(crmBankAccounts)
      .set({
        displayName: details.displayName,
        bankName: details.bankName,
        branch: details.branch,
        accountNumber: details.accountNumber,
        ifsc: details.ifsc,
        accountHolderName: details.accountHolderName,
        upiId: details.upiId,
        isOverdraft: details.isOverdraft,
        printOnInvoice: details.printOnInvoice,
        updatedAt: new Date().toISOString(),
      })
      .where(eq(crmBankAccounts.id, bank.id));

    if (details.displayName !== bank.displayName && !bank.linkedExistingLedger) {
      await tx.update(crmLedgerAccounts).set({ name: `Bank - ${details.displayName}`, updatedAt: new Date().toISOString() }).where(eq(crmLedgerAccounts.id, bank.ledgerAccountId));
    }

    await writeAudit(tx, {
      actorId: input.actorId,
      action: "accounting.update_bank_account",
      entity: "crm.BankAccount",
      before: { displayName: bank.displayName, ifsc: bank.ifsc, accountNumber: bank.accountNumber },
      after: { displayName: details.displayName, ifsc: details.ifsc, accountNumber: details.accountNumber },
    });
  };

  if (existingTx) return run(existingTx);
  return atomic(run);
}

/**
 * Correct an opening balance: reverse the posted opening entry (never edit
 * it) and post the new figure under the next revision's idempotency key.
 */
export async function changeOpeningBalance(
  input: { bankAccountId: string; openingBalance: MoneyInput; openingDate: Date; reason: string; changedById: string; actorId: number },
  existingTx?: Tx
): Promise<void> {
  const run = async (tx: Tx) => {
    const bankRows = await tx.select().from(crmBankAccounts).where(eq(crmBankAccounts.id, input.bankAccountId));
    const bank = bankRows[0];
    if (!bank) throw new BankAccountError("That bank account does not exist.");
    if (bank.linkedExistingLedger) {
      throw new BankAccountError("This ledger's balance comes from existing postings — correct it with a journal entry instead.");
    }
    if (input.reason.trim().length < 3) throw new BankAccountError("Give a reason for changing the opening balance.");
    const opening = round(input.openingBalance);
    if (isNegative(opening) && !bank.isOverdraft) {
      throw new BankAccountError("Only an overdraft account can open with a negative balance.");
    }

    if (bank.openingEntryId) {
      await reverseJournalEntry({ entryId: bank.openingEntryId, reason: input.reason, postedById: input.changedById, actorId: input.actorId }, tx);
    }
    const revision = bank.openingRevision + 1;
    let openingEntryId: string | null = null;
    if (!isZero(opening)) {
      const posted = await postOpening(tx, { id: bank.id, ledgerAccountId: bank.ledgerAccountId, displayName: bank.displayName }, opening, input.openingDate, revision, input.changedById, input.actorId);
      openingEntryId = posted.entryId;
    }
    await tx
      .update(crmBankAccounts)
      .set({ openingBalance: opening.toFixed(2), openingDate: input.openingDate.toISOString(), openingEntryId, openingRevision: revision, updatedAt: new Date().toISOString() })
      .where(eq(crmBankAccounts.id, bank.id));

    await writeAudit(tx, {
      actorId: input.actorId,
      action: "accounting.change_bank_opening_balance",
      entity: "crm.BankAccount",
      before: { openingBalance: bank.openingBalance },
      after: { openingBalance: opening.toFixed(2), reason: input.reason },
    });
  };

  if (existingTx) return run(existingTx);
  return atomic(run);
}

export async function setBankAccountActive(input: { bankAccountId: string; isActive: boolean; changedById: string; actorId: number }, existingTx?: Tx): Promise<void> {
  const run = async (tx: Tx) => {
    const bankRows = await tx.select().from(crmBankAccounts).where(eq(crmBankAccounts.id, input.bankAccountId));
    const bank = bankRows[0];
    if (!bank) throw new BankAccountError("That bank account does not exist.");
    await tx.update(crmBankAccounts).set({ isActive: input.isActive, updatedAt: new Date().toISOString() }).where(eq(crmBankAccounts.id, bank.id));
    await writeAudit(tx, {
      actorId: input.actorId,
      action: "accounting.set_bank_account_active",
      entity: "crm.BankAccount",
      after: { isActive: input.isActive },
    });
  };

  if (existingTx) return run(existingTx);
  return atomic(run);
}
