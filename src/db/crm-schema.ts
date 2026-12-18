// Read/write access to the former CRM tables, now declared in `public` with
// ERP's own snake_case convention and plain `text(col, { enum: [...] })`
// columns instead of Prisma's quoted PascalCase names / native Postgres enum
// types (unification roadmap Phase 6 — the rename migration this schema
// matches is src/db/migrations/0011_phase6_crm_schema_rename.sql). Every
// exported identifier (crmUsers, crmLeadSource, ...) and every TS property
// name is unchanged from the pre-rename file on purpose, so none of this
// file's 50+ consumers needed to change — only the underlying SQL table/
// column name strings moved. `crmPaymentMethod` and friends are now plain
// `as const` tuples, not Postgres enums, so `.enumValues` no longer exists on
// them (see src/lib/accounting/transaction-reports.ts).
//
// NOT YET LIVE: this file matches what the database will look like AFTER
// migration 0011 is actually applied, which depends on CRM being retired
// first (see AGENTS.md's Phase 6 section and the migration file's header).
// Swapping this file in without running 0011 against the same database
// first will break every query here with "relation does not exist".
//
// Deliberately a separate file from schema.ts (which stays "all of ERP's own
// tables, single file" per the repo map) — this one is the ported-CRM-tables
// file. Only tables ERP code actually reads or writes are declared here;
// this is not a full mirror of CRM's original schema.
import { pgTable, text, integer, boolean, timestamp, numeric, jsonb, doublePrecision } from "drizzle-orm/pg-core";


export const crmLeadSource = [
  "WEBSITE", "META_ADS", "GOOGLE_ADS", "TRADE_SHOW", "REFERRAL", "DISTRIBUTOR",
  "DIRECT_CALL", "WHATSAPP", "ORGANIC_SEARCH", "GOVERNMENT_TENDER", "OTHER",
] as const;
export const crmLeadStatus = [
  "NEW", "CONTACTED", "INTERESTED", "FOLLOW_UP", "QUOTATION_SENT", "NEGOTIATION", "WON", "LOST",
] as const;
export const crmCustomerType = [
  "B2C_FARMER", "B2B_RETAILER", "B2B_DEALER", "B2B_DISTRIBUTOR", "AGRI_INPUT_SHOP",
  "FPO_COOPERATIVE", "NGO", "GOVERNMENT", "CORPORATE_FARM", "PLANTATION",
] as const;
export const crmPipelineStage = [
  "NEW_LEAD", "FIRST_CONTACT", "REQUIREMENT_GATHERING", "PRODUCT_DISCUSSION", "SAMPLE_SENT",
  "QUOTATION_SENT", "NEGOTIATION", "ORDER_RECEIVED", "WON", "LOST",
] as const;
export const crmActivityType = [
  "NOTE", "STATUS_CHANGE", "STAGE_CHANGE", "CALL_LOGGED", "FOLLOWUP_LOGGED", "FOLLOWUP_COMPLETED",
  "TASK_CREATED", "QUOTATION_CREATED", "QUOTATION_SENT", "LEAD_ASSIGNED", "LEAD_CONVERTED",
  "FILE_ATTACHED", "EMAIL_SENT", "WHATSAPP_SENT",
] as const;
export const crmTaskPriority = ["LOW", "MEDIUM", "HIGH"] as const;
export const crmFollowUpStatus = ["PENDING", "COMPLETED", "RESCHEDULED", "CANCELLED"] as const;
export const crmTaskStatus = ["OPEN", "IN_PROGRESS", "DONE", "CANCELLED"] as const;
export const crmNotificationType = [
  "FOLLOWUP_DUE", "LEAD_ASSIGNED", "QUOTATION_RESPONSE", "TASK_ASSIGNED", "TASK_DUE", "STAGE_CHANGE", "GENERAL",
] as const;
export const crmNotificationChannel = ["IN_APP", "EMAIL", "WHATSAPP"] as const;
export const crmDealerTier = ["GOLD", "SILVER", "BRONZE"] as const;
export const crmProductCategory = [
  "VERMICOMPOST", "PROM", "HUMIC_ACID", "ORGANIC_FERTILIZER", "MICRONUTRIENT",
  "SOIL_CONDITIONER", "BIO_FERTILIZER", "CROP_NUTRITION",
] as const;
export const crmQuotationStatus = ["DRAFT", "SENT", "ACCEPTED", "REJECTED", "EXPIRED"] as const;
export const crmOrderStatus = ["CONFIRMED", "DELIVERED", "CANCELLED"] as const;
export const crmPaymentStatus = ["PENDING", "PARTIAL", "PAID"] as const;

// Minimal projection of crm."User" — just enough to show/attribute a name.
// ERP's own `users.crm_user_id` (Phase 3a) is how an ERP login maps to a row
// here; this table itself is still owned by CRM, not merged into ERP users.
export const crmUsers = pgTable("crm_users", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull(),
});

export const crmCustomers = pgTable("crm_customers", {
  id: text("id").primaryKey(),
  customerNumber: text("customer_number").notNull(),
  name: text("name").notNull(),
  companyName: text("company_name"),
  contactPerson: text("contact_person"),
  customerType: text("customer_type", { enum: crmCustomerType }).notNull(),
  phone: text("phone").notNull(),
  whatsapp: text("whatsapp"),
  altPhone: text("alt_phone"),
  email: text("email"),
  state: text("state").notNull(),
  district: text("district").notNull(),
  pincode: text("pincode"),
  address: text("address"),
  gstNumber: text("gst_number"),
  panNumber: text("pan_number"),
  creditLimit: numeric("credit_limit", { precision: 12, scale: 2 }),
  outstandingAmount: numeric("outstanding_amount", { precision: 12, scale: 2 }).notNull(),
  annualPurchase: numeric("annual_purchase", { precision: 12, scale: 2 }),
  dealerTier: text("dealer_tier", { enum: crmDealerTier }),
  territoryAssigned: text("territory_assigned"),
  annualTargetValue: numeric("annual_target_value", { precision: 12, scale: 2 }),
  assignedToId: text("assigned_to_id"),
  sourceLeadId: text("source_lead_id"),
  isActive: boolean("is_active").notNull(),
  createdAt: timestamp("created_at", { mode: "string" }).notNull(),
  updatedAt: timestamp("updated_at", { mode: "string" }).notNull(),
  latitude: doublePrecision("latitude"),
  longitude: doublePrecision("longitude"),
  deletedAt: timestamp("deleted_at", { mode: "string" }),
  // Phase 5 — a rep's explicit language choice, read by the voice agent's
  // TTS language resolution ahead of the state-based guess. Confirmed live
  // via information_schema introspection, 2026-12-17.
  preferredLanguage: text("preferred_language"),
});

export const crmLeads = pgTable("crm_leads", {
  id: text("id").primaryKey(),
  leadNumber: text("lead_number").notNull(),
  name: text("name").notNull(),
  companyName: text("company_name"),
  contactPerson: text("contact_person"),
  phone: text("phone").notNull(),
  whatsapp: text("whatsapp"),
  altPhone: text("alt_phone"),
  email: text("email"),
  state: text("state").notNull(),
  district: text("district").notNull(),
  pincode: text("pincode"),
  address: text("address"),
  source: text("source", { enum: crmLeadSource }).notNull(),
  status: text("status", { enum: crmLeadStatus }).notNull(),
  customerType: text("customer_type", { enum: crmCustomerType }).notNull(),
  interestedProducts: text("interested_products"),
  expectedQuantity: text("expected_quantity"),
  expectedMonthlyValue: numeric("expected_monthly_value", { precision: 12, scale: 2 }),
  estimatedValue: numeric("estimated_value", { precision: 12, scale: 2 }),
  cropInterest: text("crop_interest"),
  isGovernmentTender: boolean("is_government_tender").notNull(),
  remarks: text("remarks"),
  lostReason: text("lost_reason"),
  doNotCall: boolean("do_not_call").notNull(),
  doNotCallReason: text("do_not_call_reason"),
  assignedToId: text("assigned_to_id"),
  convertedAt: timestamp("converted_at", { mode: "string" }),
  deletedAt: timestamp("deleted_at", { mode: "string" }),
  createdAt: timestamp("created_at", { mode: "string" }).notNull(),
  updatedAt: timestamp("updated_at", { mode: "string" }).notNull(),
  // Phase 5 — see crmCustomers.preferredLanguage above; same rep-set,
  // never-AI-overwritten field, confirmed live the same way.
  preferredLanguage: text("preferred_language"),
});

export const crmPipelines = pgTable("crm_pipelines", {
  id: text("id").primaryKey(),
  leadId: text("lead_id").notNull().unique(),
  stage: text("stage", { enum: crmPipelineStage }).notNull(),
  enteredStageAt: timestamp("entered_stage_at", { mode: "string" }).notNull(),
  expectedCloseDate: timestamp("expected_close_date", { mode: "string" }),
  probability: integer("probability"),
  createdAt: timestamp("created_at", { mode: "string" }).notNull(),
  updatedAt: timestamp("updated_at", { mode: "string" }).notNull(),
});

export const crmPipelineStageHistory = pgTable("crm_pipeline_stage_history", {
  id: text("id").primaryKey(),
  pipelineId: text("pipeline_id").notNull(),
  fromStage: text("from_stage", { enum: crmPipelineStage }),
  toStage: text("to_stage", { enum: crmPipelineStage }).notNull(),
  movedById: text("moved_by_id").notNull(),
  movedAt: timestamp("moved_at", { mode: "string" }).notNull(),
});

