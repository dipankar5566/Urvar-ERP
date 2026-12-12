// Ported from D:\urvar-crm\tests\fixed-assets.test.ts, adapted to Drizzle
// test helpers. CRM's original asserted on hardcoded chart-of-account codes
// (5200 Purchases, 2110 AP_TRADE, 4920 disposal gain/loss) from its own
// seeded chart; this port resolves those same roles through the live
// AccountMapping (loadAccountMap/requireAccount), exactly as
// fixed-assets.ts itself does, rather than assuming specific codes. 1210/
// 1121/5600/1290 are resolved by literal code because fixed-assets.ts
// itself resolves them that way (requireAccountByCode), so the literal
// codes are a correctness assumption worth testing directly.
import { describe, it, expect } from "vitest";
import type { Tx } from "@/db";
import { eq } from "drizzle-orm";
import { crmDepreciationEntries, crmFixedAssets, crmJournalLines } from "@/db/crm-schema";
import { createFixedAsset, postDepreciation, disposeFixedAsset, cancelDepreciationEntry, cancelFixedAsset, accumulatedDepreciation, FixedAssetError } from "@/lib/accounting/fixed-assets";
import { postPurchaseInvoice } from "@/lib/accounting/purchase-invoicing";
import { loadAccountMap, requireAccount } from "@/lib/accounting/account-map";
import { toAmountString, sum } from "@/lib/accounting/money";
import { withRollback, testUserId, openPeriodDate, accountId, testSupplier, testPurchaseInvoice } from "./helpers/db";

async function linesFor(tx: Tx, entryId: string) {
  return tx.select().from(crmJournalLines).where(eq(crmJournalLines.entryId, entryId));
}

describe("createFixedAsset()", () => {
  it("paid from bank: Dr asset / Cr bank, balanced", async () => {
    await withRollback(async (tx) => {
      const userId = await testUserId(tx);
      const date = await openPeriodDate(tx);
      const plantMachinery = await accountId(tx, "1210");
      const bank = await accountId(tx, "1121");

      const { fixedAssetId } = await createFixedAsset(
        { name: "Test Machine", assetAccountId: plantMachinery, purchaseDate: date, cost: "50000", depreciationRatePercent: "15", paidFromAccountId: bank, createdById: userId, actorId: 1 },
        tx,
      );

      const assetRows = await tx.select().from(crmFixedAssets).where(eq(crmFixedAssets.id, fixedAssetId));
      const lines = await linesFor(tx, assetRows[0]!.postedEntryId!);
      expect(toAmountString(sum(lines.map((l) => l.debit)))).toBe("50000.00");
      expect(Number(lines.find((l) => l.accountId === plantMachinery)!.debit)).toBe(50000);
    });
  });

  it("on-credit via a posted PurchaseInvoice: Dr asset / Cr PURCHASES — NEVER AP_TRADE", async () => {
    await withRollback(async (tx) => {
      const userId = await testUserId(tx);
      const date = await openPeriodDate(tx);
      const plantMachinery = await accountId(tx, "1210");
      const supplier = await testSupplier(tx, { userId, state: "West Bengal" });
      const invoice = await testPurchaseInvoice(tx, { userId, supplierId: supplier.id, invoiceDate: date, subtotal: "80000", taxAmount: "0", totalAmount: "80000" });
      await postPurchaseInvoice({ invoiceId: invoice.id, postedById: userId, actorId: 1 }, tx);

      const { fixedAssetId } = await createFixedAsset(
        { name: "Financed Machine", assetAccountId: plantMachinery, purchaseDate: date, cost: "80000", depreciationRatePercent: "15", sourcePurchaseInvoiceId: invoice.id, createdById: userId, actorId: 1 },
        tx,
      );

      const assetRows = await tx.select().from(crmFixedAssets).where(eq(crmFixedAssets.id, fixedAssetId));
      const lines = await linesFor(tx, assetRows[0]!.postedEntryId!);
      expect(toAmountString(sum(lines.map((l) => l.debit)))).toBe(toAmountString(sum(lines.map((l) => l.credit))));

      const accountMap = await loadAccountMap(tx);
      const apTradeId = requireAccount(accountMap, "AP_TRADE");
      const purchasesId = requireAccount(accountMap, "PURCHASES");
      // The regression this test guards: no line here may ever touch
      // AP_TRADE — accountsPayable ageing reconstructs AP entirely from
      // PurchaseInvoice rows, so a credit here with no invoice behind it
      // would never appear in AP ageing or the supplier's statement.
      expect(lines.some((l) => l.accountId === apTradeId)).toBe(false);
      expect(lines.find((l) => l.accountId === purchasesId)).toBeDefined();
    });
  });

  it("refuses a cost exceeding the linked invoice's subtotal", async () => {
    await withRollback(async (tx) => {
      const userId = await testUserId(tx);
      const date = await openPeriodDate(tx);
      const plantMachinery = await accountId(tx, "1210");
      const supplier = await testSupplier(tx, { userId, state: "West Bengal" });
      const invoice = await testPurchaseInvoice(tx, { userId, supplierId: supplier.id, invoiceDate: date, subtotal: "1000", taxAmount: "0", totalAmount: "1000" });
      await postPurchaseInvoice({ invoiceId: invoice.id, postedById: userId, actorId: 1 }, tx);

      await expect(
        createFixedAsset({ name: "Overcosted", assetAccountId: plantMachinery, purchaseDate: date, cost: "5000", depreciationRatePercent: "15", sourcePurchaseInvoiceId: invoice.id, createdById: userId, actorId: 1 }, tx),
      ).rejects.toThrow(/cannot exceed the invoice/i);
    });
  });

  it("refuses providing both a payment account and a source invoice", async () => {
    await withRollback(async (tx) => {
      const userId = await testUserId(tx);
      const date = await openPeriodDate(tx);
      const plantMachinery = await accountId(tx, "1210");
      const bank = await accountId(tx, "1121");
      await expect(
        createFixedAsset({ name: "Bad Input", assetAccountId: plantMachinery, purchaseDate: date, cost: "1000", depreciationRatePercent: "15", paidFromAccountId: bank, sourcePurchaseInvoiceId: "fake", createdById: userId, actorId: 1 }, tx),
      ).rejects.toThrow(FixedAssetError);
    });
  });
});

