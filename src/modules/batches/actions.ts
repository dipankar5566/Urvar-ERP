"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { batches, items, stockBalances, batchDispatches } from "@/db/schema";
import { requireCapability } from "@/lib/session";
import { atomic, postTransaction, writeAudit } from "@/lib/ledger";
import { writeCrmTraceEvent } from "@/lib/crm-trace";
import type { ActionResult } from "@/modules/masters/actions";

function fail(e: unknown): ActionResult {
  return { ok: false, error: e instanceof Error ? e.message : "Something went wrong" };
}

const dispatchSchema = z.object({
  batchId: z.coerce.number().int().positive(),
  qty: z.coerce.number().positive("Quantity must be positive"),
  vehicleNo: z.string().trim().optional(),
  referenceNo: z.string().trim().optional(),
  remarks: z.string().trim().optional(),
});

// The one place a released, finished-goods batch actually leaves the
// system as a real dispatch (distinct from createAdjustment's generic
// stock-out, which exists for corrections, not sales fulfillment).
// What can still go out is the batch's actual stock on hand (its
// stock_balances rows), not qtyProduced minus what was dispatched — that
// ignored adjustments. Stock may sit in more than one warehouse/zone after a
// transfer, so the dispatch draws from each balance row in turn.
export async function markBatchDispatched(formData: FormData): Promise<ActionResult> {
  try {
    const user = await requireCapability("dispatch");
    const data = dispatchSchema.parse(Object.fromEntries(formData));

    await atomic(async (tx) => {
      const batch = (await tx.select().from(batches).where(eq(batches.id, data.batchId)))[0];
      if (!batch) throw new Error("Batch not found");
      if (batch.qcStatus !== "released") {
        throw new Error(`Batch is ${batch.qcStatus}, expected released`);
      }
      const fgItem = (
        await tx
          .select({ id: items.id })
          .from(items)
          .where(and(eq(items.productId, batch.productId), eq(items.category, "finished_good")))
      )[0];
      if (!fgItem) throw new Error("No finished-good item linked to this batch's product");

      const balances = (await tx.select().from(stockBalances).where(eq(stockBalances.batchId, batch.id)))
        .filter((b) => b.qty > 1e-9)
        // the batch's own warehouse first
        .sort((a, b) => Number(b.warehouseId === batch.warehouseId) - Number(a.warehouseId === batch.warehouseId) || a.id - b.id);
      const onHand = balances.reduce((sum, b) => sum + b.qty, 0);
      if (onHand <= 1e-9) throw new Error("Nothing of this batch is in stock");
      if (data.qty > onHand + 1e-9) {
        throw new Error(`Cannot dispatch ${data.qty} ${batch.uom} — only ${Number(onHand.toFixed(3))} ${batch.uom} in stock`);
      }

      const reason = [data.referenceNo && `Ref ${data.referenceNo}`, data.vehicleNo && `Vehicle ${data.vehicleNo}`, data.remarks]
        .filter(Boolean)
        .join(" · ");
      let remaining = data.qty;
      for (const bal of balances) {
        if (remaining <= 1e-9) break;
        const take = Math.min(remaining, bal.qty);
        await postTransaction(tx, {
          type: "dispatch_out",
          itemId: fgItem.id,
          warehouseId: bal.warehouseId,
          zoneId: bal.zoneId,
          batchId: batch.id,
          qty: -take,
          uom: batch.uom,
          refType: "batch_dispatch",
          refId: batch.id,
          reason: reason || undefined,
          userId: user.id,
        });
        remaining -= take;
      }

      await tx.insert(batchDispatches).values({
        batchId: batch.id,
        qty: data.qty,
        uom: batch.uom,
        vehicleNo: data.vehicleNo || null,
        referenceNo: data.referenceNo || null,
        remarks: data.remarks || null,
        createdBy: user.id,
      });

      const newStatus = onHand - data.qty <= 1e-9 ? "dispatched" : "partial";
      await tx.update(batches).set({ dispatchStatus: newStatus }).where(eq(batches.id, batch.id));

      await writeAudit(tx, {
        actorId: user.id,
        action: "batch.dispatch",
        entity: "batches",
        entityId: batch.id,
        after: { qty: data.qty, newStatus, vehicleNo: data.vehicleNo, referenceNo: data.referenceNo, remarks: data.remarks },
      });

      if (newStatus === "dispatched") {
        await writeCrmTraceEvent(tx, batch.orderId, "batch_dispatched", {
          batchNo: batch.batchNo,
          qtyDispatched: data.qty,
          uom: batch.uom,
        });
      }
    });

    revalidatePath("/batches");
    revalidatePath(`/batches/${data.batchId}`);
    revalidatePath("/inventory");
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}
