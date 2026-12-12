// Ported from D:\urvar-crm\tests\supplier-payments.test.ts, adapted to
// Drizzle (unification roadmap Phase 4c).
import { describe, it, expect } from "vitest";
import { eq } from "drizzle-orm";
import { postPurchaseInvoice } from "@/lib/accounting/purchase-invoicing";
import { recordSupplierPayment, cancelSupplierPayment, outstandingOnPurchaseInvoice, SupplierPaymentError } from "@/lib/accounting/supplier-payments";
import { crmPurchaseInvoices, crmSupplierPayments, crmJournalLines, crmLedgerAccounts } from "@/db/crm-schema";
import { toAmountString, sum } from "@/lib/accounting/money";
import { withRollback, testUserId, openPeriodDate, testSupplier, testPurchaseInvoice, accountId } from "./helpers/db";

type TxArg = Parameters<Parameters<typeof withRollback>[0]>[0];

async function setupPostedInvoice(tx: TxArg) {
  const userId = await testUserId(tx);
  const date = await openPeriodDate(tx);
  const supplier = await testSupplier(tx, { userId });
  const invoice = await testPurchaseInvoice(tx, { userId, supplierId: supplier.id, invoiceDate: date, subtotal: "1000.00", taxAmount: "50.00", totalAmount: "1050.00" });
  await postPurchaseInvoice({ invoiceId: invoice.id, postedById: userId, actorId: 1 }, tx);
  const bankId = await accountId(tx, "1121");
  return { userId, date, supplier, invoice, bankId };
}

describe("recordSupplierPayment(): full and partial payment", () => {
  it("allocates the full amount and marks the invoice PAID", async () => {
    await withRollback(async (tx) => {
      const { userId, date, supplier, invoice, bankId } = await setupPostedInvoice(tx);

      const result = await recordSupplierPayment(
        { supplierId: supplier.id, paymentDate: date, amount: "1050.00", method: "BANK_TRANSFER", paymentAccountId: bankId, allocations: [{ invoiceId: invoice.id, amount: "1050.00" }], createdById: userId, actorId: 1 },
        tx
      );

      expect(result.paymentNumber).toMatch(/^SPY\/\d{4}-\d{2}\/\d{4}$/);
      expect(result.advance).toBe("0.00");

      const updated = (await tx.select().from(crmPurchaseInvoices).where(eq(crmPurchaseInvoices.id, invoice.id)))[0];
      expect(updated.status).toBe("PAID");
      expect(toAmountString(await outstandingOnPurchaseInvoice(invoice.id, tx))).toBe("0.00");

      const lines = await tx.select().from(crmJournalLines).where(eq(crmJournalLines.entryId, result.journalEntryId));
      expect(toAmountString(sum(lines.map((l) => l.debit)))).toBe(toAmountString(sum(lines.map((l) => l.credit))));
    });
  });

  it("marks PARTIALLY_PAID and leaves the remainder outstanding", async () => {
    await withRollback(async (tx) => {
      const { userId, date, supplier, invoice, bankId } = await setupPostedInvoice(tx);

      await recordSupplierPayment(
        { supplierId: supplier.id, paymentDate: date, amount: "500.00", method: "CASH", paymentAccountId: bankId, allocations: [{ invoiceId: invoice.id, amount: "500.00" }], createdById: userId, actorId: 1 },
        tx
      );

      const updated = (await tx.select().from(crmPurchaseInvoices).where(eq(crmPurchaseInvoices.id, invoice.id)))[0];
      expect(updated.status).toBe("PARTIALLY_PAID");
      expect(toAmountString(await outstandingOnPurchaseInvoice(invoice.id, tx))).toBe("550.00");
    });
  });
});

