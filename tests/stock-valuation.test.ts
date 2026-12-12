// Ported from D:\urvar-crm\tests\stock-valuation.test.ts, adapted to
// Drizzle test helpers. Every ported test here uses a manual quantityOnHand
// override (CRM's own original behavior, since crm.Product carries no ERP
// link by default) — two NEW tests at the bottom exercise the Phase 4e-only
// auto-derivation from ERP's own stock_balances (onHandQuantities()).
import { describe, it, expect } from "vitest";
import type { Tx } from "@/db";
import { asc, eq } from "drizzle-orm";
import { crmCompany, crmFinancialPeriods, crmJournalEntries, crmJournalLines, crmStockValuationLines, crmStockValuations } from "@/db/crm-schema";
import { createStockValuation, deleteStockValuationDraft, postStockValuation, cancelStockValuation, StockValuationError } from "@/lib/accounting/stock-valuation";
import { toAmountString, sum } from "@/lib/accounting/money";
import { withRollback, testUserId, testProduct, testSupplier, testPurchaseInvoice, testLinkedErpStock } from "./helpers/db";

/** Two distinct OPEN financial periods, ordered by start date, for roll-forward tests. */
async function twoOpenPeriods(tx: Tx) {
  const periods = await tx.select().from(crmFinancialPeriods).where(eq(crmFinancialPeriods.status, "OPEN")).orderBy(asc(crmFinancialPeriods.startDate)).limit(2);
  if (periods.length < 2) {
    throw new Error("Need at least two OPEN financial periods.");
  }
  return periods as [(typeof periods)[number], (typeof periods)[number]];
}

describe("createStockValuation()", () => {
  it("computes value from a manual unit cost when no purchase history exists", async () => {
    await withRollback(async (tx) => {
      const userId = await testUserId(tx);
      const [period] = await twoOpenPeriods(tx);
      const product = await testProduct(tx);

      const { valuationId } = await createStockValuation(
        { periodId: period.id, valuationDate: new Date(period.endDate), lines: [{ productId: product.id, quantityOnHand: "20", unitCost: "45.50" }], createdById: userId, actorId: 1 },
        tx,
      );

      const valuationRows = await tx.select().from(crmStockValuations).where(eq(crmStockValuations.id, valuationId));
      const lineRows = await tx.select().from(crmStockValuationLines).where(eq(crmStockValuationLines.valuationId, valuationId));
      expect(valuationRows[0]!.status).toBe("DRAFT");
      expect(toAmountString(valuationRows[0]!.totalValue)).toBe("910.00");
      expect(lineRows[0]!.costSource).toBe("MANUAL");
    });
  });

  it("uses the weighted-average cost when no manual override is given", async () => {
    await withRollback(async (tx) => {
      const userId = await testUserId(tx);
      const [period] = await twoOpenPeriods(tx);
      const product = await testProduct(tx);
      const supplier = await testSupplier(tx, { userId });
      await testPurchaseInvoice(tx, { userId, supplierId: supplier.id, status: "POSTED", invoiceDate: new Date(period.startDate), items: [{ productId: product.id, quantity: "10", unitPrice: "60" }] });

      const { valuationId } = await createStockValuation(
        { periodId: period.id, valuationDate: new Date(period.endDate), lines: [{ productId: product.id, quantityOnHand: "5" }], createdById: userId, actorId: 1 },
        tx,
      );

      const lineRows = await tx.select().from(crmStockValuationLines).where(eq(crmStockValuationLines.valuationId, valuationId));
      expect(lineRows[0]!.costSource).toBe("WEIGHTED_AVERAGE");
      // unitCost is stored at 4dp (numeric(14,4)), not the 2dp money scale —
      // toAmountString() would silently truncate it, so compare the raw value.
      expect(Number(lineRows[0]!.unitCost).toFixed(4)).toBe("60.0000");
      const valuationRows = await tx.select().from(crmStockValuations).where(eq(crmStockValuations.id, valuationId));
      expect(toAmountString(valuationRows[0]!.totalValue)).toBe("300.00");
    });
  });

  it("refuses a product with no purchase history and no manual cost", async () => {
    await withRollback(async (tx) => {
      const userId = await testUserId(tx);
      const [period] = await twoOpenPeriods(tx);
      const product = await testProduct(tx);

      await expect(
        createStockValuation({ periodId: period.id, valuationDate: new Date(period.endDate), lines: [{ productId: product.id, quantityOnHand: "5" }], createdById: userId, actorId: 1 }, tx),
      ).rejects.toThrow(StockValuationError);
    });
  });

  it("refuses a duplicate product within one valuation", async () => {
    await withRollback(async (tx) => {
      const userId = await testUserId(tx);
      const [period] = await twoOpenPeriods(tx);
      const product = await testProduct(tx);

      await expect(
        createStockValuation(
          {
            periodId: period.id,
            valuationDate: new Date(period.endDate),
            lines: [
              { productId: product.id, quantityOnHand: "5", unitCost: "10" },
              { productId: product.id, quantityOnHand: "3", unitCost: "10" },
            ],
            createdById: userId,
            actorId: 1,
          },
          tx,
        ),
      ).rejects.toThrow(StockValuationError);
    });
  });

  it("refuses a second valuation for a period that already has one", async () => {
    await withRollback(async (tx) => {
      const userId = await testUserId(tx);
      const [period] = await twoOpenPeriods(tx);
      const product = await testProduct(tx);

      await createStockValuation({ periodId: period.id, valuationDate: new Date(period.endDate), lines: [{ productId: product.id, quantityOnHand: "5", unitCost: "10" }], createdById: userId, actorId: 1 }, tx);

      await expect(
        createStockValuation({ periodId: period.id, valuationDate: new Date(period.endDate), lines: [{ productId: product.id, quantityOnHand: "1", unitCost: "10" }], createdById: userId, actorId: 1 }, tx),
      ).rejects.toThrow(StockValuationError);
    });
  });

  it("refuses a negative quantity", async () => {
    await withRollback(async (tx) => {
      const userId = await testUserId(tx);
      const [period] = await twoOpenPeriods(tx);
      const product = await testProduct(tx);

      await expect(
        createStockValuation({ periodId: period.id, valuationDate: new Date(period.endDate), lines: [{ productId: product.id, quantityOnHand: "-1", unitCost: "10" }], createdById: userId, actorId: 1 }, tx),
      ).rejects.toThrow(StockValuationError);
    });
  });
});

