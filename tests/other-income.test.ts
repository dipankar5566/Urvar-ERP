// Ported from D:\urvar-crm\tests\other-income.test.ts, adapted to Drizzle
// (unification roadmap Phase 4d). Same deviation as expenses.test.ts: ERP
// has no role-based Super Admin self-approval exemption, so that CRM test
// has no equivalent and is dropped.
import { describe, it, expect } from "vitest";
import { eq } from "drizzle-orm";
import { createOtherIncome, approveOtherIncome, rejectOtherIncome, cancelOtherIncome, OtherIncomeError } from "@/lib/accounting/other-income";
import { crmJournalEntries, crmJournalLines, crmLedgerAccounts, crmOtherIncome, crmOtherIncomeItems } from "@/db/crm-schema";
import { toAmountString, sum } from "@/lib/accounting/money";
import { withRollback, testUserId, otherUserId, openPeriodDate, accountId } from "./helpers/db";

async function linesWithCode(tx: Parameters<Parameters<typeof withRollback>[0]>[0], entryId: string) {
  return tx
    .select({ debit: crmJournalLines.debit, credit: crmJournalLines.credit, code: crmLedgerAccounts.code })
    .from(crmJournalLines)
    .innerJoin(crmLedgerAccounts, eq(crmLedgerAccounts.id, crmJournalLines.accountId))
    .where(eq(crmJournalLines.entryId, entryId));
}

describe("createOtherIncome()", () => {
  it("creates a SUBMITTED entry with a numbered id", async () => {
    await withRollback(async (tx) => {
      const userId = await testUserId(tx);
      const { otherIncomeId } = await createOtherIncome(
        { incomeDate: await openPeriodDate(tx), categoryAccountId: await accountId(tx, "4900"), payerName: "Scrap Buyer", amount: "2500.00", method: "CASH", depositAccountId: await accountId(tx, "1110"), createdById: userId, actorId: 1 },
        tx
      );

      const income = (await tx.select().from(crmOtherIncome).where(eq(crmOtherIncome.id, otherIncomeId)))[0];
      expect(income.status).toBe("SUBMITTED");
      expect(income.incomeNumber).toMatch(/^OIN\/\d{4}-\d{2}\/\d{4}$/);
      expect(toAmountString(income.amount)).toBe("2500.00");
    });
  });

  it("refuses a zero amount", async () => {
    await withRollback(async (tx) => {
      const userId = await testUserId(tx);
      await expect(
        createOtherIncome({ incomeDate: new Date(), categoryAccountId: await accountId(tx, "4900"), payerName: "X", amount: "0", method: "CASH", depositAccountId: await accountId(tx, "1110"), createdById: userId, actorId: 1 }, tx)
      ).rejects.toThrow(OtherIncomeError);
    });
  });

  it("refuses a category account that isn't an INCOME type", async () => {
    await withRollback(async (tx) => {
      const userId = await testUserId(tx);
      const arAccountId = await accountId(tx, "1130"); // AR, an ASSET
      await expect(
        createOtherIncome({ incomeDate: new Date(), categoryAccountId: arAccountId, payerName: "X", amount: "100", method: "CASH", depositAccountId: await accountId(tx, "1110"), createdById: userId, actorId: 1 }, tx)
      ).rejects.toThrow(/not an income account/i);
    });
  });

  it("refuses a grouping income account", async () => {
    await withRollback(async (tx) => {
      const userId = await testUserId(tx);
      const groupId = await accountId(tx, "4000"); // Revenue, a group
      await expect(
        createOtherIncome({ incomeDate: new Date(), categoryAccountId: groupId, payerName: "X", amount: "100", method: "CASH", depositAccountId: await accountId(tx, "1110"), createdById: userId, actorId: 1 }, tx)
      ).rejects.toThrow(/grouping account/i);
    });
  });
});

