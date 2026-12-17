import { cache } from "react";
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { getBedLayout } from "@/modules/layout/queries";
import type { MaintenanceTaskType } from "@/modules/layout/types";
import type { DateSpan } from "./period";

// Per-product, never summed across products: different products have different
// units (ton/litre/kg), so one cumulative number would be meaningless. Only
// products with a batch or a started order in the period get a row.
export async function getProductionSummary(cur: DateSpan, prev: DateSpan, today: string) {
  const result = await db.execute(sql`
    SELECT
      p.id as "productId",
      p.name as "productName",
      i.uom as "uom",
      coalesce((SELECT sum(b.qty_produced) FROM batches b
                WHERE b.product_id = p.id AND b.mfg_date = ${today}), 0) as "todayQty",
      coalesce((SELECT sum(b.qty_produced) FROM batches b
                WHERE b.product_id = p.id AND b.mfg_date BETWEEN ${cur.from} AND ${cur.to}), 0) as "periodQty",
      coalesce((SELECT sum(b.qty_produced) FROM batches b
                WHERE b.product_id = p.id AND b.mfg_date BETWEEN ${prev.from} AND ${prev.to}), 0) as "prevQty",
      coalesce((SELECT sum(po.target_qty) FROM production_orders po
                WHERE po.product_id = p.id AND po.status IN ('in_progress', 'completed')
                  AND (po.created_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN ${cur.from}::date AND ${cur.to}::date), 0) as "periodTarget",
      (SELECT avg(b.yield_pct) FROM batches b
        WHERE b.product_id = p.id AND b.mfg_date BETWEEN ${cur.from} AND ${cur.to}) as "avgYield"
    FROM products p
    LEFT JOIN items i ON i.product_id = p.id AND i.category = 'finished_good'
    WHERE p.active = true
      AND (
        EXISTS (SELECT 1 FROM batches b WHERE b.product_id = p.id AND b.mfg_date BETWEEN ${cur.from} AND ${cur.to})
        OR EXISTS (SELECT 1 FROM production_orders po WHERE po.product_id = p.id
                     AND po.status IN ('in_progress', 'completed')
                     AND (po.created_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN ${cur.from}::date AND ${cur.to}::date)
      )
    ORDER BY "periodQty" DESC, p.name ASC
  `);
  return (result.rows as Record<string, unknown>[]).map((r) => ({
    productId: Number(r.productId),
    productName: String(r.productName),
    uom: (r.uom as string | null) ?? null,
    todayQty: Number(r.todayQty),
    periodQty: Number(r.periodQty),
    prevQty: Number(r.prevQty),
    periodTarget: Number(r.periodTarget),
    avgYield: r.avgYield === null ? null : Number(r.avgYield),
  }));
}
export type ProductionSummaryRow = Awaited<ReturnType<typeof getProductionSummary>>[number];

// Unit-free headline numbers (a batch count and an average percentage are safe
// across products).
export async function getProductionKpis(cur: DateSpan, prev: DateSpan) {
  const result = await db.execute(sql`
    SELECT
      count(*) FILTER (WHERE mfg_date BETWEEN ${cur.from} AND ${cur.to}) as "batchesCur",
      count(*) FILTER (WHERE mfg_date BETWEEN ${prev.from} AND ${prev.to}) as "batchesPrev",
      avg(yield_pct) FILTER (WHERE mfg_date BETWEEN ${cur.from} AND ${cur.to}) as "yieldCur",
      avg(yield_pct) FILTER (WHERE mfg_date BETWEEN ${prev.from} AND ${prev.to}) as "yieldPrev"
    FROM batches
  `);
  const r = result.rows[0] as Record<string, unknown>;
  const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
  return {
    batchesCur: Number(r.batchesCur),
    batchesPrev: Number(r.batchesPrev),
    yieldCur: num(r.yieldCur),
    yieldPrev: num(r.yieldPrev),
  };
}

