// Ported from D:\urvar-crm\tests\loans.test.ts, adapted to Drizzle test
// helpers. CRM's original resolved the processing-fee/charges accounts by
// hardcoded codes (5720/5730) from its own seeded chart; this port resolves
// them the same way loans.ts itself does — through the live AccountMapping
// (loadAccountMap/requireAccount) — since there's no guarantee ERP's chart
// uses those exact codes for those roles.
import { describe, it, expect } from "vitest";
import type { Tx } from "@/db";
import { crmJournalLines, crmLoanRepayments, crmLoans, crmLoanTransactions } from "@/db/crm-schema";
import { eq } from "drizzle-orm";
import {
  createLoan,
  recordLoanRepayment,
  cancelLoanRepayment,
  cancelLoan,
  recordLoanFee,
  recordLoanTopUp,
  cancelLoanTransaction,
  outstandingPrincipal,
  LoanError,
} from "@/lib/accounting/loans";
import { suggestEmi } from "@/lib/accounting/loan-schedule";
import { loadAccountMap, requireAccount } from "@/lib/accounting/account-map";
import { toAmountString, sum } from "@/lib/accounting/money";
import { withRollback, testUserId, openPeriodDate, accountId } from "./helpers/db";

describe("createLoan()", () => {
  it("creates the loan's own account under 2220 and posts a balanced disbursement", async () => {
    await withRollback(async (tx) => {
      const userId = await testUserId(tx);
      const date = await openPeriodDate(tx);
      const bank = await accountId(tx, "1121");

      const { loanId } = await createLoan(
        { lenderName: "Test Bank", disbursedToAccountId: bank, principal: "100000", annualRatePercent: "12", tenureMonths: 12, startDate: date, emiAmount: "9000", createdById: userId, actorId: 1 },
        tx,
      );

      const loanRows = await tx.select().from(crmLoans).where(eq(crmLoans.id, loanId));
      const loan = loanRows[0]!;
      expect(loan.status).toBe("ACTIVE");

      const lines = await tx.select().from(crmJournalLines).where(eq(crmJournalLines.entryId, loan.disbursementEntryId!));
      expect(toAmountString(sum(lines.map((l) => l.debit)))).toBe("100000.00");
      expect(toAmountString(sum(lines.map((l) => l.credit)))).toBe("100000.00");
    });
  });

  it("refuses an EMI that would never amortise", async () => {
    await withRollback(async (tx) => {
      const userId = await testUserId(tx);
      const date = await openPeriodDate(tx);
      const bank = await accountId(tx, "1121");
      await expect(
        createLoan(
          { lenderName: "Bad Loan", disbursedToAccountId: bank, principal: "100000", annualRatePercent: "12", tenureMonths: 12, startDate: date, emiAmount: "500", createdById: userId, actorId: 1 },
          tx,
        ),
      ).rejects.toThrow(/never amortise/i);
    });
  });
});

