// Ported from D:\urvar-crm\src\lib\accounting\cash-bank.ts, adapted to
// Drizzle (unification roadmap Phase 4d).
import { randomUUID } from "crypto";
import { eq } from "drizzle-orm";
import { atomic, writeAudit } from "@/lib/ledger";
import type { Tx } from "@/db";
import { crmCashBankTransactions, crmLedgerAccounts } from "@/db/crm-schema";
import { postJournalEntry, reverseJournalEntry } from "./posting";
import { loadAccountMap, requireAccount } from "./account-map";
import { gt, round, type MoneyInput } from "./money";

/**
 * Cash and bank movements not already captured by a Receipt, Expense or
 * SupplierPayment: deposits, withdrawals, inter-account transfers, bank
 * charges, interest income, and a physical cash-count correction.
 *
 * `type` decides which side of the entry each account lands on, so the
 * caller never has to know debit-vs-credit itself.
 */

export class CashBankError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CashBankError";
  }
}

type BaseInput = {
  txnDate: Date;
  amount: MoneyInput;
  reference?: string | null;
  notes?: string | null;
  /** crm."User" id — the CashBankTransaction.createdById column. */
  createdById: string;
  /** ERP's own numeric users.id — for writeAudit(), never stored on the row. */
  actorId: number;
};

export type CreateCashBankTransactionInput =
  | (BaseInput & { type: "DEPOSIT"; bankAccountId: string })
  | (BaseInput & { type: "WITHDRAWAL"; bankAccountId: string })
  | (BaseInput & { type: "TRANSFER"; fromAccountId: string; toAccountId: string })
  | (BaseInput & { type: "BANK_CHARGE"; bankAccountId: string; expenseAccountId: string })
  | (BaseInput & { type: "INTEREST_INCOME"; bankAccountId: string; incomeAccountId: string })
  | (BaseInput & {
      type: "CASH_ADJUSTMENT";
      direction: "SHORTAGE" | "OVERAGE";
      /** Expense or equity account to offset the cash change. Defaults to CASH_ADJUSTMENT_EQUITY. */
      adjustmentAccountId?: string | null;
    })
  // A bank balance change with no cash side, offset to BANK_ADJUSTMENT_EQUITY.
  | (BaseInput & { type: "BANK_ADJ_INCREASE"; bankAccountId: string })
  | (BaseInput & { type: "BANK_ADJ_DECREASE"; bankAccountId: string });

type AccountTypeName = "ASSET" | "EXPENSE" | "INCOME" | "EQUITY";

async function assertAccountUsable(tx: Tx, accountId: string, expectType?: AccountTypeName | AccountTypeName[]) {
  const rows = await tx.select().from(crmLedgerAccounts).where(eq(crmLedgerAccounts.id, accountId));
  const account = rows[0];
  if (!account) throw new CashBankError("That account does not exist.");
  if (!account.isActive) throw new CashBankError(`${account.code} ${account.name} is inactive.`);
  if (!account.isPostable) throw new CashBankError(`${account.code} ${account.name} is a grouping account.`);
  const allowed = expectType === undefined ? null : Array.isArray(expectType) ? expectType : [expectType];
  if (allowed && !allowed.includes(account.type as AccountTypeName)) {
    throw new CashBankError(`${account.code} ${account.name} is not an ${allowed.join(" or ")} account.`);
  }
  return account;
}

/** A bank adjustment must hit a real bank ledger — a child of 1120 Bank Accounts. */
async function assertBankLedger(tx: Tx, accountId: string) {
  const account = await assertAccountUsable(tx, accountId, "ASSET");
  let parentCode: string | null = null;
  if (account.parentId) {
    const parentRows = await tx.select({ code: crmLedgerAccounts.code }).from(crmLedgerAccounts).where(eq(crmLedgerAccounts.id, account.parentId));
    parentCode = parentRows[0]?.code ?? null;
  }
  if (parentCode !== "1120") throw new CashBankError(`${account.code} ${account.name} is not a bank account (it is not under 1120 Bank Accounts).`);
  return account;
}