describe("deleteStockValuationDraft()", () => {
  it("deletes a DRAFT valuation outright", async () => {
    await withRollback(async (tx) => {
      const userId = await testUserId(tx);
      const [period] = await twoOpenPeriods(tx);
      const product = await testProduct(tx);
      const { valuationId } = await createStockValuation({ periodId: period.id, valuationDate: new Date(period.endDate), lines: [{ productId: product.id, quantityOnHand: "1", unitCost: "10" }], createdById: userId, actorId: 1 }, tx);

      await deleteStockValuationDraft({ valuationId, deletedById: userId, actorId: 1 }, tx);
      const gone = await tx.select().from(crmStockValuations).where(eq(crmStockValuations.id, valuationId));
      expect(gone).toHaveLength(0);
    });
  });

  it("refuses to delete a POSTED valuation", async () => {
    await withRollback(async (tx) => {
      const userId = await testUserId(tx);
      const [period] = await twoOpenPeriods(tx);
      const product = await testProduct(tx);
      const { valuationId } = await createStockValuation({ periodId: period.id, valuationDate: new Date(period.endDate), lines: [{ productId: product.id, quantityOnHand: "1", unitCost: "10" }], createdById: userId, actorId: 1 }, tx);
      await postStockValuation({ valuationId, postedById: userId, actorId: 1 }, tx);

      await expect(deleteStockValuationDraft({ valuationId, deletedById: userId, actorId: 1 }, tx)).rejects.toThrow(StockValuationError);
    });
  });
});