describe("postDepreciation()", () => {
  it("posts Dr Depreciation (5600) / Cr Accumulated Depreciation (1290), matching computeWdvCharge", async () => {
    await withRollback(async (tx) => {
      const userId = await testUserId(tx);
      const date = await openPeriodDate(tx);
      const plantMachinery = await accountId(tx, "1210");
      const bank = await accountId(tx, "1121");
      const depreciationAccount = await accountId(tx, "5600");
      const accumulatedAccount = await accountId(tx, "1290");
      const { fixedAssetId } = await createFixedAsset(
        { name: "Dep Test", assetAccountId: plantMachinery, purchaseDate: date, cost: "100000", depreciationRatePercent: "15", paidFromAccountId: bank, createdById: userId, actorId: 1 },
        tx,
      );

      const { depreciationEntryId } = await postDepreciation({ fixedAssetId, financialYear: 2026, runDate: date, createdById: userId, actorId: 1 }, tx);
      const entryRows = await tx.select().from(crmDepreciationEntries).where(eq(crmDepreciationEntries.id, depreciationEntryId));
      expect(toAmountString(entryRows[0]!.amount)).toBe("15000.00");

      const lines = await linesFor(tx, entryRows[0]!.postedEntryId!);
      expect(Number(lines.find((l) => l.accountId === depreciationAccount)!.debit)).toBe(15000);
      expect(Number(lines.find((l) => l.accountId === accumulatedAccount)!.credit)).toBe(15000);

      const accumulated = await accumulatedDepreciation(fixedAssetId, tx);
      expect(toAmountString(accumulated)).toBe("15000.00");
    });
  });

  it("refuses a second depreciation post for the same financial year", async () => {
    await withRollback(async (tx) => {
      const userId = await testUserId(tx);
      const date = await openPeriodDate(tx);
      const plantMachinery = await accountId(tx, "1210");
      const bank = await accountId(tx, "1121");
      const { fixedAssetId } = await createFixedAsset(
        { name: "Dup Dep Test", assetAccountId: plantMachinery, purchaseDate: date, cost: "100000", depreciationRatePercent: "15", paidFromAccountId: bank, createdById: userId, actorId: 1 },
        tx,
      );
      await postDepreciation({ fixedAssetId, financialYear: 2026, runDate: date, createdById: userId, actorId: 1 }, tx);
      await expect(postDepreciation({ fixedAssetId, financialYear: 2026, runDate: date, createdById: userId, actorId: 1 }, tx)).rejects.toThrow(/already been depreciated/i);
    });
  });

  it("cancelling a depreciation entry allows re-posting the same year", async () => {
    await withRollback(async (tx) => {
      const userId = await testUserId(tx);
      const date = await openPeriodDate(tx);
      const plantMachinery = await accountId(tx, "1210");
      const bank = await accountId(tx, "1121");
      const { fixedAssetId } = await createFixedAsset(
        { name: "Cancel Dep Test", assetAccountId: plantMachinery, purchaseDate: date, cost: "100000", depreciationRatePercent: "15", paidFromAccountId: bank, createdById: userId, actorId: 1 },
        tx,
      );
      const { depreciationEntryId } = await postDepreciation({ fixedAssetId, financialYear: 2026, runDate: date, createdById: userId, actorId: 1 }, tx);
      await cancelDepreciationEntry({ depreciationEntryId, reason: "wrong rate", cancelledById: userId, actorId: 1 }, tx);
      expect(toAmountString(await accumulatedDepreciation(fixedAssetId, tx))).toBe("0.00");

      const retry = await postDepreciation({ fixedAssetId, financialYear: 2026, runDate: date, createdById: userId, actorId: 1 }, tx);
      expect(retry.depreciationEntryId).toBeTruthy();
    });
  });
});