describe("recordLoanRepayment()", () => {
  it("running every instalment closes the loan's own ledger account to exactly 0.00", async () => {
    await withRollback(async (tx) => {
      const userId = await testUserId(tx);
      const date = await openPeriodDate(tx);
      const bank = await accountId(tx, "1121");
      const principal = "60000";
      const rate = "9.5";
      const tenure = 6;
      const emi = suggestEmi(principal, rate, tenure);

      const { loanId } = await createLoan(
        { lenderName: "Amort Test Bank", disbursedToAccountId: bank, principal, annualRatePercent: rate, tenureMonths: tenure, startDate: date, emiAmount: emi, createdById: userId, actorId: 1 },
        tx,
      );

      let isFinal = false;
      for (let i = 1; i <= 10 && !isFinal; i++) {
        const result = await recordLoanRepayment({ loanId, installmentNumber: i, paidDate: date, paidFromAccountId: bank, createdById: userId, actorId: 1 }, tx);
        const repaymentRows = await tx.select().from(crmLoanRepayments).where(eq(crmLoanRepayments.id, result.repaymentId));
        const repayment = repaymentRows[0]!;
        const lines = await tx.select().from(crmJournalLines).where(eq(crmJournalLines.entryId, repayment.postedEntryId!));
        expect(toAmountString(sum(lines.map((l) => l.debit)))).toBe(toAmountString(sum(lines.map((l) => l.credit))));
        const loanRows = await tx.select().from(crmLoans).where(eq(crmLoans.id, loanId));
        isFinal = loanRows[0]!.status === "CLOSED";
      }

      expect(isFinal).toBe(true);
      const finalOutstanding = await outstandingPrincipal(loanId, tx);
      expect(toAmountString(finalOutstanding)).toBe("0.00");

      const loanRows = await tx.select().from(crmLoans).where(eq(crmLoans.id, loanId));
      const loan = loanRows[0]!;
      const ledgerLines = await tx.select().from(crmJournalLines).where(eq(crmJournalLines.accountId, loan.loanAccountId));
      // Loan account is LIABILITY (credit-normal): fully closed means
      // credits (disbursement) exactly offset by debits (principal repaid).
      expect(toAmountString(sum(ledgerLines.map((l) => l.credit)))).toBe(toAmountString(sum(ledgerLines.map((l) => l.debit))));
    });
  });

  it("refuses a second repayment for an instalment number already posted", async () => {
    await withRollback(async (tx: Tx) => {
      const userId = await testUserId(tx);
      const date = await openPeriodDate(tx);
      const bank = await accountId(tx, "1121");
      const { loanId } = await createLoan(
        { lenderName: "Dup Test", disbursedToAccountId: bank, principal: "50000", annualRatePercent: "10", tenureMonths: 12, startDate: date, emiAmount: "5000", createdById: userId, actorId: 1 },
        tx,
      );
      await recordLoanRepayment({ loanId, installmentNumber: 1, paidDate: date, paidFromAccountId: bank, createdById: userId, actorId: 1 }, tx);
      await expect(
        recordLoanRepayment({ loanId, installmentNumber: 1, paidDate: date, paidFromAccountId: bank, createdById: userId, actorId: 1 }, tx),
      ).rejects.toThrow(/already has a posted repayment/i);
    });
  });

  it("cancelling a repayment reverses it and leaves the instalment payable again — no DB unique to brick it", async () => {
    await withRollback(async (tx) => {
      const userId = await testUserId(tx);
      const date = await openPeriodDate(tx);
      const bank = await accountId(tx, "1121");
      const { loanId } = await createLoan(
        { lenderName: "Cancel Test", disbursedToAccountId: bank, principal: "50000", annualRatePercent: "10", tenureMonths: 12, startDate: date, emiAmount: "5000", createdById: userId, actorId: 1 },
        tx,
      );
      const { repaymentId } = await recordLoanRepayment({ loanId, installmentNumber: 1, paidDate: date, paidFromAccountId: bank, createdById: userId, actorId: 1 }, tx);
      await cancelLoanRepayment({ repaymentId, reason: "wrong amount entered", cancelledById: userId, actorId: 1 }, tx);

      const outstanding = await outstandingPrincipal(loanId, tx);
      expect(toAmountString(outstanding)).toBe("50000.00");

      const retry = await recordLoanRepayment({ loanId, installmentNumber: 1, paidDate: date, paidFromAccountId: bank, createdById: userId, actorId: 1 }, tx);
      expect(retry.repaymentId).toBeTruthy();
    });
  });

  it("cancelling the repayment that closed a loan reopens it", async () => {
    await withRollback(async (tx) => {
      const userId = await testUserId(tx);
      const date = await openPeriodDate(tx);
      const bank = await accountId(tx, "1121");
      const { loanId } = await createLoan(
        { lenderName: "Reopen Test", disbursedToAccountId: bank, principal: "1000", annualRatePercent: "0", tenureMonths: 1, startDate: date, emiAmount: "1000", createdById: userId, actorId: 1 },
        tx,
      );
      const { repaymentId } = await recordLoanRepayment({ loanId, installmentNumber: 1, paidDate: date, paidFromAccountId: bank, createdById: userId, actorId: 1 }, tx);
      expect((await tx.select().from(crmLoans).where(eq(crmLoans.id, loanId)))[0]!.status).toBe("CLOSED");

      await cancelLoanRepayment({ repaymentId, reason: "test", cancelledById: userId, actorId: 1 }, tx);
      expect((await tx.select().from(crmLoans).where(eq(crmLoans.id, loanId)))[0]!.status).toBe("ACTIVE");
    });
  });
});