// Daily output, kept per product for the same unit reason — the chart shows one
// product at a time.
export async function getProductionTrend(span: DateSpan) {
  const result = await db.execute(sql`
    SELECT b.product_id as "productId", p.name as "productName", b.uom as "uom",
           b.mfg_date as date, sum(b.qty_produced) as qty
    FROM batches b JOIN products p ON p.id = b.product_id
    WHERE b.mfg_date BETWEEN ${span.from} AND ${span.to}
    GROUP BY b.product_id, p.name, b.uom, b.mfg_date
    ORDER BY b.mfg_date ASC
  `);
  return (result.rows as Record<string, unknown>[]).map((r) => ({
    productId: Number(r.productId),
    productName: String(r.productName),
    uom: String(r.uom),
    date: String(r.date),
    qty: Number(r.qty),
  }));
}
export type ProductionTrendRow = Awaited<ReturnType<typeof getProductionTrend>>[number];

export async function getActiveOrders() {
  const result = await db.execute(sql`
    SELECT po.id, po.order_no as "orderNo", p.name as "productName", po.target_qty as "targetQty",
           po.uom, u.name as "supervisorName",
           (SELECT name FROM order_stages WHERE order_id = po.id AND status = 'in_progress'
            ORDER BY seq LIMIT 1) as "currentStage"
    FROM production_orders po
    JOIN products p ON p.id = po.product_id
    JOIN users u ON u.id = po.supervisor_id
    WHERE po.status = 'in_progress'
    ORDER BY po.id DESC
  `);
  return result.rows as unknown as {
    id: number;
    orderNo: string;
    productName: string;
    targetQty: number;
    uom: string;
    supervisorName: string;
    currentStage: string | null;
  }[];
}

export async function getRecentBatches(limit = 5) {
  const result = await db.execute(sql`
    SELECT b.id, b.batch_no as "batchNo", p.name as "productName", b.qty_produced as "qtyProduced",
           b.uom, b.yield_pct as "yieldPct", b.qc_status as "qcStatus", b.mfg_date as "mfgDate"
    FROM batches b JOIN products p ON p.id = b.product_id
    ORDER BY b.id DESC LIMIT ${limit}
  `);
  return result.rows as unknown as {
    id: number;
    batchNo: string;
    productName: string;
    qtyProduced: number;
    uom: string;
    yieldPct: number;
    qcStatus: string;
    mfgDate: string;
  }[];
}

// Point-in-time counts (no period), one round trip.
export async function getQualityCounts() {
  const result = await db.execute(sql`
    SELECT
      (SELECT count(*) FROM lots WHERE qc_status = 'pending') as "pendingInspections",
      (SELECT count(*) FROM batches WHERE qc_status IN ('pending', 'sample_collected', 'testing')) as "batchesAwaitingQC",
      (SELECT count(*) FROM batches WHERE qc_status = 'hold') as "batchesOnHold",
      (SELECT count(*) FROM capas WHERE status != 'closed') as "openCapas"
  `);
  const r = result.rows[0] as Record<string, unknown>;
  return {
    pendingInspections: Number(r.pendingInspections),
    batchesAwaitingQC: Number(r.batchesAwaitingQC),
    batchesOnHold: Number(r.batchesOnHold),
    openCapas: Number(r.openCapas),
  };
}

export type MaintenanceAlert = { bedCode: string; orderNo: string; taskType: MaintenanceTaskType };

// Overdue watering/turning/bio-enzyme tasks, derived on read from getBedLayout
// (no stored status). cache() so the alerts panel can share one layout load
// with this card within a single request.
export const getMaintenanceAlerts = cache(async (): Promise<MaintenanceAlert[]> => {
  const layout = await getBedLayout();
  return layout.beds
    .filter((b) => b.occupant && b.occupant.maintenanceOverdueCount > 0)
    .flatMap((b) =>
      (Object.entries(b.occupant!.maintenance) as [MaintenanceTaskType, { overdue: boolean }][])
        .filter(([, t]) => t.overdue)
        .map(([taskType]) => ({ bedCode: b.code, orderNo: b.occupant!.orderNo, taskType }))
    );
});