describe("approveOtherIncome(): posts on approval", () => {
  it("posts a balanced entry: debit the deposit account, credit the category", async () => {
    await withRollback(async (tx) => {
      const submitter = await testUserId(tx);
      const { otherIncomeId } = await createOtherIncome(
        { incomeDate: await openPeriodDate(tx), categoryAccountId: await accountId(tx, "4900"), payerName: "Scrap Buyer", amount: "2500.00", method: "CASH", depositAccountId: await accountId(tx, "1110"), createdById: submitter, actorId: 1 },
        tx
      );
      const approver = await otherUserId(tx, submitter);

      const { journalEntryId } = await approveOtherIncome({ otherIncomeId, approvedById: approver, actorId: 1 }, tx);

      const income = (await tx.select().from(crmOtherIncome).where(eq(crmOtherIncome.id, otherIncomeId)))[0];
      expect(income.status).toBe("APPROVED");
      expect(income.postedEntryId).toBe(journalEntryId);

      const lines = await linesWithCode(tx, journalEntryId);
      expect(toAmountString(sum(lines.map((l) => l.debit)))).toBe(toAmountString(sum(lines.map((l) => l.credit))));
      const cashLine = lines.find((l) => l.code === "1110");
      const categoryLine = lines.find((l) => l.code === "4900");
      expect(toAmountString(cashLine!.debit)).toBe("2500.00");
      expect(toAmountString(categoryLine!.credit)).toBe("2500.00");
    });
  });

  it("refuses to approve a non-SUBMITTED entry", async () => {
    await withRollback(async (tx) => {
      const userId = await testUserId(tx);
      const { otherIncomeId } = await createOtherIncome({ incomeDate: await openPeriodDate(tx), categoryAccountId: await accountId(tx, "4900"), payerName: "X", amount: "100", method: "CASH", depositAccountId: await accountId(tx, "1110"), createdById: userId, actorId: 1 }, tx);
      const approver = await otherUserId(tx, userId);
      await approveOtherIncome({ otherIncomeId, approvedById: approver, actorId: 1 }, tx);
      await expect(approveOtherIncome({ otherIncomeId, approvedById: approver, actorId: 1 }, tx)).rejects.toThrow(/only a submitted entry/i);
    });
  });

  it("blocks self-approval", async () => {
    await withRollback(async (tx) => {
      const userId = await testUserId(tx);
      const { otherIncomeId } = await createOtherIncome({ incomeDate: await openPeriodDate(tx), categoryAccountId: await accountId(tx, "4900"), payerName: "X", amount: "100", method: "CASH", depositAccountId: await accountId(tx, "1110"), createdById: userId, actorId: 1 }, tx);
      await expect(approveOtherIncome({ otherIncomeId, approvedById: userId, actorId: 1 }, tx)).rejects.toThrow(/cannot approve an entry you submitted/i);
    });
  });
});

