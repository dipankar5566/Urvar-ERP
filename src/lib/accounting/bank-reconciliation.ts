// Ported from D:\urvar-crm\src\lib\accounting\bank-reconciliation.ts,
// adapted to Drizzle (unification roadmap Phase 4d).
import { randomUUID } from "crypto";
import { and, eq, lte, notInArray } from "drizzle-orm";
import { atomic, writeAudit } from "@/lib/ledger";
import type { DbOrTx, Tx } from "@/db";
import { crmBankAccounts, crmBankStatementLines, crmCashBankTransactions, crmJournalEntries, crmJournalLines } from "@/db/crm-schema";
import { createCashBankTransaction } from "./cash-bank";
import { add, gt, isZero, money, round, sub, sum, type Money, type MoneyInput } from "./money";

/**
 * Bank reconciliation — Urvar's own design, not Vyapar parity.
 *
 * Upload a bank statement, auto-match statement lines to already-posted
 * JournalLines on that bank's ledger by amount + a date window, confirm
 * the rest by hand, and let an unmatched statement line (a bank charge,
 * interest) become a CashBankTransaction in one click.
 *
 * This module never posts a journal entry itself — createCashBankTransaction
 * does that. Reconciliation only links rows that already happened.
 */

export class ReconciliationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ReconciliationError";
  }
}

/** A statement date either side of a journal entry's date still counts as a plausible match — bank-processing lag, not a different transaction. */
const MATCH_WINDOW_DAYS = 5;

export type StatementRow = {
  txnDate: Date;
  description: string;
  reference?: string | null;
  /** Money out of the account, per the statement. Exactly one of withdrawal/deposit should be non-zero. */
  withdrawal: MoneyInput;
  deposit: MoneyInput;
};

export type ImportResult = { importBatch: string; imported: number; autoMatched: number };

async function assertBankAccount(tx: Tx, bankAccountId: string) {
  const rows = await tx.select().from(crmBankAccounts).where(eq(crmBankAccounts.id, bankAccountId));
  const bank = rows[0];
  if (!bank) throw new ReconciliationError("That bank account does not exist.");
  return bank;
}

/**
 * Import a batch of already-parsed statement rows and auto-match what can
 * be matched with confidence. Rows failing basic sanity (zero amount, both
 * sides set) are skipped rather than rejecting the whole file.
 */
export async function importBankStatement(input: { bankAccountId: string; rows: StatementRow[]; createdById: string; actorId: number }, existingTx?: Tx): Promise<ImportResult> {
  const run = async (tx: Tx): Promise<ImportResult> => {
    await assertBankAccount(tx, input.bankAccountId);
    const importBatch = randomUUID();

    const clean = input.rows
      .map((r) => ({ ...r, withdrawal: round(r.withdrawal), deposit: round(r.deposit) }))
      .filter((r) => !isZero(r.withdrawal) !== !isZero(r.deposit)); // exactly one side non-zero

    if (clean.length === 0) {
      throw new ReconciliationError("No usable rows — every row was either blank or had both withdrawal and deposit set.");
    }

    const now = new Date().toISOString();
    await tx.insert(crmBankStatementLines).values(
      clean.map((r) => ({
        id: randomUUID(),
        bankAccountId: input.bankAccountId,
        importBatch,
        txnDate: r.txnDate.toISOString(),
        description: r.description.trim() || "(no description)",
        reference: r.reference?.trim() || null,
        withdrawal: r.withdrawal.toFixed(2),
        deposit: r.deposit.toFixed(2),
        status: "UNMATCHED" as const,
        matchedJournalLineId: null,
        matchedAt: null,
        matchedById: null,
        createdById: input.createdById,
        createdAt: now,
      }))
    );

    const { matched } = await autoMatchBankAccount({ bankAccountId: input.bankAccountId, matchedById: input.createdById }, tx);

    await writeAudit(tx, {
      actorId: input.actorId,
      action: "accounting.import_bank_statement",
      entity: "crm.BankStatementImport",
      after: { bankAccountId: input.bankAccountId, importBatch, rows: clean.length, autoMatched: matched },
    });

    return { importBatch, imported: clean.length, autoMatched: matched };
  };

  if (existingTx) return run(existingTx);
  return atomic(run);
}

