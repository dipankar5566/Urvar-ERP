// Ported from D:\urvar-crm\tests\payables.test.ts, adapted to Drizzle and
// to the Phase 4c vendor merge: CRM's supplierPayable(supplierId) becomes
// vendorPayable(vendorId) here — AP_TRADE JournalLines are still keyed by
// crm.Supplier.id under the hood (the already-live posting convention),
// but the public API reads by the merged vendor identity, so every test
// below calls it with `supplier.vendorId` (set by testSupplier()'s default
// West Bengal vendor link) rather than `supplier.id`.
import { describe, it, expect } from "vitest";
import { postPurchaseInvoice, cancelPurchaseInvoice } from "@/lib/accounting/purchase-invoicing";
import { recordSupplierPayment } from "@/lib/accounting/supplier-payments";
import { vendorPayable, allVendorPayables } from "@/lib/accounting/payables";
import { toAmountString } from "@/lib/accounting/money";
import { withRollback, testUserId, openPeriodDate, testSupplier, testPurchaseInvoice, accountId } from "./helpers/db";

describe("vendorPayable(): R1's mirror on the AP side", () => {
  it("is zero for a vendor with no invoices", async () => {
    await withRollback(async (tx) => {
      const userId = await testUserId(tx);
      const supplier = await testSupplier(tx, { userId });
      expect(toAmountString(await vendorPayable(supplier.vendorId!, tx))).toBe("0.00");
    });
  });

  it("equals the invoice total right after posting, before any payment", async () => {
    await withRollback(async (tx) => {
      const userId = await testUserId(tx);
      const date = await openPeriodDate(tx);
      const supplier = await testSupplier(tx, { userId });
      const invoice = await testPurchaseInvoice(tx, { userId, supplierId: supplier.id, invoiceDate: date, totalAmount: "1050.00" });
      await postPurchaseInvoice({ invoiceId: invoice.id, postedById: userId, actorId: 1 }, tx);

      expect(toAmountString(await vendorPayable(supplier.vendorId!, tx))).toBe("1050.00");
    });
  });

  it("drops as payments are allocated", async () => {
    await withRollback(async (tx) => {
      const userId = await testUserId(tx);
      const date = await openPeriodDate(tx);
      const supplier = await testSupplier(tx, { userId });
      const invoice = await testPurchaseInvoice(tx, { userId, supplierId: supplier.id, invoiceDate: date, totalAmount: "1050.00" });
      await postPurchaseInvoice({ invoiceId: invoice.id, postedById: userId, actorId: 1 }, tx);

      const bankId = await accountId(tx, "1121");
      await recordSupplierPayment(
        { supplierId: supplier.id, paymentDate: date, amount: "400.00", method: "CASH", paymentAccountId: bankId, allocations: [{ invoiceId: invoice.id, amount: "400.00" }], createdById: userId, actorId: 1 },
        tx
      );

      expect(toAmountString(await vendorPayable(supplier.vendorId!, tx))).toBe("650.00");
    });
  });

  it("is unaffected by another vendor's invoices", async () => {
    await withRollback(async (tx) => {
      const userId = await testUserId(tx);
      const date = await openPeriodDate(tx);
      const supplierA = await testSupplier(tx, { userId });
      const supplierB = await testSupplier(tx, { userId });
      const invoice = await testPurchaseInvoice(tx, { userId, supplierId: supplierB.id, invoiceDate: date, subtotal: "500.00", taxAmount: "0", totalAmount: "500.00" });
      await postPurchaseInvoice({ invoiceId: invoice.id, postedById: userId, actorId: 1 }, tx);

      expect(toAmountString(await vendorPayable(supplierA.vendorId!, tx))).toBe("0.00");
    });
  });
});

describe("allVendorPayables()", () => {
  it("lists only vendors with a non-zero balance", async () => {
    await withRollback(async (tx) => {
      const userId = await testUserId(tx);
      const date = await openPeriodDate(tx);
      const supplierWithBalance = await testSupplier(tx, { userId });
      const supplierWithoutBalance = await testSupplier(tx, { userId });

      const invoice = await testPurchaseInvoice(tx, { userId, supplierId: supplierWithBalance.id, invoiceDate: date, subtotal: "777.00", taxAmount: "0", totalAmount: "777.00" });
      await postPurchaseInvoice({ invoiceId: invoice.id, postedById: userId, actorId: 1 }, tx);

      const rows = await allVendorPayables(tx);
      const ids = rows.map((r) => r.vendorId);
      expect(ids).toContain(supplierWithBalance.vendorId);
      expect(ids).not.toContain(supplierWithoutBalance.vendorId);

      const row = rows.find((r) => r.vendorId === supplierWithBalance.vendorId);
      expect(row!.ledgerPayable).toBe("777.00");
    });
  });
});

describe("vendorPayable(): cancellation regression", () => {
  it("nets to zero after the only invoice is cancelled, not a phantom negative balance", async () => {
    await withRollback(async (tx) => {
      const userId = await testUserId(tx);
      const date = await openPeriodDate(tx);
      const supplier = await testSupplier(tx, { userId });
      const invoice = await testPurchaseInvoice(tx, { userId, supplierId: supplier.id, invoiceDate: date, subtotal: "500.00", taxAmount: "0", totalAmount: "500.00" });
      await postPurchaseInvoice({ invoiceId: invoice.id, postedById: userId, actorId: 1 }, tx);
      expect(toAmountString(await vendorPayable(supplier.vendorId!, tx))).toBe("500.00");

      await cancelPurchaseInvoice({ invoiceId: invoice.id, reason: "Test cancellation", cancelledById: userId, actorId: 1 }, tx);

      // Before the fix (same family as receivables.ts's), filtering to
      // entry status "POSTED" excluded the original (now REVERSED) credit
      // while still counting the reversal's debit, leaving this at -500.00
      // instead of 0.00.
      expect(toAmountString(await vendorPayable(supplier.vendorId!, tx))).toBe("0.00");
    });
  });
});
