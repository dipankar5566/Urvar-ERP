// Parity tests for the dashboard's grouped-query ageing totals (unification
// roadmap Phase 5, Release 3) against the existing bill-wise report
// functions they're meant to summarize — accountsReceivableAgeing() and
// accountsPayableAgeing() in financial-reports.ts. Falls under AGENTS.md's
// one test-suite exception, scoped to accounting.
import { describe, it, expect } from "vitest";
import { postPurchaseInvoice } from "@/lib/accounting/purchase-invoicing";
import { recordSupplierPayment } from "@/lib/accounting/supplier-payments";
import { createInvoiceFromOrder } from "@/lib/accounting/invoicing";
import { recordReceipt } from "@/lib/accounting/receipts";
import { accountsPayableAgeing, accountsReceivableAgeing } from "@/lib/accounting/financial-reports";
import { payablesAgeingTotals, receivablesAgeingTotals } from "@/lib/accounting/ageing-totals";
import { money, sum, toAmountString } from "@/lib/accounting/money";
import {
  withRollback,
  testUserId,
  openPeriodDate,
  ensureVerifiedTaxRate,
  testCustomer,
  testProduct,
  testOrderWithLine,
  testSupplier,
  testPurchaseInvoice,
  accountId,
} from "./helpers/db";

const TEST_ACTOR_ID = 1;

function sumOf(rows: { total: ReturnType<typeof money> }[]) {
  return sum(rows.map((r) => r.total));
}

describe("receivablesAgeingTotals(): parity with accountsReceivableAgeing()", () => {
  it("totals zero when there are no open invoices", async () => {
    await withRollback(async (tx) => {
      const asOf = await openPeriodDate(tx);
      const totals = await receivablesAgeingTotals(asOf, tx);
      expect(toAmountString(totals.total)).toBe("0.00");
      expect(totals.overdueCount).toBe(0);
      expect(totals.top5).toHaveLength(0);
    });
  });

  it("matches the bill-wise report's grand total for one unpaid invoice", async () => {
    await withRollback(async (tx) => {
      const userId = await testUserId(tx);
      const date = await openPeriodDate(tx);
      await ensureVerifiedTaxRate(tx, "3101", 5);
      const customer = await testCustomer(tx);
      const product = await testProduct(tx, { hsnCode: "3101" });
      const order = await testOrderWithLine(tx, { userId, customerId: customer.id, productId: product.id, quantity: 10, unitPrice: 100 });
      const invoice = await createInvoiceFromOrder({ orderId: order.id, invoiceDate: date, createdById: userId, actorId: TEST_ACTOR_ID }, tx);

      const asOf = new Date(date.getTime() + 10 * 24 * 3_600_000);
      const [totals, report] = await Promise.all([receivablesAgeingTotals(asOf, tx), accountsReceivableAgeing(asOf, tx)]);

      expect(toAmountString(totals.total)).toBe(invoice.totalAmount);
      expect(toAmountString(totals.total)).toBe(toAmountString(sumOf(report)));
      expect(totals.top5[0].partyId).toBe(customer.id);
    });
  });

  it("drops to match once a receipt is posted, and excludes a fully-paid invoice (status moves to PAID)", async () => {
    await withRollback(async (tx) => {
      const userId = await testUserId(tx);
      const date = await openPeriodDate(tx);
      await ensureVerifiedTaxRate(tx, "3101", 5);
      const customer = await testCustomer(tx);
      const product = await testProduct(tx, { hsnCode: "3101" });
      const order = await testOrderWithLine(tx, { userId, customerId: customer.id, productId: product.id, quantity: 10, unitPrice: 100 });
      const invoice = await createInvoiceFromOrder({ orderId: order.id, invoiceDate: date, createdById: userId, actorId: TEST_ACTOR_ID }, tx);
      const cashId = await accountId(tx, "1110");

      await recordReceipt({ customerId: customer.id, receiptDate: date, amount: invoice.totalAmount, method: "CASH", depositAccountId: cashId, allocations: [{ invoiceId: invoice.invoiceId, amount: invoice.totalAmount }], createdById: userId, actorId: TEST_ACTOR_ID }, tx);

      const asOf = new Date(date.getTime() + 10 * 24 * 3_600_000);
      const [totals, report] = await Promise.all([receivablesAgeingTotals(asOf, tx), accountsReceivableAgeing(asOf, tx)]);

      expect(toAmountString(totals.total)).toBe("0.00");
      expect(toAmountString(sumOf(report))).toBe("0.00");
    });
  });

  it("puts an invoice overdue by 45 days in the 31-60 bucket and counts it as overdue", async () => {
    await withRollback(async (tx) => {
      const userId = await testUserId(tx);
      const date = await openPeriodDate(tx);
      await ensureVerifiedTaxRate(tx, "3101", 5);
      const customer = await testCustomer(tx);
      const product = await testProduct(tx, { hsnCode: "3101" });
      const order = await testOrderWithLine(tx, { userId, customerId: customer.id, productId: product.id, quantity: 10, unitPrice: 100 });
      const dueDate = date;
      await createInvoiceFromOrder({ orderId: order.id, invoiceDate: date, dueDate, createdById: userId, actorId: TEST_ACTOR_ID }, tx);

      const asOf = new Date(date.getTime() + 45 * 24 * 3_600_000);
      const totals = await receivablesAgeingTotals(asOf, tx);

      expect(toAmountString(totals.buckets.d31_60)).toBe("1050.00");
      expect(toAmountString(totals.buckets.current)).toBe("0.00");
      expect(totals.overdueCount).toBe(1);
      expect(toAmountString(totals.overdue)).toBe("1050.00");
    });
  });
});