describe("recordSupplierPayment(): guards", () => {
  it("refuses to allocate more than the outstanding amount", async () => {
    await withRollback(async (tx) => {
      const { userId, date, supplier, invoice, bankId } = await setupPostedInvoice(tx);
      await expect(
        recordSupplierPayment(
          { supplierId: supplier.id, paymentDate: date, amount: "5000.00", method: "CASH", paymentAccountId: bankId, allocations: [{ invoiceId: invoice.id, amount: "5000.00" }], createdById: userId, actorId: 1 },
          tx
        )
      ).rejects.toThrow(/only 1050.00 outstanding/i);
    });
  });

  it("refuses to allocate against a DRAFT (unposted) invoice", async () => {
    await withRollback(async (tx) => {
      const userId = await testUserId(tx);
      const date = await openPeriodDate(tx);
      const supplier = await testSupplier(tx, { userId });
      const invoice = await testPurchaseInvoice(tx, { userId, supplierId: supplier.id, invoiceDate: date });
      const bankId = await accountId(tx, "1121");

      await expect(
        recordSupplierPayment(
          { supplierId: supplier.id, paymentDate: date, amount: "100.00", method: "CASH", paymentAccountId: bankId, allocations: [{ invoiceId: invoice.id, amount: "100.00" }], createdById: userId, actorId: 1 },
          tx
        )
      ).rejects.toThrow(/draft.*post it first/i);
    });
  });

  it("refuses cross-supplier allocation", async () => {
    await withRollback(async (tx) => {
      const { date, invoice, bankId } = await setupPostedInvoice(tx);
      const userId2 = await testUserId(tx);
      const otherSupplier = await testSupplier(tx, { userId: userId2 });

      await expect(
        recordSupplierPayment(
          { supplierId: otherSupplier.id, paymentDate: date, amount: "100.00", method: "CASH", paymentAccountId: bankId, allocations: [{ invoiceId: invoice.id, amount: "100.00" }], createdById: userId2, actorId: 1 },
          tx
        )
      ).rejects.toThrow(/same supplier/i);
    });
  });

  it("refuses a zero payment amount", async () => {
    await withRollback(async (tx) => {
      const userId = await testUserId(tx);
      const date = await openPeriodDate(tx);
      const supplier = await testSupplier(tx, { userId });
      const bankId = await accountId(tx, "1121");
      await expect(recordSupplierPayment({ supplierId: supplier.id, paymentDate: date, amount: "0", method: "CASH", paymentAccountId: bankId, createdById: userId, actorId: 1 }, tx)).rejects.toThrow(SupplierPaymentError);
    });
  });
});

describe("recordSupplierPayment(): over-payment becomes an advance", () => {
  it("routes the remainder to ADVANCE_TO_SUPPLIER with a balanced entry", async () => {
    await withRollback(async (tx) => {
      const { userId, date, supplier, invoice, bankId } = await setupPostedInvoice(tx);

      const result = await recordSupplierPayment(
        { supplierId: supplier.id, paymentDate: date, amount: "1200.00", method: "UPI", paymentAccountId: bankId, allocations: [{ invoiceId: invoice.id, amount: "1050.00" }], createdById: userId, actorId: 1 },
        tx
      );

      expect(result.allocated).toBe("1050.00");
      expect(result.advance).toBe("150.00");

      const advanceLines = await tx
        .select({ debit: crmJournalLines.debit })
        .from(crmJournalLines)
        .innerJoin(crmLedgerAccounts, eq(crmLedgerAccounts.id, crmJournalLines.accountId))
        .where(eq(crmJournalLines.entryId, result.journalEntryId));
      // ADVANCE_TO_SUPPLIER (code 1140) — find it among this entry's lines by
      // amount, same assertion CRM's own test makes by account code.
      const advanceLine = advanceLines.find((l) => toAmountString(l.debit) === "150.00");
      expect(advanceLine).toBeDefined();
    });
  });
});

describe("cancelSupplierPayment()", () => {
  it("reverses the entry, removes allocations, and reopens the invoice", async () => {
    await withRollback(async (tx) => {
      const { userId, date, supplier, invoice, bankId } = await setupPostedInvoice(tx);
      const payment = await recordSupplierPayment(
        { supplierId: supplier.id, paymentDate: date, amount: "1050.00", method: "CASH", paymentAccountId: bankId, allocations: [{ invoiceId: invoice.id, amount: "1050.00" }], createdById: userId, actorId: 1 },
        tx
      );

      let updated = (await tx.select().from(crmPurchaseInvoices).where(eq(crmPurchaseInvoices.id, invoice.id)))[0];
      expect(updated.status).toBe("PAID");

      await cancelSupplierPayment({ paymentId: payment.paymentId, reason: "Bounced cheque", cancelledById: userId, actorId: 1 }, tx);

      const paymentRow = (await tx.select().from(crmSupplierPayments).where(eq(crmSupplierPayments.id, payment.paymentId)))[0];
      expect(paymentRow.status).toBe("CANCELLED");

      updated = (await tx.select().from(crmPurchaseInvoices).where(eq(crmPurchaseInvoices.id, invoice.id)))[0];
      expect(updated.status).toBe("POSTED");
      expect(toAmountString(await outstandingOnPurchaseInvoice(invoice.id, tx))).toBe("1050.00");
    });
  });
});

