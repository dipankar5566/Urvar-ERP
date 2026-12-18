import { describe, it, expect } from "vitest";
import { eq } from "drizzle-orm";
import { postPayrollPayout, reversePayrollPayout, PayrollPostingError } from "@/lib/accounting/payroll";
import { crmJournalEntries, crmJournalLines, crmLedgerAccounts } from "@/db/crm-schema";
import { withRollback, testUserId, openPeriodDate } from "./helpers/db";

type T = Parameters<Parameters<typeof withRollback>[0]>[0];

async function linesWithCode(tx: T, entryId: string) {
  return tx
    .select({ debit: crmJournalLines.debit, credit: crmJournalLines.credit, code: crmLedgerAccounts.code })
    .from(crmJournalLines)
    .innerJoin(crmLedgerAccounts, eq(crmLedgerAccounts.id, crmJournalLines.accountId))
    .where(eq(crmJournalLines.entryId, entryId));
}

async function isoDay(tx: T): Promise<string> {
  return (await openPeriodDate(tx)).toISOString().slice(0, 10);
}

describe("postPayrollPayout()", () => {
  it("debits Salaries & Wages and credits Cash on Hand for a cash payment", async () => {
    await withRollback(async (tx) => {
      const userId = await testUserId(tx);
      const entryId = await postPayrollPayout(
        { kind: "SALARY_PAYMENT", recordId: 900001, date: await isoDay(tx), amount: 1500.5, mode: "cash", narration: "Salary test", postedById: userId, actorId: 1 },
        tx
      );
      const lines = await linesWithCode(tx, entryId);
      const debit = lines.find((l) => l.code === "5410");
      const credit = lines.find((l) => l.code === "1110");
      expect(Number(debit?.debit)).toBe(1500.5);
      expect(Number(credit?.credit)).toBe(1500.5);
      const entry = (await tx.select().from(crmJournalEntries).where(eq(crmJournalEntries.id, entryId)))[0];
      expect(entry.sourceType).toBe("SALARY_PAYMENT");
      expect(entry.sourceId).toBe("900001");
      expect(entry.status).toBe("POSTED");
    });
  });

  it.each(["bank", "upi", "cheque"] as const)("credits the bank account for a %s payment", async (mode) => {
    await withRollback(async (tx) => {
      const userId = await testUserId(tx);
      const entryId = await postPayrollPayout(
        { kind: "SALARY_ADVANCE", recordId: 900002, date: await isoDay(tx), amount: 200, mode, narration: "Advance test", postedById: userId, actorId: 1 },
        tx
      );
      const lines = await linesWithCode(tx, entryId);
      expect(lines.map((l) => l.code).sort()).toEqual(["1121", "5410"]);
    });
  });

  it("is idempotent per record — a replay returns the same entry and writes nothing new", async () => {
    await withRollback(async (tx) => {
      const userId = await testUserId(tx);
      const input = { kind: "SALARY_PAYMENT" as const, recordId: 900003, date: await isoDay(tx), amount: 300, mode: "cash" as const, narration: "Replay", postedById: userId, actorId: 1 };
      const first = await postPayrollPayout(input, tx);
      const second = await postPayrollPayout(input, tx);
      expect(second).toBe(first);
    });
  });

  it("refuses a zero or negative amount", async () => {
    await withRollback(async (tx) => {
      const userId = await testUserId(tx);
      for (const amount of [0, -5]) {
        await expect(
          postPayrollPayout({ kind: "SALARY_PAYMENT", recordId: 900004, date: await isoDay(tx), amount, mode: "cash", narration: "Bad", postedById: userId, actorId: 1 }, tx)
        ).rejects.toThrow(PayrollPostingError);
      }
    });
  });

  it("explains itself when no financial period covers the date", async () => {
    await withRollback(async (tx) => {
      const userId = await testUserId(tx);
      await expect(
        postPayrollPayout({ kind: "SALARY_PAYMENT", recordId: 900005, date: "1999-01-15", amount: 100, mode: "cash", narration: "Ancient", postedById: userId, actorId: 1 }, tx)
      ).rejects.toThrow(/Could not post to Accounting/);
    });
  });
});

describe("reversePayrollPayout()", () => {
  it("writes a mirror entry on the original date and marks the original reversed", async () => {
    await withRollback(async (tx) => {
      const userId = await testUserId(tx);
      const date = await isoDay(tx);
      const entryId = await postPayrollPayout(
        { kind: "SALARY_PAYMENT", recordId: 900006, date, amount: 750, mode: "cash", narration: "To void", postedById: userId, actorId: 1 },
        tx
      );
      const reversalId = await reversePayrollPayout({ entryId, reason: "Salary payment voided: typo", today: date, postedById: userId, actorId: 1 }, tx);

      const original = (await tx.select().from(crmJournalEntries).where(eq(crmJournalEntries.id, entryId)))[0];
      expect(original.status).toBe("REVERSED");
      const reversal = (await tx.select().from(crmJournalEntries).where(eq(crmJournalEntries.id, reversalId)))[0];
      expect(reversal.reversesEntryId).toBe(entryId);
      expect(reversal.entryDate).toBe(original.entryDate);

      const lines = await linesWithCode(tx, reversalId);
      expect(Number(lines.find((l) => l.code === "5410")?.credit)).toBe(750);
      expect(Number(lines.find((l) => l.code === "1110")?.debit)).toBe(750);
    });
  });

  it("refuses to reverse the same entry twice", async () => {
    await withRollback(async (tx) => {
      const userId = await testUserId(tx);
      const date = await isoDay(tx);
      const entryId = await postPayrollPayout(
        { kind: "SALARY_ADVANCE", recordId: 900007, date, amount: 50, mode: "cash", narration: "Twice", postedById: userId, actorId: 1 },
        tx
      );
      await reversePayrollPayout({ entryId, reason: "first", today: date, postedById: userId, actorId: 1 }, tx);
      await expect(reversePayrollPayout({ entryId, reason: "second", today: date, postedById: userId, actorId: 1 }, tx)).rejects.toThrow(/already been reversed/);
    });
  });

  it("rejects an entry id that does not exist", async () => {
    await withRollback(async (tx) => {
      const userId = await testUserId(tx);
      await expect(
        reversePayrollPayout({ entryId: "no-such-entry", reason: "x", today: await isoDay(tx), postedById: userId, actorId: 1 }, tx)
      ).rejects.toThrow(PayrollPostingError);
    });
  });
});
