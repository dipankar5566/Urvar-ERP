import { asc } from "drizzle-orm";
import { db } from "@/db";
import { items, warehouses, warehouseZones } from "@/db/schema";
import { requireUser } from "@/lib/session";
import {
  getStockOverview,
  getRecentTransactions,
  getAvailableBatches,
  getExpiringBatches,
  getAgingStock,
  getStockTrend,
  getRecentReceipts,
  countTransactions,
  type LedgerFilters,
} from "@/modules/inventory/queries";
import { getOpenPOLines } from "@/modules/procurement/queries";
import { InventoryView } from "./inventory-view";

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export default async function InventoryPage(props: PageProps<"/inventory">) {
  const user = await requireUser();
  const sp = await props.searchParams;

  // Ledger filters live in the URL so a filtered view survives reloads and
  // can be shared; anything malformed is simply ignored.
  const filters: LedgerFilters = {
    itemId: Number(one(sp.ledgerItem)) || undefined,
    type: one(sp.ledgerType) || undefined,
    from: DATE_RE.test(one(sp.ledgerFrom) ?? "") ? one(sp.ledgerFrom) : undefined,
    to: DATE_RE.test(one(sp.ledgerTo) ?? "") ? one(sp.ledgerTo) : undefined,
  };
  const ledgerLimit = Math.min(Math.max(Number(one(sp.ledgerLimit)) || 200, 1), 5000);
  const initialTab = one(sp.tab) ?? "stock";

  const stock = await getStockOverview();
  const transactions = await getRecentTransactions(ledgerLimit, filters);
  const transactionCount = await countTransactions(filters);
  const itemRows = await db.select().from(items).orderBy(asc(items.name));
  const warehouseRows = await db.select().from(warehouses).orderBy(asc(warehouses.name));
  const zoneRows = await db.select().from(warehouseZones).orderBy(asc(warehouseZones.name));
  const availableBatches = await getAvailableBatches();
  const expiring = await getExpiringBatches();
  const aging = await getAgingStock();
  const openPOLines = await getOpenPOLines();
  const stockTrend = await getStockTrend();
  const receipts = await getRecentReceipts();

  return (
    <InventoryView
      user={user}
      stock={stock}
      transactions={transactions}
      items={itemRows}
      warehouses={warehouseRows}
      zones={zoneRows}
      availableBatches={availableBatches}
      expiring={expiring}
      aging={aging}
      openPOLines={openPOLines}
      stockTrend={stockTrend}
      receipts={receipts}
      transactionCount={transactionCount}
      ledgerFilters={filters}
      ledgerLimit={ledgerLimit}
      initialTab={initialTab}
    />
  );
}
