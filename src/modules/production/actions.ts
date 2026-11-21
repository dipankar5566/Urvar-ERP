"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  productionOrders,
  orderStages,
  stageReadings,
  workflowTemplateStages,
  formulas,
  formulaLines,
  products,
  items,
  batches,
  batchInputs,
  orderBeds,
  inventoryTransactions,
  lots,
} from "@/db/schema";
import { requireAdmin, requireCapability } from "@/lib/session";
import { postTransaction, writeAudit } from "@/lib/ledger";
import { nextDocNumber, nextBatchNumber } from "@/lib/numbering";
import { localDateISO, parseBackdate, parseStoredDate } from "@/lib/dates";
import { pickFifoLots, type FifoPick } from "@/lib/fifo";
import { writeCrmTraceEvent } from "@/lib/crm-trace";
import type { ActionResult } from "@/modules/masters/actions";

function fail(e: unknown): ActionResult {
  return { ok: false, error: e instanceof Error ? e.message : "Something went wrong" };
}

// ---------- Create order ----------

const orderSchema = z.object({
  productId: z.coerce.number().min(1, "Product is required"),
  formulaId: z.coerce.number().min(1, "Formula is required"),
  templateId: z.coerce.number().min(1, "Workflow is required"),
  warehouseId: z.coerce.number().min(1, "Warehouse is required"),
  targetQty: z.coerce.number().positive("Target quantity must be positive"),
  supervisorId: z.coerce.number().min(1, "Supervisor is required"),
  shift: z.enum(["day", "night", "general"]).default("general"),
  plannedStart: z.string().optional(),
  plannedEnd: z.string().optional(),
  remarks: z.string().trim().optional(),
});

export async function createProductionOrder(formData: FormData): Promise<ActionResult> {
  try {
    const user = await requireCapability("production");
    const data = orderSchema.parse(Object.fromEntries(formData));

    const formula = (await db.select().from(formulas).where(eq(formulas.id, data.formulaId)))[0];
    if (!formula || formula.productId !== data.productId) {
      return { ok: false, error: "Formula does not belong to the selected product" };
    }

    // Checked before the order row is written: without a transaction, a
    // template with no stages would otherwise leave a stage-less order behind.
    const templateStages = await db
      .select()
      .from(workflowTemplateStages)
      .where(eq(workflowTemplateStages.templateId, data.templateId))
      .orderBy(asc(workflowTemplateStages.seq));
    if (templateStages.length === 0) return { ok: false, error: "Selected workflow has no stages" };

    const orderNo = await nextDocNumber(db, "PO");
    const order = (
      await db
        .insert(productionOrders)
        .values({
          orderNo,
          productId: data.productId,
          formulaId: data.formulaId,
          templateId: data.templateId,
          warehouseId: data.warehouseId,
          targetQty: data.targetQty,
          uom: formula.outputUom,
          supervisorId: data.supervisorId,
          shift: data.shift,
          plannedStart: data.plannedStart || null,
          plannedEnd: data.plannedEnd || null,
          remarks: data.remarks,
          createdBy: user.id,
        })
        .returning()
    )[0];

    // Instantiate stages from the template
    await db.insert(orderStages).values(
      templateStages.map((s) => ({
        orderId: order.id,
        seq: s.seq,
        name: s.name,
        requiresReadings: s.requiresReadings,
      }))
    );

    await writeAudit(db, {
      actorId: user.id,
      action: "production_order.create",
      entity: "production_orders",
      entityId: order.id,
      after: { orderNo, ...data },
    });

    const orderId = order.id;

    revalidatePath("/production");
    return { ok: true, id: orderId };
  } catch (e) {
    return fail(e);
  }
}

// ---------- Start order: FIFO raw material issue ----------

const backdateSchema = z.object({
  startedAt: z.string().trim().optional(),
  reason: z.string().trim().max(500).optional(),
});