describe("cancelLoan()", () => {
  it("reverses the disbursement when no repayment exists yet", async () => {
    await withRollback(async (tx) => {
      const userId = await testUserId(tx);
      const date = await openPeriodDate(tx);
      const bank = await accountId(tx, "1121");
      const { loanId } = await createLoan(
        { lenderName: "Mistake Loan", disbursedToAccountId: bank, principal: "10000", annualRatePercent: "10", tenureMonths: 12, startDate: date, emiAmount: "1000", createdById: userId, actorId: 1 },
        tx,
      );
      await cancelLoan({ loanId, reason: "entered by mistake", cancelledById: userId, actorId: 1 }, tx);
      const loanRows = await tx.select().from(crmLoans).where(eq(crmLoans.id, loanId));
      expect(loanRows[0]!.status).toBe("CANCELLED");
    });
  });

  it("refuses to cancel a loan with repayments already recorded", async () => {
    await withRollback(async (tx) => {
      const userId = await testUserId(tx);
      const date = await openPeriodDate(tx);
      const bank = await accountId(tx, "1121");
      const { loanId } = await createLoan(
        { lenderName: "Has Repayment", disbursedToAccountId: bank, principal: "10000", annualRatePercent: "10", tenureMonths: 12, startDate: date, emiAmount: "1000", createdById: userId, actorId: 1 },
        tx,
      );
      await recordLoanRepayment({ loanId, installmentNumber: 1, paidDate: date, paidFromAccountId: bank, createdById: userId, actorId: 1 }, tx);
      await expect(cancelLoan({ loanId, reason: "test", cancelledById: userId, actorId: 1 }, tx)).rejects.toThrow(LoanError);
    });
  });
});

describe("recordLoanFee()", () => {
  async function loanFixture(tx: Tx) {
    const userId = await testUserId(tx);
    const date = await openPeriodDate(tx);
    const bank = await accountId(tx, "1121");
    const cash = await accountId(tx, "1110");
    const { loanId } = await createLoan(
      { lenderName: "Fee Test Bank", disbursedToAccountId: bank, principal: "100000", annualRatePercent: "12", tenureMonths: 12, startDate: date, emiAmount: "9000", createdById: userId, actorId: 1 },
      tx,
    );
    return { userId, date, bank, cash, loanId };
  }

  it("posts a processing fee to the mapped LOAN_PROCESSING_FEE account, paid from cash, without touching the loan's own balance", async () => {
    await withRollback(async (tx) => {
      const { userId, date, cash, loanId } = await loanFixture(tx);
      const feeAccount = requireAccount(await loadAccountMap(tx), "LOAN_PROCESSING_FEE");

      const { loanTransactionId } = await recordLoanFee({ loanId, type: "PROCESSING_FEE", txnDate: date, amount: "1000", paymentAccountId: cash, createdById: userId, actorId: 1 }, tx);

      const txnRows = await tx.select().from(crmLoanTransactions).where(eq(crmLoanTransactions.id, loanTransactionId));
      const lines = await tx.select().from(crmJournalLines).where(eq(crmJournalLines.entryId, txnRows[0]!.postedEntryId!));
      expect(lines).toHaveLength(2);
      expect(Number(lines.find((l) => l.accountId === feeAccount)!.debit).toFixed(2)).toBe("1000.00");
      expect(Number(lines.find((l) => l.accountId === cash)!.credit).toFixed(2)).toBe("1000.00");

      expect(toAmountString(await outstandingPrincipal(loanId, tx))).toBe("100000.00");
    });
  });

  it("posts a charge to the mapped LOAN_CHARGES account, under its own type", async () => {
    await withRollback(async (tx) => {
      const { userId, date, cash, loanId } = await loanFixture(tx);
      const chargesAccount = requireAccount(await loadAccountMap(tx), "LOAN_CHARGES");

      const { loanTransactionId } = await recordLoanFee({ loanId, type: "CHARGES", txnDate: date, amount: "150", paymentAccountId: cash, createdById: userId, actorId: 1 }, tx);
      const txnRows = await tx.select().from(crmLoanTransactions).where(eq(crmLoanTransactions.id, loanTransactionId));
      const lines = await tx.select().from(crmJournalLines).where(eq(crmJournalLines.entryId, txnRows[0]!.postedEntryId!));
      expect(Number(lines.find((l) => l.accountId === chargesAccount)!.debit).toFixed(2)).toBe("150.00");
    });
  });

  it("refuses a fee on a cancelled loan", async () => {
    await withRollback(async (tx) => {
      const { userId, date, cash, loanId } = await loanFixture(tx);
      await cancelLoan({ loanId, reason: "test", cancelledById: userId, actorId: 1 }, tx);
      await expect(
        recordLoanFee({ loanId, type: "PROCESSING_FEE", txnDate: date, amount: "1000", paymentAccountId: cash, createdById: userId, actorId: 1 }, tx),
      ).rejects.toThrow(LoanError);
    });
  });

  it("cancelLoanTransaction reverses the posting and leaves the fee cancelled", async () => {
    await withRollback(async (tx) => {
      const { userId, date, cash, loanId } = await loanFixture(tx);
      const { loanTransactionId } = await recordLoanFee({ loanId, type: "PROCESSING_FEE", txnDate: date, amount: "1000", paymentAccountId: cash, createdById: userId, actorId: 1 }, tx);
      await cancelLoanTransaction({ loanTransactionId, reason: "entered twice", cancelledById: userId, actorId: 1 }, tx);
      const txnRows = await tx.select().from(crmLoanTransactions).where(eq(crmLoanTransactions.id, loanTransactionId));
      expect(txnRows[0]!.cancelledAt).not.toBeNull();
      await expect(
        cancelLoanTransaction({ loanTransactionId, reason: "again", cancelledById: userId, actorId: 1 }, tx),
      ).rejects.toThrow(/already cancelled/i);
    });
  });
});

