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