describe("disposeFixedAsset()", () => {
  async function setupAsset(tx: Tx, cost: string, withDepreciation: boolean) {
    const userId = await testUserId(tx);
    const date = await openPeriodDate(tx);
    const plantMachinery = await accountId(tx, "1210");
    const bank = await accountId(tx, "1121");
    const { fixedAssetId } = await createFixedAsset(
      { name: "Disposal Test", assetAccountId: plantMachinery, purchaseDate: date, cost, depreciationRatePercent: "15", paidFromAccountId: bank, createdById: userId, actorId: 1 },
      tx,
    );
    if (withDepreciation) {
      await postDepreciation({ fixedAssetId, financialYear: 2026, runDate: date, createdById: userId, actorId: 1 }, tx);
    }
    return { fixedAssetId, userId, date, bank };
  }

  it("disposal at a gain: proceeds > carrying amount", async () => {
    await withRollback(async (tx) => {
      const { fixedAssetId, userId, date, bank } = await setupAsset(tx, "100000", true);
      const accumulated = await accumulatedDepreciation(fixedAssetId, tx); // 15000 (15% of 100000)
      const carrying = 100000 - Number(accumulated.toString());
      const proceeds = carrying + 5000; // force a gain

      const { disposalEntryId } = await disposeFixedAsset({ fixedAssetId, disposalDate: date, proceeds: String(proceeds), proceedsAccountId: bank, createdById: userId, actorId: 1 }, tx);
      const lines = await linesFor(tx, disposalEntryId);
      expect(toAmountString(sum(lines.map((l) => l.debit)))).toBe(toAmountString(sum(lines.map((l) => l.credit))));

      const disposalGainLossId = requireAccount(await loadAccountMap(tx), "ASSET_DISPOSAL_GAIN_LOSS");
      const gainLossLine = lines.find((l) => l.accountId === disposalGainLossId);
      expect(Number(gainLossLine!.credit)).toBe(5000); // gain on the credit side
    });
  });

  it("disposal at a loss: proceeds < carrying amount", async () => {
    await withRollback(async (tx) => {
      const { fixedAssetId, userId, date, bank } = await setupAsset(tx, "100000", true);
      const accumulated = await accumulatedDepreciation(fixedAssetId, tx);
      const carrying = 100000 - Number(accumulated.toString());
      const proceeds = carrying - 3000; // force a loss

      const { disposalEntryId } = await disposeFixedAsset({ fixedAssetId, disposalDate: date, proceeds: String(proceeds), proceedsAccountId: bank, createdById: userId, actorId: 1 }, tx);
      const lines = await linesFor(tx, disposalEntryId);
      expect(toAmountString(sum(lines.map((l) => l.debit)))).toBe(toAmountString(sum(lines.map((l) => l.credit))));

      const disposalGainLossId = requireAccount(await loadAccountMap(tx), "ASSET_DISPOSAL_GAIN_LOSS");
      const gainLossLine = lines.find((l) => l.accountId === disposalGainLossId);
      expect(Number(gainLossLine!.debit)).toBe(3000); // loss on the debit side
    });
  });

  it("disposal at exactly carrying amount: no gain/loss line at all, still balances", async () => {
    await withRollback(async (tx) => {
      const { fixedAssetId, userId, date, bank } = await setupAsset(tx, "100000", true);
      const accumulated = await accumulatedDepreciation(fixedAssetId, tx);
      const carrying = 100000 - Number(accumulated.toString());

      const { disposalEntryId } = await disposeFixedAsset({ fixedAssetId, disposalDate: date, proceeds: String(carrying), proceedsAccountId: bank, createdById: userId, actorId: 1 }, tx);
      const lines = await linesFor(tx, disposalEntryId);
      const disposalGainLossId = requireAccount(await loadAccountMap(tx), "ASSET_DISPOSAL_GAIN_LOSS");
      expect(lines.find((l) => l.accountId === disposalGainLossId)).toBeUndefined();
      expect(toAmountString(sum(lines.map((l) => l.debit)))).toBe(toAmountString(sum(lines.map((l) => l.credit))));
    });
  });

  it("scrapped with zero proceeds: no bank/cash line", async () => {
    await withRollback(async (tx) => {
      const { fixedAssetId, userId, date, bank } = await setupAsset(tx, "100000", true);
      const { disposalEntryId } = await disposeFixedAsset({ fixedAssetId, disposalDate: date, proceeds: "0", createdById: userId, actorId: 1 }, tx);
      const lines = await linesFor(tx, disposalEntryId);
      expect(toAmountString(sum(lines.map((l) => l.debit)))).toBe(toAmountString(sum(lines.map((l) => l.credit))));
      expect(lines.find((l) => l.accountId === bank)).toBeUndefined();
    });
  });

  it("disposed with zero accumulated depreciation: no accumulated-depreciation line", async () => {
    await withRollback(async (tx) => {
      const { fixedAssetId, userId, date, bank } = await setupAsset(tx, "100000", false);
      const accumulatedAccount = await accountId(tx, "1290");
      const { disposalEntryId } = await disposeFixedAsset({ fixedAssetId, disposalDate: date, proceeds: "80000", proceedsAccountId: bank, createdById: userId, actorId: 1 }, tx);
      const lines = await linesFor(tx, disposalEntryId);
      expect(lines.find((l) => l.accountId === accumulatedAccount)).toBeUndefined();
      expect(toAmountString(sum(lines.map((l) => l.debit)))).toBe(toAmountString(sum(lines.map((l) => l.credit))));
    });
  });
});

describe("cancelFixedAsset()", () => {
  it("refuses to cancel once depreciation has been posted", async () => {
    await withRollback(async (tx) => {
      const userId = await testUserId(tx);
      const date = await openPeriodDate(tx);
      const plantMachinery = await accountId(tx, "1210");
      const bank = await accountId(tx, "1121");
      const { fixedAssetId } = await createFixedAsset(
        { name: "Cancel Guard Test", assetAccountId: plantMachinery, purchaseDate: date, cost: "50000", depreciationRatePercent: "15", paidFromAccountId: bank, createdById: userId, actorId: 1 },
        tx,
      );
      await postDepreciation({ fixedAssetId, financialYear: 2026, runDate: date, createdById: userId, actorId: 1 }, tx);
      await expect(cancelFixedAsset({ fixedAssetId, reason: "test", cancelledById: userId, actorId: 1 }, tx)).rejects.toThrow(FixedAssetError);
    });
  });
});