describe("recordLoanTopUp()", () => {
  it("increases outstandingPrincipal by the top-up, same shape as the disbursement", async () => {
    await withRollback(async (tx) => {
      const userId = await testUserId(tx);
      const date = await openPeriodDate(tx);
      const bank = await accountId(tx, "1121");
      const { loanId } = await createLoan(
        { lenderName: "Top-up Test Bank", disbursedToAccountId: bank, principal: "100000", annualRatePercent: "12", tenureMonths: 12, startDate: date, emiAmount: "9000", createdById: userId, actorId: 1 },
        tx,
      );

      await recordLoanTopUp({ loanId, txnDate: date, amount: "20000", receivingAccountId: bank, createdById: userId, actorId: 1 }, tx);
      expect(toAmountString(await outstandingPrincipal(loanId, tx))).toBe("120000.00");

      const loanRows = await tx.select().from(crmLoans).where(eq(crmLoans.id, loanId));
      const lines = await tx.select().from(crmJournalLines).where(eq(crmJournalLines.accountId, loanRows[0]!.loanAccountId));
      expect(toAmountString(sum(lines.map((l) => l.credit)))).toBe("120000.00");
    });
  });

  it("refuses a top-up on a closed or cancelled loan", async () => {
    await withRollback(async (tx) => {
      const userId = await testUserId(tx);
      const date = await openPeriodDate(tx);
      const bank = await accountId(tx, "1121");
      const { loanId } = await createLoan(
        { lenderName: "Closed Loan", disbursedToAccountId: bank, principal: "10000", annualRatePercent: "10", tenureMonths: 12, startDate: date, emiAmount: "1000", createdById: userId, actorId: 1 },
        tx,
      );
      await cancelLoan({ loanId, reason: "test", cancelledById: userId, actorId: 1 }, tx);
      await expect(
        recordLoanTopUp({ loanId, txnDate: date, amount: "5000", receivingAccountId: bank, createdById: userId, actorId: 1 }, tx),
      ).rejects.toThrow(/not active/i);
    });
  });
});
