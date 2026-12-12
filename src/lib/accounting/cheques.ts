// Ported from D:\urvar-crm\src\lib\accounting\cheques.ts, adapted to
// Drizzle (unification roadmap Phase 4d).
import { randomUUID } from "crypto";
import { eq } from "drizzle-orm";
import { atomic, writeAudit } from "@/lib/ledger";
import type { Tx } from "@/db";
import { crmCheques, crmLedgerAccounts } from "@/db/crm-schema";
import { postJournalEntry, reverseJournalEntry } from "./posting";
import { requireAccount, loadAccountMap } from "./account-map";
import { abs, type MoneyInput } from "./money";

/**
 * A cheque held in transit, between being received/issued and actually
 * clearing a bank.
 *
 * RECEIVED (from a customer, via recordReceipt): sits in UNDEPOSITED_CHEQUES
 * until deposited/cleared. ISSUED (to a supplier, via recordSupplierPayment):
 * sits in UNWITHDRAWN_CHEQUES until it clears the issuer's own bank. A
 * cheque's own account key (UNDEPOSITED_CHEQUES/UNWITHDRAWN_CHEQUES) is the
 * "account" its originating posting actually used in place of the deposit/
 * payment account the caller named — recordReceipt/recordSupplierPayment
 * branch on `method === "CHEQUE"` and open a cheque instead of crediting/
 * debiting that account directly.
 *
 * Lifecycle: OPEN -> DEPOSITED/CLEARED (transferCheque, posts the real
 * transfer out of the holding account into a real bank ledger) -> can be
 * reopened (reopenCheque, reverses the transfer) back to OPEN. CANCELLED
 * only while OPEN, when the parent Receipt/SupplierPayment is cancelled
 * (releaseChequeForCancellation).
 */

export class ChequeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ChequeError";
  }
}

export type OpenChequeForReceiptInput = {
  receiptId: string;
  amount: MoneyInput;
  chequeDate: Date;
  chequeNumber?: string | null;
};

/** Opens a RECEIVED cheque, held in UNDEPOSITED_CHEQUES. The caller posts the journal entry crediting that key — this only writes the Cheque row. */
export async function openChequeForReceipt(tx: Tx, input: OpenChequeForReceiptInput): Promise<{ chequeId: string }> {
  const id = randomUUID();
  const now = new Date().toISOString();
  await tx.insert(crmCheques).values({
    id,
    direction: "RECEIVED",
    status: "OPEN",
    chequeNumber: input.chequeNumber ?? null,
    amount: abs(input.amount).toFixed(2),
    chequeDate: input.chequeDate.toISOString(),
    receiptId: input.receiptId,
    supplierPaymentId: null,
    bankLedgerAccountId: null,
    transferDate: null,
    transferEntryId: null,
    transferRevision: 0,
    createdAt: now,
    updatedAt: now,
  });
  return { chequeId: id };
}

export type OpenChequeForSupplierPaymentInput = {
  supplierPaymentId: string;
  amount: MoneyInput;
  chequeDate: Date;
  chequeNumber?: string | null;
};

/** Opens an ISSUED cheque, held in UNWITHDRAWN_CHEQUES. */
export async function openChequeForSupplierPayment(tx: Tx, input: OpenChequeForSupplierPaymentInput): Promise<{ chequeId: string }> {
  const id = randomUUID();
  const now = new Date().toISOString();
  await tx.insert(crmCheques).values({
    id,
    direction: "ISSUED",
    status: "OPEN",
    chequeNumber: input.chequeNumber ?? null,
    amount: abs(input.amount).toFixed(2),
    chequeDate: input.chequeDate.toISOString(),
    receiptId: null,
    supplierPaymentId: input.supplierPaymentId,
    bankLedgerAccountId: null,
    transferDate: null,
    transferEntryId: null,
    transferRevision: 0,
    createdAt: now,
    updatedAt: now,
  });
  return { chequeId: id };
}

/** A bank adjustment/transfer destination must be a real bank ledger — a postable child of 1120 Bank Accounts. */
export async function assertBankLedger(tx: Tx, accountId: string): Promise<{ id: string; code: string; name: string }> {
  const rows = await tx.select().from(crmLedgerAccounts).where(eq(crmLedgerAccounts.id, accountId));
  const account = rows[0];
  if (!account) throw new ChequeError("That account does not exist.");
  if (!account.isActive || !account.isPostable) throw new ChequeError(`${account.code} ${account.name} is not an active, postable account.`);
  let parentCode: string | null = null;
  if (account.parentId) {
    const parentRows = await tx.select({ code: crmLedgerAccounts.code }).from(crmLedgerAccounts).where(eq(crmLedgerAccounts.id, account.parentId));
    parentCode = parentRows[0]?.code ?? null;
  }
  if (parentCode !== "1120") throw new ChequeError(`${account.code} ${account.name} is not a bank account (it is not under 1120 Bank Accounts).`);
  return account;
}

export type TransferChequeInput = {
  chequeId: string;
  /** The real bank ledger the cheque is deposited into (RECEIVED) or withdrawn from (ISSUED). */
  bankLedgerAccountId: string;
  transferDate: Date;
  postedById: string;
  actorId: number;
};

/**
 * Move a cheque out of the holding account into a real bank ledger —
 * "deposited" for a RECEIVED cheque, "cleared"/withdrawn for an ISSUED one.
 * Posts `CHEQUE_TRANSFER:<chequeId>:<revision>` so a reopen-then-retransfer
 * cycle gets a fresh idempotency key each time.
 */
