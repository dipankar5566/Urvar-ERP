import { sql } from "drizzle-orm";
import { db } from "@/db";
import { getExpiringBatches } from "@/modules/inventory/queries";

export async function getLowStock() {
  const result = await db.execute(sql`
    SELECT i.id as "itemId", i.name as "itemName", i.uom, i.reorder_level as "reorderLevel",
           coalesce(sum(sb.qty), 0) as qty
    FROM items i
    LEFT JOIN stock_balances sb ON sb.item_id = i.id
    WHERE i.active = true AND i.reorder_level > 0
    GROUP BY i.id
    HAVING coalesce(sum(sb.qty), 0) <= i.reorder_level
    ORDER BY coalesce(sum(sb.qty), 0) / i.reorder_level
  `);
  return (result.rows as Record<string, unknown>[]).map((r) => ({
    itemId: Number(r.itemId),
    itemName: String(r.itemName),
    uom: String(r.uom),
    reorderLevel: Number(r.reorderLevel),
    qty: Number(r.qty),
  }));
}
export type LowStockRow = Awaited<ReturnType<typeof getLowStock>>[number];

export const EXPIRY_WINDOW_DAYS = 90;

export async function getExpiring() {
  return getExpiringBatches(EXPIRY_WINDOW_DAYS);
}
export type Expiring = Awaited<ReturnType<typeof getExpiring>>;

// Σ stock balance × lots.rate — raw/packing materials only. `stock_balances`
// rows for finished goods are keyed on batchId, not lotId, so this join
// never touches them (the card says so explicitly). A lot with no recorded
// rate is unknown cost, never zero (AGENTS.md) — excluded from the sum and
// counted separately so the UI can say "N lots excluded, rate unknown"
// instead of silently understating the real value.
export async function getInventoryValue() {
  const result = await db.execute(sql`
    SELECT
      coalesce(sum(sb.qty * l.rate), 0) as "value",
      count(DISTINCT l.id) FILTER (WHERE l.rate IS NULL) as "excludedLots"
    FROM stock_balances sb
    JOIN lots l ON l.id = sb.lot_id
    WHERE sb.lot_id IS NOT NULL AND sb.qty > 0
  `);
  const r = (result.rows as Record<string, unknown>[])[0];
  return { value: Number(r.value), excludedLots: Number(r.excludedLots) };
}
export type InventoryValue = Awaited<ReturnType<typeof getInventoryValue>>;
