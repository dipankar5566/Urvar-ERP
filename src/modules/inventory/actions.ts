"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { eq } from "drizzle-orm";
import { db, type Tx } from "@/db";
import {
  items,
  lots,
  batches,
  transfers,
  vendors,
  purchaseOrders,
  purchaseOrderLines,
  inventoryTransactions,
} from "@/db/schema";
import { requireAdmin, requireCapability } from "@/lib/session";
import { atomic, postTransaction, writeAudit } from "@/lib/ledger";
import { nextDocNumber } from "@/lib/numbering";
import { pickFifoLots } from "@/lib/fifo";
import type { ActionResult } from "@/modules/masters/actions";

function fail(e: unknown): ActionResult {
  return { ok: false, error: e instanceof Error ? e.message : "Something went wrong" };
}

// ---------- Goods Receipt ----------

// Fraction over a PO line's ordered qty a receipt may go. Mirrored as a hint
// in the receipt dialog; keep the two in step.
const OVER_RECEIPT_TOLERANCE = 0.1;

type PO = typeof purchaseOrders.$inferSelect;
type POLine = typeof purchaseOrderLines.$inferSelect;

// Error message if receiving `qty` more on this line would go past the
// tolerance, else null.
function overReceiptError(po: PO, line: POLine, qty: number, uom: string, itemName?: string): string | null {
  const maxReceivable = line.qty * (1 + OVER_RECEIPT_TOLERANCE) - line.receivedQty;
  if (qty <= maxReceivable + 1e-9) return null;
  return (
    `Receipt${itemName ? ` of ${itemName}` : ""} exceeds ${po.poNo} by more than ${OVER_RECEIPT_TOLERANCE * 100}% — ordered ` +
    `${line.qty}, already received ${line.receivedQty}, at most ` +
    `${Math.max(0, Number(maxReceivable.toFixed(3)))} ${uom} more can be received`
  );
}

// PO status from its lines' received quantities, after a receipt.
async function recomputePoStatus(tx: Tx, po: PO) {
  const lines = await tx.select().from(purchaseOrderLines).where(eq(purchaseOrderLines.poId, po.id));
  const allReceived = lines.every((l) => l.receivedQty >= l.qty - 1e-9);
  const anyReceived = lines.some((l) => l.receivedQty > 1e-9);
  const nextStatus = allReceived ? "closed" : anyReceived ? "partially_received" : "approved";
  if (nextStatus !== po.status) {
    await tx.update(purchaseOrders).set({ status: nextStatus }).where(eq(purchaseOrders.id, po.id));
  }
}

const receiptSchema = z.object({
  itemId: z.coerce.number().min(1, "Item is required"),
  warehouseId: z.coerce.number().min(1, "Warehouse is required"),
  zoneId: z.coerce.number().min(1).optional(),
  // Optional PO/vendor linkage — omitting both keeps today's ad-hoc behavior
  // exactly as-is (free-text supplierName, no vendor/PO record attached).
  poLineId: z.coerce.number().min(1).optional(),
  vendorId: z.coerce.number().min(1).optional(),
  supplierName: z.string().trim().optional(),
  qty: z.coerce.number().positive("Quantity must be positive"),
  receivedDate: z.string().min(1, "Date is required"),
  vehicleNo: z.string().trim().optional(),
  remarks: z.string().trim().optional(),
  // Only meaningful for ad-hoc (no PO line) receipts — PO-linked receipts
  // always take their rate from the PO line itself, see below.
  rate: z.coerce.number().min(0).optional(),
});