/**
 * Run (or re-run) auto-matching for every UNMATCHED line on one bank.
 * Deterministic single pass: a journal line is consumed by at most one
 * statement line within the run, tracked in-memory, then persisted — the
 * live DB's unique index on matchedJournalLineId is the backstop, not the
 * primary mechanism.
 */
export async function autoMatchBankAccount(input: { bankAccountId: string; matchedById: string }, existingTx?: Tx): Promise<{ matched: number }> {
  const run = async (tx: Tx): Promise<{ matched: number }> => {
    const bank = await assertBankAccount(tx, input.bankAccountId);

    const unmatchedLines = await tx.select().from(crmBankStatementLines).where(and(eq(crmBankStatementLines.bankAccountId, input.bankAccountId), eq(crmBankStatementLines.status, "UNMATCHED")));

    const claimed = (await tx.select({ id: crmBankStatementLines.matchedJournalLineId }).from(crmBankStatementLines).where(eq(crmBankStatementLines.bankAccountId, input.bankAccountId)))
      .map((r) => r.id)
      .filter((id): id is string => id !== null);

    const candidateJournalLines = await tx
      .select({ id: crmJournalLines.id, debit: crmJournalLines.debit, credit: crmJournalLines.credit, entryDate: crmJournalEntries.entryDate })
      .from(crmJournalLines)
      .innerJoin(crmJournalEntries, eq(crmJournalEntries.id, crmJournalLines.entryId))
      .where(and(eq(crmJournalLines.accountId, bank.ledgerAccountId), eq(crmJournalEntries.status, "POSTED"), claimed.length > 0 ? notInArray(crmJournalLines.id, claimed) : undefined));

    const consumed = new Set<string>();
    let matched = 0;

    for (const line of unmatchedLines) {
      const isDeposit = gt(line.deposit, 0);
      const amount = isDeposit ? line.deposit : line.withdrawal;
      const txnDate = new Date(line.txnDate);

      let best: { id: string; diffDays: number } | null = null;
      for (const jl of candidateJournalLines) {
        if (consumed.has(jl.id)) continue;
        const side = isDeposit ? jl.debit : jl.credit;
        if (!money(side).equals(money(amount))) continue;
        const diffMs = Math.abs(new Date(jl.entryDate).getTime() - txnDate.getTime());
        const diffDays = diffMs / 86_400_000;
        if (diffDays > MATCH_WINDOW_DAYS) continue;
        if (!best || diffDays < best.diffDays) best = { id: jl.id, diffDays };
      }

      if (best) {
        consumed.add(best.id);
        await tx
          .update(crmBankStatementLines)
          .set({ status: "MATCHED", matchedJournalLineId: best.id, matchedAt: new Date().toISOString(), matchedById: input.matchedById })
          .where(eq(crmBankStatementLines.id, line.id));
        matched++;
      }
    }

    return { matched };
  };

  if (existingTx) return run(existingTx);
  return atomic(run);
}

/** Manually confirm a match the auto-matcher missed or got wrong. */
export async function matchStatementLine(input: { statementLineId: string; journalLineId: string; matchedById: string; actorId: number }, existingTx?: Tx): Promise<void> {
  const run = async (tx: Tx): Promise<void> => {
    const lineRows = await tx.select().from(crmBankStatementLines).where(eq(crmBankStatementLines.id, input.statementLineId));
    const line = lineRows[0];
    if (!line) throw new ReconciliationError("That statement line does not exist.");
    if (line.status === "MATCHED") throw new ReconciliationError("This statement line is already matched.");

    const journalLineRows = await tx.select().from(crmJournalLines).where(eq(crmJournalLines.id, input.journalLineId));
    const journalLine = journalLineRows[0];
    if (!journalLine) throw new ReconciliationError("That journal line does not exist.");

    const bankRows = await tx.select().from(crmBankAccounts).where(eq(crmBankAccounts.id, line.bankAccountId));
    const bank = bankRows[0];
    if (!bank) throw new ReconciliationError("That bank account does not exist.");
    if (journalLine.accountId !== bank.ledgerAccountId) throw new ReconciliationError("That journal line is not on this bank's ledger account.");

    const alreadyClaimed = await tx.select().from(crmBankStatementLines).where(eq(crmBankStatementLines.matchedJournalLineId, input.journalLineId));
    if (alreadyClaimed.length > 0) throw new ReconciliationError("That journal line is already matched to another statement line.");

    await tx
      .update(crmBankStatementLines)
      .set({ status: "MATCHED", matchedJournalLineId: journalLine.id, matchedAt: new Date().toISOString(), matchedById: input.matchedById })
      .where(eq(crmBankStatementLines.id, line.id));

    await writeAudit(tx, {
      actorId: input.actorId,
      action: "accounting.match_statement_line",
      entity: "crm.BankStatementLine",
      before: { status: "UNMATCHED" },
      after: { status: "MATCHED", journalLineId: journalLine.id },
    });
  };

  if (existingTx) return run(existingTx);
  return atomic(run);
}

