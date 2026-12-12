// Ported from D:\urvar-crm\src\lib\accounting\fixed-assets.ts, adapted to
// Drizzle (unification roadmap Phase 4e).
import { randomUUID } from "crypto";
import { and, eq, isNull } from "drizzle-orm";
import { atomic, writeAudit } from "@/lib/ledger";
import type { DbOrTx, Tx } from "@/db";
import { crmDepreciationEntries, crmFixedAssets, crmLedgerAccounts, crmPurchaseInvoices } from "@/db/crm-schema";
import { postJournalEntry, reverseJournalEntry, type PostingLine } from "./posting";
import { requireAccount, loadAccountMap } from "./account-map";
import { computeWdvCharge } from "./depreciation";
import { gt, isNegative, isPositive, money, round, sub, sum, toAmountString, type Money, type MoneyInput } from "./money";

/**
 * The fixed-asset register: a SUB-LEDGER against the shared category
 * accounts (1210/1220/1230) and the contra account 1290, not one
 * LedgerAccount per asset — the opposite end of the sub-ledger-vs-account
 * axis from loans.
 */

export class FixedAssetError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FixedAssetError";
  }
}

// Resolved by code, matching how financial-reports.ts already looks up
// 1110/1120 — these two accounts exist in the live chart with no dedicated
// AccountMapping key.
const DEPRECIATION_EXPENSE_CODE = "5600";
const ACCUMULATED_DEPRECIATION_CODE = "1290";

async function requireAccountByCode(tx: Tx, code: string) {
  const rows = await tx.select().from(crmLedgerAccounts).where(eq(crmLedgerAccounts.code, code));
  const account = rows[0];
  if (!account) throw new FixedAssetError(`Account ${code} does not exist.`);
  return account;
}

export type CreateFixedAssetInput = {
  name: string;
  assetAccountId: string; // 1210 / 1220 / 1230
  purchaseDate: Date;
  cost: MoneyInput;
  depreciationRatePercent: MoneyInput;
  salvageValue?: MoneyInput;
  /** Exactly one of these two. */
  paidFromAccountId?: string;
  sourcePurchaseInvoiceId?: string;
  createdById: string;
  actorId: number;
};

/**
 * Two funding paths, both posting through this one function:
 *
 * - Paid from cash/bank: Dr assetAccount / Cr paidFromAccountId.
 * - On credit, via an already-posted PurchaseInvoice: Dr assetAccount /
 *   Cr PURCHASES — a RECLASSIFICATION off the P&L, never `Cr AP_TRADE`.
 *   AP ageing reconstructs AP entirely from PurchaseInvoice rows; a credit
 *   posted here with no invoice behind it would sit in the trial balance
 *   forever and never appear in AP ageing or the supplier's statement. The
 *   invoice already tracked AP and split GST when it posted — this step
 *   only moves the spend from the P&L to the balance sheet.
 */