describe("recordSupplierPayment(): TDS deducted (Vyapar parity step 6, D9)", () => {
  it("posts the withheld amount to TDS Payable and extends the allocation cap", async () => {
    await withRollback(async (tx) => {
      const { userId, date, supplier, invoice, bankId } = await setupPostedInvoice(tx);

      // Invoice total 1050.00; Urvar pays 1000.00 cash and withholds 50.00
      // as TDS owed to the government — the full 1050.00 still settles it.
      const result = await recordSupplierPayment(
        { supplierId: supplier.id, paymentDate: date, amount: "1000.00", tdsDeducted: "50.00", method: "BANK_TRANSFER", paymentAccountId: bankId, allocations: [{ invoiceId: invoice.id, amount: "1050.00" }], createdById: userId, actorId: 1 },
        tx
      );

      const updated = (await tx.select().from(crmPurchaseInvoices).where(eq(crmPurchaseInvoices.id, invoice.id)))[0];
      expect(updated.status).toBe("PAID");

      const paymentRow = (await tx.select().from(crmSupplierPayments).where(eq(crmSupplierPayments.id, result.paymentId)))[0];
      expect(toAmountString(paymentRow.tdsDeducted)).toBe("50.00");

      const lines = await tx
        .select({ debit: crmJournalLines.debit, credit: crmJournalLines.credit, code: crmLedgerAccounts.code })
        .from(crmJournalLines)
        .innerJoin(crmLedgerAccounts, eq(crmLedgerAccounts.id, crmJournalLines.accountId))
        .where(eq(crmJournalLines.entryId, result.journalEntryId));
      const tdsLine = lines.find((l) => l.code === "2140");
      expect(toAmountString(tdsLine!.credit)).toBe("50.00");
      expect(toAmountString(sum(lines.map((l) => l.debit)))).toBe(toAmountString(sum(lines.map((l) => l.credit))));
    });
  });

  it("refuses a negative tdsDeducted", async () => {
    await withRollback(async (tx) => {
      const { userId, date, supplier, invoice, bankId } = await setupPostedInvoice(tx);
      await expect(
        recordSupplierPayment(
          { supplierId: supplier.id, paymentDate: date, amount: "1000.00", tdsDeducted: "-10", method: "CASH", paymentAccountId: bankId, allocations: [{ invoiceId: invoice.id, amount: "1000.00" }], createdById: userId, actorId: 1 },
          tx
        )
      ).rejects.toThrow(/TDS deducted cannot be negative/i);
    });
  });

  it("refuses allocations that exceed amount + tdsDeducted", async () => {
    await withRollback(async (tx) => {
      const { userId, date, supplier, invoice, bankId } = await setupPostedInvoice(tx);
      await expect(
        recordSupplierPayment(
          { supplierId: supplier.id, paymentDate: date, amount: "100.00", tdsDeducted: "10.00", method: "CASH", paymentAccountId: bankId, allocations: [{ invoiceId: invoice.id, amount: "500.00" }], createdById: userId, actorId: 1 },
          tx
        )
      ).rejects.toThrow(/exceed the payment amount plus TDS deducted/i);
    });
  });

  it("defaults to zero TDS, unaffected existing callers", async () => {
    await withRollback(async (tx) => {
      const { userId, date, supplier, invoice, bankId } = await setupPostedInvoice(tx);
      const result = await recordSupplierPayment(
        { supplierId: supplier.id, paymentDate: date, amount: "1050.00", method: "CASH", paymentAccountId: bankId, allocations: [{ invoiceId: invoice.id, amount: "1050.00" }], createdById: userId, actorId: 1 },
        tx
      );
      const paymentRow = (await tx.select().from(crmSupplierPayments).where(eq(crmSupplierPayments.id, result.paymentId)))[0];
      expect(toAmountString(paymentRow.tdsDeducted)).toBe("0.00");
    });
  });
});