export async function transferCheque(input: TransferChequeInput, existingTx?: Tx): Promise<{ journalEntryId: string }> {
  const run = async (tx: Tx): Promise<{ journalEntryId: string }> => {
    const rows = await tx.select().from(crmCheques).where(eq(crmCheques.id, input.chequeId));
    const cheque = rows[0];
    if (!cheque) throw new ChequeError("Cheque not found.");
    if (cheque.status !== "OPEN") throw new ChequeError(`This cheque is ${cheque.status.toLowerCase()}; it is not open for transfer.`);
    if (input.transferDate.getTime() < new Date(cheque.chequeDate).getTime()) {
      throw new ChequeError("Transfer date cannot be before the date on the cheque.");
    }

    const bank = await assertBankLedger(tx, input.bankLedgerAccountId);
    const accountMap = await loadAccountMap(tx);
    const holdingKey = cheque.direction === "RECEIVED" ? "UNDEPOSITED_CHEQUES" : "UNWITHDRAWN_CHEQUES";
    const holdingAccountId = requireAccount(accountMap, holdingKey);

    const revision = cheque.transferRevision + 1;
    const posted = await postJournalEntry(
      {
        entryDate: input.transferDate,
        narration: `Cheque ${cheque.chequeNumber ?? cheque.id} ${cheque.direction === "RECEIVED" ? "deposited" : "cleared"} — ${bank.code} ${bank.name}`,
        sourceType: "CHEQUE_TRANSFER",
        sourceId: cheque.id,
        idempotencyKey: `CHEQUE_TRANSFER:${cheque.id}:${revision}`,
        postedById: input.postedById,
        actorId: input.actorId,
        lines:
          cheque.direction === "RECEIVED"
            ? [{ accountId: bank.id, debit: cheque.amount }, { accountId: holdingAccountId, credit: cheque.amount }]
            : [{ accountId: holdingAccountId, debit: cheque.amount }, { accountId: bank.id, credit: cheque.amount }],
      },
      tx
    );

    await tx
      .update(crmCheques)
      .set({
        status: cheque.direction === "RECEIVED" ? "DEPOSITED" : "CLEARED",
        bankLedgerAccountId: bank.id,
        transferDate: input.transferDate.toISOString(),
        transferEntryId: posted.entryId,
        transferRevision: revision,
        updatedAt: new Date().toISOString(),
      })
      .where(eq(crmCheques.id, cheque.id));

    await writeAudit(tx, {
      actorId: input.actorId,
      action: "accounting.transfer_cheque",
      entity: "crm.Cheque",
      before: { status: cheque.status },
      after: { status: cheque.direction === "RECEIVED" ? "DEPOSITED" : "CLEARED", bankLedgerAccountId: bank.id },
    });

    return { journalEntryId: posted.entryId };
  };

  if (existingTx) return run(existingTx);
  return atomic(run);
}

export type ReopenChequeInput = {
  chequeId: string;
  reason: string;
  postedById: string;
  actorId: number;
};

/** Reverses the transfer posting and puts the cheque back to OPEN — a bounced deposit, a bank-side correction. */
export async function reopenCheque(input: ReopenChequeInput, existingTx?: Tx): Promise<void> {
  const run = async (tx: Tx): Promise<void> => {
    const rows = await tx.select().from(crmCheques).where(eq(crmCheques.id, input.chequeId));
    const cheque = rows[0];
    if (!cheque) throw new ChequeError("Cheque not found.");
    if (cheque.status !== "DEPOSITED" && cheque.status !== "CLEARED") {
      throw new ChequeError(`Only a deposited/cleared cheque can be reopened; this one is ${cheque.status}.`);
    }
    if (!cheque.transferEntryId) throw new ChequeError("This cheque has no transfer posting to reverse.");

    await reverseJournalEntry({ entryId: cheque.transferEntryId, reason: input.reason, postedById: input.postedById, actorId: input.actorId }, tx);

    await tx
      .update(crmCheques)
      .set({ status: "OPEN", bankLedgerAccountId: null, transferDate: null, transferEntryId: null, updatedAt: new Date().toISOString() })
      .where(eq(crmCheques.id, cheque.id));

    await writeAudit(tx, {
      actorId: input.actorId,
      action: "accounting.reopen_cheque",
      entity: "crm.Cheque",
      before: { status: cheque.status },
      after: { status: "OPEN", reason: input.reason },
    });
  };

  if (existingTx) return run(existingTx);
  return atomic(run);
}

/**
 * Release (cancel) a cheque still OPEN because its parent Receipt/
 * SupplierPayment is being cancelled. Called from inside
 * cancelReceipt/cancelSupplierPayment's own transaction — `where` names
 * exactly one of receiptId/supplierPaymentId, matching whichever parent is
 * cancelling. A no-op when that parent never opened a cheque (not every
 * receipt/payment is a cheque).
 */
export async function releaseChequeForCancellation(tx: Tx, where: { receiptId: string } | { supplierPaymentId: string }): Promise<void> {
  const column = "receiptId" in where ? crmCheques.receiptId : crmCheques.supplierPaymentId;
  const value = "receiptId" in where ? where.receiptId : where.supplierPaymentId;
  const rows = await tx.select().from(crmCheques).where(eq(column, value));
  const cheque = rows[0];
  if (!cheque) return;
  if (cheque.status !== "OPEN") {
    throw new ChequeError(`This cheque is ${cheque.status.toLowerCase()}, not OPEN — reopen it before cancelling the ${"receiptId" in where ? "receipt" : "payment"}.`);
  }
  await tx.update(crmCheques).set({ status: "CANCELLED", updatedAt: new Date().toISOString() }).where(eq(crmCheques.id, cheque.id));
}