export async function createFixedAsset(input: CreateFixedAssetInput, existingTx?: Tx): Promise<{ fixedAssetId: string }> {
  const run = async (tx: Tx): Promise<{ fixedAssetId: string }> => {
    const name = input.name.trim();
    if (!name) throw new FixedAssetError("An asset needs a name.");

    const cost = round(input.cost);
    if (!gt(cost, 0)) throw new FixedAssetError("Cost must be greater than zero.");
    const rate = money(input.depreciationRatePercent);
    if (rate.isNegative() || rate.greaterThan(100)) throw new FixedAssetError("Depreciation rate must be between 0 and 100.");
    const salvageValue = round(input.salvageValue ?? 0);
    if (salvageValue.greaterThanOrEqualTo(cost)) {
      throw new FixedAssetError("Salvage value must be less than cost.");
    }

    const hasCash = !!input.paidFromAccountId;
    const hasInvoice = !!input.sourcePurchaseInvoiceId;
    if (hasCash === hasInvoice) {
      throw new FixedAssetError("Provide exactly one of a payment account (cash/bank) or a source purchase invoice.");
    }

    const assetAccountRows = await tx.select().from(crmLedgerAccounts).where(eq(crmLedgerAccounts.id, input.assetAccountId));
    const assetAccount = assetAccountRows[0];
    if (!assetAccount || assetAccount.type !== "ASSET" || !assetAccount.isPostable) {
      throw new FixedAssetError("That is not a valid postable asset account.");
    }

    const lines: PostingLine[] = [];
    if (hasInvoice) {
      const invoiceRows = await tx.select().from(crmPurchaseInvoices).where(eq(crmPurchaseInvoices.id, input.sourcePurchaseInvoiceId!));
      const invoice = invoiceRows[0];
      if (!invoice) throw new FixedAssetError("That purchase invoice does not exist.");
      if (!["POSTED", "PARTIALLY_PAID", "PAID"].includes(invoice.status)) {
        throw new FixedAssetError(`Invoice is ${invoice.status.toLowerCase()} — it must be posted before it can back an asset.`);
      }
      const existingLinkRows = await tx.select({ id: crmFixedAssets.id }).from(crmFixedAssets).where(eq(crmFixedAssets.sourcePurchaseInvoiceId, invoice.id));
      if (existingLinkRows[0]) throw new FixedAssetError("This invoice already backs another fixed asset.");
      if (cost.greaterThan(money(invoice.subtotal))) {
        throw new FixedAssetError(
          `Capitalised cost (${toAmountString(cost)}) cannot exceed the invoice's subtotal (${toAmountString(invoice.subtotal)}).`,
        );
      }
      const accountMap = await loadAccountMap(tx);
      const purchasesAccountId = requireAccount(accountMap, "PURCHASES");
      lines.push({ accountId: assetAccount.id, debit: cost }, { accountId: purchasesAccountId, credit: cost });
    } else {
      const paymentRows = await tx.select().from(crmLedgerAccounts).where(eq(crmLedgerAccounts.id, input.paidFromAccountId!));
      const paymentAccount = paymentRows[0];
      if (!paymentAccount || !paymentAccount.isActive || !paymentAccount.isPostable) {
        throw new FixedAssetError("That is not a valid payment account.");
      }
      lines.push({ accountId: assetAccount.id, debit: cost }, { accountId: paymentAccount.id, credit: cost });
    }

    const fixedAssetId = randomUUID();
    const now = new Date().toISOString();
    await tx.insert(crmFixedAssets).values({
      id: fixedAssetId,
      name,
      assetAccountId: input.assetAccountId,
      purchaseDate: input.purchaseDate.toISOString(),
      cost: toAmountString(cost),
      depreciationRatePercent: rate.toFixed(3),
      salvageValue: toAmountString(salvageValue),
      paidFromAccountId: input.paidFromAccountId ?? null,
      sourcePurchaseInvoiceId: input.sourcePurchaseInvoiceId ?? null,
      status: "ACTIVE",
      createdById: input.createdById,
      createdAt: now,
      updatedAt: now,
    });

    const posted = await postJournalEntry(
      {
        entryDate: input.purchaseDate,
        narration: `Fixed asset acquired — ${name}`,
        sourceType: "FIXED_ASSET",
        sourceId: fixedAssetId,
        idempotencyKey: `FIXED_ASSET:${fixedAssetId}:1`,
        postedById: input.createdById,
        actorId: input.actorId,
        lines,
      },
      tx,
    );

    await tx.update(crmFixedAssets).set({ postedEntryId: posted.entryId }).where(eq(crmFixedAssets.id, fixedAssetId));

    await writeAudit(tx, {
      actorId: input.actorId,
      action: "accounting.create_fixed_asset",
      entity: "crm.FixedAsset",
      after: { fixedAssetId, name, cost: toAmountString(cost), fundedBy: hasInvoice ? "purchase invoice" : "cash/bank" },
    });

    return { fixedAssetId };
  };

  if (existingTx) return run(existingTx);
  return atomic(run);
}