describe("postStockValuation()", () => {
  it("posts a balanced Dr Inventory / Cr COGS entry for the total value", async () => {
    await withRollback(async (tx) => {
      const userId = await testUserId(tx);
      const [period] = await twoOpenPeriods(tx);
      const product = await testProduct(tx);
      const { valuationId } = await createStockValuation({ periodId: period.id, valuationDate: new Date(period.endDate), lines: [{ productId: product.id, quantityOnHand: "10", unitCost: "25" }], createdById: userId, actorId: 1 }, tx);

      const result = await postStockValuation({ valuationId, postedById: userId, actorId: 1 }, tx);

      const lines = await tx.select().from(crmJournalLines).where(eq(crmJournalLines.entryId, result.journalEntryId));
      expect(toAmountString(sum(lines.map((l) => l.debit)))).toBe("250.00");
      expect(toAmountString(sum(lines.map((l) => l.credit)))).toBe("250.00");

      const valuationRows = await tx.select().from(crmStockValuations).where(eq(crmStockValuations.id, valuationId));
      expect(valuationRows[0]!.status).toBe("POSTED");
      expect(valuationRows[0]!.postedEntryId).toBe(result.journalEntryId);
    });
  });

  it("refuses to post a valuation with no lines", async () => {
    await withRollback(async (tx) => {
      const userId = await testUserId(tx);
      const [period] = await twoOpenPeriods(tx);
      // Bypass createStockValuation's own "at least one line" guard to reach
      // postStockValuation's own defence directly.
      const companyRows = await tx.select().from(crmCompany).limit(1);
      const { randomUUID } = await import("crypto");
      const emptyId = randomUUID();
      const now = new Date().toISOString();
      await tx.insert(crmStockValuations).values({ id: emptyId, companyId: companyRows[0]!.id, periodId: period.id, valuationDate: period.endDate, totalValue: "0", status: "DRAFT", createdById: userId, createdAt: now, updatedAt: now });

      await expect(postStockValuation({ valuationId: emptyId, postedById: userId, actorId: 1 }, tx)).rejects.toThrow(StockValuationError);
    });
  });

  it("refuses to post an already-posted valuation twice", async () => {
    await withRollback(async (tx) => {
      const userId = await testUserId(tx);
      const [period] = await twoOpenPeriods(tx);
      const product = await testProduct(tx);
      const { valuationId } = await createStockValuation({ periodId: period.id, valuationDate: new Date(period.endDate), lines: [{ productId: product.id, quantityOnHand: "1", unitCost: "10" }], createdById: userId, actorId: 1 }, tx);
      await postStockValuation({ valuationId, postedById: userId, actorId: 1 }, tx);

      await expect(postStockValuation({ valuationId, postedById: userId, actorId: 1 }, tx)).rejects.toThrow(StockValuationError);
    });
  });

  it("reverses the previous period's posted valuation, dated at this period's start", async () => {
    await withRollback(async (tx) => {
      const userId = await testUserId(tx);
      const [period1, period2] = await twoOpenPeriods(tx);
      const product = await testProduct(tx);

      const v1 = await createStockValuation({ periodId: period1.id, valuationDate: new Date(period1.endDate), lines: [{ productId: product.id, quantityOnHand: "10", unitCost: "30" }], createdById: userId, actorId: 1 }, tx);
      const posted1 = await postStockValuation({ valuationId: v1.valuationId, postedById: userId, actorId: 1 }, tx);

      const v2 = await createStockValuation({ periodId: period2.id, valuationDate: new Date(period2.endDate), lines: [{ productId: product.id, quantityOnHand: "4", unitCost: "30" }], createdById: userId, actorId: 1 }, tx);
      await postStockValuation({ valuationId: v2.valuationId, postedById: userId, actorId: 1 }, tx);

      const originalRows = await tx.select().from(crmJournalEntries).where(eq(crmJournalEntries.id, posted1.journalEntryId));
      expect(originalRows[0]!.status).toBe("REVERSED");
      const reversedByRows = await tx.select().from(crmJournalEntries).where(eq(crmJournalEntries.reversesEntryId, originalRows[0]!.id));
      expect(reversedByRows).toHaveLength(1);
      expect(reversedByRows[0]!.entryDate.slice(0, 10)).toBe(period2.startDate.slice(0, 10));
    });
  });
});