/** Undo a match — the line goes back to the unmatched pool on both sides. */
export async function unmatchStatementLine(input: { statementLineId: string; unmatchedById: string; actorId: number }, existingTx?: Tx): Promise<void> {
  const run = async (tx: Tx): Promise<void> => {
    const lineRows = await tx.select().from(crmBankStatementLines).where(eq(crmBankStatementLines.id, input.statementLineId));
    const line = lineRows[0];
    if (!line) throw new ReconciliationError("That statement line does not exist.");
    if (line.status !== "MATCHED") throw new ReconciliationError("This statement line is not matched.");

    await tx.update(crmBankStatementLines).set({ status: "UNMATCHED", matchedJournalLineId: null, matchedAt: null, matchedById: null }).where(eq(crmBankStatementLines.id, line.id));

    await writeAudit(tx, { actorId: input.actorId, action: "accounting.unmatch_statement_line", entity: "crm.BankStatementLine", before: { status: "MATCHED" }, after: { status: "UNMATCHED" } });
  };

  if (existingTx) return run(existingTx);
  return atomic(run);
}

/** Mark a statement line as reviewed-and-excluded (a duplicate row, a bank error) without matching it to anything. */
export async function ignoreStatementLine(input: { statementLineId: string; ignoredById: string; actorId: number }, existingTx?: Tx): Promise<void> {
  const run = async (tx: Tx): Promise<void> => {
    const lineRows = await tx.select().from(crmBankStatementLines).where(eq(crmBankStatementLines.id, input.statementLineId));
    const line = lineRows[0];
    if (!line) throw new ReconciliationError("That statement line does not exist.");
    if (line.status !== "UNMATCHED") throw new ReconciliationError("Only an unmatched line can be ignored.");

    await tx.update(crmBankStatementLines).set({ status: "IGNORED" }).where(eq(crmBankStatementLines.id, line.id));
    await writeAudit(tx, { actorId: input.actorId, action: "accounting.ignore_statement_line", entity: "crm.BankStatementLine", before: { status: "UNMATCHED" }, after: { status: "IGNORED" } });
  };

  if (existingTx) return run(existingTx);
  return atomic(run);
}

/** Bring an ignored line back into the unmatched pool. */
export async function restoreStatementLine(input: { statementLineId: string; restoredById: string; actorId: number }, existingTx?: Tx): Promise<void> {
  const run = async (tx: Tx): Promise<void> => {
    const lineRows = await tx.select().from(crmBankStatementLines).where(eq(crmBankStatementLines.id, input.statementLineId));
    const line = lineRows[0];
    if (!line) throw new ReconciliationError("That statement line does not exist.");
    if (line.status !== "IGNORED") throw new ReconciliationError("Only an ignored line can be restored.");

    await tx.update(crmBankStatementLines).set({ status: "UNMATCHED" }).where(eq(crmBankStatementLines.id, line.id));
    await writeAudit(tx, { actorId: input.actorId, action: "accounting.restore_statement_line", entity: "crm.BankStatementLine", before: { status: "IGNORED" }, after: { status: "UNMATCHED" } });
  };

  if (existingTx) return run(existingTx);
  return atomic(run);
}

/**
 * Delete every still-unmatched/ignored line of one import batch — the undo
 * path for a bad upload. Refuses if any row in the batch has already been
 * matched: unmatch it first.
 */
