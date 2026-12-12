// Ported from D:\urvar-crm\src\lib\accounting\stock-valuation.ts, adapted
// to Drizzle (unification roadmap Phase 4e) — with one deliberate,
// ERP-specific change from CRM's original: see `onHandQuantities()` below.
import { randomUUID } from "crypto";
import { eq, inArray } from "drizzle-orm";
import { atomic, writeAudit } from "@/lib/ledger";
import type { DbOrTx, Tx } from "@/db";
import { crmFinancialPeriods, crmJournalEntries, crmProducts, crmStockValuationLines, crmStockValuations } from "@/db/crm-schema";
import { items } from "@/db/schema";
import { onHandQtyByItem } from "@/modules/inventory/queries";
import { postJournalEntry, reverseJournalEntry } from "./posting";
import { requireCompany } from "./company";
import { weightedAverageCosts } from "./costing";
import { money, mul, round, roundToScale, sum, type Money } from "./money";

/**
 * Periodic closing-stock valuation.
 *
 * One valuation per FinancialPeriod. Posting it does two things in the same
 * journal entry set: reverses the immediately preceding period's valuation
 * (so last period's closing stock becomes this period's opening stock, the
 * standard trading-account roll-forward) and posts this period's own
 * closing value as Dr Inventory / Cr COGS.
 */

export class StockValuationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StockValuationError";
  }
}

export type CreateStockValuationLineInput = {
  productId: string;
  /**
   * Overrides the auto-derived on-hand quantity for a crm.Product linked to
   * an ERP item (see `onHandQuantities()`), or supplies it outright for a
   * crm.Product with no such link. Required for the latter — refused
   * otherwise, since this function never invents a quantity.
   */
  quantityOnHand?: string | number;
  /**
   * Overrides the computed weighted-average cost. Required when the product
   * has no cost-relevant purchase history yet — the system never invents a
   * cost, so a line with neither this nor purchase history is refused.
   */
  unitCost?: string | number;
};

export type CreateStockValuationInput = {
  periodId: string;
  valuationDate: Date;
  lines: CreateStockValuationLineInput[];
  notes?: string | null;
  createdById: string;
  actorId: number;
};

/**
 * On-hand quantity for every linked crm.Product, read from ERP's own
 * `stock_balances` instead of typed in by hand — the roadmap's own Phase 4e
 * wording ("this removes a manual step that only existed because the apps
 * were separate").
 *
 * The chain: crm.Product.productId (set by scripts/phase3a-link-products.mjs
 * — most CRM SKUs are NOT yet linked, only a handful are) -> ERP's `items`
 * row where `items.productId` matches AND `items.category = 'finished_good'`
 * (one finished-good item per product, per that table's own comment) ->
 * sum(`stock_balances.qty`) across every warehouse/zone/lot/batch for that
 * item, the same "total on-hand across the site" aggregation
 * `getLowStockAlerts()` (src/modules/inventory/queries.ts) already uses.
 *
 * Returns a Map keyed by crm.Product.id — only for products that resolve a
 * linked, finished-good ERP item. A crm.Product with no link (the common
 * case today) is simply absent from the map; the caller must then require a
 * manual `quantityOnHand` for that line, never a false zero.
 */
export async function onHandQuantities(productIds: string[], db: DbOrTx): Promise<Map<string, Money>> {
  const result = new Map<string, Money>();
  const uniqueIds = [...new Set(productIds)];
  if (uniqueIds.length === 0) return result;

  const linked = await db
    .select({ crmProductId: crmProducts.id, erpProductId: crmProducts.productId })
    .from(crmProducts)
    .where(inArray(crmProducts.id, uniqueIds));
  const withLink = linked.filter((l): l is { crmProductId: string; erpProductId: number } => l.erpProductId !== null);
  if (withLink.length === 0) return result;

  const erpProductIds = [...new Set(withLink.map((l) => l.erpProductId))];
  const finishedGoodItems = await db
    .select({ itemId: items.id, productId: items.productId })
    .from(items)
    .where(inArray(items.productId, erpProductIds));
  // One finished-good item per product, per `items`' own schema comment —
  // take the first if more than one somehow exists, rather than silently
  // summing across items that might carry different units.
  const itemByProductId = new Map<number, number>();
  for (const i of finishedGoodItems) {
    if (i.productId !== null && !itemByProductId.has(i.productId)) itemByProductId.set(i.productId, i.itemId);
  }

  const itemIds = [...itemByProductId.values()];
  if (itemIds.length === 0) return result;
  const qtyByItemId = await onHandQtyByItem(itemIds, db);

  for (const l of withLink) {
    const itemId = itemByProductId.get(l.erpProductId);
    if (itemId === undefined) continue;
    // A resolved finished-good item with no stock_balances rows genuinely
    // has zero on hand (no inventory transaction has ever touched it) — that
    // is a real, known quantity, not an unresolved link. Only a product with
    // NO linked item at all is absent from this map, which is what tells the
    // caller to fall back to a manual quantity.
    const qty = qtyByItemId.get(itemId) ?? 0;
    result.set(l.crmProductId, money(qty));
  }
  return result;
}

