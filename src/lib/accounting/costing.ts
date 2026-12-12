// Ported from D:\urvar-crm\src\lib\accounting\costing.ts, adapted to
// Drizzle (unification roadmap Phase 4e).
import { and, eq, inArray, lte, sql } from "drizzle-orm";
import type { DbOrTx } from "@/db";
import { crmPurchaseInvoiceItems, crmPurchaseInvoices } from "@/db/crm-schema";
import { div, money, type Money } from "./money";

/**
 * Weighted-average product costing.
 *
 * This answers one question: "what has this product cost us to buy, on
 * average, as of a given date?" It never answers "how many are left" — in
 * ERP that is `stock_balances`'s job (see stock-valuation.ts's own
 * adaptation for how the two meet).
 */

export class CostingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CostingError";
  }
}

/** Purchase invoice statuses whose lines represent real, booked cost. */
const COST_RELEVANT_PURCHASE_STATUSES = ["POSTED", "PARTIALLY_PAID", "PAID"] as const;

/**
 * Weighted-average cost per unit for a product (crm.Product.id), from its
 * own posted purchase history up to (and including) `asOfDate`.
 *
 * `PurchaseInvoiceItem.lineTotal` is the pre-tax taxable value (GST is split
 * separately at the header or line and posted to GST_INPUT_*, never to the
 * item), so this average excludes recoverable input tax by construction —
 * exactly the right cost basis for a registered regular taxpayer claiming
 * ITC.
 *
 * Returns `null` when the product has no cost-relevant purchase on file as
 * of that date. A `null` means "unknown," never "zero" — callers must not
 * substitute a default.
 */
export async function weightedAverageCost(productId: string, asOfDate: Date, db: DbOrTx): Promise<Money | null> {
  const rows = await db
    .select({
      totalCost: sql<string | null>`sum(${crmPurchaseInvoiceItems.lineTotal})`,
      totalQty: sql<string | null>`sum(${crmPurchaseInvoiceItems.quantity})`,
    })
    .from(crmPurchaseInvoiceItems)
    .innerJoin(crmPurchaseInvoices, eq(crmPurchaseInvoices.id, crmPurchaseInvoiceItems.invoiceId))
    .where(
      and(
        eq(crmPurchaseInvoiceItems.productId, productId),
        inArray(crmPurchaseInvoices.status, [...COST_RELEVANT_PURCHASE_STATUSES]),
        lte(crmPurchaseInvoices.invoiceDate, asOfDate.toISOString()),
      ),
    );

  const row = rows[0];
  if (!row?.totalCost || !row.totalQty || money(row.totalQty).isZero()) return null;
  return div(row.totalCost, row.totalQty);
}

/**
 * Weighted-average cost for several products at once, as of the same date.
 * One query instead of N — used when pricing every line of an invoice or
 * every product in a stock valuation.
 */
export async function weightedAverageCosts(productIds: string[], asOfDate: Date, db: DbOrTx): Promise<Map<string, Money>> {
  const result = new Map<string, Money>();
  const uniqueIds = [...new Set(productIds)];
  if (uniqueIds.length === 0) return result;

  const rows = await db
    .select({
      productId: crmPurchaseInvoiceItems.productId,
      totalCost: sql<string | null>`sum(${crmPurchaseInvoiceItems.lineTotal})`,
      totalQty: sql<string | null>`sum(${crmPurchaseInvoiceItems.quantity})`,
    })
    .from(crmPurchaseInvoiceItems)
    .innerJoin(crmPurchaseInvoices, eq(crmPurchaseInvoices.id, crmPurchaseInvoiceItems.invoiceId))
    .where(
      and(
        inArray(crmPurchaseInvoiceItems.productId, uniqueIds),
        inArray(crmPurchaseInvoices.status, [...COST_RELEVANT_PURCHASE_STATUSES]),
        lte(crmPurchaseInvoices.invoiceDate, asOfDate.toISOString()),
      ),
    )
    .groupBy(crmPurchaseInvoiceItems.productId);

  for (const row of rows) {
    if (!row.productId || !row.totalCost || !row.totalQty || money(row.totalQty).isZero()) continue;
    result.set(row.productId, div(row.totalCost, row.totalQty));
  }
  return result;
}
