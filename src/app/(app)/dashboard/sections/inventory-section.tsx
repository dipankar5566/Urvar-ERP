import { asc } from "drizzle-orm";
import { db } from "@/db";
import { items } from "@/db/schema";
import { KpiCard } from "@/components/kpi-card";
import { fmtMoney, fmtQty } from "@/lib/format";
import { can, type Role } from "@/lib/permissions";
import { getExpiring, getInventoryValue, getLowStock, EXPIRY_WINDOW_DAYS } from "@/modules/dashboard/inventory";
import { canSee } from "@/modules/dashboard/sections";
import { getRateHistory, getVendors } from "@/modules/procurement/queries";
import { StockAlertsCard } from "../stock-alerts-card";
import { SectionHeading } from "./section-heading";

// Quick-PO needs vendors, rate history and the purchasable items — three
// queries only a purchasing role can use, so no one else triggers them.
async function loadQuickPo() {
  const [vendors, rateHistory, allItems] = await Promise.all([
    getVendors(),
    getRateHistory(),
    db.select().from(items).orderBy(asc(items.name)),
  ]);
  return {
    vendors,
    rateHistory,
    items: allItems.filter((i) => i.category !== "finished_good" && i.active),
  };
}

export async function InventorySection({ role }: { role: Role }) {
  if (!canSee(role, "inventory")) return null;
  const [lowStock, expiring, quickPo, inventoryValue] = await Promise.all([
    getLowStock(),
    getExpiring(),
    can(role, "purchasing") ? loadQuickPo() : Promise.resolve(null),
    can(role, "accounts") ? getInventoryValue() : Promise.resolve(null),
  ]);

  return (
    <section className="space-y-3">
      <SectionHeading title="Inventory" href="/inventory" linkLabel="Inventory" />
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <KpiCard
          label="Low-stock items"
          value={fmtQty(lowStock.length)}
          tone={lowStock.length > 0 ? "danger" : "default"}
          hint="at or below reorder level"
          href="/inventory?tab=stock"
        />
        <KpiCard
          label="Expired batches"
          value={fmtQty(expiring.expired.length)}
          tone={expiring.expired.length > 0 ? "danger" : "default"}
          hint="with stock on hand"
          href="/inventory?tab=expiry"
        />
        <KpiCard
          label={`Expiring in ${EXPIRY_WINDOW_DAYS} days`}
          value={fmtQty(expiring.nearExpiry.length)}
          tone={expiring.nearExpiry.length > 0 ? "warning" : "default"}
          hint="batches"
          href="/inventory?tab=expiry"
        />
        {inventoryValue && (
          <KpiCard
            label="Inventory value"
            value={fmtMoney(inventoryValue.value)}
            hint={
              inventoryValue.excludedLots > 0
                ? `raw/packing materials; ${fmtQty(inventoryValue.excludedLots)} lots excluded, rate unknown`
                : "raw/packing materials; finished goods not valued"
            }
            href="/inventory?tab=stock"
          />
        )}
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <StockAlertsCard lowStock={lowStock} expiring={expiring} quickPo={quickPo} />
      </div>
    </section>
  );
}