export const crmLeadActivities = pgTable("crm_lead_activities", {
  id: text("id").primaryKey(),
  leadId: text("lead_id").notNull(),
  type: text("type", { enum: crmActivityType }).notNull(),
  description: text("description").notNull(),
  metadata: jsonb("metadata"),
  createdById: text("created_by_id").notNull(),
  createdAt: timestamp("created_at", { mode: "string" }).notNull(),
});

export const crmFollowUps = pgTable("crm_follow_ups", {
  id: text("id").primaryKey(),
  leadId: text("lead_id"),
  customerId: text("customer_id"),
  assignedToId: text("assigned_to_id").notNull(),
  dueAt: timestamp("due_at", { mode: "string" }).notNull(),
  priority: text("priority", { enum: crmTaskPriority }).notNull(),
  status: text("status", { enum: crmFollowUpStatus }).notNull(),
  notes: text("notes"),
  completedAt: timestamp("completed_at", { mode: "string" }),
  // Fire-once guard for the Phase 3e reminder cron (reminder-cron.ts) —
  // confirmed already present on the live crm."FollowUp" table (CRM's own
  // reminder-cron already relies on it), just not previously declared here
  // since nothing in ERP read/wrote it before this release.
  reminderSentAt: timestamp("reminder_sent_at", { mode: "string" }),
  createdAt: timestamp("created_at", { mode: "string" }).notNull(),
  updatedAt: timestamp("updated_at", { mode: "string" }).notNull(),
});

export const crmTasks = pgTable("crm_tasks", {
  id: text("id").primaryKey(),
  title: text("title").notNull(),
  description: text("description"),
  assignedToId: text("assigned_to_id").notNull(),
  assignedById: text("assigned_by_id").notNull(),
  relatedLeadId: text("related_lead_id"),
  relatedCustomerId: text("related_customer_id"),
  dueAt: timestamp("due_at", { mode: "string" }),
  priority: text("priority", { enum: crmTaskPriority }).notNull(),
  status: text("status", { enum: crmTaskStatus }).notNull(),
  completedAt: timestamp("completed_at", { mode: "string" }),
  // Same fire-once guard as crmFollowUps.reminderSentAt above.
  reminderSentAt: timestamp("reminder_sent_at", { mode: "string" }),
  createdAt: timestamp("created_at", { mode: "string" }).notNull(),
  updatedAt: timestamp("updated_at", { mode: "string" }).notNull(),
});

export const crmNotifications = pgTable("crm_notifications", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  type: text("type", { enum: crmNotificationType }).notNull(),
  channel: text("channel", { enum: crmNotificationChannel }).notNull(),
  title: text("title").notNull(),
  body: text("body"),
  relatedLeadId: text("related_lead_id"),
  relatedCustomerId: text("related_customer_id"),
  isRead: boolean("is_read").notNull(),
  createdAt: timestamp("created_at", { mode: "string" }).notNull(),
});

// Minimal projection of crm."Product" — CRM's SKU-level catalog (price/GST/
// pack size), distinct from ERP's own coarser `public.products` (Phase 3a
// links the two one-way via this table's nullable productId, read by
// production-handoff.ts's createProductionRequestsFromOrder() — a live
// quotation-accept path, not mirrored elsewhere since nothing else in the
// quotation/order flow needs to read it back).
//
// KNOWN LIVE BUG, found while porting Phase 4b tests (2026-12-12): a direct
// psql check of production (urvar_erp_dev) shows crm."Product" has NO
// "productId" column — scripts/phase3a-link-products.mjs, which adds it,
// was apparently never actually run there. Every SELECT through this Drizzle
// table (which always lists every declared column) therefore currently
// fails against production with "column productId does not exist",
// including createProductionRequestsFromOrder's join — i.e. every quotation
// acceptance. Left declared as-is here because removing it only hides the
// mismatch from Drizzle while leaving production-handoff.ts broken; the
// real fix is to actually run that migration against production, which is
// outside a test-porting task's scope to do unilaterally. Flagged for the
// orchestrating session/user instead. The scratch test clone needed the
// same ALTER applied by hand so tests reflect the schema this file (and
// production-handoff.ts) already assume.
export const crmProducts = pgTable("crm_products", {
  id: text("id").primaryKey(),
  sku: text("sku").notNull(),
  name: text("name").notNull(),
  category: text("category", { enum: crmProductCategory }).notNull(),
  // Phase 4b: invoicing.ts's prepareLine() needs this to resolve a verified
  // TaxRate. Nullable on the live row — a product without one cannot be
  // invoiced until an accountant fills it in (see tax.ts's refusal-to-guess
  // rule), not defaulted here.
  hsnCode: text("hsn_code"),
  unit: text("unit").notNull(),
  mrp: numeric("mrp", { precision: 12, scale: 2 }).notNull(),
  dealerPrice: numeric("dealer_price", { precision: 12, scale: 2 }),
  distributorPrice: numeric("distributor_price", { precision: 12, scale: 2 }),
  gstPercent: numeric("gst_percent", { precision: 5, scale: 2 }).notNull(),
  isActive: boolean("is_active").notNull(),
  description: text("description"),
  packSize: text("pack_size"),
  // Phase 5 — agronomy facts the AI voice agent needs to hold a real
  // conversation with a farmer. All nullable, all authored by Urvar's own
  // agronomist; an unfilled field makes the agent say it will confirm and
  // call back rather than invent a dosage. Confirmed already live via
  // information_schema introspection, 2026-12-17.
  targetCrops: text("target_crops"),
  problemSolved: text("problem_solved"),
  dosage: text("dosage"),
  applicationMethod: text("application_method"),
  nutrientContent: text("nutrient_content"),
  benefits: text("benefits"),
  objectionNotes: text("objection_notes"),
  availability: text("availability"),
  // Phase 3a (scripts/phase3a-link-products.mjs): nullable FK to this
  // SKU's ERP public.products row (one ERP product -> many CRM SKUs). Null
  // for any CRM SKU not yet mapped by hand.
  productId: integer("product_id"),
  // Prisma's @updatedAt — set in the app, not the database (no DB default),
  // same two-id-space-style caveat as everywhere else in this file: any
  // insert from ERP code must supply it explicitly. createdAt does have a
  // DB default (CURRENT_TIMESTAMP) but is declared too, for the same reason
  // every other table here declares both explicitly.
  createdAt: timestamp("created_at", { mode: "string" }).notNull(),
  updatedAt: timestamp("updated_at", { mode: "string" }).notNull(),
});

export const crmQuotations = pgTable("crm_quotations", {
  id: text("id").primaryKey(),
  quotationNumber: text("quotation_number").notNull(),
  leadId: text("lead_id"),
  customerId: text("customer_id"),
  createdById: text("created_by_id").notNull(),
  status: text("status", { enum: crmQuotationStatus }).notNull(),
  validUntil: timestamp("valid_until", { mode: "string" }),
  subtotal: numeric("subtotal", { precision: 14, scale: 2 }).notNull(),
  discountPercent: numeric("discount_percent", { precision: 5, scale: 2 }).notNull(),
  discountAmount: numeric("discount_amount", { precision: 14, scale: 2 }).notNull(),
  freightAmount: numeric("freight_amount", { precision: 12, scale: 2 }).notNull(),
  taxAmount: numeric("tax_amount", { precision: 14, scale: 2 }).notNull(),
  totalAmount: numeric("total_amount", { precision: 14, scale: 2 }).notNull(),
  termsAndConditions: text("terms_and_conditions"),
  notes: text("notes"),
  sentAt: timestamp("sent_at", { mode: "string" }),
  respondedAt: timestamp("responded_at", { mode: "string" }),
  // Phase 6 of CRM's own sales-funnel roadmap: an unguessable bearer token
  // minted when a quotation first moves to SENT, letting the customer
  // accept it via an emailed link (/api/quotations/accept/[token]) with no
  // session. Nullable because DRAFT quotations have none yet.
  acceptToken: text("accept_token"),
  createdAt: timestamp("created_at", { mode: "string" }).notNull(),
  updatedAt: timestamp("updated_at", { mode: "string" }).notNull(),
});

export const crmQuotationItems = pgTable("crm_quotation_items", {
  id: text("id").primaryKey(),
  quotationId: text("quotation_id").notNull(),
  productId: text("product_id").notNull(),
  description: text("description"),
  quantity: numeric("quantity", { precision: 12, scale: 2 }).notNull(),
  unitPrice: numeric("unit_price", { precision: 12, scale: 2 }).notNull(),
  discountPercent: numeric("discount_percent", { precision: 5, scale: 2 }).notNull(),
  lineTotal: numeric("line_total", { precision: 14, scale: 2 }).notNull(),
});

export const crmOrders = pgTable("crm_orders", {
  id: text("id").primaryKey(),
  orderNumber: text("order_number").notNull(),
  quotationId: text("quotation_id"),
  customerId: text("customer_id").notNull(),
  leadId: text("lead_id"),
  totalAmount: numeric("total_amount", { precision: 14, scale: 2 }).notNull(),
  status: text("status", { enum: crmOrderStatus }).notNull(),
  paymentStatus: text("payment_status", { enum: crmPaymentStatus }).notNull(),
  state: text("state").notNull(),
  district: text("district").notNull(),
  orderedAt: timestamp("ordered_at", { mode: "string" }).notNull(),
  deliveredAt: timestamp("delivered_at", { mode: "string" }),
  createdById: text("created_by_id").notNull(),
  createdAt: timestamp("created_at", { mode: "string" }).notNull(),
  updatedAt: timestamp("updated_at", { mode: "string" }).notNull(),
});