describe("payablesAgeingTotals(): parity with accountsPayableAgeing()", () => {
  it("totals zero when there are no open purchase invoices", async () => {
    await withRollback(async (tx) => {
      const asOf = await openPeriodDate(tx);
      const totals = await payablesAgeingTotals(asOf, tx);
      expect(toAmountString(totals.total)).toBe("0.00");
    });
  });

  it("matches the bill-wise report's grand total for one unpaid purchase invoice", async () => {
    await withRollback(async (tx) => {
      const userId = await testUserId(tx);
      const date = await openPeriodDate(tx);
      const supplier = await testSupplier(tx, { userId });
      const invoice = await testPurchaseInvoice(tx, { userId, supplierId: supplier.id, invoiceDate: date, subtotal: "1000.00", taxAmount: "50.00", totalAmount: "1050.00" });
      await postPurchaseInvoice({ invoiceId: invoice.id, postedById: userId, actorId: TEST_ACTOR_ID }, tx);

      const asOf = new Date(date.getTime() + 10 * 24 * 3_600_000);
      const [totals, report] = await Promise.all([payablesAgeingTotals(asOf, tx), accountsPayableAgeing(asOf, tx)]);

      expect(toAmountString(totals.total)).toBe("1050.00");
      expect(toAmountString(totals.total)).toBe(toAmountString(sumOf(report)));
      expect(totals.top5[0].partyId).toBe(supplier.id);
    });
  });

  it("drops to match once a supplier payment is posted", async () => {
    await withRollback(async (tx) => {
      const userId = await testUserId(tx);
      const date = await openPeriodDate(tx);
      const supplier = await testSupplier(tx, { userId });
      const invoice = await testPurchaseInvoice(tx, { userId, supplierId: supplier.id, invoiceDate: date, subtotal: "1000.00", taxAmount: "50.00", totalAmount: "1050.00" });
      await postPurchaseInvoice({ invoiceId: invoice.id, postedById: userId, actorId: TEST_ACTOR_ID }, tx);
      const bankId = await accountId(tx, "1121");

      await recordSupplierPayment({ supplierId: supplier.id, paymentDate: date, amount: "1050.00", method: "BANK_TRANSFER", paymentAccountId: bankId, allocations: [{ invoiceId: invoice.id, amount: "1050.00" }], createdById: userId, actorId: TEST_ACTOR_ID }, tx);

      const asOf = new Date(date.getTime() + 10 * 24 * 3_600_000);
      const [totals, report] = await Promise.all([payablesAgeingTotals(asOf, tx), accountsPayableAgeing(asOf, tx)]);

      expect(toAmountString(totals.total)).toBe("0.00");
      expect(toAmountString(sumOf(report))).toBe("0.00");
    });
  });
});
