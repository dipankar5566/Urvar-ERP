import { pgTable, text, serial, integer, doublePrecision, boolean, timestamp, jsonb, uniqueIndex, index } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

// ---------- Masters ----------

export const users = pgTable("users", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  username: text("username").notNull().unique(),
  passwordHash: text("password_hash").notNull(),
  // See lib/permissions.ts for what each role may do. Plain text column (no
  // DB constraint), so adding a role needs no migration.
  role: text("role", { enum: ["admin", "supervisor", "qc", "store", "viewer"] }).notNull().default("supervisor"),
  active: boolean("active").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
  // Unification roadmap Phase 3a: identifies this ERP login as a CRM user
  // (crm."User".id) once that user is migrated over, and carries their Plivo
  // SIP credentials (plivoPasswordEnc uses src/lib/crypto.ts — same
  // ENCRYPTION_KEY/algorithm CRM already uses, so its ciphertext is portable
  // as-is). All nullable: unset for every user until Phase 3a actually runs.
  crmUserId: text("crm_user_id").unique(),
  plivoEndpointId: text("plivo_endpoint_id"),
  plivoUsername: text("plivo_username").unique(),
  plivoPasswordEnc: text("plivo_password_enc"),
});

export const products = pgTable("products", {
  id: serial("id").primaryKey(),
  name: text("name").notNull().unique(),
  code: text("code").notNull().unique(), // short code used in batch numbers, e.g. VC, EVC, PM
  hsn: text("hsn"),
  shelfLifeMonths: integer("shelf_life_months").notNull().default(12),
  active: boolean("active").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
});

export const items = pgTable("items", {
  id: serial("id").primaryKey(),
  name: text("name").notNull().unique(),
  category: text("category", {
    enum: ["raw_material", "packing_material", "finished_good", "consumable", "scrap"],
  }).notNull(),
  uom: text("uom", { enum: ["kg", "ton", "bag", "litre", "nos", "tractor", "roll"] }).notNull(),
  // finished_good items link back to a product (one item per product, stock kept in product's base uom)
  productId: integer("product_id").references(() => products.id),
  reorderLevel: doublePrecision("reorder_level").notNull().default(0),
  // Free-text purchasing note, e.g. "Min 1000 pcs per lot" — not system-enforced, just a
  // reference visible on the item so whoever places the PO doesn't have to remember it.
  remarks: text("remarks"),
  active: boolean("active").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
});

export const warehouses = pgTable("warehouses", {
  id: serial("id").primaryKey(),
  name: text("name").notNull().unique(),
  location: text("location"),
  active: boolean("active").notNull().default(true),
});

// Optional sub-locations within a warehouse. A warehouse with zero zones
// behaves exactly as before — every zoneId reference elsewhere is nullable.
export const warehouseZones = pgTable(
  "warehouse_zones",
  {
    id: serial("id").primaryKey(),
    warehouseId: integer("warehouse_id").notNull().references(() => warehouses.id),
    name: text("name").notNull(),
    code: text("code"),
    active: boolean("active").notNull().default(true),
  },
  (t) => [index("wz_warehouse").on(t.warehouseId)]
);

export const vendors = pgTable("vendors", {
  id: serial("id").primaryKey(),
  name: text("name").notNull().unique(),
  contactName: text("contact_name"),
  phone: text("phone"),
  email: text("email"),
  gstin: text("gstin"),
  address: text("address"),
  active: boolean("active").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
  // Unification roadmap Phase 4c: the merged supplier/vendor source of
  // truth. `state` decides CGST+SGST vs IGST for a purchase invoice against
  // this vendor (lib/accounting/purchase-invoicing.ts) — never guessed, so
  // nullable until an accountant fills it in, same "unknown vs zero" rule as
  // lots.rate. `code` is a short display code (mirrors crm.Supplier's own
  // supplierCode); filled in by hand, left null for every pre-existing
  // vendor rather than invented. See crm."Supplier".vendorId (crm-schema.ts)
  // for the link the other direction.
  state: text("state"),
  code: text("code"),
});

export const formulas = pgTable("formulas", {
  id: serial("id").primaryKey(),
  name: text("name").notNull().unique(),
  productId: integer("product_id").notNull().references(() => products.id),
  outputQty: doublePrecision("output_qty").notNull(), // e.g. 1
  outputUom: text("output_uom", { enum: ["kg", "ton", "bag", "litre", "nos", "tractor", "roll"] }).notNull(),
  active: boolean("active").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
});