export async function createStockValuation(input: CreateStockValuationInput, existingTx?: Tx): Promise<{ valuationId: string }> {
  const run = async (tx: Tx): Promise<{ valuationId: string }> => {
    const periodRows = await tx.select().from(crmFinancialPeriods).where(eq(crmFinancialPeriods.id, input.periodId));
    const period = periodRows[0];
    if (!period) throw new StockValuationError("Financial period not found.");

    const existingRows = await tx.select({ id: crmStockValuations.id, status: crmStockValuations.status }).from(crmStockValuations).where(eq(crmStockValuations.periodId, input.periodId));
    const existing = existingRows[0];
    if (existing) {
      throw new StockValuationError(`${period.label} already has a stock valuation (status: ${existing.status}). Cancel it before creating another.`);
    }

    if (input.lines.length === 0) throw new StockValuationError("Add at least one product line.");
    const productIds = input.lines.map((l) => l.productId);
    if (new Set(productIds).size !== productIds.length) {
      throw new StockValuationError("Each product can appear only once in a valuation.");
    }

    const products = await tx.select({ id: crmProducts.id, name: crmProducts.name }).from(crmProducts).where(inArray(crmProducts.id, productIds));
    const productNames = new Map(products.map((p) => [p.id, p.name]));
    for (const id of productIds) {
      if (!productNames.has(id)) throw new StockValuationError(`Product ${id} does not exist.`);
    }

    const [computedCosts, autoQuantities] = await Promise.all([
      weightedAverageCosts(productIds, input.valuationDate, tx),
      onHandQuantities(productIds, tx),
    ]);

    const preparedLines = input.lines.map((l) => {
      let qty: Money;
      const manualQty = l.quantityOnHand !== undefined && l.quantityOnHand !== null && String(l.quantityOnHand).trim() !== "";
      if (manualQty) {
        qty = money(l.quantityOnHand!);
      } else {
        const auto = autoQuantities.get(l.productId);
        if (auto === undefined) {
          throw new StockValuationError(
            `${productNames.get(l.productId)} isn't linked to an ERP item yet — supply a manual quantity on hand for this line.`,
          );
        }
        qty = auto;
      }
      if (qty.isNegative()) {
        throw new StockValuationError(`Quantity on hand for ${productNames.get(l.productId)} cannot be negative.`);
      }

      let unitCost: Money;
      let costSource: "WEIGHTED_AVERAGE" | "MANUAL";
      const manualCost = l.unitCost !== undefined && l.unitCost !== null && String(l.unitCost).trim() !== "";
      if (manualCost) {
        unitCost = roundToScale(l.unitCost!, 4);
        costSource = "MANUAL";
      } else {
        const computed = computedCosts.get(l.productId);
        if (!computed) {
          throw new StockValuationError(
            `${productNames.get(l.productId)} has no purchase history as of ${input.valuationDate.toISOString().slice(0, 10)} — supply a manual unit cost for this line.`,
          );
        }
        unitCost = roundToScale(computed, 4);
        costSource = "WEIGHTED_AVERAGE";
      }
      const value = round(mul(qty, unitCost));
      return { productId: l.productId, quantityOnHand: qty, unitCost, costSource, value };
    });

    const totalValue = round(sum(preparedLines.map((l) => l.value)));
    const company = await requireCompany(tx);

    const valuationId = randomUUID();
    const now = new Date().toISOString();
    await tx.insert(crmStockValuations).values({
      id: valuationId,
      companyId: company.id,
      periodId: input.periodId,
      valuationDate: input.valuationDate.toISOString(),
      totalValue: totalValue.toFixed(2),
      notes: input.notes ?? null,
      status: "DRAFT",
      createdById: input.createdById,
      createdAt: now,
      updatedAt: now,
    });
    await tx.insert(crmStockValuationLines).values(
      preparedLines.map((p) => ({
        id: randomUUID(),
        valuationId,
        productId: p.productId,
        quantityOnHand: p.quantityOnHand.toFixed(2),
        unitCost: p.unitCost.toFixed(4),
        costSource: p.costSource,
        value: p.value.toFixed(2),
      })),
    );

    await writeAudit(tx, {
      actorId: input.actorId,
      action: "accounting.create_stock_valuation",
      entity: "crm.StockValuation",
      after: { valuationId, periodLabel: period.label, totalValue: totalValue.toFixed(2), lineCount: preparedLines.length },
    });

    return { valuationId };
  };

  if (existingTx) return run(existingTx);
  return atomic(run);
}

