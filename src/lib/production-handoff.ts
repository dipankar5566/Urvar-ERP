// Creates production-request staging rows for each line of a newly
// accepted crm."Order", replacing the old /api/integration/production-requests
// external-relay endpoint (deleted — see AGENTS.md's standing rules) now
// that CRM's Order lives in the same database/transaction as ERP's own
// tables; no relay is needed, this runs inline in the same atomic() call
// that creates the Order.
//
// Mirrors that deleted route's exact logic: uom is derived from the ERP
// product's own finished-good item, never trusted from CRM (crm."Product".unit
// is free text like "50kg bag", not ERP's kg/ton/bag/litre/nos/tractor/roll
// enum). A line whose crm."Product" isn't linked to an ERP product (Phase 3a's
// productId link) or whose linked product has no finished-good item yet is
// skipped, not failed — a missing catalog link must never block the Order
// itself from being created. Idempotent on (crmOrderId, productId), same
// as the old route was on (crmQuotationId, productId), since this can run
// from either updateQuotationStatus or the public accept-token route and
// both must tolerate being asked twice.
import { eq, and } from "drizzle-orm";
import type { DbOrTx } from "@/db";
import { productionRequests, items } from "@/db/schema";
import { crmOrderItems, crmProducts } from "@/db/crm-schema";

export async function createProductionRequestsFromOrder(tx: DbOrTx, crmOrderId: string): Promise<void> {
  const lines = await tx
    .select({ item: crmOrderItems, product: crmProducts })
    .from(crmOrderItems)
    .innerJoin(crmProducts, eq(crmProducts.id, crmOrderItems.productId))
    .where(eq(crmOrderItems.orderId, crmOrderId));

  for (const { item, product } of lines) {
    if (!product.productId) continue;

    const existing = (
      await tx
        .select({ id: productionRequests.id })
        .from(productionRequests)
        .where(and(eq(productionRequests.crmOrderId, crmOrderId), eq(productionRequests.productId, product.productId)))
    )[0];
    if (existing) continue;

    const fgItem = (
      await tx
        .select({ uom: items.uom })
        .from(items)
        .where(and(eq(items.productId, product.productId), eq(items.category, "finished_good")))
    )[0];
    if (!fgItem) continue;

    await tx.insert(productionRequests).values({
      productId: product.productId,
      requestedQty: Number(item.quantity),
      uom: fgItem.uom as "kg" | "ton" | "bag" | "litre" | "nos" | "tractor" | "roll",
      crmOrderId,
      status: "pending",
    });
  }
}