export const crmOrderItems = pgTable("crm_order_items", {
  id: text("id").primaryKey(),
  orderId: text("order_id").notNull(),
  productId: text("product_id"),
  description: text("description").notNull(),
  quantity: numeric("quantity", { precision: 12, scale: 2 }).notNull(),
  unitPrice: numeric("unit_price", { precision: 12, scale: 2 }).notNull(),
  lineTotal: numeric("line_total", { precision: 14, scale: 2 }).notNull(),
  quantityInvoiced: numeric("quantity_invoiced", { precision: 12, scale: 2 }).notNull(),
  lineNumber: integer("line_number").notNull(),
});

// Phase 3d. Photos would attach via crm."File" (relatedFieldVisitId, now
// declared below as crmFiles) but no upload UI writes that relation yet —
// this increment is GPS check-in/out only, no photos.
export const crmFieldVisits = pgTable("crm_field_visits", {
  id: text("id").primaryKey(),
  leadId: text("lead_id"),
  customerId: text("customer_id"),
  userId: text("user_id").notNull(),
  checkInAt: timestamp("check_in_at", { mode: "string" }).notNull(),
  checkInLat: doublePrecision("check_in_lat").notNull(),
  checkInLng: doublePrecision("check_in_lng").notNull(),
  checkInAccuracy: doublePrecision("check_in_accuracy"),
  checkOutAt: timestamp("check_out_at", { mode: "string" }),
  checkOutLat: doublePrecision("check_out_lat"),
  checkOutLng: doublePrecision("check_out_lng"),
  checkOutAccuracy: doublePrecision("check_out_accuracy"),
  notes: text("notes"),
  createdAt: timestamp("created_at", { mode: "string" }).notNull(),
  updatedAt: timestamp("updated_at", { mode: "string" }).notNull(),
});

export const crmCallDirection = ["INBOUND", "OUTBOUND"] as const;
export const crmCallOutcome = [
  "CONNECTED", "NOT_REACHABLE", "BUSY", "INTERESTED", "FOLLOW_UP_REQUIRED",
  "QUOTATION_REQUESTED", "CONVERTED", "WRONG_NUMBER", "TRANSFERRED_TO_HUMAN",
] as const;
export const crmCallProvider = ["MANUAL", "TWILIO", "PLIVO"] as const;
export const crmMessagePurpose = ["QUOTATION_SENT", "FOLLOWUP_REMINDER", "GENERAL"] as const;
export const crmMessageDeliveryStatus = ["QUEUED", "SENT", "DELIVERED", "FAILED"] as const;
// Phase 5 (voice agent port) — confirmed already live on crm."Call" via
// information_schema introspection, 2026-12-17 (66 real rows; CRM's own
// voice agent has been writing these columns in production all along).
export const crmCallMode = ["HUMAN", "AI_ASSISTED", "AI_AUTONOMOUS"] as const;
export const crmCallSentiment = ["POSITIVE", "NEUTRAL", "NEGATIVE", "ESCALATED"] as const;

export const crmCalls = pgTable("crm_calls", {
  id: text("id").primaryKey(),
  leadId: text("lead_id"),
  customerId: text("customer_id"),
  userId: text("user_id"),
  direction: text("direction", { enum: crmCallDirection }).notNull(),
  outcome: text("outcome", { enum: crmCallOutcome }),
  durationSeconds: integer("duration_seconds"),
  notes: text("notes"),
  calledAt: timestamp("called_at", { mode: "string" }).notNull(),
  createdAt: timestamp("created_at", { mode: "string" }).notNull(),
  provider: text("provider", { enum: crmCallProvider }).notNull(),
  providerCallSid: text("provider_call_sid"),
  providerStatus: text("provider_status"),
  recordingUrl: text("recording_url"),
  recordingSid: text("recording_sid"),
  fromNumber: text("from_number"),
  toNumber: text("to_number"),
  // AI Voice Agent fields (Phase 5) — supplementary to the human-picked
  // outcome/notes above, never overwritten by them. A human-logged call
  // (Phase 3d) just leaves all of these null.
  callMode: text("call_mode", { enum: crmCallMode }).notNull().default("HUMAN"),
  transcript: jsonb("transcript"),
  aiStructured: jsonb("ai_structured"),
  aiMetrics: jsonb("ai_metrics"),
  aiSummary: text("ai_summary"),
  aiSentiment: text("ai_sentiment", { enum: crmCallSentiment }),
  aiIntentTags: text("ai_intent_tags").array().notNull().default([]),
  aiAgentVersion: text("ai_agent_version"),
  transferredToUserId: text("transferred_to_user_id"),
  followUpId: text("follow_up_id"),
});

export const crmMessageLogs = pgTable("crm_message_logs", {
  id: text("id").primaryKey(),
  leadId: text("lead_id"),
  customerId: text("customer_id"),
  quotationId: text("quotation_id"),
  sentById: text("sent_by_id"),
  channel: text("channel", { enum: crmNotificationChannel }).notNull(),
  purpose: text("purpose", { enum: crmMessagePurpose }).notNull(),
  recipient: text("recipient").notNull(),
  subject: text("subject"),
  status: text("status", { enum: crmMessageDeliveryStatus }).notNull(),
  providerMessageId: text("provider_message_id"),
  errorMessage: text("error_message"),
  createdAt: timestamp("created_at", { mode: "string" }).notNull(),
  deliveredAt: timestamp("delivered_at", { mode: "string" }),
});

// Phase 3d. CRM's shared upload store — confirmed against the live DB
// (0 rows; column/enum shapes match crm.File exactly). Only the two
// relations ERP code actually writes (relatedLeadId, for a lead created
// after the fact from an OCR'd document) are reachable from here yet; the
// others (relatedCustomerId/relatedQuotationId/relatedPurchaseInvoiceId/
// relatedFieldVisitId/relatedExpenseId) are declared because the live table
// has NOT NULL-compatible nullable columns for them, but no ERP code sets
// them — a File row this app writes always has every related*Id null
// except relatedLeadId.
export const crmFileCategory = ["QUOTATION_PDF", "ATTACHMENT", "FIELD_VISIT_PHOTO"] as const;

export const crmFiles = pgTable("crm_files", {
  id: text("id").primaryKey(),
  fileName: text("file_name").notNull(),
  filePath: text("file_path").notNull(),
  mimeType: text("mime_type").notNull(),
  sizeBytes: integer("size_bytes").notNull(),
  category: text("category", { enum: crmFileCategory }).notNull(),
  relatedLeadId: text("related_lead_id"),
  relatedCustomerId: text("related_customer_id"),
  relatedQuotationId: text("related_quotation_id"),
  relatedPurchaseInvoiceId: text("related_purchase_invoice_id"),
  relatedFieldVisitId: text("related_field_visit_id"),
  relatedExpenseId: text("related_expense_id"),
  uploadedById: text("uploaded_by_id").notNull(),
  createdAt: timestamp("created_at", { mode: "string" }).notNull(),
});

// ============================================================
// ACCOUNTING — ledger core (unification roadmap Phase 4a)
//
// CRM's accounting module is live, real production data — confirmed
// directly against the database before writing any of this (2026-12-12):
// 1 Company row, 84 LedgerAccount rows (the real chart of accounts), 12
// FinancialPeriod rows, 20 posted JournalEntry rows (72 lines), 38
// AccountMapping rows, 2 TaxRate rows. Nothing here is seeded by ERP code —
// the chart of accounts, its mappings, and the open financial periods
// already exist. ERP becomes a second reader/writer of this same ledger,
// not its owner.
// ============================================================

export const crmLedgerAccountType = ["ASSET", "LIABILITY", "EQUITY", "INCOME", "EXPENSE"] as const;
export const crmNormalBalance = ["DEBIT", "CREDIT"] as const;
export const crmFinancialPeriodStatus = ["OPEN", "CLOSED", "LOCKED"] as const;
export const crmJournalEntryStatus = ["DRAFT", "POSTED", "REVERSED"] as const;
// Every value the live enum actually has, not just the ones Phase 4a posts
// (MANUAL/OPENING_BALANCE/REVERSAL so far) — later phases' sourceType
// values must not need a migration to this type.
export const crmJournalSourceType = [
  "MANUAL", "SALES_INVOICE", "RECEIPT", "CREDIT_NOTE", "DEBIT_NOTE", "SUPPLIER_BILL", "SUPPLIER_PAYMENT",
  "EXPENSE", "STOCK_MOVEMENT", "OPENING_BALANCE", "REVERSAL", "CASH_BANK_TRANSFER", "LOAN", "LOAN_REPAYMENT",
  "FIXED_ASSET", "DEPRECIATION", "ASSET_DISPOSAL", "CHEQUE_TRANSFER", "LOAN_TRANSACTION", "OTHER_INCOME",
  "SALARY_PAYMENT", "SALARY_ADVANCE",
] as const;
export const crmPartyType = ["CUSTOMER", "SUPPLIER"] as const;
export const crmTaxTreatment = ["TAXABLE", "NIL_RATED", "EXEMPT", "ZERO_RATED", "NON_GST"] as const;

