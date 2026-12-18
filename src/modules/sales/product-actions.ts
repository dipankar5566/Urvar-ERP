"use server";

import { randomUUID } from "crypto";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { and, eq, ne } from "drizzle-orm";
import { crmProducts, crmProductCategory } from "@/db/crm-schema";
import { products } from "@/db/schema";
import { requireCapability } from "@/lib/session";
import { atomic, writeAudit } from "@/lib/ledger";
import type { ActionResult } from "@/modules/masters/actions";

function fail(e: unknown): ActionResult {
  return { ok: false, error: e instanceof Error ? e.message : "Something went wrong" };
}

const blankToUndefined = (v: unknown) => (v === "" || v == null ? undefined : v);
const optionalMoney = z.preprocess(blankToUndefined, z.coerce.number().nonnegative().optional());
const optionalText = z.string().trim().optional();

const salesProductSchema = z.object({
  id: z.string().trim().optional(),
  sku: z.string().trim().min(1, "SKU is required").max(40),
  name: z.string().trim().min(1, "Name is required"),
  category: z.enum(crmProductCategory),
  hsnCode: optionalText,
  unit: z.string().trim().min(1, "Unit is required"),
  mrp: z.coerce.number().nonnegative("MRP can't be negative"),
  dealerPrice: optionalMoney,
  distributorPrice: optionalMoney,
  gstPercent: z.coerce.number().min(0).max(100),
  packSize: optionalText,
  description: optionalText,
  productId: z.preprocess(blankToUndefined, z.coerce.number().int().positive().optional()),
});

export async function saveSalesProduct(formData: FormData): Promise<ActionResult> {
  try {
    const user = await requireCapability("sales");
    const data = salesProductSchema.parse(Object.fromEntries(formData));

    await atomic(async (tx) => {
      const clash = (
        await tx
          .select({ id: crmProducts.id })
          .from(crmProducts)
          .where(data.id ? and(eq(crmProducts.sku, data.sku), ne(crmProducts.id, data.id)) : eq(crmProducts.sku, data.sku))
      )[0];
      if (clash) throw new Error(`SKU ${data.sku} already exists`);

      if (data.productId) {
        const erp = (await tx.select({ active: products.active }).from(products).where(eq(products.id, data.productId)))[0];
        if (!erp) throw new Error("Linked ERP product not found");
        if (!erp.active) throw new Error("Linked ERP product is inactive");
      }

      const now = new Date().toISOString();
      const values = {
        sku: data.sku,
        name: data.name,
        category: data.category,
        hsnCode: data.hsnCode || null,
        unit: data.unit,
        mrp: String(data.mrp),
        dealerPrice: data.dealerPrice == null ? null : String(data.dealerPrice),
        distributorPrice: data.distributorPrice == null ? null : String(data.distributorPrice),
        gstPercent: String(data.gstPercent),
        packSize: data.packSize || null,
        description: data.description || null,
        productId: data.productId ?? null,
        updatedAt: now,
      };

      let rowId = data.id;
      if (rowId) {
        const existing = (await tx.select({ id: crmProducts.id }).from(crmProducts).where(eq(crmProducts.id, rowId)))[0];
        if (!existing) throw new Error("Product not found");
        await tx.update(crmProducts).set(values).where(eq(crmProducts.id, rowId));
      } else {
        rowId = randomUUID();
        await tx.insert(crmProducts).values({ ...values, id: rowId, isActive: true, createdAt: now });
      }

      await writeAudit(tx, {
        actorId: user.id,
        action: "sales.save_product",
        entity: "crm_products",
        after: { productRowId: rowId, ...values },
      });
    });

    revalidatePath("/sales");
    revalidatePath("/masters");
    revalidatePath("/quotations");
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

export async function setSalesProductActive(formData: FormData): Promise<ActionResult> {
  try {
    const user = await requireCapability("sales");
    const { id, active } = z
      .object({ id: z.string().trim().min(1), active: z.enum(["0", "1"]) })
      .parse(Object.fromEntries(formData));
    await atomic(async (tx) => {
      const existing = (await tx.select({ isActive: crmProducts.isActive }).from(crmProducts).where(eq(crmProducts.id, id)))[0];
      if (!existing) throw new Error("Product not found");
      await tx.update(crmProducts).set({ isActive: active === "1", updatedAt: new Date().toISOString() }).where(eq(crmProducts.id, id));
      await writeAudit(tx, {
        actorId: user.id,
        action: "sales.set_product_active",
        entity: "crm_products",
        before: { productRowId: id, isActive: existing.isActive },
        after: { productRowId: id, isActive: active === "1" },
      });
    });
    revalidatePath("/sales");
    revalidatePath("/quotations");
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}