describe("createOtherIncome() / approveOtherIncome(): itemised, GST as output tax only", () => {
  it("computes subtotal and total from line items with GST off", async () => {
    await withRollback(async (tx) => {
      const userId = await testUserId(tx);
      const { otherIncomeId } = await createOtherIncome(
        {
          incomeDate: await openPeriodDate(tx),
          categoryAccountId: await accountId(tx, "4900"),
          payerName: "Buyer",
          items: [
            { description: "Scrap metal", quantity: 2, unitPrice: 100 },
            { description: "Scrap plastic", quantity: 10, unitPrice: 5 },
          ],
          method: "CASH",
          depositAccountId: await accountId(tx, "1110"),
          createdById: userId,
          actorId: 1,
        },
        tx
      );

      const income = (await tx.select().from(crmOtherIncome).where(eq(crmOtherIncome.id, otherIncomeId)))[0];
      const items = await tx.select().from(crmOtherIncomeItems).where(eq(crmOtherIncomeItems.otherIncomeId, otherIncomeId));
      expect(items).toHaveLength(2);
      expect(toAmountString(income.subtotal)).toBe("250.00");
      expect(toAmountString(income.cgstAmount)).toBe("0.00");
      expect(toAmountString(income.amount)).toBe("250.00");
    });
  });

  it("GST on: output tax splits CGST/SGST and posts to GST_OUTPUT_*, never a claimable credit", async () => {
    await withRollback(async (tx) => {
      const userId = await testUserId(tx);
      const { otherIncomeId } = await createOtherIncome(
        { incomeDate: await openPeriodDate(tx), categoryAccountId: await accountId(tx, "4900"), payerName: "Buyer", items: [{ description: "Service", quantity: 1, unitPrice: 1000, taxRatePercent: 18 }], isGstApplicable: true, method: "CASH", depositAccountId: await accountId(tx, "1110"), createdById: userId, actorId: 1 },
        tx
      );

      const income = (await tx.select().from(crmOtherIncome).where(eq(crmOtherIncome.id, otherIncomeId)))[0];
      expect(toAmountString(income.subtotal)).toBe("1000.00");
      expect(toAmountString(income.amount)).toBe("1180.00");

      const approver = await otherUserId(tx, userId);
      const { journalEntryId } = await approveOtherIncome({ otherIncomeId, approvedById: approver, actorId: 1 }, tx);
      const lines = await linesWithCode(tx, journalEntryId);
      const categoryLine = lines.find((l) => l.code === "4900");
      const cgstLine = lines.find((l) => l.code === "2131");
      const sgstLine = lines.find((l) => l.code === "2132");
      expect(toAmountString(categoryLine!.credit)).toBe("1000.00");
      expect(toAmountString(cgstLine!.credit)).toBe("90.00");
      expect(toAmountString(sgstLine!.credit)).toBe("90.00");
      expect(toAmountString(sum(lines.map((l) => l.debit)))).toBe(toAmountString(sum(lines.map((l) => l.credit))));
    });
  });

  it("rounding UP credits Round Off (mirror image of expenses.ts, which debits it)", async () => {
    await withRollback(async (tx) => {
      const userId = await testUserId(tx);
      const { otherIncomeId } = await createOtherIncome(
        { incomeDate: await openPeriodDate(tx), categoryAccountId: await accountId(tx, "4900"), payerName: "Buyer", items: [{ description: "Goods", quantity: 1, unitPrice: 100.6 }], method: "CASH", depositAccountId: await accountId(tx, "1110"), createdById: userId, actorId: 1 },
        tx
      );

      const income = (await tx.select().from(crmOtherIncome).where(eq(crmOtherIncome.id, otherIncomeId)))[0];
      expect(toAmountString(income.roundOff)).toBe("0.40");
      expect(toAmountString(income.amount)).toBe("101.00");

      const approver = await otherUserId(tx, userId);
      const { journalEntryId } = await approveOtherIncome({ otherIncomeId, approvedById: approver, actorId: 1 }, tx);
      const lines = await linesWithCode(tx, journalEntryId);
      const roundOffLine = lines.find((l) => l.code === "4910");
      expect(toAmountString(roundOffLine!.credit)).toBe("0.40");
      expect(toAmountString(roundOffLine!.debit)).toBe("0.00");
      expect(toAmountString(sum(lines.map((l) => l.debit)))).toBe(toAmountString(sum(lines.map((l) => l.credit))));
    });
  });

  it("a legacy flat-amount entry still posts exactly as expected (no items)", async () => {
    await withRollback(async (tx) => {
      const userId = await testUserId(tx);
      const { otherIncomeId } = await createOtherIncome(
        { incomeDate: await openPeriodDate(tx), categoryAccountId: await accountId(tx, "4900"), payerName: "Bank", amount: "500", method: "BANK_TRANSFER", depositAccountId: await accountId(tx, "1110"), createdById: userId, actorId: 1 },
        tx
      );

      const income = (await tx.select().from(crmOtherIncome).where(eq(crmOtherIncome.id, otherIncomeId)))[0];
      const items = await tx.select().from(crmOtherIncomeItems).where(eq(crmOtherIncomeItems.otherIncomeId, otherIncomeId));
      expect(items).toHaveLength(0);
      expect(income.isGstApplicable).toBe(false);
      expect(toAmountString(income.roundOff)).toBe("0.00");

      const approver = await otherUserId(tx, userId);
      const { journalEntryId } = await approveOtherIncome({ otherIncomeId, approvedById: approver, actorId: 1 }, tx);
      const lines = await linesWithCode(tx, journalEntryId);
      expect(lines).toHaveLength(2);
      expect(toAmountString(sum(lines.map((l) => l.debit)))).toBe("500.00");
    });
  });

  it("rejects an item line with a zero quantity", async () => {
    await withRollback(async (tx) => {
      const userId = await testUserId(tx);
      await expect(
        createOtherIncome(
          { incomeDate: await openPeriodDate(tx), categoryAccountId: await accountId(tx, "4900"), payerName: "Buyer", items: [{ description: "Bad line", quantity: 0, unitPrice: 100 }], method: "CASH", depositAccountId: await accountId(tx, "1110"), createdById: userId, actorId: 1 },
          tx
        )
      ).rejects.toThrow(/quantity greater than zero/i);
    });
  });
});

