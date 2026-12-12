// Ported from D:\urvar-crm\tests\expenses.test.ts, adapted to Drizzle
// (unification roadmap Phase 4d). One deviation from CRM's source: ERP has
// no role-based Super Admin self-approval exemption (approveExpense here
// takes no approverRole) — self-approval is always refused, so the
// "Super Admin exemption" test from CRM has no equivalent and is dropped.
import { describe, it, expect } from "vitest";
import { eq } from "drizzle-orm";
import { createExpense, approveExpense, rejectExpense, cancelExpense, ExpenseError } from "@/lib/accounting/expenses";
import { crmExpenses, crmExpenseItems, crmJournalEntries, crmJournalLines, crmLedgerAccounts } from "@/db/crm-schema";
import { toAmountString, sum } from "@/lib/accounting/money";
import { withRollback, testUserId, otherUserId, openPeriodDate, accountId } from "./helpers/db";

async function linesWithCode(tx: Parameters<Parameters<typeof withRollback>[0]>[0], entryId: string) {
  return tx
    .select({ debit: crmJournalLines.debit, credit: crmJournalLines.credit, code: crmLedgerAccounts.code })
    .from(crmJournalLines)
    .innerJoin(crmLedgerAccounts, eq(crmLedgerAccounts.id, crmJournalLines.accountId))
    .where(eq(crmJournalLines.entryId, entryId));
}

describe("createExpense()", () => {
  it("creates a SUBMITTED expense with a numbered id", async () => {
    await withRollback(async (tx) => {
      const userId = await testUserId(tx);
      const { expenseId } = await createExpense(
        { expenseDate: await openPeriodDate(tx), categoryAccountId: await accountId(tx, "5420"), payeeName: "Landlord", amount: "15000.00", method: "BANK_TRANSFER", paymentAccountId: await accountId(tx, "1110"), createdById: userId, actorId: 1 },
        tx
      );

      const expense = (await tx.select().from(crmExpenses).where(eq(crmExpenses.id, expenseId)))[0];
      expect(expense.status).toBe("SUBMITTED");
      expect(expense.expenseNumber).toMatch(/^EXP\/\d{4}-\d{2}\/\d{4}$/);
      expect(toAmountString(expense.amount)).toBe("15000.00");
    });
  });

  it("refuses a zero amount", async () => {
    await withRollback(async (tx) => {
      const userId = await testUserId(tx);
      await expect(
        createExpense({ expenseDate: new Date(), categoryAccountId: await accountId(tx, "5420"), payeeName: "X", amount: "0", method: "CASH", paymentAccountId: await accountId(tx, "1110"), createdById: userId, actorId: 1 }, tx)
      ).rejects.toThrow(ExpenseError);
    });
  });

  it("refuses a category account that isn't an EXPENSE type", async () => {
    await withRollback(async (tx) => {
      const userId = await testUserId(tx);
      const arAccountId = await accountId(tx, "1130"); // AR, an ASSET
      await expect(
        createExpense({ expenseDate: new Date(), categoryAccountId: arAccountId, payeeName: "X", amount: "100", method: "CASH", paymentAccountId: await accountId(tx, "1110"), createdById: userId, actorId: 1 }, tx)
      ).rejects.toThrow(/not an expense account/i);
    });
  });

  it("refuses a grouping expense account", async () => {
    await withRollback(async (tx) => {
      const userId = await testUserId(tx);
      const groupId = await accountId(tx, "5400"); // Operating Expenses, a group
      await expect(
        createExpense({ expenseDate: new Date(), categoryAccountId: groupId, payeeName: "X", amount: "100", method: "CASH", paymentAccountId: await accountId(tx, "1110"), createdById: userId, actorId: 1 }, tx)
      ).rejects.toThrow(/grouping account/i);
    });
  });
});