// Single-entity by design — ERP's own requireCompany() (lib/accounting/company.ts)
// returns the one active row and throws rather than returning null.
export const crmCompany = pgTable("crm_company", {
  id: text("id").primaryKey(),
  legalName: text("legal_name").notNull(),
  tradeName: text("trade_name"),
  gstin: text("gstin"),
  pan: text("pan"),
  addressLine1: text("address_line1"),
  addressLine2: text("address_line2"),
  city: text("city"),
  state: text("state").notNull(),
  stateCode: text("state_code"),
  pincode: text("pincode"),
  phone: text("phone"),
  email: text("email"),
  bankName: text("bank_name"),
  bankAccountNo: text("bank_account_no"),
  bankIfsc: text("bank_ifsc"),
  bankBranch: text("bank_branch"),
  fyStartMonth: integer("fy_start_month").notNull(),
  isActive: boolean("is_active").notNull(),
  tdsCaptureEnabled: boolean("tds_capture_enabled").notNull(),
  createdAt: timestamp("created_at", { mode: "string" }).notNull(),
  updatedAt: timestamp("updated_at", { mode: "string" }).notNull(),
});

// A node in the chart of accounts. Only leaf accounts (isPostable) may carry
// postings — a parent exists to group/subtotal its children.
export const crmLedgerAccounts = pgTable("crm_ledger_accounts", {
  id: text("id").primaryKey(),
  code: text("code").notNull(),
  name: text("name").notNull(),
  type: text("type", { enum: crmLedgerAccountType }).notNull(),
  normalBalance: text("normal_balance", { enum: crmNormalBalance }).notNull(),
  parentId: text("parent_id"),
  isPostable: boolean("is_postable").notNull(),
  isSystem: boolean("is_system").notNull(),
  isActive: boolean("is_active").notNull(),
  description: text("description"),
  createdAt: timestamp("created_at", { mode: "string" }).notNull(),
  updatedAt: timestamp("updated_at", { mode: "string" }).notNull(),
});

// One month of one financial year (1 April - 31 March). A closed period
// refuses new postings (enforced in posting.ts); a locked one can never be
// reopened.
export const crmFinancialPeriods = pgTable("crm_financial_periods", {
  id: text("id").primaryKey(),
  companyId: text("company_id").notNull(),
  financialYear: integer("financial_year").notNull(),
  periodNumber: integer("period_number").notNull(),
  label: text("label").notNull(),
  startDate: timestamp("start_date", { mode: "string" }).notNull(),
  endDate: timestamp("end_date", { mode: "string" }).notNull(),
  status: text("status", { enum: crmFinancialPeriodStatus }).notNull(),
  closedAt: timestamp("closed_at", { mode: "string" }),
  closedById: text("closed_by_id"),
  createdAt: timestamp("created_at", { mode: "string" }).notNull(),
  updatedAt: timestamp("updated_at", { mode: "string" }).notNull(),
});

// A balanced set of debits and credits. Immutable once POSTED — a mistake is
// corrected by a linked reversing entry (reverseJournalEntry), never by
// editing these rows. See lib/accounting/posting.ts, the only module
// permitted to write this table and crmJournalLines.
export const crmJournalEntries = pgTable("crm_journal_entries", {
  id: text("id").primaryKey(),
  entryNumber: text("entry_number").notNull(),
  entryDate: timestamp("entry_date", { mode: "string" }).notNull(),
  periodId: text("period_id").notNull(),
  narration: text("narration").notNull(),
  status: text("status", { enum: crmJournalEntryStatus }).notNull(),
  sourceType: text("source_type", { enum: crmJournalSourceType }).notNull(),
  sourceId: text("source_id"),
  idempotencyKey: text("idempotency_key").notNull(),
  reversesEntryId: text("reverses_entry_id"),
  postedById: text("posted_by_id").notNull(),
  postedAt: timestamp("posted_at", { mode: "string" }).notNull(),
  createdAt: timestamp("created_at", { mode: "string" }).notNull(),
});

// One side of one entry. Exactly one of debit/credit is non-zero, and both
// are non-negative — enforced in posting.ts, never by a DB constraint, same
// as everywhere else in this codebase that enforces invariants in code.
export const crmJournalLines = pgTable("crm_journal_lines", {
  id: text("id").primaryKey(),
  entryId: text("entry_id").notNull(),
  lineNumber: integer("line_number").notNull(),
  accountId: text("account_id").notNull(),
  debit: numeric("debit", { precision: 16, scale: 2 }).notNull(),
  credit: numeric("credit", { precision: 16, scale: 2 }).notNull(),
  narration: text("narration"),
  partyType: text("party_type", { enum: crmPartyType }),
  partyId: text("party_id"),
  createdAt: timestamp("created_at", { mode: "string" }).notNull(),
});

// Named links from a posting role (AccountKey, lib/accounting/account-map.ts)
// to a real account, so no account id/code is ever hardcoded at a call site.
export const crmAccountMappings = pgTable("crm_account_mappings", {
  id: text("id").primaryKey(),
  key: text("key").notNull(),
  accountId: text("account_id").notNull(),
  description: text("description"),
  createdAt: timestamp("created_at", { mode: "string" }).notNull(),
  updatedAt: timestamp("updated_at", { mode: "string" }).notNull(),
});

// GST rate master, keyed by HSN. isVerified defaults false — the tax engine
// (lib/accounting/tax.ts, Phase 4b) refuses to price a line from an
// unverified row, so a rate is never silently invented.
export const crmTaxRates = pgTable("crm_tax_rates", {
  id: text("id").primaryKey(),
  hsnCode: text("hsn_code").notNull(),
  description: text("description"),
  treatment: text("treatment", { enum: crmTaxTreatment }).notNull(),
  ratePercent: numeric("rate_percent", { precision: 5, scale: 2 }).notNull(),
  cessPercent: numeric("cess_percent", { precision: 5, scale: 2 }).notNull(),
  effectiveFrom: timestamp("effective_from", { mode: "string" }).notNull(),
  effectiveTo: timestamp("effective_to", { mode: "string" }),
  isVerified: boolean("is_verified").notNull(),
  verifiedNote: text("verified_note"),
  createdAt: timestamp("created_at", { mode: "string" }).notNull(),
  updatedAt: timestamp("updated_at", { mode: "string" }).notNull(),
});

// ============================================================
// SALES INVOICING, RECEIPTS & CREDIT NOTES (unification roadmap Phase 4b)
//
// Real, live production data — confirmed directly against the database
// before writing any of this (2026-12-12): 13 SalesInvoice rows (13 items),
// 2 Receipt rows (2 allocations), 0 CreditNote rows. Every column/enum here
// is transcribed 1:1 from crm.SalesInvoice/SalesInvoiceItem/Receipt/
// ReceiptAllocation/CreditNote/CreditNoteItem as they exist live, not from
// Prisma's schema.prisma (which only documents CRM's own app-side
// defaults/relations, not the DB itself).
// ============================================================

export const crmSalesInvoiceStatus = [
  "DRAFT", "POSTED", "PARTIALLY_PAID", "PAID", "CANCELLED",
] as const;
export const crmPaymentMethod = [
  "CASH", "BANK_TRANSFER", "UPI", "CHEQUE", "CARD", "OTHER",
] as const;
export const crmReceiptStatus = ["POSTED", "CANCELLED"] as const;
export const crmCreditNoteReason = [
  "SALES_RETURN", "RATE_DIFFERENCE", "SHORTAGE", "POST_SALE_DISCOUNT", "CANCELLATION", "OTHER",
] as const;

// A GST tax invoice. placeOfSupply/isInterState/customerGstin/sellerGstin/
// sellerState are a snapshot taken at issue time — never re-derived later
// even if the customer's state changes afterward. isOpeningItem marks a
// Vyapar-migration opening balance (posts to Opening Balance Equity,
// excluded from GST output registers) — Phase 4b writes none of these,
// they predate this port.
export const crmSalesInvoices = pgTable("crm_sales_invoices", {
  id: text("id").primaryKey(),
  invoiceNumber: text("invoice_number").notNull(),
  companyId: text("company_id").notNull(),
  customerId: text("customer_id").notNull(),
  orderId: text("order_id"),
  quotationId: text("quotation_id"),
  invoiceDate: timestamp("invoice_date", { mode: "string" }).notNull(),
  dueDate: timestamp("due_date", { mode: "string" }),
  placeOfSupply: text("place_of_supply").notNull(),
  isInterState: boolean("is_inter_state").notNull(),
  customerGstin: text("customer_gstin"),
  sellerGstin: text("seller_gstin"),
  sellerState: text("seller_state").notNull(),
  reverseCharge: boolean("reverse_charge").notNull(),
  subtotal: numeric("subtotal", { precision: 14, scale: 2 }).notNull(),
  discountAmount: numeric("discount_amount", { precision: 14, scale: 2 }).notNull(),
  freightAmount: numeric("freight_amount", { precision: 12, scale: 2 }).notNull(),
  cgstAmount: numeric("cgst_amount", { precision: 14, scale: 2 }).notNull(),
  sgstAmount: numeric("sgst_amount", { precision: 14, scale: 2 }).notNull(),
  igstAmount: numeric("igst_amount", { precision: 14, scale: 2 }).notNull(),
  cessAmount: numeric("cess_amount", { precision: 14, scale: 2 }).notNull(),
  roundOff: numeric("round_off", { precision: 6, scale: 2 }).notNull(),
  totalAmount: numeric("total_amount", { precision: 14, scale: 2 }).notNull(),
  status: text("status", { enum: crmSalesInvoiceStatus }).notNull(),
  isOpeningItem: boolean("is_opening_item").notNull(),
  notes: text("notes"),
  termsAndConditions: text("terms_and_conditions"),
  postedEntryId: text("posted_entry_id"),
  postedAt: timestamp("posted_at", { mode: "string" }),
  cancelledAt: timestamp("cancelled_at", { mode: "string" }),
  createdById: text("created_by_id").notNull(),
  createdAt: timestamp("created_at", { mode: "string" }).notNull(),
  updatedAt: timestamp("updated_at", { mode: "string" }).notNull(),
});