export async function deleteStatementImport(input: { bankAccountId: string; importBatch: string; deletedById: string; actorId: number }, existingTx?: Tx): Promise<{ deleted: number }> {
  const run = async (tx: Tx): Promise<{ deleted: number }> => {
    const lines = await tx.select().from(crmBankStatementLines).where(and(eq(crmBankStatementLines.bankAccountId, input.bankAccountId), eq(crmBankStatementLines.importBatch, input.importBatch)));
    if (lines.length === 0) throw new ReconciliationError("That import batch does not exist.");
    if (lines.some((l) => l.status === "MATCHED")) throw new ReconciliationError("This import has matched lines — unmatch them before deleting the import.");

    await tx.delete(crmBankStatementLines).where(and(eq(crmBankStatementLines.bankAccountId, input.bankAccountId), eq(crmBankStatementLines.importBatch, input.importBatch)));
    await writeAudit(tx, { actorId: input.actorId, action: "accounting.delete_statement_import", entity: "crm.BankStatementImport", before: { rows: lines.length } });
    return { deleted: lines.length };
  };

  if (existingTx) return run(existingTx);
  return atomic(run);
}

/** Save (or update) the column mapping for a bank, so the next import skips the mapping step. */
export async function saveStatementColumnMap(input: { bankAccountId: string; columnMap: Record<string, string>; savedById: string; actorId: number }, existingTx?: Tx): Promise<void> {
  const run = async (tx: Tx): Promise<void> => {
    await assertBankAccount(tx, input.bankAccountId);
    await tx.update(crmBankAccounts).set({ statementColumnMap: input.columnMap, updatedAt: new Date().toISOString() }).where(eq(crmBankAccounts.id, input.bankAccountId));
    await writeAudit(tx, { actorId: input.actorId, action: "accounting.save_statement_column_map", entity: "crm.BankAccount", after: { statementColumnMap: input.columnMap } });
  };

  if (existingTx) return run(existingTx);
  return atomic(run);
}

/**
 * Turn an unmatched statement line into a CashBankTransaction (a bank
 * charge or interest the books don't have yet), then match the two.
 */
export async function createTransactionFromStatementLine(
  input: ({ statementLineId: string; type: "BANK_CHARGE"; expenseAccountId: string } | { statementLineId: string; type: "INTEREST_INCOME"; incomeAccountId: string }) & { createdById: string; actorId: number },
  existingTx?: Tx
): Promise<{ transactionId: string }> {
  const run = async (tx: Tx): Promise<{ transactionId: string }> => {
    const lineRows = await tx.select().from(crmBankStatementLines).where(eq(crmBankStatementLines.id, input.statementLineId));
    const line = lineRows[0];
    if (!line) throw new ReconciliationError("That statement line does not exist.");
    if (line.status !== "UNMATCHED") throw new ReconciliationError("This statement line is not unmatched.");
    const bankRows = await tx.select().from(crmBankAccounts).where(eq(crmBankAccounts.id, line.bankAccountId));
    const bank = bankRows[0];
    if (!bank) throw new ReconciliationError("That bank account does not exist.");

    const isCharge = input.type === "BANK_CHARGE";
    if (isCharge && !gt(line.withdrawal, 0)) throw new ReconciliationError("A bank charge must come from a withdrawal line.");
    if (!isCharge && !gt(line.deposit, 0)) throw new ReconciliationError("Interest income must come from a deposit line.");
    const amount = isCharge ? line.withdrawal : line.deposit;

    const result = await createCashBankTransaction(
      isCharge
        ? { type: "BANK_CHARGE", txnDate: new Date(line.txnDate), amount, bankAccountId: bank.ledgerAccountId, expenseAccountId: input.expenseAccountId, reference: line.reference, notes: line.description, createdById: input.createdById, actorId: input.actorId }
        : { type: "INTEREST_INCOME", txnDate: new Date(line.txnDate), amount, bankAccountId: bank.ledgerAccountId, incomeAccountId: input.incomeAccountId, reference: line.reference, notes: line.description, createdById: input.createdById, actorId: input.actorId },
      tx
    );

    const txnRows = await tx.select().from(crmCashBankTransactions).where(eq(crmCashBankTransactions.id, result.transactionId));
    const txn = txnRows[0];
    if (!txn?.postedEntryId) throw new ReconciliationError("The cash/bank transaction was not posted.");
    const journalLineRows = await tx.select({ id: crmJournalLines.id }).from(crmJournalLines).where(and(eq(crmJournalLines.entryId, txn.postedEntryId), eq(crmJournalLines.accountId, bank.ledgerAccountId)));
    const journalLine = journalLineRows[0];
    if (!journalLine) throw new ReconciliationError("Could not find the bank-side journal line for the new transaction.");
    const journalLineId = journalLine.id;

    await tx
      .update(crmBankStatementLines)
      .set({ status: "MATCHED", matchedJournalLineId: journalLineId, matchedAt: new Date().toISOString(), matchedById: input.createdById })
      .where(eq(crmBankStatementLines.id, line.id));

    return result;
  };

  if (existingTx) return run(existingTx);
  return atomic(run);
}