describe("approveExpense(): posts on approval", () => {
  it("posts a balanced entry: debit the category, credit the payment account", async () => {
    await withRollback(async (tx) => {
      const submitter = await testUserId(tx);
      const { expenseId } = await createExpense(
        { expenseDate: await openPeriodDate(tx), categoryAccountId: await accountId(tx, "5420"), payeeName: "Landlord", amount: "15000.00", method: "BANK_TRANSFER", paymentAccountId: await accountId(tx, "1110"), createdById: submitter, actorId: 1 },
        tx
      );
      const approver = await otherUserId(tx, submitter);

      const { journalEntryId } = await approveExpense({ expenseId, approvedById: approver, actorId: 1 }, tx);

      const expense = (await tx.select().from(crmExpenses).where(eq(crmExpenses.id, expenseId)))[0];
      expect(expense.status).toBe("APPROVED");
      expect(expense.postedEntryId).toBe(journalEntryId);

      const lines = await tx.select().from(crmJournalLines).where(eq(crmJournalLines.entryId, journalEntryId));
      expect(toAmountString(sum(lines.map((l) => l.debit)))).toBe(toAmountString(sum(lines.map((l) => l.credit))));
      expect(toAmountString(sum(lines.map((l) => l.debit)))).toBe("15000.00");
    });
  });

  it("refuses to approve a non-SUBMITTED expense", async () => {
    await withRollback(async (tx) => {
      const userId = await testUserId(tx);
      const { expenseId } = await createExpense({ expenseDate: await openPeriodDate(tx), categoryAccountId: await accountId(tx, "5420"), payeeName: "X", amount: "100", method: "CASH", paymentAccountId: await accountId(tx, "1110"), createdById: userId, actorId: 1 }, tx);
      const approver = await otherUserId(tx, userId);
      await approveExpense({ expenseId, approvedById: approver, actorId: 1 }, tx);
      await expect(approveExpense({ expenseId, approvedById: approver, actorId: 1 }, tx)).rejects.toThrow(/only a submitted expense/i);
    });
  });

  it("blocks self-approval", async () => {
    await withRollback(async (tx) => {
      const userId = await testUserId(tx);
      const { expenseId } = await createExpense({ expenseDate: await openPeriodDate(tx), categoryAccountId: await accountId(tx, "5420"), payeeName: "X", amount: "100", method: "CASH", paymentAccountId: await accountId(tx, "1110"), createdById: userId, actorId: 1 }, tx);
      await expect(approveExpense({ expenseId, approvedById: userId, actorId: 1 }, tx)).rejects.toThrow(/cannot approve an expense you submitted/i);
    });
  });
});

describe("rejectExpense()", () => {
  it("marks REJECTED with a reason and posts nothing", async () => {
    await withRollback(async (tx) => {
      const userId = await testUserId(tx);
      const { expenseId } = await createExpense({ expenseDate: await openPeriodDate(tx), categoryAccountId: await accountId(tx, "5420"), payeeName: "X", amount: "100", method: "CASH", paymentAccountId: await accountId(tx, "1110"), createdById: userId, actorId: 1 }, tx);
      await rejectExpense({ expenseId, reason: "Missing receipt", rejectedById: userId, actorId: 1 }, tx);
      const expense = (await tx.select().from(crmExpenses).where(eq(crmExpenses.id, expenseId)))[0];
      expect(expense.status).toBe("REJECTED");
      expect(expense.rejectedReason).toBe("Missing receipt");
      expect(expense.postedEntryId).toBeNull();
    });
  });
});

describe("cancelExpense()", () => {
  it("reverses an approved expense's posting", async () => {
    await withRollback(async (tx) => {
      const submitter = await testUserId(tx);
      const { expenseId } = await createExpense({ expenseDate: await openPeriodDate(tx), categoryAccountId: await accountId(tx, "5420"), payeeName: "X", amount: "100", method: "CASH", paymentAccountId: await accountId(tx, "1110"), createdById: submitter, actorId: 1 }, tx);
      const approver = await otherUserId(tx, submitter);
      const { journalEntryId } = await approveExpense({ expenseId, approvedById: approver, actorId: 1 }, tx);

      await cancelExpense({ expenseId, reason: "Duplicate entry", cancelledById: submitter, actorId: 1 }, tx);

      const expense = (await tx.select().from(crmExpenses).where(eq(crmExpenses.id, expenseId)))[0];
      expect(expense.status).toBe("CANCELLED");
      const entry = (await tx.select().from(crmJournalEntries).where(eq(crmJournalEntries.id, journalEntryId)))[0];
      expect(entry.status).toBe("REVERSED");
    });
  });

  it("refuses to cancel an expense that was never approved", async () => {
    await withRollback(async (tx) => {
      const userId = await testUserId(tx);
      const { expenseId } = await createExpense({ expenseDate: await openPeriodDate(tx), categoryAccountId: await accountId(tx, "5420"), payeeName: "X", amount: "100", method: "CASH", paymentAccountId: await accountId(tx, "1110"), createdById: userId, actorId: 1 }, tx);
      await expect(cancelExpense({ expenseId, reason: "N/A", cancelledById: userId, actorId: 1 }, tx)).rejects.toThrow(/only an approved expense/i);
    });
  });
});