export async function createGoodsReceipt(formData: FormData): Promise<ActionResult> {
  try {
    const user = await requireCapability("receiving");
    const raw = Object.fromEntries(formData);
    for (const k of ["zoneId", "poLineId", "vendorId", "supplierName", "rate"]) {
      if (raw[k] === "") delete raw[k];
    }
    const data = receiptSchema.parse(raw);

    const item = (await db.select().from(items).where(eq(items.id, data.itemId)))[0];
    if (!item) return { ok: false, error: "Item not found" };

    let poLine: typeof purchaseOrderLines.$inferSelect | undefined;
    let po: typeof purchaseOrders.$inferSelect | undefined;
    let vendorId = data.vendorId;

    if (data.poLineId) {
      poLine = (await db.select().from(purchaseOrderLines).where(eq(purchaseOrderLines.id, data.poLineId)))[0];
      if (!poLine) return { ok: false, error: "Purchase order line not found" };
      if (poLine.itemId !== data.itemId) {
        return { ok: false, error: "Selected item does not match the purchase order line" };
      }
      po = (await db.select().from(purchaseOrders).where(eq(purchaseOrders.id, poLine.poId)))[0];
      if (!po) return { ok: false, error: "Purchase order not found" };
      if (po.status !== "approved" && po.status !== "partially_received") {
        return {
          ok: false,
          error: `Purchase order ${po.poNo} is not open for receiving (status: ${po.status.replace("_", " ")})`,
        };
      }
      vendorId = po.vendorId;

      // Up to 10% over the ordered quantity is accepted (load / weighbridge
      // variance); beyond that the receipt is refused.
      const overError = overReceiptError(po, poLine, data.qty, item.uom);
      if (overError) return { ok: false, error: overError };
    }

    let vendor: typeof vendors.$inferSelect | undefined;
    let supplierName = data.supplierName;
    if (vendorId) {
      vendor = (await db.select().from(vendors).where(eq(vendors.id, vendorId)))[0];
      if (!vendor) return { ok: false, error: "Vendor not found" };
      supplierName = vendor.name;
    }
    if (!supplierName) {
      return { ok: false, error: "Supplier is required" };
    }

    await atomic(async (tx) => {
      const lotNo = await nextDocNumber(tx, "LOT");
      const lot = (
        await tx
          .insert(lots)
          .values({
            lotNo,
            itemId: data.itemId,
            supplierName,
            vendorId: vendor?.id,
            poId: po?.id,
            poLineId: poLine?.id,
            receivedQty: data.qty,
            uom: item.uom,
            receivedDate: data.receivedDate,
            vehicleNo: data.vehicleNo,
            remarks: data.remarks,
            // PO-linked: always the PO's own rate (authoritative, not
            // re-enterable here). Ad-hoc: whatever rate was entered, if any —
            // left null if the field was skipped, not defaulted to zero.
            rate: poLine ? poLine.rate : data.rate,
            createdBy: user.id,
          })
          .returning()
      )[0];

      await postTransaction(tx, {
        type: "goods_receipt",
        itemId: data.itemId,
        warehouseId: data.warehouseId,
        zoneId: data.zoneId,
        lotId: lot.id,
        qty: data.qty,
        uom: item.uom,
        refType: "lot",
        refId: lot.id,
        userId: user.id,
      });

      // Fold the receipt into the PO's fulfillment tally and recompute status.
      if (poLine && po) {
        await tx
          .update(purchaseOrderLines)
          .set({ receivedQty: poLine.receivedQty + data.qty })
          .where(eq(purchaseOrderLines.id, poLine.id));
        await recomputePoStatus(tx, po);
      }

      await writeAudit(tx, {
        actorId: user.id,
        action: "inventory.goods_receipt",
        entity: "lots",
        entityId: lot.id,
        after: { ...data, lotNo },
      });
    });

    revalidatePath("/inventory");
    revalidatePath("/procurement");
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

// ---------- Receive a whole PO in one go ----------

const receivePoSchema = z.object({
  poId: z.coerce.number().int().positive("Purchase order is required"),
  warehouseId: z.coerce.number().min(1, "Warehouse is required"),
  zoneId: z.coerce.number().min(1).optional(),
  receivedDate: z.string().min(1, "Date is required"),
  vehicleNo: z.string().trim().optional(),
  remarks: z.string().trim().optional(),
});

// One delivery against one PO: every line given a quantity (form fields
// `qty_<lineId>`) becomes its own lot, exactly as if received one by one
// through createGoodsReceipt, but all-or-nothing in one transaction and with
// the same per-line 10% over-receipt limit. Lines left blank or 0 are skipped.
export async function receivePurchaseOrder(formData: FormData): Promise<ActionResult> {
  try {
    const user = await requireCapability("receiving");
    const raw = Object.fromEntries(formData);
    if (raw.zoneId === "") delete raw.zoneId;
    const data = receivePoSchema.parse(raw);

    const lineQtys = [...formData.entries()]
      .filter(([k, v]) => k.startsWith("qty_") && String(v).trim() !== "")
      .map(([k, v]) => ({ lineId: Number(k.slice(4)), qty: z.coerce.number().min(0, "Quantities can't be negative").parse(v) }))
      .filter((l) => l.qty > 0);
    if (lineQtys.length === 0) return { ok: false, error: "Enter a quantity for at least one line" };

    const po = (await db.select().from(purchaseOrders).where(eq(purchaseOrders.id, data.poId)))[0];
    if (!po) return { ok: false, error: "Purchase order not found" };
    if (po.status !== "approved" && po.status !== "partially_received") {
      return { ok: false, error: `Purchase order ${po.poNo} is not open for receiving (status: ${po.status.replace("_", " ")})` };
    }
    const vendor = (await db.select().from(vendors).where(eq(vendors.id, po.vendorId)))[0];
    if (!vendor) return { ok: false, error: "Vendor not found" };

    const poLines = await db.select().from(purchaseOrderLines).where(eq(purchaseOrderLines.poId, po.id));
    const planned: { line: POLine; item: typeof items.$inferSelect; qty: number }[] = [];
    for (const { lineId, qty } of lineQtys) {
      const line = poLines.find((l) => l.id === lineId);
      if (!line) return { ok: false, error: `Line ${lineId} is not on ${po.poNo}` };
      const item = (await db.select().from(items).where(eq(items.id, line.itemId)))[0];
      const overError = overReceiptError(po, line, qty, item.uom, item.name);
      if (overError) return { ok: false, error: overError };
      planned.push({ line, item, qty });
    }

    await atomic(async (tx) => {
      for (const { line, item, qty } of planned) {
        const lotNo = await nextDocNumber(tx, "LOT");
        const lot = (
          await tx
            .insert(lots)
            .values({
              lotNo,
              itemId: item.id,
              supplierName: vendor.name,
              vendorId: vendor.id,
              poId: po.id,
              poLineId: line.id,
              receivedQty: qty,
              uom: item.uom,
              receivedDate: data.receivedDate,
              vehicleNo: data.vehicleNo,
              remarks: data.remarks,
              rate: line.rate,
              createdBy: user.id,
            })
            .returning()
        )[0];
        await postTransaction(tx, {
          type: "goods_receipt",
          itemId: item.id,
          warehouseId: data.warehouseId,
          zoneId: data.zoneId,
          lotId: lot.id,
          qty,
          uom: item.uom,
          refType: "lot",
          refId: lot.id,
          userId: user.id,
        });
        await tx
          .update(purchaseOrderLines)
          .set({ receivedQty: line.receivedQty + qty })
          .where(eq(purchaseOrderLines.id, line.id));
        await writeAudit(tx, {
          actorId: user.id,
          action: "inventory.goods_receipt",
          entity: "lots",
          entityId: lot.id,
          after: { ...data, poLineId: line.id, itemId: item.id, qty, lotNo },
        });
      }
      await recomputePoStatus(tx, po);
    });

    revalidatePath("/inventory");
    revalidatePath("/procurement");
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

// ---------- Void Goods Receipt (admin only) ----------

const voidSchema = z.object({
  lotId: z.coerce.number().int().positive(),
  reason: z.string().trim().min(5, "A reason is required (min 5 characters)"),
});

// Undoes a wrong receipt while nothing has moved out of the lot yet: the
// lot's only ledger entry must still be its goods_receipt. Reverses the
// stock (goods_receipt_void), rolls back the PO line's received qty and
// recomputes the PO status, and marks the lot voided — never deleted.
export async function voidGoodsReceipt(formData: FormData): Promise<ActionResult> {
  try {
    const admin = await requireAdmin();
    const data = voidSchema.parse(Object.fromEntries(formData));

    await atomic(async (tx) => {
      const lot = (await tx.select().from(lots).where(eq(lots.id, data.lotId)).for("update"))[0];
      if (!lot) throw new Error("Lot not found");
      if (lot.voidedAt) throw new Error(`${lot.lotNo} is already voided`);

      const movements = await tx.select().from(inventoryTransactions).where(eq(inventoryTransactions.lotId, lot.id));
      const receipt = movements.find((m) => m.type === "goods_receipt");
      if (!receipt) throw new Error(`No goods receipt entry found for ${lot.lotNo}`);
      if (movements.length > 1) {
        throw new Error(
          `${lot.lotNo} has already been used (issued, transferred or adjusted) — correct it with a stock adjustment instead`
        );
      }

      await postTransaction(tx, {
        type: "goods_receipt_void",
        itemId: receipt.itemId,
        warehouseId: receipt.warehouseId,
        zoneId: receipt.zoneId,
        lotId: lot.id,
        qty: -receipt.qty,
        uom: receipt.uom,
        refType: "lot",
        refId: lot.id,
        reason: data.reason,
        userId: admin.id,
      });

      if (lot.poLineId) {
        const line = (await tx.select().from(purchaseOrderLines).where(eq(purchaseOrderLines.id, lot.poLineId)))[0];
        const po = line && (await tx.select().from(purchaseOrders).where(eq(purchaseOrders.id, line.poId)))[0];
        if (line && po) {
          const siblings = await tx.select().from(purchaseOrderLines).where(eq(purchaseOrderLines.poId, po.id));
          const wasFullyReceived = siblings.every((l) => l.receivedQty >= l.qty - 1e-9);
          const newReceived = Math.max(0, line.receivedQty - lot.receivedQty);
          await tx.update(purchaseOrderLines).set({ receivedQty: newReceived }).where(eq(purchaseOrderLines.id, line.id));

          // A PO closed by being fully received reopens; one an admin closed
          // short on purpose (closePurchaseOrder) stays closed.
          const reopen = po.status === "closed" && wasFullyReceived;
          if (po.status === "partially_received" || reopen) {
            const after = siblings.map((l) => (l.id === line.id ? { ...l, receivedQty: newReceived } : l));
            const nextStatus = after.some((l) => l.receivedQty > 1e-9) ? "partially_received" : "approved";
            if (nextStatus !== po.status) {
              await tx.update(purchaseOrders).set({ status: nextStatus }).where(eq(purchaseOrders.id, po.id));
            }
          }
        }
      }

      await tx
        .update(lots)
        .set({ voidedAt: new Date().toISOString(), voidedBy: admin.id, voidReason: data.reason })
        .where(eq(lots.id, lot.id));

      await writeAudit(tx, {
        actorId: admin.id,
        action: "inventory.goods_receipt_void",
        entity: "lots",
        entityId: lot.id,
        before: { lotNo: lot.lotNo, receivedQty: lot.receivedQty, poLineId: lot.poLineId },
        after: { voided: true, reason: data.reason },
      });
    });

    revalidatePath("/inventory");
    revalidatePath("/procurement");
    revalidatePath("/quality");
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

// ---------- Stock Adjustment (admin only) ----------

const adjustmentSchema = z.object({
  itemId: z.coerce.number().min(1, "Item is required"),
  warehouseId: z.coerce.number().min(1, "Warehouse is required"),
  zoneId: z.coerce.number().min(1).optional(),
  batchId: z.coerce.number().min(1).optional(),
  qty: z.coerce
    .number()
    .refine((v) => v !== 0, "Quantity cannot be zero"),
  reason: z.string().trim().min(5, "A reason is required (min 5 characters)"),
});

export async function createAdjustment(formData: FormData): Promise<ActionResult> {
  try {
    const admin = await requireAdmin();
    const raw = Object.fromEntries(formData);
    if (raw.batchId === "") delete raw.batchId;
    if (raw.zoneId === "") delete raw.zoneId;
    const data = adjustmentSchema.parse(raw);

    const item = (await db.select().from(items).where(eq(items.id, data.itemId)))[0];
    if (!item) return { ok: false, error: "Item not found" };

    // Finished goods are batch-tracked: require picking a batch, and block
    // stock-out (negative qty) against anything not yet QC-released. This is
    // the dispatch gate — there's no separate Dispatch module yet, so this
    // is the one place finished-goods stock can currently leave the system.
    if (item.category === "finished_good") {
      if (!data.batchId) {
        return { ok: false, error: "Select which batch this adjustment applies to" };
      }
      const batch = (await db.select().from(batches).where(eq(batches.id, data.batchId)))[0];
      if (!batch) return { ok: false, error: "Batch not found" };
      if (batch.productId !== item.productId) {
        return { ok: false, error: "That batch does not belong to the selected item" };
      }
      if (data.qty < 0 && batch.qcStatus !== "released") {
        return {
          ok: false,
          error: `Batch ${batch.batchNo} is not QC-released (status: ${batch.qcStatus}) — cannot remove stock`,
        };
      }
    }

    await atomic(async (tx) => {
      await postTransaction(tx, {
        type: "adjustment",
        itemId: data.itemId,
        warehouseId: data.warehouseId,
        zoneId: data.zoneId,
        batchId: item.category === "finished_good" ? data.batchId : undefined,
        qty: data.qty,
        uom: item.uom,
        refType: "manual",
        reason: data.reason,
        userId: admin.id,
      });
      await writeAudit(tx, {
        actorId: admin.id,
        action: "inventory.adjustment",
        entity: "inventory_transactions",
        after: data,
      });
    });

    revalidatePath("/inventory");
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

// ---------- Warehouse Transfer ----------
// Not QC-gated — a transfer is a location change, not a dispatch. The
// dispatch gate (createAdjustment above) still applies wherever finished
// goods actually leave the system.

const transferSchema = z.object({
  itemId: z.coerce.number().min(1, "Item is required"),
  batchId: z.coerce.number().min(1).optional(),
  qty: z.coerce.number().positive("Quantity must be positive"),
  fromWarehouseId: z.coerce.number().min(1, "Source warehouse is required"),
  toWarehouseId: z.coerce.number().min(1, "Destination warehouse is required"),
  fromZoneId: z.coerce.number().min(1).optional(),
  toZoneId: z.coerce.number().min(1).optional(),
  remarks: z.string().trim().optional(),
});

export async function createTransfer(formData: FormData): Promise<ActionResult> {
  try {
    const user = await requireCapability("transfer");
    const raw = Object.fromEntries(formData);
    for (const k of ["batchId", "fromZoneId", "toZoneId"]) {
      if (raw[k] === "") delete raw[k];
    }
    const data = transferSchema.parse(raw);

    if (data.fromWarehouseId === data.toWarehouseId) {
      return { ok: false, error: "Source and destination warehouse must be different" };
    }

    const item = (await db.select().from(items).where(eq(items.id, data.itemId)))[0];
    if (!item) return { ok: false, error: "Item not found" };

    let batch: typeof batches.$inferSelect | undefined;
    if (item.category === "finished_good") {
      if (!data.batchId) {
        return { ok: false, error: "Select which batch this transfer applies to" };
      }
      batch = (await db.select().from(batches).where(eq(batches.id, data.batchId)))[0];
      if (!batch) return { ok: false, error: "Batch not found" };
      if (batch.productId !== item.productId) {
        return { ok: false, error: "That batch does not belong to the selected item" };
      }
    }

    await atomic(async (tx) => {
      const transferNo = await nextDocNumber(tx, "TRF");
      const transfer = (
        await tx
          .insert(transfers)
          .values({
            transferNo,
            itemId: data.itemId,
            batchId: batch?.id,
            qty: data.qty,
            uom: item.uom,
            fromWarehouseId: data.fromWarehouseId,
            toWarehouseId: data.toWarehouseId,
            fromZoneId: data.fromZoneId,
            toZoneId: data.toZoneId,
            remarks: data.remarks,
            createdBy: user.id,
          })
          .returning()
      )[0];

      // batchId: one specific batch. Otherwise: FIFO across lots, possibly
      // spanning several — each pick gets its own transfer_out/transfer_in
      // pair, same lotId on both sides so identity survives the move.
      // fromZoneId (if the user set one) scopes which zone FIFO picks from;
      // the transfer_out posting then uses each pick's own zoneId rather
      // than blindly reusing fromZoneId, since a warehouse with several
      // zones can have the same item split across more than one of them —
      // using the wrong zone here targets a stock_balances row that isn't
      // actually where the picked stock lives and throws a false shortage.
      const picks = batch
        ? [{ lotId: null, zoneId: data.fromZoneId ?? null, qty: data.qty }]
        : await pickFifoLots(tx, data.itemId, data.fromWarehouseId, data.qty, data.fromZoneId);

      for (const pick of picks) {
        await postTransaction(tx, {
          type: "transfer_out",
          itemId: data.itemId,
          warehouseId: data.fromWarehouseId,
          zoneId: pick.zoneId,
          lotId: pick.lotId,
          batchId: batch?.id,
          qty: -pick.qty,
          uom: item.uom,
          refType: "transfer",
          refId: transfer.id,
          userId: user.id,
        });
        await postTransaction(tx, {
          type: "transfer_in",
          itemId: data.itemId,
          warehouseId: data.toWarehouseId,
          zoneId: data.toZoneId,
          lotId: pick.lotId,
          batchId: batch?.id,
          qty: pick.qty,
          uom: item.uom,
          refType: "transfer",
          refId: transfer.id,
          userId: user.id,
        });
      }

      await writeAudit(tx, {
        actorId: user.id,
        action: "inventory.transfer",
        entity: "transfers",
        entityId: transfer.id,
        after: { transferNo, ...data },
      });
    });

    revalidatePath("/inventory");
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}
