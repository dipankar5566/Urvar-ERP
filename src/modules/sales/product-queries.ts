import { asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { crmProducts } from "@/db/crm-schema";
import { products, items } from "@/db/schema";

export async function getSalesProductsWithLink() {
  const rows = await db
    .select({
      id: crmProducts.id,
      sku: crmProducts.sku,
      name: crmProducts.name,
      category: crmProducts.category,
      hsnCode: crmProducts.hsnCode,
      unit: crmProducts.unit,
      mrp: crmProducts.mrp,
      dealerPrice: crmProducts.dealerPrice,
      distributorPrice: crmProducts.distributorPrice,
      gstPercent: crmProducts.gstPercent,
      isActive: crmProducts.isActive,
      packSize: crmProducts.packSize,
      description: crmProducts.description,
      productId: crmProducts.productId,
      erpName: products.name,
      erpCode: products.code,
    })
    .from(crmProducts)
    .leftJoin(products, eq(products.id, crmProducts.productId))
    .orderBy(asc(crmProducts.name));
  return rows.map((r) => ({
    ...r,
    mrp: Number(r.mrp),
    dealerPrice: r.dealerPrice == null ? null : Number(r.dealerPrice),
    distributorPrice: r.distributorPrice == null ? null : Number(r.distributorPrice),
    gstPercent: Number(r.gstPercent),
  }));
}
export type SalesProductRow = Awaited<ReturnType<typeof getSalesProductsWithLink>>[number];

export async function getErpProductOptions() {
  const [prods, fgItems] = await Promise.all([
    db.select({ id: products.id, name: products.name, code: products.code, hsn: products.hsn }).from(products).where(eq(products.active, true)).orderBy(asc(products.name)),
    db.select({ productId: items.productId }).from(items).where(eq(items.category, "finished_good")),
  ]);
  const withFg = new Set(fgItems.map((i) => i.productId));
  return prods.map((p) => ({ ...p, hasFinishedGood: withFg.has(p.id) }));
}
export type ErpProductOption = Awaited<ReturnType<typeof getErpProductOptions>>[number];

// ERP product id -> the active Sales SKUs linked to it (Masters "Sales SKUs" column).
export async function getErpProductCoverage(): Promise<Record<number, string[]>> {
  const rows = await db
    .select({ productId: crmProducts.productId, sku: crmProducts.sku, name: crmProducts.name })
    .from(crmProducts)
    .where(eq(crmProducts.isActive, true))
    .orderBy(asc(crmProducts.sku));
  const out: Record<number, string[]> = {};
  for (const r of rows) {
    if (r.productId == null) continue;
    (out[r.productId] ??= []).push(`${r.sku} ${r.name}`);
  }
  return out;
}