// estimatedUnitCost/estimatedCostAmount: informational-only margin snapshot,
// never posted to the ledger. ERP's port always leaves these null for now —
// real weighted-average costing (weightedAverageCost in CRM's costing.ts)
// depends on PurchaseInvoice, which doesn't exist here until Phase 4c/4e.
export const crmSalesInvoiceItems = pgTable("crm_sales_invoice_items", {
  id: text("id").primaryKey(),
  invoiceId: text("invoice_id").notNull(),
  productId: text("product_id"),
  description: text("description").notNull(),
  hsnCode: text("hsn_code"),
  unit: text("unit").notNull(),
  quantity: numeric("quantity", { precision: 12, scale: 2 }).notNull(),
  unitPrice: numeric("unit_price", { precision: 12, scale: 2 }).notNull(),
  discountPercent: numeric("discount_percent", { precision: 5, scale: 2 }).notNull(),
  taxableValue: numeric("taxable_value", { precision: 14, scale: 2 }).notNull(),
  taxRatePercent: numeric("tax_rate_percent", { precision: 5, scale: 2 }).notNull(),
  cgstAmount: numeric("cgst_amount", { precision: 14, scale: 2 }).notNull(),
  sgstAmount: numeric("sgst_amount", { precision: 14, scale: 2 }).notNull(),
  igstAmount: numeric("igst_amount", { precision: 14, scale: 2 }).notNull(),
  cessAmount: numeric("cess_amount", { precision: 14, scale: 2 }).notNull(),
  lineTotal: numeric("line_total", { precision: 14, scale: 2 }).notNull(),
  lineNumber: integer("line_number").notNull(),
  estimatedCostAmount: numeric("estimated_cost_amount", { precision: 14, scale: 2 }),
  estimatedUnitCost: numeric("estimated_unit_cost", { precision: 14, scale: 4 }),
  quantityCredited: numeric("quantity_credited", { precision: 12, scale: 2 }).notNull(),
});

// Money received, not tied to one invoice — allocated afterward across
// invoices via crmReceiptAllocations; any unallocated remainder becomes an
// advance (ADVANCE_FROM_CUSTOMER). tdsDeducted (Vyapar parity): withheld TDS
// settles an allocation like cash does, so `amount + tdsDeducted` is the
// real cap on what can be allocated. CHEQUE's special "hold in
// UNDEPOSITED_CHEQUES until it clears" workflow (lib/accounting/cheques.ts)
// is implemented as of Phase 4d — see receipts.ts's recordReceipt().
export const crmReceipts = pgTable("crm_receipts", {
  id: text("id").primaryKey(),
  receiptNumber: text("receipt_number").notNull(),
  companyId: text("company_id").notNull(),
  customerId: text("customer_id").notNull(),
  receiptDate: timestamp("receipt_date", { mode: "string" }).notNull(),
  amount: numeric("amount", { precision: 14, scale: 2 }).notNull(),
  method: text("method", { enum: crmPaymentMethod }).notNull(),
  reference: text("reference"),
  depositAccountId: text("deposit_account_id").notNull(),
  status: text("status", { enum: crmReceiptStatus }).notNull(),
  notes: text("notes"),
  postedEntryId: text("posted_entry_id"),
  cancelledAt: timestamp("cancelled_at", { mode: "string" }),
  createdById: text("created_by_id").notNull(),
  createdAt: timestamp("created_at", { mode: "string" }).notNull(),
  updatedAt: timestamp("updated_at", { mode: "string" }).notNull(),
  tdsDeducted: numeric("tds_deducted", { precision: 14, scale: 2 }).notNull(),
});

// Unique per (receiptId, invoiceId) pair — enforced in code (recordReceipt),
// not a DB constraint, same as every other invariant in this codebase.
export const crmReceiptAllocations = pgTable("crm_receipt_allocations", {
  id: text("id").primaryKey(),
  receiptId: text("receipt_id").notNull(),
  invoiceId: text("invoice_id").notNull(),
  amount: numeric("amount", { precision: 14, scale: 2 }).notNull(),
  createdAt: timestamp("created_at", { mode: "string" }).notNull(),
});

// Adjusts a posted invoice without editing/deleting it (a GST requirement).
// Prices proportionally from the ORIGINAL invoice line's already-frozen
// priced amounts — never re-resolved from the current TaxRate, since the
// original supply's tax rate must be preserved even if the rate master has
// since changed.
export const crmCreditNotes = pgTable("crm_credit_notes", {
  id: text("id").primaryKey(),
  creditNoteNumber: text("credit_note_number").notNull(),
  companyId: text("company_id").notNull(),
  customerId: text("customer_id").notNull(),
  invoiceId: text("invoice_id"),
  noteDate: timestamp("note_date", { mode: "string" }).notNull(),
  reason: text("reason", { enum: crmCreditNoteReason }).notNull(),
  narration: text("narration"),
  placeOfSupply: text("place_of_supply").notNull(),
  isInterState: boolean("is_inter_state").notNull(),
  subtotal: numeric("subtotal", { precision: 14, scale: 2 }).notNull(),
  cgstAmount: numeric("cgst_amount", { precision: 14, scale: 2 }).notNull(),
  sgstAmount: numeric("sgst_amount", { precision: 14, scale: 2 }).notNull(),
  igstAmount: numeric("igst_amount", { precision: 14, scale: 2 }).notNull(),
  cessAmount: numeric("cess_amount", { precision: 14, scale: 2 }).notNull(),
  roundOff: numeric("round_off", { precision: 6, scale: 2 }).notNull(),
  totalAmount: numeric("total_amount", { precision: 14, scale: 2 }).notNull(),
  postedEntryId: text("posted_entry_id"),
  postedAt: timestamp("posted_at", { mode: "string" }),
  createdById: text("created_by_id").notNull(),
  createdAt: timestamp("created_at", { mode: "string" }).notNull(),
  updatedAt: timestamp("updated_at", { mode: "string" }).notNull(),
  cancelledAt: timestamp("cancelled_at", { mode: "string" }),
});

export const crmCreditNoteItems = pgTable("crm_credit_note_items", {
  id: text("id").primaryKey(),
  creditNoteId: text("credit_note_id").notNull(),
  productId: text("product_id"),
  description: text("description").notNull(),
  hsnCode: text("hsn_code"),
  unit: text("unit").notNull(),
  quantity: numeric("quantity", { precision: 12, scale: 2 }).notNull(),
  unitPrice: numeric("unit_price", { precision: 12, scale: 2 }).notNull(),
  taxableValue: numeric("taxable_value", { precision: 14, scale: 2 }).notNull(),
  taxRatePercent: numeric("tax_rate_percent", { precision: 5, scale: 2 }).notNull(),
  cgstAmount: numeric("cgst_amount", { precision: 14, scale: 2 }).notNull(),
  sgstAmount: numeric("sgst_amount", { precision: 14, scale: 2 }).notNull(),
  igstAmount: numeric("igst_amount", { precision: 14, scale: 2 }).notNull(),
  cessAmount: numeric("cess_amount", { precision: 14, scale: 2 }).notNull(),
  lineTotal: numeric("line_total", { precision: 14, scale: 2 }).notNull(),
  lineNumber: integer("line_number").notNull(),
});

// ============================================================
// PURCHASE INVOICING, SUPPLIER PAYMENTS & THE VENDOR MERGE
// (unification roadmap Phase 4c)
//
// crm."Supplier"/"PurchaseInvoice"/"PurchaseInvoiceItem"/"SupplierPayment"/
// "SupplierPaymentAllocation" are LIVE tables, moved over by the Phase 2
// cutover, and still actively read/written by CRM's own separate running
// app (CRM is only retired in Phase 6) — every column below is transcribed
// 1:1 from how they exist live (confirmed via direct introspection,
// 2026-12-12: 1 real Supplier "Mahashakti Vermicompost", 1 real
// PurchaseInvoice — a Vyapar-migration opening balance, already POSTED,
// with a real JournalLine whose partyId is this Supplier's own id — 1
// PurchaseInvoiceItem, 0 SupplierPayment/Allocation rows). NEVER rename,
// remove or repurpose an existing column on any of these five tables.
//
// The one new column on crm."Supplier" (vendorId) and the two new columns
// on crm."PurchaseInvoice" (purchaseOrderId, lotId) are purely additive,
// the exact same precedent as crm."Product".productId in the Phase 3a
// section above — CRM's own Prisma client never declares them, so it is
// unaffected. See migrations/0006_phase4c_vendor_supplier_link.sql.
// ============================================================

export const crmPurchaseInvoiceStatus = [
  "DRAFT", "POSTED", "PARTIALLY_PAID", "PAID", "CANCELLED",
] as const;
export const crmItcEligibility = [
  "INPUTS", "CAPITAL_GOODS", "INPUT_SERVICES", "INELIGIBLE",
] as const;

// CRM's own supplier record. `vendorId` is the Phase 4c merge link — null
// for any CRM supplier not yet matched to an ERP vendor (none, after
// scripts/phase4c-link-suppliers.mjs runs for the one real row that exists
// today, but future suppliers created by hand in CRM's own app would start
// unlinked same as a pre-Phase-3a crm.Product once did).
export const crmSuppliers = pgTable("crm_suppliers", {
  id: text("id").primaryKey(),
  supplierCode: text("supplier_code").notNull(),
  name: text("name").notNull(),
  contactPerson: text("contact_person"),
  phone: text("phone"),
  email: text("email"),
  gstNumber: text("gst_number"),
  address: text("address"),
  state: text("state"),
  district: text("district"),
  isActive: boolean("is_active").notNull(),
  notes: text("notes"),
  createdById: text("created_by_id").notNull(),
  createdAt: timestamp("created_at", { mode: "string" }).notNull(),
  updatedAt: timestamp("updated_at", { mode: "string" }).notNull(),
  vendorId: integer("vendor_id"),
});