/** Only a DRAFT valuation can be deleted outright — nothing has posted yet. */
export async function deleteStockValuationDraft(input: { valuationId: string; deletedById: string; actorId: number }, existingTx?: Tx): Promise<void> {
  const run = async (tx: Tx): Promise<void> => {
    const rows = await tx.select().from(crmStockValuations).where(eq(crmStockValuations.id, input.valuationId));
    const valuation = rows[0];
    if (!valuation) throw new StockValuationError("Stock valuation not found.");
    if (valuation.status !== "DRAFT") {
      throw new StockValuationError("Only a DRAFT valuation can be deleted — a posted one must be cancelled instead, which reverses it rather than erasing it.");
    }
    await tx.delete(crmStockValuationLines).where(eq(crmStockValuationLines.valuationId, valuation.id));
    await tx.delete(crmStockValuations).where(eq(crmStockValuations.id, valuation.id));
    await writeAudit(tx, {
      actorId: input.actorId,
      action: "accounting.delete_stock_valuation",
      entity: "crm.StockValuation",
      before: { periodId: valuation.periodId, totalValue: valuation.totalValue },
    });
  };
  if (existingTx) return run(existingTx);
  return atomic(run);
}

export type PostStockValuationInput = { valuationId: string; postedById: string; actorId: number };
export type PostStockValuationResult = { journalEntryId: string; journalEntryNumber: string };