// opts.startedAt (admin only) backdates the start so the order matches the
// real production cycle: order + first stage start, the material-issue ledger
// rows, and the assigned beds' assignedAt (days in bed, maintenance anchors)
// all carry it. Material is still picked FIFO from current stock.
export async function startProductionOrder(
  orderId: number,
  opts?: { startedAt?: string; reason?: string }
): Promise<ActionResult> {
  try {
    const user = await requireCapability("production");
    const { startedAt: rawStart, reason } = backdateSchema.parse(opts ?? {});
    const backdate = parseBackdate(rawStart);
    if (backdate) await requireAdmin();
    const startTs = (backdate ?? new Date()).toISOString();

    const order = (await db.select().from(productionOrders).where(eq(productionOrders.id, orderId)))[0];
    if (!order) return { ok: false, error: "Order not found" };
    if (order.status !== "draft") return { ok: false, error: `Order is ${order.status}, expected draft` };

    const formula = (await db.select().from(formulas).where(eq(formulas.id, order.formulaId)))[0];
    const lines = await db.select().from(formulaLines).where(eq(formulaLines.formulaId, formula.id));
    const multiplier = order.targetQty / formula.outputQty;

    // Total per item first, so an item listed on two formula lines is
    // checked against its combined requirement.
    const qtyByItem = new Map<number, number>();
    for (const line of lines) {
      qtyByItem.set(line.itemId, (qtyByItem.get(line.itemId) ?? 0) + line.qtyPerOutput * multiplier);
    }

    // Pass 1 (read-only): FIFO picks for every material before anything is
    // issued. pickFifoLots excludes rejected lots, falls back to loose stock,
    // and throws a clear shortage error — so a shortage on any material now
    // issues nothing. Without a transaction, only a crash between the posts
    // below can still leave a partial issue; cancelling the order reverses it.
    const plan: { item: typeof items.$inferSelect; picks: FifoPick[] }[] = [];
    for (const [itemId, qtyNeeded] of qtyByItem) {
      const item = (await db.select().from(items).where(eq(items.id, itemId)))[0];
      plan.push({ item, picks: await pickFifoLots(db, itemId, order.warehouseId, qtyNeeded) });
    }

    // Pass 2: post the issues.
    for (const { item, picks } of plan) {
      for (const pick of picks) {
        await postTransaction(db, {
          type: "issue_to_production",
          itemId: item.id,
          warehouseId: order.warehouseId,
          zoneId: pick.zoneId,
          lotId: pick.lotId,
          qty: -pick.qty,
          uom: item.uom,
          refType: "production_order",
          refId: order.id,
          userId: user.id,
          occurredAt: backdate ? startTs : undefined,
        });
      }
    }

    // Start the order and its first stage
    await db
      .update(productionOrders)
      .set({ status: "in_progress", startedAt: startTs })
      .where(eq(productionOrders.id, orderId));

    // Beds assigned while the order was a draft date from the real start.
    if (backdate) {
      await db
        .update(orderBeds)
        .set({ assignedAt: startTs })
        .where(and(eq(orderBeds.orderId, orderId), sql`${orderBeds.assignedAt} > ${startTs}`));
    }

    const firstStage = (
      await db
        .select()
        .from(orderStages)
        .where(eq(orderStages.orderId, orderId))
        .orderBy(asc(orderStages.seq))
    )[0];
    if (firstStage) {
      await db
        .update(orderStages)
        .set({ status: "in_progress", startedAt: startTs, doneBy: user.id })
        .where(eq(orderStages.id, firstStage.id));
    }

    await writeAudit(db, {
      actorId: user.id,
      action: "production_order.start",
      entity: "production_orders",
      entityId: orderId,
      after: backdate ? { backdatedTo: startTs, reason: reason || null } : undefined,
    });

    revalidatePath("/production");
    revalidatePath(`/production/${orderId}`);
    revalidatePath("/layout-map");
    revalidatePath("/tasks");
    revalidatePath("/inventory");
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

// ---------- Advance stage ----------

export async function completeStage(stageId: number, notes?: string): Promise<ActionResult> {
  try {
    const user = await requireCapability("production");

    const stage = (await db.select().from(orderStages).where(eq(orderStages.id, stageId)))[0];
    if (!stage) return { ok: false, error: "Stage not found" };
    if (stage.status !== "in_progress") return { ok: false, error: "Stage is not in progress" };

    await db
      .update(orderStages)
      .set({
        status: "completed",
        completedAt: new Date().toISOString(),
        doneBy: user.id,
        notes: notes || stage.notes,
      })
      .where(eq(orderStages.id, stageId));

    // Start the next stage if any
    const next = (
      await db
        .select()
        .from(orderStages)
        .where(and(eq(orderStages.orderId, stage.orderId), sql`${orderStages.seq} > ${stage.seq}`))
        .orderBy(asc(orderStages.seq))
    )[0];
    if (next) {
      await db
        .update(orderStages)
        .set({ status: "in_progress", startedAt: new Date().toISOString() })
        .where(eq(orderStages.id, next.id));
    }

    await writeAudit(db, {
      actorId: user.id,
      action: "production_order.stage_complete",
      entity: "order_stages",
      entityId: stageId,
      after: { name: stage.name },
    });

    revalidatePath("/production");
    revalidatePath(`/production/${stage.orderId}`);
    revalidatePath("/tasks");
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

// ---------- Record reading ----------

const readingSchema = z.object({
  stageId: z.coerce.number().min(1),
  bedId: z.coerce.number().min(1).optional(),
  parameter: z.enum(["temperature", "moisture", "ph", "turning", "other"]),
  value: z.coerce.number(),
  unit: z.string().trim().optional(),
  notes: z.string().trim().optional(),
  isDeviation: z.coerce.boolean().default(false),
});

export async function recordReading(formData: FormData): Promise<ActionResult> {
  try {
    const user = await requireCapability("production");
    const raw = Object.fromEntries(formData);
    if (raw.bedId === "") delete raw.bedId;
    raw.isDeviation = raw.isDeviation === "on" || raw.isDeviation === "true" ? "true" : "";
    const data = readingSchema.parse(raw);

    const stage = (await db.select().from(orderStages).where(eq(orderStages.id, data.stageId)))[0];
    if (!stage) return { ok: false, error: "Stage not found" };

    // If the order has beds assigned, the reading must name which one.
    const assignedBedIds = (
      await db.select({ bedId: orderBeds.bedId }).from(orderBeds).where(eq(orderBeds.orderId, stage.orderId))
    ).map((r) => r.bedId);

    if (assignedBedIds.length > 0) {
      if (!data.bedId) {
        return { ok: false, error: "Select which bed this reading is for" };
      }
      if (!assignedBedIds.includes(data.bedId)) {
        return { ok: false, error: "That bed is not assigned to this order" };
      }
    }

    const defaultUnits: Record<string, string> = {
      temperature: "°C",
      moisture: "%",
      ph: "pH",
      turning: "count",
    };

    const reading = (
      await db
        .insert(stageReadings)
        .values({
          orderStageId: data.stageId,
          bedId: assignedBedIds.length > 0 ? data.bedId : null,
          parameter: data.parameter,
          value: data.value,
          unit: data.unit || defaultUnits[data.parameter] || null,
          notes: data.notes,
          isDeviation: data.isDeviation,
          recordedBy: user.id,
        })
        .returning()
    )[0];

    await writeAudit(db, {
      actorId: user.id,
      action: "stage_reading.create",
      entity: "stage_readings",
      entityId: reading.id,
      after: reading,
    });

    revalidatePath("/production");
    revalidatePath("/layout-map");
    revalidatePath("/tasks");
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

// ---------- Complete order → create batch ----------

const completeSchema = z.object({
  orderId: z.coerce.number().min(1),
  actualQty: z.coerce.number().positive("Actual output must be positive"),
  // Manual lump-sum entries — not traced/calculated like material cost, just
  // recorded against the batch. Both optional; left null if skipped.
  laborCost: z.coerce.number().min(0).optional(),
  overheadCost: z.coerce.number().min(0).optional(),
  // Admin only: backdated completion — drives mfg/expiry date, batch number,
  // stage/order completedAt and the production_output ledger row.
  completedAt: z.string().trim().optional(),
  backdateReason: z.string().trim().max(500).optional(),
});

export async function completeProductionOrder(formData: FormData): Promise<ActionResult> {
  try {
    const user = await requireCapability("production");
    const raw = Object.fromEntries(formData);
    for (const k of ["laborCost", "overheadCost", "completedAt", "backdateReason"]) {
      if (raw[k] === "") delete raw[k];
    }
    const data = completeSchema.parse(raw);
    const backdate = parseBackdate(data.completedAt);
    if (backdate) await requireAdmin();

    const order = (await db.select().from(productionOrders).where(eq(productionOrders.id, data.orderId)))[0];
    if (!order) return { ok: false, error: "Order not found" };
    if (order.status !== "in_progress") {
      return { ok: false, error: `Order is ${order.status}, expected in progress` };
    }
    if (backdate && order.startedAt && backdate.getTime() < parseStoredDate(order.startedAt).getTime()) {
      return { ok: false, error: "Completion cannot be before the order's start" };
    }

    const product = (await db.select().from(products).where(eq(products.id, order.productId)))[0];

    // Finished-good item for this product. Resolved up front — without a
    // transaction, discovering this after the batch row is inserted would
    // leave a batch with no stock behind it.
    const fgItem = (
      await db
        .select()
        .from(items)
        .where(and(eq(items.productId, product.id), eq(items.category, "finished_good")))
    )[0];
    if (!fgItem) {
      return {
        ok: false,
        error: `No finished-good item linked to product "${product.name}". Add one in Masters → Items.`,
      };
    }

    // Batch numbers + dates
    const now = backdate ?? new Date();
    const mfgDate = localDateISO(now);
    const expiry = new Date(now);
    expiry.setMonth(expiry.getMonth() + product.shelfLifeMonths);
    const expiryDate = localDateISO(expiry);

    // Not transaction-guarded: two completions racing on the same product and
    // day can now read the same count and collide on batches.batch_no, which
    // is UNIQUE — the second one fails and is retried by the operator.
    const batchNo = await nextBatchNumber(db, product.code, now);
    const yieldPct = (data.actualQty / order.targetQty) * 100;

    const batch = (
      await db
        .insert(batches)
        .values({
          batchNo,
          orderId: order.id,
          productId: product.id,
          mfgDate,
          expiryDate,
          qtyProduced: data.actualQty,
          uom: order.uom,
          expectedQty: order.targetQty,
          yieldPct,
          warehouseId: order.warehouseId,
          laborCost: data.laborCost,
          overheadCost: data.overheadCost,
        })
        .returning()
    )[0];

    // Traceability: the net consumed per lot (issues, including extra issues,
    // minus any unused material returned) becomes a batch input. Summed
    // across zones — batch_inputs is per lot.
    const consumedByLot = new Map<number, { itemId: number; uom: (typeof inventoryTransactions.$inferSelect)["uom"]; qty: number }>();
    for (const row of await outstandingIssues(order.id)) {
      if (row.lotId === null) continue;
      const prev = consumedByLot.get(row.lotId);
      consumedByLot.set(row.lotId, { itemId: row.itemId, uom: row.uom, qty: (prev?.qty ?? 0) + row.qty });
    }
    const inputRows = [...consumedByLot]
      .filter(([, c]) => c.qty > 1e-9)
      .map(([lotId, c]) => ({ batchId: batch.id, lotId, itemId: c.itemId, qtyConsumed: c.qty, uom: c.uom }));
    if (inputRows.length > 0) {
      await db.insert(batchInputs).values(inputRows);
    }

    // Finished goods into stock, tied to the batch
    await postTransaction(db, {
      type: "production_output",
      itemId: fgItem.id,
      warehouseId: order.warehouseId,
      batchId: batch.id,
      qty: data.actualQty,
      uom: order.uom,
      refType: "production_order",
      refId: order.id,
      userId: user.id,
      occurredAt: backdate ? now.toISOString() : undefined,
    });

    // Close any open stages and the order
    await db
      .update(orderStages)
      .set({ status: "completed", completedAt: now.toISOString() })
      .where(and(eq(orderStages.orderId, order.id), sql`status IN ('pending','in_progress')`));

    await db
      .update(productionOrders)
      .set({ status: "completed", completedAt: now.toISOString() })
      .where(eq(productionOrders.id, order.id));

    await writeAudit(db, {
      actorId: user.id,
      action: "production_order.complete",
      entity: "production_orders",
      entityId: order.id,
      after: {
        batchNo,
        actualQty: data.actualQty,
        yieldPct,
        laborCost: data.laborCost,
        overheadCost: data.overheadCost,
        ...(backdate ? { backdatedTo: now.toISOString(), reason: data.backdateReason || null } : {}),
      },
    });

    await writeCrmTraceEvent(db, order.id, "production_order_completed", {
      batchNo,
      qtyProduced: data.actualQty,
      yieldPct,
    });

    revalidatePath("/production");
    revalidatePath("/batches");
    revalidatePath("/inventory");
    revalidatePath("/dashboard");
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

// ---------- Net material still issued to an order ----------

// Issues minus returns per item/lot/zone — what the order is actually
// holding. Positive qty = still out on the order. Shared by cancel, return
// unused, and Complete's batch traceability. Not exported: in a "use server"
// module every export becomes a callable action.
async function outstandingIssues(orderId: number, itemId?: number) {
  return db
    .select({
      itemId: inventoryTransactions.itemId,
      warehouseId: inventoryTransactions.warehouseId,
      zoneId: inventoryTransactions.zoneId,
      lotId: inventoryTransactions.lotId,
      uom: inventoryTransactions.uom,
      qty: sql<number>`-sum(${inventoryTransactions.qty})`.mapWith(Number),
    })
    .from(inventoryTransactions)
    .where(
      and(
        inArray(inventoryTransactions.type, ["issue_to_production", "return_from_production"]),
        eq(inventoryTransactions.refType, "production_order"),
        eq(inventoryTransactions.refId, orderId),
        itemId === undefined ? undefined : eq(inventoryTransactions.itemId, itemId)
      )
    )
    .groupBy(
      inventoryTransactions.itemId,
      inventoryTransactions.warehouseId,
      inventoryTransactions.zoneId,
      inventoryTransactions.lotId,
      inventoryTransactions.uom
    );
}

// ---------- Cancel order: return issued materials ----------

// Allowed from draft (a failed Start can still have left a partial issue)
// and in_progress. Every material issued to the order goes back to the exact
// lot/zone it came from as a return_from_production entry. Bed-maintenance
// issues (issue_to_bed_maintenance) are NOT reversed — that material was
// really applied to the beds.
//
// No transaction (see module note), so this is written to be re-runnable:
// the amount to return is the *net* still outstanding (issues minus returns
// already posted), and the status flips last. If it dies part-way, pressing
// Cancel again returns only what's left. Like Complete, it isn't guarded
// against a concurrent Complete on the same order.
export async function cancelProductionOrder(orderId: number): Promise<ActionResult> {
  try {
    const user = await requireCapability("production");
    const order = (await db.select().from(productionOrders).where(eq(productionOrders.id, orderId)))[0];
    if (!order) return { ok: false, error: "Order not found" };
    if (order.status !== "draft" && order.status !== "in_progress") {
      return { ok: false, error: `Order is ${order.status} and can no longer be cancelled` };
    }

    const outstanding = await outstandingIssues(order.id);

    const returned: { itemId: number; lotId: number | null; zoneId: number | null; qty: number }[] = [];
    for (const row of outstanding) {
      if (row.qty <= 1e-9) continue;
      await postTransaction(db, {
        type: "return_from_production",
        itemId: row.itemId,
        warehouseId: row.warehouseId,
        zoneId: row.zoneId,
        lotId: row.lotId,
        qty: row.qty,
        uom: row.uom,
        refType: "production_order",
        refId: order.id,
        reason: `Order ${order.orderNo} cancelled`,
        userId: user.id,
      });
      returned.push({ itemId: row.itemId, lotId: row.lotId, zoneId: row.zoneId, qty: row.qty });
    }

    // Abandon open stages; assigned beds free up on their own because the
    // bed layout only counts in_progress orders.
    await db
      .update(orderStages)
      .set({ status: "skipped" })
      .where(and(eq(orderStages.orderId, order.id), sql`status IN ('pending','in_progress')`));

    await db.update(productionOrders).set({ status: "cancelled" }).where(eq(productionOrders.id, orderId));
    await writeAudit(db, {
      actorId: user.id,
      action: "production_order.cancel",
      entity: "production_orders",
      entityId: orderId,
      before: { status: order.status },
      after: { status: "cancelled", returned },
    });
    revalidatePath("/production");
    revalidatePath("/inventory");
    revalidatePath("/dashboard");
    revalidatePath("/layout-map");
    revalidatePath("/tasks");
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

// ---------- Issue extra material to an in-progress order ----------

const materialSchema = z.object({
  orderId: z.coerce.number().int().positive(),
  itemId: z.coerce.number().int().positive("Item is required"),
  qty: z.coerce.number().positive("Quantity must be positive"),
});

// Real consumption rarely matches the formula exactly. Extra material is
// issued FIFO from the order's warehouse, exactly like Start, and counts
// toward the batch's traced material cost at Complete.
export async function issueExtraMaterial(formData: FormData): Promise<ActionResult> {
  try {
    const user = await requireCapability("production");
    const data = materialSchema.parse(Object.fromEntries(formData));

    const order = (await db.select().from(productionOrders).where(eq(productionOrders.id, data.orderId)))[0];
    if (!order) return { ok: false, error: "Order not found" };
    if (order.status !== "in_progress") return { ok: false, error: "Materials can only be issued to an order in progress" };
    const item = (await db.select().from(items).where(eq(items.id, data.itemId)))[0];
    if (!item) return { ok: false, error: "Item not found" };
    if (item.category === "finished_good") return { ok: false, error: "Finished goods can't be issued to production" };

    // Read-only; throws a shortage error before anything is posted.
    const picks = await pickFifoLots(db, item.id, order.warehouseId, data.qty);
    for (const pick of picks) {
      await postTransaction(db, {
        type: "issue_to_production",
        itemId: item.id,
        warehouseId: order.warehouseId,
        zoneId: pick.zoneId,
        lotId: pick.lotId,
        qty: -pick.qty,
        uom: item.uom,
        refType: "production_order",
        refId: order.id,
        reason: "Extra issue",
        userId: user.id,
      });
    }

    await writeAudit(db, {
      actorId: user.id,
      action: "production_order.issue_extra",
      entity: "production_orders",
      entityId: order.id,
      after: { itemId: item.id, qty: data.qty, picks },
    });

    revalidatePath(`/production/${order.id}`);
    revalidatePath("/inventory");
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

// ---------- Return unused material from an in-progress order ----------

// Returns go back to the lots the order actually holds, newest-received lot
// first (loose stock before any lot), so the oldest stock stays the stock
// that was consumed — consistent with FIFO issue.
export async function returnUnusedMaterial(formData: FormData): Promise<ActionResult> {
  try {
    const user = await requireCapability("production");
    const data = materialSchema.parse(Object.fromEntries(formData));

    const order = (await db.select().from(productionOrders).where(eq(productionOrders.id, data.orderId)))[0];
    if (!order) return { ok: false, error: "Order not found" };
    if (order.status !== "in_progress") return { ok: false, error: "Materials can only be returned from an order in progress" };
    const item = (await db.select().from(items).where(eq(items.id, data.itemId)))[0];
    if (!item) return { ok: false, error: "Item not found" };

    const held = (await outstandingIssues(order.id, item.id)).filter((r) => r.qty > 1e-9);
    const totalHeld = held.reduce((s, r) => s + r.qty, 0);
    if (data.qty > totalHeld + 1e-9) {
      return {
        ok: false,
        error: `Only ${Number(totalHeld.toFixed(3))} ${item.uom} of ${item.name} is issued to this order`,
      };
    }

    const lotIds = held.map((r) => r.lotId).filter((id): id is number => id !== null);
    const lotRows = lotIds.length
      ? await db.select({ id: lots.id, receivedDate: lots.receivedDate }).from(lots).where(inArray(lots.id, lotIds))
      : [];
    const received = new Map(lotRows.map((l) => [l.id, l.receivedDate]));
    held.sort((a, b) => {
      if (a.lotId === null) return -1;
      if (b.lotId === null) return 1;
      return (received.get(b.lotId) ?? "").localeCompare(received.get(a.lotId) ?? "") || b.lotId - a.lotId;
    });

    let remaining = data.qty;
    const returned: { lotId: number | null; zoneId: number | null; qty: number }[] = [];
    for (const row of held) {
      if (remaining <= 1e-9) break;
      const take = Math.min(remaining, row.qty);
      await postTransaction(db, {
        type: "return_from_production",
        itemId: item.id,
        warehouseId: row.warehouseId,
        zoneId: row.zoneId,
        lotId: row.lotId,
        qty: take,
        uom: row.uom,
        refType: "production_order",
        refId: order.id,
        reason: "Unused material returned",
        userId: user.id,
      });
      returned.push({ lotId: row.lotId, zoneId: row.zoneId, qty: take });
      remaining -= take;
    }

    await writeAudit(db, {
      actorId: user.id,
      action: "production_order.return_unused",
      entity: "production_orders",
      entityId: order.id,
      after: { itemId: item.id, qty: data.qty, returned },
    });

    revalidatePath(`/production/${order.id}`);
    revalidatePath("/inventory");
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

// ---------- Edit a draft order ----------

const updateOrderSchema = orderSchema.omit({ productId: true }).extend({
  orderId: z.coerce.number().int().positive(),
});

// Everything but the product is editable while the order is a draft.
// Changing the workflow rebuilds the (still untouched) stages — refused if
// any reading was already logged against them. A draft holds no material
// unless a Start failed part-way, so the warehouse can't change while any is
// still held (cancel to return it first).
export async function updateProductionOrder(formData: FormData): Promise<ActionResult> {
  try {
    const user = await requireCapability("production");
    const data = updateOrderSchema.parse(Object.fromEntries(formData));

    const order = (await db.select().from(productionOrders).where(eq(productionOrders.id, data.orderId)))[0];
    if (!order) return { ok: false, error: "Order not found" };
    if (order.status !== "draft") return { ok: false, error: "Only draft orders can be edited" };

    const formula = (await db.select().from(formulas).where(eq(formulas.id, data.formulaId)))[0];
    if (!formula || formula.productId !== order.productId) {
      return { ok: false, error: "Formula does not belong to this order's product" };
    }

    if (data.warehouseId !== order.warehouseId && (await outstandingIssues(order.id)).some((r) => r.qty > 1e-9)) {
      return {
        ok: false,
        error: "Material is still issued to this order from its current warehouse — cancel the order to return it instead",
      };
    }

    // Validate the stage rebuild before the first write (no transaction).
    const templateChanged = data.templateId !== order.templateId;
    let templateStages: (typeof workflowTemplateStages.$inferSelect)[] = [];
    if (templateChanged) {
      templateStages = await db
        .select()
        .from(workflowTemplateStages)
        .where(eq(workflowTemplateStages.templateId, data.templateId))
        .orderBy(asc(workflowTemplateStages.seq));
      if (templateStages.length === 0) return { ok: false, error: "Selected workflow has no stages" };
      const readingCount = (
        await db
          .select({ n: sql<number>`count(*)`.mapWith(Number) })
          .from(stageReadings)
          .innerJoin(orderStages, eq(stageReadings.orderStageId, orderStages.id))
          .where(eq(orderStages.orderId, order.id))
      )[0].n;
      if (readingCount > 0) {
        return { ok: false, error: "Readings exist on this order's stages — the workflow can't be changed" };
      }
    }

    const changes = {
      formulaId: data.formulaId,
      templateId: data.templateId,
      warehouseId: data.warehouseId,
      targetQty: data.targetQty,
      uom: formula.outputUom,
      supervisorId: data.supervisorId,
      shift: data.shift,
      plannedStart: data.plannedStart || null,
      plannedEnd: data.plannedEnd || null,
      remarks: data.remarks || null,
    };
    await db.update(productionOrders).set(changes).where(eq(productionOrders.id, order.id));

    if (templateChanged) {
      await db.delete(orderStages).where(eq(orderStages.orderId, order.id));
      await db.insert(orderStages).values(
        templateStages.map((s) => ({ orderId: order.id, seq: s.seq, name: s.name, requiresReadings: s.requiresReadings }))
      );
    }

    await writeAudit(db, {
      actorId: user.id,
      action: "production_order.update",
      entity: "production_orders",
      entityId: order.id,
      before: Object.fromEntries(Object.keys(changes).map((k) => [k, order[k as keyof typeof order]])),
      after: changes,
    });

    revalidatePath("/production");
    revalidatePath(`/production/${order.id}`);
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

// ---------- Correct / delete a stage reading ----------

// Whoever recorded a reading may fix it while its stage is still in
// progress; an admin may fix any reading at any time. Every change is
// audited with before/after.
type EditableReading =
  | { error: string }
  | { reading: typeof stageReadings.$inferSelect; stage: typeof orderStages.$inferSelect | undefined };

async function loadEditableReading(
  readingId: number,
  user: { id: number; role: string }
): Promise<EditableReading> {
  const reading = (await db.select().from(stageReadings).where(eq(stageReadings.id, readingId)))[0];
  if (!reading) return { error: "Reading not found" };
  const stage = (await db.select().from(orderStages).where(eq(orderStages.id, reading.orderStageId)))[0];
  if (user.role !== "admin") {
    if (reading.recordedBy !== user.id) {
      return { error: "Only the person who recorded this reading (or an admin) can change it" };
    }
    if (stage?.status !== "in_progress") {
      return { error: "This stage is no longer in progress — ask an admin to correct the reading" };
    }
  }
  return { reading, stage };
}

const updateReadingSchema = z.object({
  readingId: z.coerce.number().int().positive(),
  value: z.coerce.number(),
  notes: z.string().trim().optional(),
  isDeviation: z.coerce.boolean().default(false),
});

export async function updateReading(formData: FormData): Promise<ActionResult> {
  try {
    const user = await requireCapability("production");
    const raw = Object.fromEntries(formData);
    raw.isDeviation = raw.isDeviation === "on" || raw.isDeviation === "true" ? "true" : "";
    const data = updateReadingSchema.parse(raw);

    const loaded = await loadEditableReading(data.readingId, user);
    if (!("reading" in loaded)) return { ok: false, error: loaded.error };
    const { reading, stage } = loaded;

    const changes = { value: data.value, notes: data.notes || null, isDeviation: data.isDeviation };
    await db.update(stageReadings).set(changes).where(eq(stageReadings.id, reading.id));
    await writeAudit(db, {
      actorId: user.id,
      action: "stage_reading.update",
      entity: "stage_readings",
      entityId: reading.id,
      before: { value: reading.value, notes: reading.notes, isDeviation: reading.isDeviation },
      after: changes,
    });

    revalidatePath(`/production/${stage?.orderId}`);
    revalidatePath("/layout-map");
    revalidatePath("/tasks");
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

export async function deleteReading(readingId: number): Promise<ActionResult> {
  try {
    const user = await requireCapability("production");
    const id = z.coerce.number().int().positive().parse(readingId);

    const loaded = await loadEditableReading(id, user);
    if (!("reading" in loaded)) return { ok: false, error: loaded.error };
    const { reading, stage } = loaded;

    await db.delete(stageReadings).where(eq(stageReadings.id, reading.id));
    await writeAudit(db, {
      actorId: user.id,
      action: "stage_reading.delete",
      entity: "stage_readings",
      entityId: reading.id,
      before: reading,
    });

    revalidatePath(`/production/${stage?.orderId}`);
    revalidatePath("/layout-map");
    revalidatePath("/tasks");
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}