// A supplier's own invoice number (unique per supplier, not globally — two
// suppliers may both issue "INV-001"), captured first as DRAFT (often from
// an OCR'd photograph — a misread total must not reach the books
// unreviewed) and posted explicitly via purchase-invoicing.ts's
// postPurchaseInvoice(). subtotal/taxAmount/totalAmount are the
// header-level figures OCR/intake captures; when every PurchaseInvoiceItem
// has an hsnCode, posting re-derives them line-by-line instead (the same
// "lines are the source of truth" rule the sales side follows) — see
// purchase-invoicing.ts's dual posting path. purchaseOrderId/lotId
// (Phase 4c additions) are this invoice's optional link to the ERP
// Procurement PO / goods-receipt (a `lots` row) that produced it.
export const crmPurchaseInvoices = pgTable("crm_purchase_invoices", {
  id: text("id").primaryKey(),
  invoiceNumber: text("invoice_number").notNull(),
  supplierId: text("supplier_id").notNull(),
  companyId: text("company_id"),
  invoiceDate: timestamp("invoice_date", { mode: "string" }).notNull(),
  subtotal: numeric("subtotal", { precision: 14, scale: 2 }).notNull(),
  taxAmount: numeric("tax_amount", { precision: 14, scale: 2 }).notNull(),
  totalAmount: numeric("total_amount", { precision: 14, scale: 2 }).notNull(),
  isInterState: boolean("is_inter_state"),
  cgstAmount: numeric("cgst_amount", { precision: 14, scale: 2 }).notNull(),
  sgstAmount: numeric("sgst_amount", { precision: 14, scale: 2 }).notNull(),
  igstAmount: numeric("igst_amount", { precision: 14, scale: 2 }).notNull(),
  cessAmount: numeric("cess_amount", { precision: 14, scale: 2 }).notNull(),
  supplierGstin: text("supplier_gstin"),
  placeOfSupply: text("place_of_supply"),
  isReverseCharge: boolean("is_reverse_charge").notNull(),
  itcEligibility: text("itc_eligibility", { enum: crmItcEligibility }).notNull(),
  status: text("status", { enum: crmPurchaseInvoiceStatus }).notNull(),
  isOpeningItem: boolean("is_opening_item").notNull(),
  postedEntryId: text("posted_entry_id"),
  postedAt: timestamp("posted_at", { mode: "string" }),
  cancelledAt: timestamp("cancelled_at", { mode: "string" }),
  notes: text("notes"),
  createdById: text("created_by_id").notNull(),
  createdAt: timestamp("created_at", { mode: "string" }).notNull(),
  updatedAt: timestamp("updated_at", { mode: "string" }).notNull(),
  purchaseOrderId: integer("purchase_order_id"),
  lotId: integer("lot_id"),
});

// taxRatePercent/taxableValue/cgst/sgst/igst/cess are all nullable here
// (unlike SalesInvoiceItem's NOT NULL equivalents): OCR intake never
// extracts a per-line HSN/rate, so an item captured today has none of
// these until — if ever — someone fills in an hsnCode and posting prices
// it line-by-line. Null means "line tax unavailable," never a false zero.
export const crmPurchaseInvoiceItems = pgTable("crm_purchase_invoice_items", {
  id: text("id").primaryKey(),
  invoiceId: text("invoice_id").notNull(),
  productId: text("product_id"),
  description: text("description").notNull(),
  quantity: numeric("quantity", { precision: 12, scale: 2 }).notNull(),
  unitPrice: numeric("unit_price", { precision: 12, scale: 2 }).notNull(),
  lineTotal: numeric("line_total", { precision: 14, scale: 2 }).notNull(),
  hsnCode: text("hsn_code"),
  taxRatePercent: numeric("tax_rate_percent", { precision: 5, scale: 2 }),
  taxableValue: numeric("taxable_value", { precision: 14, scale: 2 }),
  cgstAmount: numeric("cgst_amount", { precision: 14, scale: 2 }),
  sgstAmount: numeric("sgst_amount", { precision: 14, scale: 2 }),
  igstAmount: numeric("igst_amount", { precision: 14, scale: 2 }),
  cessAmount: numeric("cess_amount", { precision: 14, scale: 2 }),
});

// Mirrors crmReceipts exactly, direction reversed: money leaves a cash/bank
// account, reduces AP_TRADE for what's allocated, and anything unallocated
// becomes an advance in ADVANCE_TO_SUPPLIER. CHEQUE's cheque-hold/
// UNWITHDRAWN_CHEQUES workflow is implemented as of Phase 4d — see
// supplier-payments.ts's recordSupplierPayment().
export const crmSupplierPayments = pgTable("crm_supplier_payments", {
  id: text("id").primaryKey(),
  paymentNumber: text("payment_number").notNull(),
  companyId: text("company_id").notNull(),
  supplierId: text("supplier_id").notNull(),
  paymentDate: timestamp("payment_date", { mode: "string" }).notNull(),
  amount: numeric("amount", { precision: 14, scale: 2 }).notNull(),
  method: text("method", { enum: crmPaymentMethod }).notNull(),
  reference: text("reference"),
  paymentAccountId: text("payment_account_id").notNull(),
  status: text("status", { enum: crmReceiptStatus }).notNull(),
  notes: text("notes"),
  postedEntryId: text("posted_entry_id"),
  cancelledAt: timestamp("cancelled_at", { mode: "string" }),
  createdById: text("created_by_id").notNull(),
  createdAt: timestamp("created_at", { mode: "string" }).notNull(),
  updatedAt: timestamp("updated_at", { mode: "string" }).notNull(),
  tdsDeducted: numeric("tds_deducted", { precision: 14, scale: 2 }).notNull(),
});

// Unique per (paymentId, invoiceId) pair — enforced in code
// (recordSupplierPayment), not a DB constraint, same as crmReceiptAllocations.
export const crmSupplierPaymentAllocations = pgTable("crm_supplier_payment_allocations", {
  id: text("id").primaryKey(),
  paymentId: text("payment_id").notNull(),
  invoiceId: text("invoice_id").notNull(),
  amount: numeric("amount", { precision: 14, scale: 2 }).notNull(),
  createdAt: timestamp("created_at", { mode: "string" }).notNull(),
});

// ============================================================
// EXPENSES, OTHER INCOME, BANK ACCOUNTS & CHEQUES
// (unification roadmap Phase 4d)
//
// All 8 tables below are live, real tables moved over by the Phase 2
// cutover (confirmed via direct introspection, 2026-12-12: every one of
// them at 0 rows — a clean slate, unlike Phase 4c's Supplier/
// PurchaseInvoice). Every column/enum is transcribed 1:1 from how they
// exist live (information_schema), not from schema.prisma.
// ============================================================

export const crmExpenseStatus = ["DRAFT", "SUBMITTED", "APPROVED", "REJECTED", "CANCELLED"] as const;
export const crmOtherIncomeStatus = ["DRAFT", "SUBMITTED", "APPROVED", "REJECTED", "CANCELLED"] as const;
export const crmChequeDirection = ["RECEIVED", "ISSUED"] as const;
export const crmChequeStatus = ["OPEN", "DEPOSITED", "CLEARED", "CANCELLED"] as const;
export const crmBankStatementLineStatus = ["UNMATCHED", "MATCHED", "IGNORED"] as const;
export const crmCashBankTxnType = [
  "DEPOSIT", "WITHDRAWAL", "TRANSFER", "BANK_CHARGE", "INTEREST_INCOME", "CASH_ADJUSTMENT", "BANK_ADJ_INCREASE", "BANK_ADJ_DECREASE",
] as const;

// A simple, immediately-paid expense — rent, courier, office supplies — as
// distinct from a PurchaseInvoice, which carries an ongoing AP balance.
// DRAFT -> SUBMITTED -> APPROVED (posts in the same step) or REJECTED/
// CANCELLED. Two shapes coexist: a legacy flat amount (no items, `amount`
// entered directly) or an itemised expense (crmExpenseItems, optional GST).
export const crmExpenses = pgTable("crm_expenses", {
  id: text("id").primaryKey(),
  expenseNumber: text("expense_number").notNull(),
  companyId: text("company_id").notNull(),
  expenseDate: timestamp("expense_date", { mode: "string" }).notNull(),
  categoryAccountId: text("category_account_id").notNull(),
  payeeName: text("payee_name").notNull(),
  description: text("description"),
  amount: numeric("amount", { precision: 14, scale: 2 }).notNull(),
  method: text("method", { enum: crmPaymentMethod }).notNull(),
  paymentAccountId: text("payment_account_id").notNull(),
  status: text("status", { enum: crmExpenseStatus }).notNull(),
  submittedAt: timestamp("submitted_at", { mode: "string" }),
  approvedById: text("approved_by_id"),
  approvedAt: timestamp("approved_at", { mode: "string" }),
  rejectedReason: text("rejected_reason"),
  postedEntryId: text("posted_entry_id"),
  cancelledAt: timestamp("cancelled_at", { mode: "string" }),
  createdById: text("created_by_id").notNull(),
  createdAt: timestamp("created_at", { mode: "string" }).notNull(),
  updatedAt: timestamp("updated_at", { mode: "string" }).notNull(),
  cgstAmount: numeric("cgst_amount", { precision: 14, scale: 2 }).notNull(),
  claimInputCredit: boolean("claim_input_credit").notNull(),
  igstAmount: numeric("igst_amount", { precision: 14, scale: 2 }).notNull(),
  isGstApplicable: boolean("is_gst_applicable").notNull(),
  roundOff: numeric("round_off", { precision: 6, scale: 2 }).notNull(),
  sgstAmount: numeric("sgst_amount", { precision: 14, scale: 2 }).notNull(),
  subtotal: numeric("subtotal", { precision: 14, scale: 2 }).notNull(),
  transportAmount: numeric("transport_amount", { precision: 12, scale: 2 }).notNull(),
});