export type ReconciliationSummary = {
  bookBalance: Money;
  statementOnlyDeposits: Money;
  statementOnlyWithdrawals: Money;
  bookOnlyDeposits: Money;
  bookOnlyWithdrawals: Money;
  adjustedBookBalance: Money;
  adjustedStatementBalance: Money | null;
  unmatchedStatementLines: number;
  unmatchedJournalLines: number;
};

/**
 * Book balance vs. statement balance as of a date, with both sides'
 * unmatched items. Passing `statementClosingBalance` also computes the
 * adjusted statement-side figure; omit it to see only the book-side
 * adjustment.
 */
export async function reconciliationSummary(input: { bankAccountId: string; asOfDate: Date; statementClosingBalance?: MoneyInput }, db: DbOrTx): Promise<ReconciliationSummary> {
  const bankRows = await db.select().from(crmBankAccounts).where(eq(crmBankAccounts.id, input.bankAccountId));
  const bank = bankRows[0];
  if (!bank) throw new ReconciliationError("That bank account does not exist.");

  const asOfIso = input.asOfDate.toISOString();

  const bookLines = await db
    .select({ debit: crmJournalLines.debit, credit: crmJournalLines.credit })
    .from(crmJournalLines)
    .innerJoin(crmJournalEntries, eq(crmJournalEntries.id, crmJournalLines.entryId))
    .where(and(eq(crmJournalLines.accountId, bank.ledgerAccountId), eq(crmJournalEntries.status, "POSTED"), lte(crmJournalEntries.entryDate, asOfIso)));

  const statementOnly = await db
    .select({ withdrawal: crmBankStatementLines.withdrawal, deposit: crmBankStatementLines.deposit })
    .from(crmBankStatementLines)
    .where(and(eq(crmBankStatementLines.bankAccountId, input.bankAccountId), eq(crmBankStatementLines.status, "UNMATCHED"), lte(crmBankStatementLines.txnDate, asOfIso)));

  const claimedIds = (
    await db.select({ id: crmBankStatementLines.matchedJournalLineId }).from(crmBankStatementLines).where(eq(crmBankStatementLines.bankAccountId, input.bankAccountId))
  )
    .map((r) => r.id)
    .filter((id): id is string => id !== null);

  const bookOnly = await db
    .select({ debit: crmJournalLines.debit, credit: crmJournalLines.credit })
    .from(crmJournalLines)
    .innerJoin(crmJournalEntries, eq(crmJournalEntries.id, crmJournalLines.entryId))
    .where(
      and(
        eq(crmJournalLines.accountId, bank.ledgerAccountId),
        eq(crmJournalEntries.status, "POSTED"),
        lte(crmJournalEntries.entryDate, asOfIso),
        claimedIds.length > 0 ? notInArray(crmJournalLines.id, claimedIds) : undefined
      )
    );

  const bookBalance = bookLines.length ? sub(sum(bookLines.map((l) => l.debit)), sum(bookLines.map((l) => l.credit))) : money(0);
  const statementOnlyDeposits = sum(statementOnly.map((l) => l.deposit));
  const statementOnlyWithdrawals = sum(statementOnly.map((l) => l.withdrawal));
  const bookOnlyDeposits = sum(bookOnly.map((l) => l.debit));
  const bookOnlyWithdrawals = sum(bookOnly.map((l) => l.credit));

  const adjustedBookBalance = sub(add(bookBalance, statementOnlyDeposits), statementOnlyWithdrawals);
  const adjustedStatementBalance = input.statementClosingBalance === undefined ? null : add(sub(money(input.statementClosingBalance), bookOnlyDeposits), bookOnlyWithdrawals);

  return {
    bookBalance,
    statementOnlyDeposits,
    statementOnlyWithdrawals,
    bookOnlyDeposits,
    bookOnlyWithdrawals,
    adjustedBookBalance,
    adjustedStatementBalance,
    unmatchedStatementLines: statementOnly.length,
    unmatchedJournalLines: bookOnly.length,
  };
}