describe("rejectOtherIncome()", () => {
  it("marks REJECTED with a reason and posts nothing", async () => {
    await withRollback(async (tx) => {
      const userId = await testUserId(tx);
      const { otherIncomeId } = await createOtherIncome({ incomeDate: await openPeriodDate(tx), categoryAccountId: await accountId(tx, "4900"), payerName: "X", amount: "100", method: "CASH", depositAccountId: await accountId(tx, "1110"), createdById: userId, actorId: 1 }, tx);
      await rejectOtherIncome({ otherIncomeId, reason: "Not a real sale", rejectedById: userId, actorId: 1 }, tx);
      const income = (await tx.select().from(crmOtherIncome).where(eq(crmOtherIncome.id, otherIncomeId)))[0];
      expect(income.status).toBe("REJECTED");
      expect(income.rejectedReason).toBe("Not a real sale");
      expect(income.postedEntryId).toBeNull();
    });
  });
});

describe("cancelOtherIncome()", () => {
  it("reverses an approved entry's posting", async () => {
    await withRollback(async (tx) => {
      const submitter = await testUserId(tx);
      const { otherIncomeId } = await createOtherIncome({ incomeDate: await openPeriodDate(tx), categoryAccountId: await accountId(tx, "4900"), payerName: "X", amount: "100", method: "CASH", depositAccountId: await accountId(tx, "1110"), createdById: submitter, actorId: 1 }, tx);
      const approver = await otherUserId(tx, submitter);
      const { journalEntryId } = await approveOtherIncome({ otherIncomeId, approvedById: approver, actorId: 1 }, tx);

      await cancelOtherIncome({ otherIncomeId, reason: "Duplicate entry", cancelledById: submitter, actorId: 1 }, tx);

      const income = (await tx.select().from(crmOtherIncome).where(eq(crmOtherIncome.id, otherIncomeId)))[0];
      expect(income.status).toBe("CANCELLED");
      const entry = (await tx.select().from(crmJournalEntries).where(eq(crmJournalEntries.id, journalEntryId)))[0];
      expect(entry.status).toBe("REVERSED");
    });
  });

  it("refuses to cancel an entry that was never approved", async () => {
    await withRollback(async (tx) => {
      const userId = await testUserId(tx);
      const { otherIncomeId } = await createOtherIncome({ incomeDate: await openPeriodDate(tx), categoryAccountId: await accountId(tx, "4900"), payerName: "X", amount: "100", method: "CASH", depositAccountId: await accountId(tx, "1110"), createdById: userId, actorId: 1 }, tx);
      await expect(cancelOtherIncome({ otherIncomeId, reason: "N/A", cancelledById: userId, actorId: 1 }, tx)).rejects.toThrow(/only an approved entry/i);
    });
  });
});