export const crmExpenseItems = pgTable("crm_expense_items", {
  id: text("id").primaryKey(),
  expenseId: text("expense_id").notNull(),
  description: text("description").notNull(),
  quantity: numeric("quantity", { precision: 12, scale: 2 }).notNull(),
  unitPrice: numeric("unit_price", { precision: 12, scale: 2 }).notNull(),
  taxRatePercent: numeric("tax_rate_percent", { precision: 5, scale: 2 }).notNull(),
  taxableValue: numeric("taxable_value", { precision: 14, scale: 2 }).notNull(),
  taxAmount: numeric("tax_amount", { precision: 14, scale: 2 }).notNull(),
  lineTotal: numeric("line_total", { precision: 14, scale: 2 }).notNull(),
  lineNumber: integer("line_number").notNull(),
});

// The dual of crmExpenses: miscellaneous income that isn't a sale (scrap
// sold, bank interest, a one-off service charge). Same lifecycle, every
// Dr/Cr reversed — money comes IN (depositAccountId), and any GST it
// carries is always output tax owed, never a claimable credit.
export const crmOtherIncome = pgTable("crm_other_income", {
  id: text("id").primaryKey(),
  incomeNumber: text("income_number").notNull(),
  companyId: text("company_id").notNull(),
  incomeDate: timestamp("income_date", { mode: "string" }).notNull(),
  categoryAccountId: text("category_account_id").notNull(),
  payerName: text("payer_name").notNull(),
  description: text("description"),
  amount: numeric("amount", { precision: 14, scale: 2 }).notNull(),
  isGstApplicable: boolean("is_gst_applicable").notNull(),
  subtotal: numeric("subtotal", { precision: 14, scale: 2 }).notNull(),
  cgstAmount: numeric("cgst_amount", { precision: 14, scale: 2 }).notNull(),
  sgstAmount: numeric("sgst_amount", { precision: 14, scale: 2 }).notNull(),
  igstAmount: numeric("igst_amount", { precision: 14, scale: 2 }).notNull(),
  roundOff: numeric("round_off", { precision: 6, scale: 2 }).notNull(),
  method: text("method", { enum: crmPaymentMethod }).notNull(),
  depositAccountId: text("deposit_account_id").notNull(),
  status: text("status", { enum: crmOtherIncomeStatus }).notNull(),
  submittedAt: timestamp("submitted_at", { mode: "string" }),
  approvedById: text("approved_by_id"),
  approvedAt: timestamp("approved_at", { mode: "string" }),
  rejectedReason: text("rejected_reason"),
  postedEntryId: text("posted_entry_id"),
  cancelledAt: timestamp("cancelled_at", { mode: "string" }),
  createdById: text("created_by_id").notNull(),
  createdAt: timestamp("created_at", { mode: "string" }).notNull(),
  updatedAt: timestamp("updated_at", { mode: "string" }).notNull(),
});

export const crmOtherIncomeItems = pgTable("crm_other_income_items", {
  id: text("id").primaryKey(),
  otherIncomeId: text("other_income_id").notNull(),
  description: text("description").notNull(),
  quantity: numeric("quantity", { precision: 12, scale: 2 }).notNull(),
  unitPrice: numeric("unit_price", { precision: 12, scale: 2 }).notNull(),
  taxRatePercent: numeric("tax_rate_percent", { precision: 5, scale: 2 }).notNull(),
  taxableValue: numeric("taxable_value", { precision: 14, scale: 2 }).notNull(),
  taxAmount: numeric("tax_amount", { precision: 14, scale: 2 }).notNull(),
  lineTotal: numeric("line_total", { precision: 14, scale: 2 }).notNull(),
  lineNumber: integer("line_number").notNull(),
});

// Bank account master. The money still lives on a crmLedgerAccounts row
// under 1120 Bank Accounts (receipts/payments/transfers keep posting there
// exactly as before) — this adds only identity (number, IFSC, UPI) plus an
// opening balance, posted once against OPENING_BALANCE_EQUITY.
// `isActive` is a display flag for pickers; it does not deactivate the
// underlying ledger account.
export const crmBankAccounts = pgTable("crm_bank_accounts", {
  id: text("id").primaryKey(),
  ledgerAccountId: text("ledger_account_id").notNull(),
  displayName: text("display_name").notNull(),
  bankName: text("bank_name"),
  branch: text("branch"),
  accountNumber: text("account_number"),
  ifsc: text("ifsc"),
  accountHolderName: text("account_holder_name"),
  upiId: text("upi_id"),
  isOverdraft: boolean("is_overdraft").notNull(),
  printOnInvoice: boolean("print_on_invoice").notNull(),
  openingBalance: numeric("opening_balance", { precision: 14, scale: 2 }).notNull(),
  openingDate: timestamp("opening_date", { mode: "string" }),
  openingEntryId: text("opening_entry_id"),
  openingRevision: integer("opening_revision").notNull(),
  linkedExistingLedger: boolean("linked_existing_ledger").notNull(),
  isActive: boolean("is_active").notNull(),
  createdById: text("created_by_id").notNull(),
  createdAt: timestamp("created_at", { mode: "string" }).notNull(),
  updatedAt: timestamp("updated_at", { mode: "string" }).notNull(),
  // Saved column-mapping for the next bank-statement import, so the
  // mapping step is skipped after the first upload for this bank.
  statementColumnMap: jsonb("statement_column_map"),
});

// A cheque held in transit — RECEIVED (sits in UNDEPOSITED_CHEQUES until
// deposited/cleared) or ISSUED (sits in UNWITHDRAWN_CHEQUES until it
// clears the issuer's bank). Exactly one of receiptId/supplierPaymentId is
// set, matching which direction created it. transferRevision lets a
// reopen-then-retransfer cycle post a fresh idempotency key each time.
export const crmCheques = pgTable("crm_cheques", {
  id: text("id").primaryKey(),
  direction: text("direction", { enum: crmChequeDirection }).notNull(),
  status: text("status", { enum: crmChequeStatus }).notNull(),
  chequeNumber: text("cheque_number"),
  amount: numeric("amount", { precision: 14, scale: 2 }).notNull(),
  chequeDate: timestamp("cheque_date", { mode: "string" }).notNull(),
  receiptId: text("receipt_id"),
  supplierPaymentId: text("supplier_payment_id"),
  bankLedgerAccountId: text("bank_ledger_account_id"),
  transferDate: timestamp("transfer_date", { mode: "string" }),
  transferEntryId: text("transfer_entry_id"),
  transferRevision: integer("transfer_revision").notNull(),
  createdAt: timestamp("created_at", { mode: "string" }).notNull(),
  updatedAt: timestamp("updated_at", { mode: "string" }).notNull(),
});

// One row per uploaded bank-statement line, grouped by importBatch.
// Matching links an already-posted crmJournalLines row to a statement row
// confirming it cleared — matching never posts anything new.
// matchedJournalLineId is unique: a journal line can be claimed by at most
// one statement line, enforced by the live DB's own unique index.
export const crmBankStatementLines = pgTable("crm_bank_statement_lines", {
  id: text("id").primaryKey(),
  bankAccountId: text("bank_account_id").notNull(),
  importBatch: text("import_batch").notNull(),
  txnDate: timestamp("txn_date", { mode: "string" }).notNull(),
  description: text("description").notNull(),
  reference: text("reference"),
  withdrawal: numeric("withdrawal", { precision: 14, scale: 2 }).notNull(),
  deposit: numeric("deposit", { precision: 14, scale: 2 }).notNull(),
  status: text("status", { enum: crmBankStatementLineStatus }).notNull(),
  matchedJournalLineId: text("matched_journal_line_id"),
  matchedAt: timestamp("matched_at", { mode: "string" }),
  matchedById: text("matched_by_id"),
  createdById: text("created_by_id").notNull(),
  createdAt: timestamp("created_at", { mode: "string" }).notNull(),
});

// The catch-all for cash/bank movement not already captured by a Receipt,
// Expense or SupplierPayment: deposits, withdrawals, inter-account
// transfers, bank charges, interest income, and a physical cash-count
// correction. `type` only decides which side of the entry each account
// landed on at creation time — never branched on again afterward.
export const crmCashBankTransactions = pgTable("crm_cash_bank_transactions", {
  id: text("id").primaryKey(),
  type: text("type", { enum: crmCashBankTxnType }).notNull(),
  txnDate: timestamp("txn_date", { mode: "string" }).notNull(),
  debitAccountId: text("debit_account_id").notNull(),
  creditAccountId: text("credit_account_id").notNull(),
  amount: numeric("amount", { precision: 14, scale: 2 }).notNull(),
  reference: text("reference"),
  notes: text("notes"),
  postedEntryId: text("posted_entry_id"),
  cancelledAt: timestamp("cancelled_at", { mode: "string" }),
  createdById: text("created_by_id").notNull(),
  createdAt: timestamp("created_at", { mode: "string" }).notNull(),
});