/** Sum of every non-cancelled DepreciationEntry's amount for this asset. */
export async function accumulatedDepreciation(fixedAssetId: string, db: DbOrTx): Promise<Money> {
  const entries = await db.select({ amount: crmDepreciationEntries.amount }).from(crmDepreciationEntries).where(and(eq(crmDepreciationEntries.fixedAssetId, fixedAssetId), isNull(crmDepreciationEntries.cancelledAt)));
  return round(sum(entries.map((e) => e.amount)));
}

export type PostDepreciationInput = { fixedAssetId: string; financialYear: number; runDate: Date; createdById: string; actorId: number };

/** One financial year's WDV charge, posted Dr Depreciation (5600) / Cr Accumulated Depreciation (1290). */
export async function postDepreciation(input: PostDepreciationInput, existingTx?: Tx): Promise<{ depreciationEntryId: string }> {
  const run = async (tx: Tx): Promise<{ depreciationEntryId: string }> => {
    const assetRows = await tx.select().from(crmFixedAssets).where(eq(crmFixedAssets.id, input.fixedAssetId));
    const asset = assetRows[0];
    if (!asset) throw new FixedAssetError("That asset does not exist.");
    if (asset.status !== "ACTIVE") throw new FixedAssetError(`This asset is ${asset.status.toLowerCase()}, not active.`);

    // There is no DB-level compound unique on (fixedAssetId, financialYear)
    // on purpose, so this check (an ACTIVE, non-cancelled entry) runs in
    // application code inside the same transaction as the insert below.
    const existingActive = (
      await tx
        .select({ id: crmDepreciationEntries.id })
        .from(crmDepreciationEntries)
        .where(and(eq(crmDepreciationEntries.fixedAssetId, input.fixedAssetId), eq(crmDepreciationEntries.financialYear, input.financialYear), isNull(crmDepreciationEntries.cancelledAt)))
    )[0];
    if (existingActive) {
      throw new FixedAssetError(`FY ${input.financialYear} has already been depreciated for this asset.`);
    }

    const accumulated = await accumulatedDepreciation(input.fixedAssetId, tx);
    const openingWdv = round(sub(asset.cost, accumulated));
    const charge = computeWdvCharge(openingWdv, asset.depreciationRatePercent, asset.salvageValue);

    if (!gt(charge.amount, 0)) {
      throw new FixedAssetError("This asset is already fully depreciated — nothing to post.");
    }

    const depreciationAccount = await requireAccountByCode(tx, DEPRECIATION_EXPENSE_CODE);
    const accumulatedAccount = await requireAccountByCode(tx, ACCUMULATED_DEPRECIATION_CODE);

    const depreciationEntryId = randomUUID();
    const now = new Date().toISOString();
    await tx.insert(crmDepreciationEntries).values({
      id: depreciationEntryId,
      fixedAssetId: input.fixedAssetId,
      financialYear: input.financialYear,
      openingWdv: toAmountString(openingWdv),
      amount: toAmountString(charge.amount),
      closingWdv: toAmountString(charge.closingWdv),
      createdById: input.createdById,
      createdAt: now,
    });

    const posted = await postJournalEntry(
      {
        entryDate: input.runDate,
        narration: `Depreciation FY ${input.financialYear} — ${asset.name}`,
        sourceType: "DEPRECIATION",
        sourceId: depreciationEntryId,
        idempotencyKey: `DEPRECIATION:${depreciationEntryId}:1`,
        postedById: input.createdById,
        actorId: input.actorId,
        lines: [
          { accountId: depreciationAccount.id, debit: charge.amount },
          { accountId: accumulatedAccount.id, credit: charge.amount },
        ],
      },
      tx,
    );

    await tx.update(crmDepreciationEntries).set({ postedEntryId: posted.entryId }).where(eq(crmDepreciationEntries.id, depreciationEntryId));

    await writeAudit(tx, {
      actorId: input.actorId,
      action: "accounting.post_depreciation",
      entity: "crm.DepreciationEntry",
      after: { financialYear: input.financialYear, amount: toAmountString(charge.amount) },
    });

    return { depreciationEntryId };
  };

  if (existingTx) return run(existingTx);
  return atomic(run);
}