export async function createCashBankTransaction(input: CreateCashBankTransactionInput, existingTx?: Tx): Promise<{ transactionId: string }> {
  const run = async (tx: Tx): Promise<{ transactionId: string }> => {
    const amount = round(input.amount);
    if (!gt(amount, 0)) throw new CashBankError("Amount must be greater than zero.");

    const accountMap = await loadAccountMap(tx);
    const cashAccountId = requireAccount(accountMap, "CASH_ON_HAND");

    let debitAccountId: string;
    let creditAccountId: string;

    switch (input.type) {
      case "DEPOSIT": {
        await assertAccountUsable(tx, input.bankAccountId, "ASSET");
        debitAccountId = input.bankAccountId;
        creditAccountId = cashAccountId;
        break;
      }
      case "WITHDRAWAL": {
        await assertAccountUsable(tx, input.bankAccountId, "ASSET");
        debitAccountId = cashAccountId;
        creditAccountId = input.bankAccountId;
        break;
      }
      case "TRANSFER": {
        if (input.fromAccountId === input.toAccountId) throw new CashBankError("A transfer needs two different accounts.");
        await assertAccountUsable(tx, input.fromAccountId, "ASSET");
        await assertAccountUsable(tx, input.toAccountId, "ASSET");
        debitAccountId = input.toAccountId;
        creditAccountId = input.fromAccountId;
        break;
      }
      case "BANK_CHARGE": {
        await assertAccountUsable(tx, input.bankAccountId, "ASSET");
        await assertAccountUsable(tx, input.expenseAccountId, "EXPENSE");
        debitAccountId = input.expenseAccountId;
        creditAccountId = input.bankAccountId;
        break;
      }
      case "INTEREST_INCOME": {
        await assertAccountUsable(tx, input.bankAccountId, "ASSET");
        await assertAccountUsable(tx, input.incomeAccountId, "INCOME");
        debitAccountId = input.bankAccountId;
        creditAccountId = input.incomeAccountId;
        break;
      }
      case "CASH_ADJUSTMENT": {
        const offsetId = input.adjustmentAccountId || requireAccount(accountMap, "CASH_ADJUSTMENT_EQUITY");
        await assertAccountUsable(tx, offsetId, ["EXPENSE", "EQUITY"]);
        if (input.direction === "SHORTAGE") {
          debitAccountId = offsetId;
          creditAccountId = cashAccountId;
        } else {
          debitAccountId = cashAccountId;
          creditAccountId = offsetId;
        }
        break;
      }
      case "BANK_ADJ_INCREASE":
      case "BANK_ADJ_DECREASE": {
        await assertBankLedger(tx, input.bankAccountId);
        const offsetId = requireAccount(accountMap, "BANK_ADJUSTMENT_EQUITY");
        if (input.type === "BANK_ADJ_INCREASE") {
          debitAccountId = input.bankAccountId;
          creditAccountId = offsetId;
        } else {
          debitAccountId = offsetId;
          creditAccountId = input.bankAccountId;
        }
        break;
      }
    }

    const id = randomUUID();
    const now = new Date().toISOString();
    await tx.insert(crmCashBankTransactions).values({
      id,
      type: input.type,
      txnDate: input.txnDate.toISOString(),
      debitAccountId,
      creditAccountId,
      amount: amount.toFixed(2),
      reference: input.reference?.trim() || null,
      notes: input.notes?.trim() || null,
      postedEntryId: null,
      cancelledAt: null,
      createdById: input.createdById,
      createdAt: now,
    });

    const posted = await postJournalEntry(
      {
        entryDate: input.txnDate,
        narration: `${input.type.replace(/_/g, " ")} — ${input.reference?.trim() || id}`,
        sourceType: "CASH_BANK_TRANSFER",
        sourceId: id,
        idempotencyKey: `CASH_BANK_TRANSFER:${id}:1`,
        postedById: input.createdById,
        actorId: input.actorId,
        lines: [
          { accountId: debitAccountId, debit: amount },
          { accountId: creditAccountId, credit: amount },
        ],
      },
      tx
    );

    await tx.update(crmCashBankTransactions).set({ postedEntryId: posted.entryId }).where(eq(crmCashBankTransactions.id, id));

    await writeAudit(tx, {
      actorId: input.actorId,
      action: "accounting.create_cash_bank_transaction",
      entity: "crm.CashBankTransaction",
      after: { transactionId: id, type: input.type, amount: amount.toFixed(2) },
    });

    return { transactionId: id };
  };

  if (existingTx) return run(existingTx);
  return atomic(run);
}

export async function cancelCashBankTransaction(input: { transactionId: string; reason: string; cancelledById: string; actorId: number }, existingTx?: Tx): Promise<void> {
  const run = async (tx: Tx): Promise<void> => {
    const rows = await tx.select().from(crmCashBankTransactions).where(eq(crmCashBankTransactions.id, input.transactionId));
    const record = rows[0];
    if (!record) throw new CashBankError("That transaction does not exist.");
    if (record.cancelledAt) throw new CashBankError("Already cancelled.");
    if (!record.postedEntryId) throw new CashBankError("This transaction has no posting to reverse.");

    await reverseJournalEntry({ entryId: record.postedEntryId, reason: input.reason, postedById: input.cancelledById, actorId: input.actorId }, tx);
    await tx.update(crmCashBankTransactions).set({ cancelledAt: new Date().toISOString() }).where(eq(crmCashBankTransactions.id, record.id));

    await writeAudit(tx, {
      actorId: input.actorId,
      action: "accounting.cancel_cash_bank_transaction",
      entity: "crm.CashBankTransaction",
      after: { reason: input.reason },
    });
  };

  if (existingTx) return run(existingTx);
  return atomic(run);
}