// ============================================================
// Phase 4e (unification roadmap): loans, fixed assets, depreciation, stock
// valuation. All 7 tables below already existed live from the Phase 2
// cutover (confirmed via direct information_schema introspection,
// 2026-12-12 — all at 0 rows, a clean slate). Columns transcribed 1:1 from
// that introspection, not from schema.prisma.
// ============================================================

export const crmLoanStatus = ["ACTIVE", "CLOSED", "CANCELLED"] as const;
export const crmLoanTransactionType = ["PROCESSING_FEE", "CHARGES", "TOP_UP"] as const;
export const crmFixedAssetStatus = ["ACTIVE", "DISPOSED", "CANCELLED"] as const;
export const crmStockValuationStatus = ["DRAFT", "POSTED", "CANCELLED"] as const;

// The loan register: a FEW, named, accountant-created liabilities, each with
// its OWN LedgerAccount under 2220 Loan Accounts (never 2210 Loans, which
// already carries a real pre-Phase-9 balance and must never be touched).
// outstandingPrincipal (loans.ts) is deliberately never a stored column —
// see that function's own comment.
export const crmLoans = pgTable("crm_loans", {
  id: text("id").primaryKey(),
  lenderName: text("lender_name").notNull(),
  lenderReference: text("lender_reference"),
  loanAccountId: text("loan_account_id").notNull(),
  disbursedToAccountId: text("disbursed_to_account_id").notNull(),
  principal: numeric("principal", { precision: 14, scale: 2 }).notNull(),
  annualRatePercent: numeric("annual_rate_percent", { precision: 6, scale: 3 }).notNull(),
  tenureMonths: integer("tenure_months").notNull(),
  startDate: timestamp("start_date", { mode: "string" }).notNull(),
  emiAmount: numeric("emi_amount", { precision: 14, scale: 2 }).notNull(),
  status: text("status", { enum: crmLoanStatus }).notNull(),
  disbursementEntryId: text("disbursement_entry_id"),
  closedAt: timestamp("closed_at", { mode: "string" }),
  cancelledAt: timestamp("cancelled_at", { mode: "string" }),
  notes: text("notes"),
  createdById: text("created_by_id").notNull(),
  createdAt: timestamp("created_at", { mode: "string" }).notNull(),
  updatedAt: timestamp("updated_at", { mode: "string" }).notNull(),
});

// One EMI instalment. No DB-level unique on (loanId, installmentNumber) on
// purpose — see loans.ts's recordLoanRepayment comment: the "already has a
// posted repayment" check runs in application code inside the same
// transaction as the insert, so a cancelled instalment number can be repaid.
export const crmLoanRepayments = pgTable("crm_loan_repayments", {
  id: text("id").primaryKey(),
  loanId: text("loan_id").notNull(),
  installmentNumber: integer("installment_number").notNull(),
  paidDate: timestamp("paid_date", { mode: "string" }).notNull(),
  totalPaid: numeric("total_paid", { precision: 14, scale: 2 }).notNull(),
  principalPortion: numeric("principal_portion", { precision: 14, scale: 2 }).notNull(),
  interestPortion: numeric("interest_portion", { precision: 14, scale: 2 }).notNull(),
  paidFromAccountId: text("paid_from_account_id").notNull(),
  postedEntryId: text("posted_entry_id"),
  cancelledAt: timestamp("cancelled_at", { mode: "string" }),
  createdById: text("created_by_id").notNull(),
  createdAt: timestamp("created_at", { mode: "string" }).notNull(),
});

// Everything on a loan that isn't the disbursement or an EMI: a processing
// fee / ad-hoc charge (never touches the loan balance) or a TOP_UP
// (increases the balance exactly like the original disbursement).
export const crmLoanTransactions = pgTable("crm_loan_transactions", {
  id: text("id").primaryKey(),
  loanId: text("loan_id").notNull(),
  type: text("type", { enum: crmLoanTransactionType }).notNull(),
  txnDate: timestamp("txn_date", { mode: "string" }).notNull(),
  amount: numeric("amount", { precision: 14, scale: 2 }).notNull(),
  accountId: text("account_id").notNull(),
  notes: text("notes"),
  postedEntryId: text("posted_entry_id"),
  cancelledAt: timestamp("cancelled_at", { mode: "string" }),
  createdById: text("created_by_id").notNull(),
  createdAt: timestamp("created_at", { mode: "string" }).notNull(),
});

// The fixed-asset register: a SUB-LEDGER against the shared category
// accounts (1210/1220/1230) and the contra account 1290 — the opposite end
// of the sub-ledger-vs-account axis from loans (one LedgerAccount per loan,
// but many FixedAsset rows share one category account).
export const crmFixedAssets = pgTable("crm_fixed_assets", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  assetAccountId: text("asset_account_id").notNull(),
  purchaseDate: timestamp("purchase_date", { mode: "string" }).notNull(),
  cost: numeric("cost", { precision: 14, scale: 2 }).notNull(),
  depreciationRatePercent: numeric("depreciation_rate_percent", { precision: 6, scale: 3 }).notNull(),
  salvageValue: numeric("salvage_value", { precision: 14, scale: 2 }).notNull(),
  paidFromAccountId: text("paid_from_account_id"),
  sourcePurchaseInvoiceId: text("source_purchase_invoice_id"),
  status: text("status", { enum: crmFixedAssetStatus }).notNull(),
  postedEntryId: text("posted_entry_id"),
  disposalDate: timestamp("disposal_date", { mode: "string" }),
  disposalProceeds: numeric("disposal_proceeds", { precision: 14, scale: 2 }),
  disposalEntryId: text("disposal_entry_id"),
  disposalNotes: text("disposal_notes"),
  cancelledAt: timestamp("cancelled_at", { mode: "string" }),
  createdById: text("created_by_id").notNull(),
  createdAt: timestamp("created_at", { mode: "string" }).notNull(),
  updatedAt: timestamp("updated_at", { mode: "string" }).notNull(),
});

// One financial year's WDV charge for one asset. No DB-level unique on
// (fixedAssetId, financialYear) on purpose — see fixed-assets.ts's
// postDepreciation comment, same reasoning as LoanRepayment above.
export const crmDepreciationEntries = pgTable("crm_depreciation_entries", {
  id: text("id").primaryKey(),
  fixedAssetId: text("fixed_asset_id").notNull(),
  financialYear: integer("financial_year").notNull(),
  openingWdv: numeric("opening_wdv", { precision: 14, scale: 2 }).notNull(),
  amount: numeric("amount", { precision: 14, scale: 2 }).notNull(),
  closingWdv: numeric("closing_wdv", { precision: 14, scale: 2 }).notNull(),
  postedEntryId: text("posted_entry_id"),
  cancelledAt: timestamp("cancelled_at", { mode: "string" }),
  createdById: text("created_by_id").notNull(),
  createdAt: timestamp("created_at", { mode: "string" }).notNull(),
});

// Periodic closing-stock valuation. One per FinancialPeriod (unique on
// periodId) — posting it reverses the immediately preceding period's
// valuation (opening stock) and posts this period's own closing value.
export const crmStockValuations = pgTable("crm_stock_valuations", {
  id: text("id").primaryKey(),
  companyId: text("company_id").notNull(),
  periodId: text("period_id").notNull(),
  valuationDate: timestamp("valuation_date", { mode: "string" }).notNull(),
  totalValue: numeric("total_value", { precision: 14, scale: 2 }).notNull(),
  notes: text("notes"),
  status: text("status", { enum: crmStockValuationStatus }).notNull(),
  postedEntryId: text("posted_entry_id"),
  postedAt: timestamp("posted_at", { mode: "string" }),
  cancelledAt: timestamp("cancelled_at", { mode: "string" }),
  createdById: text("created_by_id").notNull(),
  createdAt: timestamp("created_at", { mode: "string" }).notNull(),
  updatedAt: timestamp("updated_at", { mode: "string" }).notNull(),
});

// One product's line within a valuation. costSource is a plain text column
// live ("WEIGHTED_AVERAGE" | "MANUAL" in app code), not a Postgres enum —
// confirmed by introspection, unlike every status column above.
export const crmStockValuationLines = pgTable("crm_stock_valuation_lines", {
  id: text("id").primaryKey(),
  valuationId: text("valuation_id").notNull(),
  productId: text("product_id").notNull(),
  quantityOnHand: numeric("quantity_on_hand", { precision: 12, scale: 2 }).notNull(),
  unitCost: numeric("unit_cost", { precision: 14, scale: 4 }).notNull(),
  costSource: text("cost_source").notNull(),
  value: numeric("value", { precision: 14, scale: 2 }).notNull(),
});

// Phase 4f part 4 — a saved custom-report definition (column picks + filters
// over the All Transactions dataset), one per user. Already exists live at
// 0 rows (confirmed by information_schema introspection, 2026-12-17) — CRM's
// own app created it via Prisma migrate before the Phase 2 schema move, same
// situation as the Phase 4e tables. `columns`/`transactionTypes` are
// Postgres text[], Prisma's String[] mapping.
export const crmCustomReportDefinitions = pgTable("crm_custom_report_definitions", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  columns: text("columns").array().notNull(),
  transactionTypes: text("transaction_types").array().notNull(),
  partyContains: text("party_contains"),
  minAmount: numeric("min_amount", { precision: 14, scale: 2 }),
  maxAmount: numeric("max_amount", { precision: 14, scale: 2 }),
  createdById: text("created_by_id").notNull(),
  createdAt: timestamp("created_at", { mode: "string" }).notNull(),
  updatedAt: timestamp("updated_at", { mode: "string" }).notNull(),
});