export const formulaLines = pgTable("formula_lines", {
  id: serial("id").primaryKey(),
  formulaId: integer("formula_id").notNull().references(() => formulas.id, { onDelete: "cascade" }),
  itemId: integer("item_id").notNull().references(() => items.id),
  qtyPerOutput: doublePrecision("qty_per_output").notNull(), // qty of item consumed per outputQty of product
});

export const workflowTemplates = pgTable("workflow_templates", {
  id: serial("id").primaryKey(),
  name: text("name").notNull().unique(),
  productId: integer("product_id").references(() => products.id), // optional default template for a product
  active: boolean("active").notNull().default(true),
});

export const workflowTemplateStages = pgTable(
  "workflow_template_stages",
  {
    id: serial("id").primaryKey(),
    templateId: integer("template_id")
      .notNull()
      .references(() => workflowTemplates.id, { onDelete: "cascade" }),
    seq: integer("seq").notNull(),
    name: text("name").notNull(),
    expectedDays: integer("expected_days"),
    requiresReadings: boolean("requires_readings").notNull().default(false),
  },
  (t) => [uniqueIndex("wts_template_seq").on(t.templateId, t.seq)]
);

// ---------- Zones & Beds (site layout) ----------

export const zones = pgTable("zones", {
  id: serial("id").primaryKey(),
  code: text("code").notNull().unique(), // Z1, Z2
  name: text("name").notNull(),
  // Zone outline on the site plan as a JSON [x,y][] in feet (same
  // coordinate space as beds; y grows northward). Nullable only for
  // legacy rows — the map skips zones without one.
  polygon: text("polygon"),
  // Where the zone's map label anchors, in the same feet space. Kept as
  // data (not derived from the polygon centroid) so labels can sit clear
  // of bed rows.
  labelX: doublePrecision("label_x"),
  labelY: doublePrecision("label_y"),
  active: boolean("active").notNull().default(true),
});

export const beds = pgTable(
  "beds",
  {
    id: serial("id").primaryKey(),
    zoneId: integer("zone_id").notNull().references(() => zones.id),
    code: text("code").notNull().unique(), // Z1-01 … Z2-15
    // Bed centerline endpoints on the site plan, in feet (y increases
    // northward). General (x1,y1)-(x2,y2) segment, not axis-aligned —
    // lets beds sit at any angle, matching the surveyed plan exactly.
    x1: doublePrecision("x1").notNull(),
    y1: doublePrecision("y1").notNull(),
    x2: doublePrecision("x2").notNull(),
    y2: doublePrecision("y2").notNull(),
    widthFt: doublePrecision("width_ft").notNull(),
    lengthFt: doublePrecision("length_ft").notNull(),
    active: boolean("active").notNull().default(true),
  },
  (t) => [index("beds_zone").on(t.zoneId)]
);

// Everything drawn on the site map that isn't a bed or a zone: the plot
// boundary, the access strip, and structures (sheds, godowns, tanks…).
// One table so the whole map is data-driven — adding a fixture is an
// insert, not a code change. Geometry is a JSON [x,y][] polygon in the
// same feet space as beds (structures are stored as polygons even though
// the editor draws rectangles, leaving room for rotated shapes later).
export const siteFeatures = pgTable("site_features", {
  id: serial("id").primaryKey(),
  kind: text("kind", { enum: ["boundary", "strip", "structure"] }).notNull(),
  structureType: text("structure_type", {
    enum: ["shed", "godown", "tank", "office", "other"],
  }), // structures only
  label: text("label"),
  polygon: text("polygon").notNull(),
  // Optional link to an inventory warehouse for storage buildings — the
  // Machine Shed & Godown is both a map structure and a warehouse.
  warehouseId: integer("warehouse_id").references(() => warehouses.id),
  active: boolean("active").notNull().default(true),
});

// ---------- Production ----------

export const productionOrders = pgTable("production_orders", {
  id: serial("id").primaryKey(),
  orderNo: text("order_no").notNull().unique(), // PO-YYMM-###
  productId: integer("product_id").notNull().references(() => products.id),
  formulaId: integer("formula_id").notNull().references(() => formulas.id),
  templateId: integer("template_id").notNull().references(() => workflowTemplates.id),
  warehouseId: integer("warehouse_id").notNull().references(() => warehouses.id),
  targetQty: doublePrecision("target_qty").notNull(),
  uom: text("uom", { enum: ["kg", "ton", "bag", "litre", "nos", "tractor", "roll"] }).notNull(),
  supervisorId: integer("supervisor_id").notNull().references(() => users.id),
  shift: text("shift", { enum: ["day", "night", "general"] }).notNull().default("general"),
  plannedStart: text("planned_start"),
  plannedEnd: text("planned_end"),
  startedAt: text("started_at"),
  completedAt: text("completed_at"),
  status: text("status", { enum: ["draft", "in_progress", "completed", "cancelled"] })
    .notNull()
    .default("draft"),
  remarks: text("remarks"),
  createdBy: integer("created_by").notNull().references(() => users.id),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
});