export async function postStockValuation(input: PostStockValuationInput, existingTx?: Tx): Promise<PostStockValuationResult> {
  const run = async (tx: Tx): Promise<PostStockValuationResult> => {
    const valuationRows = await tx.select().from(crmStockValuations).where(eq(crmStockValuations.id, input.valuationId));
    const valuation = valuationRows[0];
    if (!valuation) throw new StockValuationError("Stock valuation not found.");
    if (valuation.status !== "DRAFT") {
      throw new StockValuationError(`Only a DRAFT valuation can be posted; this one is ${valuation.status}.`);
    }
    const lines = await tx.select({ id: crmStockValuationLines.id }).from(crmStockValuationLines).where(eq(crmStockValuationLines.valuationId, valuation.id));
    if (lines.length === 0) throw new StockValuationError("This valuation has no lines to post.");

    const periodRows = await tx.select().from(crmFinancialPeriods).where(eq(crmFinancialPeriods.id, valuation.periodId));
    const period = periodRows[0];
    if (!period) throw new StockValuationError("This valuation's financial period no longer exists.");

    // Reverse the immediately preceding posted valuation, dated at the
    // start of THIS period, so last period's closing stock becomes this
    // period's opening stock — the standard trading-account roll-forward.
    // Dated at this period's start (not the earlier period's own dates)
    // because that earlier period may already be CLOSED, and
    // reverseJournalEntry exists precisely to let a correction land in a
    // still-open later period.
    const allPosted = await tx.select().from(crmStockValuations).where(eq(crmStockValuations.status, "POSTED"));
    const candidates = [];
    for (const v of allPosted) {
      if (v.companyId !== valuation.companyId) continue;
      const vPeriodRows = await tx.select({ startDate: crmFinancialPeriods.startDate, label: crmFinancialPeriods.label }).from(crmFinancialPeriods).where(eq(crmFinancialPeriods.id, v.periodId));
      const vPeriod = vPeriodRows[0];
      if (vPeriod && vPeriod.startDate < period.startDate) candidates.push({ valuation: v, period: vPeriod });
    }
    candidates.sort((a, b) => b.period.startDate.localeCompare(a.period.startDate));
    const previous = candidates[0];

    if (previous) {
      if (!previous.valuation.postedEntryId) {
        throw new StockValuationError(
          `${previous.period.label}'s valuation is POSTED but has no journal entry on file — data inconsistency, stopping rather than guessing.`,
        );
      }
      await reverseJournalEntry(
        {
          entryId: previous.valuation.postedEntryId,
          reason: `Opening stock for ${period.label}, carried forward from ${previous.period.label}'s closing stock.`,
          postedById: input.postedById,
          actorId: input.actorId,
          reversalDate: new Date(period.startDate),
        },
        tx,
      );
    }

    const totalValue = round(valuation.totalValue);
    const posted = await postJournalEntry(
      {
        entryDate: new Date(valuation.valuationDate),
        narration: `Closing stock valuation for ${period.label}`,
        sourceType: "STOCK_MOVEMENT",
        sourceId: valuation.id,
        idempotencyKey: `STOCK_VALUATION:${valuation.id}:1`,
        postedById: input.postedById,
        actorId: input.actorId,
        lines: [
          { accountKey: "INVENTORY_FINISHED_GOODS", debit: totalValue },
          { accountKey: "COGS", credit: totalValue },
        ],
      },
      tx,
    );

    await tx.update(crmStockValuations).set({ status: "POSTED", postedEntryId: posted.entryId, postedAt: new Date().toISOString() }).where(eq(crmStockValuations.id, valuation.id));

    await writeAudit(tx, {
      actorId: input.actorId,
      action: "accounting.post_stock_valuation",
      entity: "crm.StockValuation",
      after: { periodLabel: period.label, totalValue: totalValue.toFixed(2), reversedPreviousValuationId: previous?.valuation.id ?? null },
    });

    return { journalEntryId: posted.entryId, journalEntryNumber: posted.entryNumber };
  };

  if (existingTx) return run(existingTx);
  return atomic(run);
}

export type CancelStockValuationInput = { valuationId: string; reason: string; cancelledById: string; actorId: number };

/**
 * Cancel a posted valuation by reversing its journal entry. Refuses once a
 * later period's valuation has already reversed it as part of its own
 * posting — cancel that later one first, the same "unwind in order" rule
 * every other reversal-based document in this codebase follows.
 */
export async function cancelStockValuation(input: CancelStockValuationInput, existingTx?: Tx): Promise<void> {
  const run = async (tx: Tx): Promise<void> => {
    const rows = await tx.select().from(crmStockValuations).where(eq(crmStockValuations.id, input.valuationId));
    const valuation = rows[0];
    if (!valuation) throw new StockValuationError("Stock valuation not found.");
    if (valuation.status === "CANCELLED") throw new StockValuationError("This valuation is already cancelled.");
    if (valuation.status !== "POSTED") throw new StockValuationError("Only a posted valuation can be cancelled.");
    if (!valuation.postedEntryId) throw new StockValuationError("This valuation was never posted.");

    const entryRows = await tx.select({ status: crmJournalEntries.status }).from(crmJournalEntries).where(eq(crmJournalEntries.id, valuation.postedEntryId));
    if (entryRows[0]?.status === "REVERSED") {
      throw new StockValuationError("This valuation has already been superseded by a later period's closing stock. Cancel the later valuation first.");
    }

    await reverseJournalEntry({ entryId: valuation.postedEntryId, reason: input.reason, postedById: input.cancelledById, actorId: input.actorId }, tx);
    await tx.update(crmStockValuations).set({ status: "CANCELLED", cancelledAt: new Date().toISOString() }).where(eq(crmStockValuations.id, valuation.id));

    await writeAudit(tx, {
      actorId: input.actorId,
      action: "accounting.cancel_stock_valuation",
      entity: "crm.StockValuation",
      before: { status: valuation.status },
      after: { status: "CANCELLED", reason: input.reason },
    });
  };

  if (existingTx) return run(existingTx);
  return atomic(run);
}