describe("createExpense() / approveExpense(): itemised (line items, GST, transport, round-off)", () => {
  it("computes subtotal, tax and total from line items with GST off", async () => {
    await withRollback(async (tx) => {
      const userId = await testUserId(tx);
      const { expenseId } = await createExpense(
        {
          expenseDate: await openPeriodDate(tx),
          categoryAccountId: await accountId(tx, "5420"),
          payeeName: "Stationery Shop",
          items: [
            { description: "Paper", quantity: 2, unitPrice: 100 },
            { description: "Pens", quantity: 10, unitPrice: 5 },
          ],
          method: "CASH",
          paymentAccountId: await accountId(tx, "1110"),
          createdById: userId,
          actorId: 1,
        },
        tx
      );

      const expense = (await tx.select().from(crmExpenses).where(eq(crmExpenses.id, expenseId)))[0];
      const items = await tx.select().from(crmExpenseItems).where(eq(crmExpenseItems.expenseId, expenseId));
      expect(items).toHaveLength(2);
      expect(toAmountString(expense.subtotal)).toBe("250.00");
      expect(toAmountString(expense.cgstAmount)).toBe("0.00");
      expect(toAmountString(expense.amount)).toBe("250.00");
      expect(toAmountString(expense.roundOff)).toBe("0.00");
    });
  });

  it("GST on, ITC not claimed: tax folds into the category account, GST_INPUT_* untouched", async () => {
    await withRollback(async (tx) => {
      const userId = await testUserId(tx);
      const { expenseId } = await createExpense(
        {
          expenseDate: await openPeriodDate(tx),
          categoryAccountId: await accountId(tx, "5420"),
          payeeName: "Vendor",
          items: [{ description: "Service", quantity: 1, unitPrice: 1000, taxRatePercent: 18 }],
          isGstApplicable: true,
          claimInputCredit: false,
          method: "CASH",
          paymentAccountId: await accountId(tx, "1110"),
          createdById: userId,
          actorId: 1,
        },
        tx
      );

      const expense = (await tx.select().from(crmExpenses).where(eq(crmExpenses.id, expenseId)))[0];
      expect(toAmountString(expense.subtotal)).toBe("1000.00");
      expect(toAmountString(expense.amount)).toBe("1180.00");

      const approver = await otherUserId(tx, userId);
      const { journalEntryId } = await approveExpense({ expenseId, approvedById: approver, actorId: 1 }, tx);
      const lines = await linesWithCode(tx, journalEntryId);
      const rentLine = lines.find((l) => l.code === "5420");
      expect(toAmountString(rentLine!.debit)).toBe("1180.00");
      expect(lines.some((l) => l.code === "1151" || l.code === "1152")).toBe(false);
      expect(toAmountString(sum(lines.map((l) => l.debit)))).toBe(toAmountString(sum(lines.map((l) => l.credit))));
    });
  });

  it("GST on, ITC claimed: tax splits CGST/SGST into GST_INPUT_*, category gets only the subtotal", async () => {
    await withRollback(async (tx) => {
      const userId = await testUserId(tx);
      const { expenseId } = await createExpense(
        {
          expenseDate: await openPeriodDate(tx),
          categoryAccountId: await accountId(tx, "5420"),
          payeeName: "Vendor",
          items: [{ description: "Service", quantity: 1, unitPrice: 1000, taxRatePercent: 18 }],
          isGstApplicable: true,
          claimInputCredit: true,
          method: "CASH",
          paymentAccountId: await accountId(tx, "1110"),
          createdById: userId,
          actorId: 1,
        },
        tx
      );

      const approver = await otherUserId(tx, userId);
      const { journalEntryId } = await approveExpense({ expenseId, approvedById: approver, actorId: 1 }, tx);
      const lines = await linesWithCode(tx, journalEntryId);
      const rentLine = lines.find((l) => l.code === "5420");
      const cgstLine = lines.find((l) => l.code === "1151");
      const sgstLine = lines.find((l) => l.code === "1152");
      expect(toAmountString(rentLine!.debit)).toBe("1000.00");
      expect(toAmountString(cgstLine!.debit)).toBe("90.00");
      expect(toAmountString(sgstLine!.debit)).toBe("90.00");
      expect(toAmountString(sum(lines.map((l) => l.debit)))).toBe(toAmountString(sum(lines.map((l) => l.credit))));
    });
  });

  it("posts the Transportation amount to Freight Inward, separate from the category", async () => {
    await withRollback(async (tx) => {
      const userId = await testUserId(tx);
      const { expenseId } = await createExpense(
        { expenseDate: await openPeriodDate(tx), categoryAccountId: await accountId(tx, "5420"), payeeName: "Vendor", items: [{ description: "Goods", quantity: 1, unitPrice: 500 }], transportAmount: 50, method: "CASH", paymentAccountId: await accountId(tx, "1110"), createdById: userId, actorId: 1 },
        tx
      );

      const approver = await otherUserId(tx, userId);
      const { journalEntryId } = await approveExpense({ expenseId, approvedById: approver, actorId: 1 }, tx);
      const lines = await linesWithCode(tx, journalEntryId);
      const freightLine = lines.find((l) => l.code === "5310");
      expect(toAmountString(freightLine!.debit)).toBe("50.00");
      expect(toAmountString(sum(lines.map((l) => l.debit)))).toBe(toAmountString(sum(lines.map((l) => l.credit))));
    });
  });

  it("rounding UP debits Round Off (mirror image of invoicing.ts, which credits it)", async () => {
    await withRollback(async (tx) => {
      const userId = await testUserId(tx);
      const { expenseId } = await createExpense(
        { expenseDate: await openPeriodDate(tx), categoryAccountId: await accountId(tx, "5420"), payeeName: "Vendor", items: [{ description: "Goods", quantity: 1, unitPrice: 100.6 }], method: "CASH", paymentAccountId: await accountId(tx, "1110"), createdById: userId, actorId: 1 },
        tx
      );

      const expense = (await tx.select().from(crmExpenses).where(eq(crmExpenses.id, expenseId)))[0];
      expect(toAmountString(expense.roundOff)).toBe("0.40");
      expect(toAmountString(expense.amount)).toBe("101.00");

      const approver = await otherUserId(tx, userId);
      const { journalEntryId } = await approveExpense({ expenseId, approvedById: approver, actorId: 1 }, tx);
      const lines = await linesWithCode(tx, journalEntryId);
      const roundOffLine = lines.find((l) => l.code === "4910");
      expect(toAmountString(roundOffLine!.debit)).toBe("0.40");
      expect(toAmountString(roundOffLine!.credit)).toBe("0.00");
      expect(toAmountString(sum(lines.map((l) => l.debit)))).toBe(toAmountString(sum(lines.map((l) => l.credit))));
    });
  });

  it("rounding DOWN credits Round Off", async () => {
    await withRollback(async (tx) => {
      const userId = await testUserId(tx);
      const { expenseId } = await createExpense(
        { expenseDate: await openPeriodDate(tx), categoryAccountId: await accountId(tx, "5420"), payeeName: "Vendor", items: [{ description: "Goods", quantity: 1, unitPrice: 100.3 }], method: "CASH", paymentAccountId: await accountId(tx, "1110"), createdById: userId, actorId: 1 },
        tx
      );

      const expense = (await tx.select().from(crmExpenses).where(eq(crmExpenses.id, expenseId)))[0];
      expect(toAmountString(expense.roundOff)).toBe("-0.30");
      expect(toAmountString(expense.amount)).toBe("100.00");

      const approver = await otherUserId(tx, userId);
      const { journalEntryId } = await approveExpense({ expenseId, approvedById: approver, actorId: 1 }, tx);
      const lines = await linesWithCode(tx, journalEntryId);
      const roundOffLine = lines.find((l) => l.code === "4910");
      expect(toAmountString(roundOffLine!.credit)).toBe("0.30");
      expect(toAmountString(roundOffLine!.debit)).toBe("0.00");
      expect(toAmountString(sum(lines.map((l) => l.debit)))).toBe(toAmountString(sum(lines.map((l) => l.credit))));
    });
  });

  it("a legacy no-items expense still posts exactly as before (backward compatible)", async () => {
    await withRollback(async (tx) => {
      const userId = await testUserId(tx);
      const { expenseId } = await createExpense(
        { expenseDate: await openPeriodDate(tx), categoryAccountId: await accountId(tx, "5420"), payeeName: "Landlord", amount: "5000", method: "CASH", paymentAccountId: await accountId(tx, "1110"), createdById: userId, actorId: 1 },
        tx
      );

      const expense = (await tx.select().from(crmExpenses).where(eq(crmExpenses.id, expenseId)))[0];
      const items = await tx.select().from(crmExpenseItems).where(eq(crmExpenseItems.expenseId, expenseId));
      expect(items).toHaveLength(0);
      expect(expense.isGstApplicable).toBe(false);
      expect(toAmountString(expense.roundOff)).toBe("0.00");

      const approver = await otherUserId(tx, userId);
      const { journalEntryId } = await approveExpense({ expenseId, approvedById: approver, actorId: 1 }, tx);
      const lines = await linesWithCode(tx, journalEntryId);
      expect(lines).toHaveLength(2);
      expect(toAmountString(sum(lines.map((l) => l.debit)))).toBe("5000.00");
    });
  });

  it("rejects an item line with a zero quantity", async () => {
    await withRollback(async (tx) => {
      const userId = await testUserId(tx);
      await expect(
        createExpense(
          { expenseDate: await openPeriodDate(tx), categoryAccountId: await accountId(tx, "5420"), payeeName: "Vendor", items: [{ description: "Bad line", quantity: 0, unitPrice: 100 }], method: "CASH", paymentAccountId: await accountId(tx, "1110"), createdById: userId, actorId: 1 },
          tx
        )
      ).rejects.toThrow(/quantity greater than zero/i);
    });
  });
});