export const orderStages = pgTable(
  "order_stages",
  {
    id: serial("id").primaryKey(),
    orderId: integer("order_id")
      .notNull()
      .references(() => productionOrders.id, { onDelete: "cascade" }),
    seq: integer("seq").notNull(),
    name: text("name").notNull(),
    requiresReadings: boolean("requires_readings").notNull().default(false),
    status: text("status", { enum: ["pending", "in_progress", "completed", "skipped"] })
      .notNull()
      .default("pending"),
    startedAt: text("started_at"),
    completedAt: text("completed_at"),
    doneBy: integer("done_by").references(() => users.id),
    notes: text("notes"),
  },
  (t) => [uniqueIndex("os_order_seq").on(t.orderId, t.seq)]
);

export const stageReadings = pgTable(
  "stage_readings",
  {
    id: serial("id").primaryKey(),
    orderStageId: integer("order_stage_id")
      .notNull()
      .references(() => orderStages.id, { onDelete: "cascade" }),
    parameter: text("parameter", {
      enum: ["temperature", "moisture", "ph", "turning", "other"],
    }).notNull(),
    value: doublePrecision("value").notNull(),
    unit: text("unit"), // °C, %, pH, count
    notes: text("notes"),
    // Manually flagged by whoever records the reading — no threshold config
    // exists on workflow stages yet, so this isn't automatic.
    isDeviation: boolean("is_deviation").notNull().default(false),
    // Which specific bed this reading was taken from, when the order has
    // beds assigned (an order can span multiple beds with different
    // conditions). Null for orders with no bed assignment.
    bedId: integer("bed_id").references(() => beds.id),
    recordedBy: integer("recorded_by").notNull().references(() => users.id),
    recordedAt: timestamp("recorded_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
  },
  (t) => [index("sr_stage").on(t.orderStageId), index("sr_bed").on(t.bedId)]
);

// Which beds a production order occupies. A bed is "occupied" while its
// order is in_progress; completing or cancelling the order frees it.
export const orderBeds = pgTable(
  "order_beds",
  {
    id: serial("id").primaryKey(),
    orderId: integer("order_id")
      .notNull()
      .references(() => productionOrders.id, { onDelete: "cascade" }),
    bedId: integer("bed_id").notNull().references(() => beds.id),
    // When this specific bed joined the order — may be later than the
    // order's own start if a bed is added mid-run. Drives "days in bed".
    assignedAt: timestamp("assigned_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("ob_order_bed").on(t.orderId, t.bedId), index("ob_bed").on(t.bedId)]
);

// Rolling maintenance log for occupied beds: watering (7d), turning (10d),
// bio-enzyme application (15d). Scoped to orderBedId (a specific bed's
// occupancy of a specific order), not bare bedId, so history doesn't blend
// if the same physical bed is reused by a later, different order.
// order_beds.assignedAt is already the "windrow formation" anchor date —
// due dates are computed on read (see getBedLayout), not stored here.
export const bedMaintenanceLog = pgTable(
  "bed_maintenance_log",
  {
    id: serial("id").primaryKey(),
    orderBedId: integer("order_bed_id")
      .notNull()
      .references(() => orderBeds.id, { onDelete: "cascade" }),
    taskType: text("task_type", { enum: ["watering", "turning", "bio_enzyme"] }).notNull(),
    // Only set for taskType = "bio_enzyme": the raw_material item applied
    // and qty deducted from stock (picked via an item selector rather than
    // a hardcoded item id, so a rename doesn't silently break this).
    itemId: integer("item_id").references(() => items.id),
    qtyApplied: doublePrecision("qty_applied"),
    notes: text("notes"),
    performedBy: integer("performed_by").notNull().references(() => users.id),
    performedAt: timestamp("performed_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
  },
  (t) => [
    index("bml_order_bed").on(t.orderBedId),
    index("bml_task").on(t.orderBedId, t.taskType),
  ]
);

// ---------- Procurement ----------

export const purchaseOrders = pgTable("purchase_orders", {
  id: serial("id").primaryKey(),
  poNo: text("po_no").notNull().unique(), // PUR-YYMM-### (production orders already own "PO-")
  vendorId: integer("vendor_id").notNull().references(() => vendors.id),
  status: text("status", {
    enum: ["draft", "approved", "partially_received", "closed", "cancelled"],
  })
    .notNull()
    .default("draft"),
  expectedDeliveryDate: text("expected_delivery_date"),
  remarks: text("remarks"),
  createdBy: integer("created_by").notNull().references(() => users.id),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
  approvedBy: integer("approved_by").references(() => users.id),
  approvedAt: text("approved_at"),
});

export const purchaseOrderLines = pgTable(
  "purchase_order_lines",
  {
    id: serial("id").primaryKey(),
    poId: integer("po_id").notNull().references(() => purchaseOrders.id),
    itemId: integer("item_id").notNull().references(() => items.id),
    qty: doublePrecision("qty").notNull(),
    uom: text("uom", { enum: ["kg", "ton", "bag", "litre", "nos", "tractor", "roll"] }).notNull(),
    rate: doublePrecision("rate").notNull(),
    // Running fulfillment total, updated by createGoodsReceipt — also doubles
    // as the source for "last rate paid" lookups (a line IS a rate data point).
    receivedQty: doublePrecision("received_qty").notNull().default(0),
  },
  (t) => [index("pol_po").on(t.poId), index("pol_item").on(t.itemId)]
);

// ---------- Traceability ----------

export const lots = pgTable("lots", {
  id: serial("id").primaryKey(),
  lotNo: text("lot_no").notNull().unique(), // LOT-YYMM-###
  itemId: integer("item_id").notNull().references(() => items.id),
  supplierName: text("supplier_name").notNull(),
  // Optional link to the vendor master / purchase order this receipt
  // fulfilled — null for ad-hoc receipts, which keep working exactly as
  // before via the supplierName text column above.
  vendorId: integer("vendor_id").references(() => vendors.id),
  poId: integer("po_id").references(() => purchaseOrders.id),
  poLineId: integer("po_line_id").references(() => purchaseOrderLines.id),
  receivedQty: doublePrecision("received_qty").notNull(),
  uom: text("uom", { enum: ["kg", "ton", "bag", "litre", "nos", "tractor", "roll"] }).notNull(),
  receivedDate: text("received_date").notNull(),
  vehicleNo: text("vehicle_no"),
  remarks: text("remarks"),
  // Cost per unit at receipt — copied from the PO line's rate when linked,
  // or entered directly for ad-hoc receipts. Null means no cost was ever
  // recorded for this lot (e.g. an ad-hoc receipt where the rate was left
  // blank); batch costing must treat that as "unknown," not zero.
  rate: doublePrecision("rate"),
  createdBy: integer("created_by").notNull().references(() => users.id),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
  // Set when a wrong receipt is voided (admin, only while nothing has moved
  // out of the lot). The lot row is kept for history; its stock is reversed
  // by a goods_receipt_void ledger entry.
  voidedAt: timestamp("voided_at", { withTimezone: true, mode: "string" }),
  voidedBy: integer("voided_by").references(() => users.id),
  voidReason: text("void_reason"),
  // Incoming inspection — recorded after receipt, not blocking it. Only a
  // "rejected" result excludes this lot from production FIFO issue.
  qcStatus: text("qc_status", { enum: ["pending", "accepted", "rejected"] })
    .notNull()
    .default("pending"),
  moisturePct: doublePrecision("moisture_pct"),
  foreignMatterPct: doublePrecision("foreign_matter_pct"),
  odour: text("odour", { enum: ["normal", "off"] }),
  visualCondition: text("visual_condition", { enum: ["good", "fair", "poor"] }),
  inspectionRemarks: text("inspection_remarks"),
  inspectedBy: integer("inspected_by").references(() => users.id),
  inspectedAt: text("inspected_at"),
});

export const batches = pgTable("batches", {
  id: serial("id").primaryKey(),
  batchNo: text("batch_no").notNull().unique(), // UV-{CODE}-{YYMMDD}-##
  orderId: integer("order_id").notNull().references(() => productionOrders.id),
  productId: integer("product_id").notNull().references(() => products.id),
  mfgDate: text("mfg_date").notNull(),
  expiryDate: text("expiry_date").notNull(),
  qtyProduced: doublePrecision("qty_produced").notNull(),
  uom: text("uom", { enum: ["kg", "ton", "bag", "litre", "nos", "tractor", "roll"] }).notNull(),
  expectedQty: doublePrecision("expected_qty").notNull(),
  yieldPct: doublePrecision("yield_pct").notNull(),
  warehouseId: integer("warehouse_id").notNull().references(() => warehouses.id),
  qcStatus: text("qc_status", {
    enum: ["pending", "sample_collected", "testing", "released", "hold"],
  })
    .notNull()
    .default("pending"),
  dispatchStatus: text("dispatch_status", { enum: ["in_stock", "partial", "dispatched"] })
    .notNull()
    .default("in_stock"),
  // Manual lump-sum entries at Complete Order time — not derived/traced like
  // material cost, just recorded. Null means not entered, not zero cost.
  laborCost: doublePrecision("labor_cost"),
  overheadCost: doublePrecision("overhead_cost"),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
});

// One row per dispatch (Mark Dispatched): who took it where, under which
// challan / invoice. The stock movement itself is the dispatch_out ledger
// entry; this table only adds the paperwork the ledger has no columns for.
export const batchDispatches = pgTable(
  "batch_dispatches",
  {
    id: serial("id").primaryKey(),
    batchId: integer("batch_id")
      .notNull()
      .references(() => batches.id),
    qty: doublePrecision("qty").notNull(),
    uom: text("uom", { enum: ["kg", "ton", "bag", "litre", "nos", "tractor", "roll"] }).notNull(),
    vehicleNo: text("vehicle_no"),
    referenceNo: text("reference_no"), // challan / invoice no. from the sales side
    remarks: text("remarks"),
    createdBy: integer("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
  },
  (t) => [index("bd_batch").on(t.batchId)]
);

export const batchInputs = pgTable(
  "batch_inputs",
  {
    id: serial("id").primaryKey(),
    batchId: integer("batch_id").notNull().references(() => batches.id, { onDelete: "cascade" }),
    lotId: integer("lot_id").notNull().references(() => lots.id),
    itemId: integer("item_id").notNull().references(() => items.id),
    qtyConsumed: doublePrecision("qty_consumed").notNull(),
    uom: text("uom", { enum: ["kg", "ton", "bag", "litre", "nos", "tractor", "roll"] }).notNull(),
  },
  (t) => [index("bi_batch").on(t.batchId), index("bi_lot").on(t.lotId)]
);

// Finished-product testing. Flexible parameter/value rows (matches
// stage_readings), since a batch test covers many disparate parameters.
export const batchTestResults = pgTable(
  "batch_test_results",
  {
    id: serial("id").primaryKey(),
    batchId: integer("batch_id")
      .notNull()
      .references(() => batches.id, { onDelete: "cascade" }),
    parameter: text("parameter", {
      enum: [
        "moisture",
        "organic_carbon",
        "nitrogen",
        "phosphorus",
        "potassium",
        "cn_ratio",
        "ph",
        "ec",
        "bulk_density",
        "particle_size",
        "appearance",
        "odour",
        "other",
      ],
    }).notNull(),
    value: doublePrecision("value"),
    textValue: text("text_value"), // for qualitative params like appearance/odour
    unit: text("unit"),
    recordedBy: integer("recorded_by").notNull().references(() => users.id),
    recordedAt: timestamp("recorded_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
  },
  (t) => [index("btr_batch").on(t.batchId)]
);

// Corrective and Preventive Action — typically triggered by a QC failure,
// but standalone (issue with no linked batch/lot) is also valid.
export const capas = pgTable("capas", {
  id: serial("id").primaryKey(),
  capaNo: text("capa_no").notNull().unique(), // CAPA-YYMM-###
  issue: text("issue").notNull(),
  rootCause: text("root_cause"),
  correctiveAction: text("corrective_action"),
  preventiveAction: text("preventive_action"),
  responsibleUserId: integer("responsible_user_id").references(() => users.id),
  deadline: text("deadline"),
  status: text("status", { enum: ["open", "in_progress", "verification", "closed"] })
    .notNull()
    .default("open"),
  linkedBatchId: integer("linked_batch_id").references(() => batches.id),
  linkedLotId: integer("linked_lot_id").references(() => lots.id),
  verificationNotes: text("verification_notes"),
  createdBy: integer("created_by").notNull().references(() => users.id),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
  closedAt: text("closed_at"),
});

// Warehouse-to-warehouse stock movement. Not QC-gated (a location change,
// not a dispatch) — the identity of the actual movement lives in
// inventory_transactions rows (ref_type="transfer", ref_id=this.id), since a
// raw-material transfer can span multiple FIFO lots.
export const transfers = pgTable("transfers", {
  id: serial("id").primaryKey(),
  transferNo: text("transfer_no").notNull().unique(), // TRF-YYMM-###
  itemId: integer("item_id").notNull().references(() => items.id),
  batchId: integer("batch_id").references(() => batches.id), // required for finished_good items
  qty: doublePrecision("qty").notNull(),
  uom: text("uom", { enum: ["kg", "ton", "bag", "litre", "nos", "tractor", "roll"] }).notNull(),
  fromWarehouseId: integer("from_warehouse_id").notNull().references(() => warehouses.id),
  toWarehouseId: integer("to_warehouse_id").notNull().references(() => warehouses.id),
  fromZoneId: integer("from_zone_id").references(() => warehouseZones.id),
  toZoneId: integer("to_zone_id").references(() => warehouseZones.id),
  remarks: text("remarks"),
  createdBy: integer("created_by").notNull().references(() => users.id),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
});

// ---------- Inventory ----------

export const inventoryTransactions = pgTable(
  "inventory_transactions",
  {
    id: serial("id").primaryKey(),
    type: text("type", {
      enum: [
        "goods_receipt",
        "goods_receipt_void",
        "issue_to_production",
        "return_from_production",
        "issue_to_bed_maintenance",
        "production_output",
        "adjustment",
        "transfer_out",
        "transfer_in",
        "dispatch_out",
      ],
    }).notNull(),
    itemId: integer("item_id").notNull().references(() => items.id),
    warehouseId: integer("warehouse_id").notNull().references(() => warehouses.id),
    zoneId: integer("zone_id").references(() => warehouseZones.id),
    lotId: integer("lot_id").references(() => lots.id),
    batchId: integer("batch_id").references(() => batches.id),
    qty: doublePrecision("qty").notNull(), // signed: + in, - out
    uom: text("uom", { enum: ["kg", "ton", "bag", "litre", "nos", "tractor", "roll"] }).notNull(),
    refType: text("ref_type"), // e.g. "production_order", "lot", "manual", "transfer"
    refId: integer("ref_id"),
    reason: text("reason"), // required for adjustments
    createdBy: integer("created_by").notNull().references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
  },
  (t) => [
    index("it_item_wh").on(t.itemId, t.warehouseId),
    index("it_type").on(t.type),
    index("it_created").on(t.createdAt),
  ]
);

export const stockBalances = pgTable(
  "stock_balances",
  {
    id: serial("id").primaryKey(),
    itemId: integer("item_id").notNull().references(() => items.id),
    warehouseId: integer("warehouse_id").notNull().references(() => warehouses.id),
    zoneId: integer("zone_id").references(() => warehouseZones.id),
    lotId: integer("lot_id").references(() => lots.id),
    batchId: integer("batch_id").references(() => batches.id),
    qty: doublePrecision("qty").notNull().default(0),
    uom: text("uom", { enum: ["kg", "ton", "bag", "litre", "nos", "tractor", "roll"] }).notNull(),
  },
  (t) => [
    uniqueIndex("sb_unique").on(t.itemId, t.warehouseId, t.zoneId, t.lotId, t.batchId),
    index("sb_item").on(t.itemId),
  ]
);

export const auditLog = pgTable(
  "audit_log",
  {
    id: serial("id").primaryKey(),
    actorId: integer("actor_id").notNull().references(() => users.id),
    action: text("action").notNull(), // e.g. "production_order.start"
    entity: text("entity").notNull(), // table name
    entityId: integer("entity_id"),
    before: text("before"), // JSON
    after: text("after"), // JSON
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
  },
  (t) => [index("al_entity").on(t.entity, t.entityId), index("al_created").on(t.createdAt)]
);

// ---------- CRM integration ----------

// Sales-handoff staging row created from an accepted crm."Order" (see
// src/lib/production-handoff.ts, called from the quotation-accept paths).
// Deliberately NOT a real production_orders row — createProductionOrder()
// requires formula/template/warehouse/supervisor/shift that a sales order
// can't supply. A supervisor reviews this and converts it via the
// existing, unmodified create-order flow.
//
// Unification roadmap: this used to be populated by an external
// "integration service" POSTing to /api/integration/production-requests
// (deleted — see AGENTS.md's standing rules) with denormalized
// crmQuotationId/crmQuotationNumber/crmCustomerId/crmCustomerName/
// crmCustomerNumber text columns, because CRM's database was a separate
// system reachable only over that relay. Now that crm."Order" lives in
// this same database (Phase 2), crmOrderId is a real link — quotation
// number and customer name are read through it (production/queries.ts),
// not copied here.
export const productionRequests = pgTable("production_requests", {
  id: serial("id").primaryKey(),
  productId: integer("product_id").notNull().references(() => products.id),
  requestedQty: doublePrecision("requested_qty").notNull(),
  uom: text("uom", { enum: ["kg", "ton", "bag", "litre", "nos", "tractor", "roll"] }).notNull(),
  crmOrderId: text("crm_order_id").notNull(),
  status: text("status", { enum: ["pending", "converted", "dismissed"] }).notNull().default("pending"),
  convertedOrderId: integer("converted_order_id").references(() => productionOrders.id),
  dismissedReason: text("dismissed_reason"),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
});

// ---------- HR (unification roadmap Phase 1 — ported from D:\urvar-hr) ----------

// Id is EMP001-style, generated from the `employee_id_seq` sequence (migration
// 0003) rather than the app — Postgres sequences are race-safe under
// concurrency without the row-lock machinery nextDocNumber() lacks. Kept as
// the same format HR already issued, so existing payslips/contracts still
// reference a real id after migration. aadhaarEnc/panEnc/bankAccountEnc/
// bankIfscEnc are AES-256-GCM ciphertext (src/lib/crypto.ts) — new PII
// entering this database for the first time, encrypted at rest. Only
// hr/queries.ts decrypts them, gated by the admin-only "hr" capability.
export const employees = pgTable("employees", {
  id: text("id")
    .primaryKey()
    .default(sql`'EMP' || lpad(nextval('employee_id_seq')::text, 3, '0')`),
  userId: integer("user_id").references(() => users.id),
  name: text("name").notNull(),
  role: text("role").notNull().default(""),
  weeklyOff: text("weekly_off"), // weekday name, e.g. "Sunday", or null
  basicSalary: doublePrecision("basic_salary").notNull().default(0),
  phone: text("phone").notNull().default(""),
  joinDate: text("join_date").notNull(), // date-only ISO (localDateISO)
  address: text("address").notNull().default(""),
  aadhaarEnc: text("aadhaar_enc"),
  panEnc: text("pan_enc"),
  bankAccountEnc: text("bank_account_enc"),
  bankIfscEnc: text("bank_ifsc_enc"),
  // 'exited' always carries an exit_date (last day employed, date-only ISO);
  // every date-driven rule keys off exit_date, status is the label.
  status: text("status", { enum: ["active", "exited"] }).notNull().default("active"),
  exitDate: text("exit_date"),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
});

// effectiveStatus (queries.ts) is computed on read from this plus leaves and
// holidays — never stored, per the "derived on read" rule. A stored row here
// means someone actively marked that day; an unmarked day falls through to
// the leave/holiday/weekly-off/unmarked precedence at read time.
export const attendance = pgTable(
  "attendance",
  {
    id: serial("id").primaryKey(),
    employeeId: text("employee_id").notNull().references(() => employees.id),
    date: text("date").notNull(), // date-only ISO
    status: text("status", { enum: ["present", "half_day", "absent", "on_leave"] }).notNull(),
    shift: text("shift", { enum: ["morning", "afternoon", "full"] }),
    leaveType: text("leave_type"),
    notes: text("notes").notNull().default(""),
    markedAt: timestamp("marked_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
    markedBy: integer("marked_by").notNull().references(() => users.id),
  },
  (t) => [uniqueIndex("attendance_employee_date").on(t.employeeId, t.date), index("attendance_date").on(t.date)]
);

// status gates pay: only "approved" leaves deduct pay (bug fix — HR's
// original app stored a status but never read it, so a pending leave still
// cut pay there).
export const leaves = pgTable(
  "leaves",
  {
    id: serial("id").primaryKey(),
    employeeId: text("employee_id").notNull().references(() => employees.id),
    startDate: text("start_date").notNull(),
    endDate: text("end_date").notNull(),
    leaveType: text("leave_type").notNull(),
    days: doublePrecision("days").notNull(), // raw, user-editable, not computed
    notes: text("notes").notNull().default(""),
    status: text("status", { enum: ["pending", "approved", "rejected"] }).notNull().default("approved"),
    createdBy: integer("created_by").notNull().references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
  },
  (t) => [index("leaves_employee").on(t.employeeId)]
);

export const holidays = pgTable("holidays", {
  id: serial("id").primaryKey(),
  date: text("date").notNull(),
  name: text("name").notNull(),
});

// Renamed from HR's "payments" to avoid colliding with the accounting
// phase's future receipts/payments tables. A frozen snapshot of one
// employee's one month's salary — editing basicSalary later never
// retroactively changes an already-recorded payment.
export const salaryPayments = pgTable(
  "salary_payments",
  {
    id: serial("id").primaryKey(),
    employeeId: text("employee_id").notNull().references(() => employees.id),
    workMonth: text("work_month").notNull(), // ISO "YYYY-MM"
    paidDate: text("paid_date").notNull(),
    basicSalary: doublePrecision("basic_salary").notNull().default(0),
    leaveDays: doublePrecision("leave_days").notNull().default(0),
    deductions: doublePrecision("deductions").notNull().default(0),
    phoneRecharge: doublePrecision("phone_recharge").notNull().default(0),
    grossSalary: doublePrecision("gross_salary").notNull().default(0),
    netSalary: doublePrecision("net_salary").notNull().default(0), // floored at 0 (bug fix); after advance recovery
    // HR redesign Release 2 (migration 0014): advances deducted from this
    // month's salary — the sum of the salary_advances rows pointing here.
    advanceRecovered: doublePrecision("advance_recovered").notNull().default(0),
    amountPaid: doublePrecision("amount_paid").notNull().default(0),
    balance: doublePrecision("balance").notNull().default(0),
    dueDate: text("due_date"),
    paymentType: text("payment_type", { enum: ["full", "partial"] }).notNull(),
    notes: text("notes").notNull().default(""),
    createdBy: integer("created_by").notNull().references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("salary_payments_employee_month").on(t.employeeId, t.workMonth)]
);

// HR redesign Release 1 (migration 0013): each amount actually handed over
// against a salary_payments row — the first payment and every later "Pay
// balance". salary_payments.amountPaid/balance/paymentType are cached totals
// of the non-voided rows here, refreshed by refreshPaymentTotals() in the
// same atomic() as every write. Mistakes are voided (voidedAt + reason),
// never deleted.
export const salaryPaymentInstalments = pgTable(
  "salary_payment_instalments",
  {
    id: serial("id").primaryKey(),
    paymentId: integer("payment_id").notNull().references(() => salaryPayments.id),
    paidDate: text("paid_date").notNull(), // date-only ISO
    amount: doublePrecision("amount").notNull(),
    mode: text("mode", { enum: ["cash", "bank", "upi", "cheque"] }).notNull().default("cash"),
    reference: text("reference").notNull().default(""),
    notes: text("notes").notNull().default(""),
    // R5 (migration 0016): the crm_journal_entries row that booked this payment; null for pre-R5 rows.
    journalEntryId: text("journal_entry_id"),
    voidedAt: timestamp("voided_at", { withTimezone: true, mode: "string" }),
    voidReason: text("void_reason"),
    createdBy: integer("created_by").notNull().references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
  },
  (t) => [index("spi_payment").on(t.paymentId), index("spi_paid_date").on(t.paidDate)]
);

// HR redesign Release 2 (migration 0014): money given to an employee ahead of
// salary. Open while recoveredPaymentId is null; recordSalary() deducts the
// chosen open advances from that month's salary and points them at the
// salary record (salary_payments.advanceRecovered = their sum). A recovered
// advance can't be voided; deleting the salary record releases it again.
export const salaryAdvances = pgTable(
  "salary_advances",
  {
    id: serial("id").primaryKey(),
    employeeId: text("employee_id").notNull().references(() => employees.id),
    givenDate: text("given_date").notNull(), // date-only ISO
    amount: doublePrecision("amount").notNull(),
    mode: text("mode", { enum: ["cash", "bank", "upi", "cheque"] }).notNull().default("cash"),
    reference: text("reference").notNull().default(""),
    notes: text("notes").notNull().default(""),
    recoveredPaymentId: integer("recovered_payment_id").references(() => salaryPayments.id),
    // R5 (migration 0016): the crm_journal_entries row that booked this advance; null for pre-R5 rows.
    journalEntryId: text("journal_entry_id"),
    voidedAt: timestamp("voided_at", { withTimezone: true, mode: "string" }),
    voidReason: text("void_reason"),
    createdBy: integer("created_by").notNull().references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
  },
  (t) => [index("sa_employee").on(t.employeeId), index("sa_recovered_payment").on(t.recoveredPaymentId), index("sa_given_date").on(t.givenDate)]
);

// Singleton row (id is always `true`); see migration 0003 for the CHECK(id)
// constraint. paydayOfNextMonth is deliberately not a column — HR's original
// app stored it but computeSalary() always hardcoded day 7, so carrying the
// dead setting forward would be misleading.
export const hrSettings = pgTable("hr_settings", {
  id: boolean("id").primaryKey().default(true),
  companyName: text("company_name").notNull().default("Urvar Natural Pvt Ltd"),
  companyAddress: text("company_address").notNull().default(""),
  signatoryName: text("signatory_name").notNull().default(""),
  signatoryTitle: text("signatory_title").notNull().default(""),
  perDayDenominator: integer("per_day_denominator").notNull().default(26),
  // Days after a partial payment's first instalment that the rest falls due
  // (was a hardcoded 3 in the ported app). Migration 0013.
  balanceDueDays: integer("balance_due_days").notNull().default(3),
  shifts: jsonb("shifts")
    .notNull()
    .default(
      sql`'{"morning":{"start":"08:30","end":"12:00","hours":3.5},"afternoon":{"start":"14:30","end":"17:00","hours":2.5},"full":{"start":"08:30","end":"17:00","hours":6}}'::jsonb`
    ),
});