export type DisposeFixedAssetInput = {
  fixedAssetId: string;
  disposalDate: Date;
  /** Money received. 0 for a scrapped asset. */
  proceeds: MoneyInput;
  /** The account proceeds landed in — required only when proceeds > 0. */
  proceedsAccountId?: string;
  notes?: string | null;
  createdById: string;
  actorId: number;
};

/**
 * Disposal at a gain, at a loss, or exactly at carrying amount (no
 * gain/loss line at all), including the two degenerate cases (zero
 * proceeds, zero accumulated depreciation) handled by simply omitting the
 * line that would otherwise be zero.
 */
export async function disposeFixedAsset(input: DisposeFixedAssetInput, existingTx?: Tx): Promise<{ disposalEntryId: string }> {
  const run = async (tx: Tx): Promise<{ disposalEntryId: string }> => {
    const assetRows = await tx.select().from(crmFixedAssets).where(eq(crmFixedAssets.id, input.fixedAssetId));
    const asset = assetRows[0];
    if (!asset) throw new FixedAssetError("That asset does not exist.");
    if (asset.status !== "ACTIVE") throw new FixedAssetError(`This asset is ${asset.status.toLowerCase()}, not active.`);

    const proceeds = round(input.proceeds);
    if (proceeds.isNegative()) throw new FixedAssetError("Proceeds cannot be negative.");
    if (gt(proceeds, 0) && !input.proceedsAccountId) {
      throw new FixedAssetError("Select which account the proceeds landed in.");
    }

    const accumulated = await accumulatedDepreciation(input.fixedAssetId, tx);
    const carryingAmount = round(sub(asset.cost, accumulated));
    const gainOrLoss = round(sub(proceeds, carryingAmount)); // positive = gain, negative = loss

    const accumulatedAccount = await requireAccountByCode(tx, ACCUMULATED_DEPRECIATION_CODE);
    const accountMap = await loadAccountMap(tx);
    const disposalGainLossAccountId = requireAccount(accountMap, "ASSET_DISPOSAL_GAIN_LOSS");

    const lines: PostingLine[] = [];
    if (gt(proceeds, 0)) lines.push({ accountId: input.proceedsAccountId!, debit: proceeds });
    if (gt(accumulated, 0)) lines.push({ accountId: accumulatedAccount.id, debit: accumulated });
    // Decimal's raw .isPositive() returns true FOR ZERO TOO (it means "not
    // negative", not "> 0") — money.ts's own isPositive() wraps
    // greaterThan(0) specifically to avoid adding a zero-value credit line
    // whenever proceeds exactly equals carrying amount, which
    // postJournalEntry correctly refuses ("exactly one of debit or credit
    // must be non-zero").
    if (isNegative(gainOrLoss)) lines.push({ accountId: disposalGainLossAccountId, debit: gainOrLoss.abs() });
    lines.push({ accountId: asset.assetAccountId, credit: asset.cost });
    if (isPositive(gainOrLoss)) lines.push({ accountId: disposalGainLossAccountId, credit: gainOrLoss });

    const posted = await postJournalEntry(
      {
        entryDate: input.disposalDate,
        narration: `Fixed asset disposed — ${asset.name}`,
        sourceType: "ASSET_DISPOSAL",
        sourceId: asset.id,
        idempotencyKey: `ASSET_DISPOSAL:${asset.id}:1`,
        postedById: input.createdById,
        actorId: input.actorId,
        lines,
      },
      tx,
    );

    await tx.update(crmFixedAssets).set({
      status: "DISPOSED",
      disposalDate: input.disposalDate.toISOString(),
      disposalProceeds: toAmountString(proceeds),
      disposalEntryId: posted.entryId,
      disposalNotes: input.notes?.trim() || null,
    }).where(eq(crmFixedAssets.id, asset.id));

    await writeAudit(tx, {
      actorId: input.actorId,
      action: "accounting.dispose_fixed_asset",
      entity: "crm.FixedAsset",
      after: { proceeds: toAmountString(proceeds), gainOrLoss: toAmountString(gainOrLoss) },
    });

    return { disposalEntryId: posted.entryId };
  };

  if (existingTx) return run(existingTx);
  return atomic(run);
}