describe("cancelStockValuation()", () => {
  it("reverses a posted valuation and marks it CANCELLED", async () => {
    await withRollback(async (tx) => {
      const userId = await testUserId(tx);
      const [period] = await twoOpenPeriods(tx);
      const product = await testProduct(tx);
      const { valuationId } = await createStockValuation({ periodId: period.id, valuationDate: new Date(period.endDate), lines: [{ productId: product.id, quantityOnHand: "1", unitCost: "10" }], createdById: userId, actorId: 1 }, tx);
      await postStockValuation({ valuationId, postedById: userId, actorId: 1 }, tx);

      await cancelStockValuation({ valuationId, reason: "Recount found an error.", cancelledById: userId, actorId: 1 }, tx);

      const valuationRows = await tx.select().from(crmStockValuations).where(eq(crmStockValuations.id, valuationId));
      expect(valuationRows[0]!.status).toBe("CANCELLED");
    });
  });

  it("refuses to cancel a valuation already superseded by a later period's posting", async () => {
    await withRollback(async (tx) => {
      const userId = await testUserId(tx);
      const [period1, period2] = await twoOpenPeriods(tx);
      const product = await testProduct(tx);

      const v1 = await createStockValuation({ periodId: period1.id, valuationDate: new Date(period1.endDate), lines: [{ productId: product.id, quantityOnHand: "1", unitCost: "10" }], createdById: userId, actorId: 1 }, tx);
      await postStockValuation({ valuationId: v1.valuationId, postedById: userId, actorId: 1 }, tx);

      const v2 = await createStockValuation({ periodId: period2.id, valuationDate: new Date(period2.endDate), lines: [{ productId: product.id, quantityOnHand: "1", unitCost: "10" }], createdById: userId, actorId: 1 }, tx);
      await postStockValuation({ valuationId: v2.valuationId, postedById: userId, actorId: 1 }, tx);

      await expect(cancelStockValuation({ valuationId: v1.valuationId, reason: "Too late.", cancelledById: userId, actorId: 1 }, tx)).rejects.toThrow(StockValuationError);
    });
  });
});

// ---------- Phase 4e-only: on-hand quantity auto-derived from stock_balances ----------

describe("onHandQuantities() auto-derivation (ERP-specific, no CRM equivalent)", () => {
  it("auto-fills quantityOnHand from stock_balances for a crm.Product linked to an ERP item", async () => {
    await withRollback(async (tx) => {
      const userId = await testUserId(tx);
      const [period] = await twoOpenPeriods(tx);
      const { erpProductId } = await testLinkedErpStock(tx, 42);
      const product = await testProduct(tx, { productId: erpProductId });

      const { valuationId } = await createStockValuation(
        { periodId: period.id, valuationDate: new Date(period.endDate), lines: [{ productId: product.id, unitCost: "10" }], createdById: userId, actorId: 1 },
        tx,
      );

      const lineRows = await tx.select().from(crmStockValuationLines).where(eq(crmStockValuationLines.valuationId, valuationId));
      expect(Number(lineRows[0]!.quantityOnHand)).toBe(42);
      expect(toAmountString(lineRows[0]!.value)).toBe("420.00");
    });
  });

  it("a manual override still wins over the auto-derived quantity", async () => {
    await withRollback(async (tx) => {
      const userId = await testUserId(tx);
      const [period] = await twoOpenPeriods(tx);
      const { erpProductId } = await testLinkedErpStock(tx, 42);
      const product = await testProduct(tx, { productId: erpProductId });

      const { valuationId } = await createStockValuation(
        { periodId: period.id, valuationDate: new Date(period.endDate), lines: [{ productId: product.id, quantityOnHand: "7", unitCost: "10" }], createdById: userId, actorId: 1 },
        tx,
      );

      const lineRows = await tx.select().from(crmStockValuationLines).where(eq(crmStockValuationLines.valuationId, valuationId));
      expect(Number(lineRows[0]!.quantityOnHand)).toBe(7);
    });
  });

  it("refuses a product with no ERP link and no manual quantity", async () => {
    await withRollback(async (tx) => {
      const userId = await testUserId(tx);
      const [period] = await twoOpenPeriods(tx);
      const product = await testProduct(tx); // no productId link

      await expect(
        createStockValuation({ periodId: period.id, valuationDate: new Date(period.endDate), lines: [{ productId: product.id, unitCost: "10" }], createdById: userId, actorId: 1 }, tx),
      ).rejects.toThrow(/isn't linked to an ERP item/i);
    });
  });
});