/** Reverses a depreciation entry — the asset's WDV rolls back for the next run to recompute from. */
export async function cancelDepreciationEntry(input: { depreciationEntryId: string; reason: string; cancelledById: string; actorId: number }, existingTx?: Tx): Promise<void> {
  const run = async (tx: Tx): Promise<void> => {
    const entryRows = await tx.select().from(crmDepreciationEntries).where(eq(crmDepreciationEntries.id, input.depreciationEntryId));
    const entry = entryRows[0];
    if (!entry) throw new FixedAssetError("That depreciation entry does not exist.");
    if (entry.cancelledAt) throw new FixedAssetError("Already cancelled.");
    if (!entry.postedEntryId) throw new FixedAssetError("This entry has no posting to reverse.");

    await reverseJournalEntry({ entryId: entry.postedEntryId, reason: input.reason, postedById: input.cancelledById, actorId: input.actorId }, tx);
    await tx.update(crmDepreciationEntries).set({ cancelledAt: new Date().toISOString() }).where(eq(crmDepreciationEntries.id, entry.id));

    await writeAudit(tx, {
      actorId: input.actorId,
      action: "accounting.cancel_depreciation_entry",
      entity: "crm.DepreciationEntry",
      after: { reason: input.reason },
    });
  };

  if (existingTx) return run(existingTx);
  return atomic(run);
}

/** Cancels an asset recorded in error — refused once any depreciation or disposal exists. */
export async function cancelFixedAsset(input: { fixedAssetId: string; reason: string; cancelledById: string; actorId: number }, existingTx?: Tx): Promise<void> {
  const run = async (tx: Tx): Promise<void> => {
    const assetRows = await tx.select().from(crmFixedAssets).where(eq(crmFixedAssets.id, input.fixedAssetId));
    const asset = assetRows[0];
    if (!asset) throw new FixedAssetError("That asset does not exist.");
    if (asset.status === "CANCELLED") throw new FixedAssetError("Already cancelled.");
    if (asset.status === "DISPOSED") throw new FixedAssetError("This asset has already been disposed — it cannot be cancelled.");

    const activeDepreciation = (
      await tx.select({ id: crmDepreciationEntries.id }).from(crmDepreciationEntries).where(and(eq(crmDepreciationEntries.fixedAssetId, asset.id), isNull(crmDepreciationEntries.cancelledAt)))
    )[0];
    if (activeDepreciation) throw new FixedAssetError("This asset has depreciation posted against it — cancel those entries first.");
    if (!asset.postedEntryId) throw new FixedAssetError("This asset has no acquisition posting to reverse.");

    await reverseJournalEntry({ entryId: asset.postedEntryId, reason: input.reason, postedById: input.cancelledById, actorId: input.actorId }, tx);
    await tx.update(crmFixedAssets).set({ status: "CANCELLED", cancelledAt: new Date().toISOString() }).where(eq(crmFixedAssets.id, asset.id));

    await writeAudit(tx, {
      actorId: input.actorId,
      action: "accounting.cancel_fixed_asset",
      entity: "crm.FixedAsset",
      after: { reason: input.reason },
    });
  };

  if (existingTx) return run(existingTx);
  return atomic(run);
}
