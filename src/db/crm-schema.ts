// Read/write access to CRM's tables, which live in the `crm` Postgres schema
// (unification roadmap Phase 2) and keep Prisma's quoted PascalCase table
// names / camelCase columns — not this repo's snake_case convention — until
// the Phase 6 rename (see AGENTS.md's standing rules). Prisma generates
// cuid() ids and @updatedAt timestamps in the CRM app, not the database, so
// any insert from ERP code must supply crypto.randomUUID() and set
// updatedAt explicitly (see scripts/phase3a-*.mjs for the pattern already
// used for crm."DocumentSeries").
//
// Deliberately a separate file from schema.ts (which stays "all of ERP's own
// tables, single file" per the repo map) — this one is the ported-CRM-tables
// file and will keep growing release over release as later phases port more
// of D:\urvar-crm\prisma\schema.prisma. Only tables ERP code actually reads
// or writes are declared here; this is not a full mirror of CRM's schema.
//
// Non-functional until the crm schema actually exists (Phase 2 live
// cutover) — queries against these tables throw "schema crm does not exist"
// until then.
import { pgSchema, text, integer, boolean, timestamp, numeric, jsonb, doublePrecision } from "drizzle-orm/pg-core";

export const crmSchema = pgSchema("crm");

export const crmLeadSource = crmSchema.enum("LeadSource", [
  "WEBSITE", "META_ADS", "GOOGLE_ADS", "TRADE_SHOW", "REFERRAL", "DISTRIBUTOR",
  "DIRECT_CALL", "WHATSAPP", "ORGANIC_SEARCH", "GOVERNMENT_TENDER", "OTHER",
]);
export const crmLeadStatus = crmSchema.enum("LeadStatus", [
  "NEW", "CONTACTED", "INTERESTED", "FOLLOW_UP", "QUOTATION_SENT", "NEGOTIATION", "WON", "LOST",
]);
export const crmCustomerType = crmSchema.enum("CustomerType", [
  "B2C_FARMER", "B2B_RETAILER", "B2B_DEALER", "B2B_DISTRIBUTOR", "AGRI_INPUT_SHOP",
  "FPO_COOPERATIVE", "NGO", "GOVERNMENT", "CORPORATE_FARM", "PLANTATION",
]);
export const crmPipelineStage = crmSchema.enum("PipelineStage", [
  "NEW_LEAD", "FIRST_CONTACT", "REQUIREMENT_GATHERING", "PRODUCT_DISCUSSION", "SAMPLE_SENT",
  "QUOTATION_SENT", "NEGOTIATION", "ORDER_RECEIVED", "WON", "LOST",
]);
export const crmActivityType = crmSchema.enum("ActivityType", [
  "NOTE", "STATUS_CHANGE", "STAGE_CHANGE", "CALL_LOGGED", "FOLLOWUP_LOGGED", "FOLLOWUP_COMPLETED",
  "TASK_CREATED", "QUOTATION_CREATED", "QUOTATION_SENT", "LEAD_ASSIGNED", "LEAD_CONVERTED",
  "FILE_ATTACHED", "EMAIL_SENT", "WHATSAPP_SENT",
]);
export const crmTaskPriority = crmSchema.enum("TaskPriority", ["LOW", "MEDIUM", "HIGH"]);
export const crmFollowUpStatus = crmSchema.enum("FollowUpStatus", ["PENDING", "COMPLETED", "RESCHEDULED", "CANCELLED"]);
export const crmTaskStatus = crmSchema.enum("TaskStatus", ["OPEN", "IN_PROGRESS", "DONE", "CANCELLED"]);
export const crmNotificationType = crmSchema.enum("NotificationType", [
  "FOLLOWUP_DUE", "LEAD_ASSIGNED", "QUOTATION_RESPONSE", "TASK_ASSIGNED", "TASK_DUE", "STAGE_CHANGE", "GENERAL",
]);
export const crmNotificationChannel = crmSchema.enum("NotificationChannel", ["IN_APP", "EMAIL", "WHATSAPP"]);
export const crmDealerTier = crmSchema.enum("DealerTier", ["GOLD", "SILVER", "BRONZE"]);
export const crmProductCategory = crmSchema.enum("ProductCategory", [
  "VERMICOMPOST", "PROM", "HUMIC_ACID", "ORGANIC_FERTILIZER", "MICRONUTRIENT",
  "SOIL_CONDITIONER", "BIO_FERTILIZER", "CROP_NUTRITION",
]);
export const crmQuotationStatus = crmSchema.enum("QuotationStatus", ["DRAFT", "SENT", "ACCEPTED", "REJECTED", "EXPIRED"]);
export const crmOrderStatus = crmSchema.enum("OrderStatus", ["CONFIRMED", "DELIVERED", "CANCELLED"]);
export const crmPaymentStatus = crmSchema.enum("PaymentStatus", ["PENDING", "PARTIAL", "PAID"]);

// Minimal projection of crm."User" — just enough to show/attribute a name.
// ERP's own `users.crm_user_id` (Phase 3a) is how an ERP login maps to a row
// here; this table itself is still owned by CRM, not merged into ERP users.
export const crmUsers = crmSchema.table("User", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull(),
});

export const crmCustomers = crmSchema.table("Customer", {
  id: text("id").primaryKey(),
  customerNumber: text("customerNumber").notNull(),
  name: text("name").notNull(),
  companyName: text("companyName"),
  contactPerson: text("contactPerson"),
  customerType: crmCustomerType("customerType").notNull(),
  phone: text("phone").notNull(),
  whatsapp: text("whatsapp"),
  altPhone: text("altPhone"),
  email: text("email"),
  state: text("state").notNull(),
  district: text("district").notNull(),
  pincode: text("pincode"),
  address: text("address"),
  gstNumber: text("gstNumber"),
  panNumber: text("panNumber"),
  creditLimit: numeric("creditLimit", { precision: 12, scale: 2 }),
  outstandingAmount: numeric("outstandingAmount", { precision: 12, scale: 2 }).notNull(),
  annualPurchase: numeric("annualPurchase", { precision: 12, scale: 2 }),
  dealerTier: crmDealerTier("dealerTier"),
  territoryAssigned: text("territoryAssigned"),
  annualTargetValue: numeric("annualTargetValue", { precision: 12, scale: 2 }),
  assignedToId: text("assignedToId"),
  sourceLeadId: text("sourceLeadId"),
  isActive: boolean("isActive").notNull(),
  createdAt: timestamp("createdAt", { mode: "string" }).notNull(),
  updatedAt: timestamp("updatedAt", { mode: "string" }).notNull(),
  latitude: doublePrecision("latitude"),
  longitude: doublePrecision("longitude"),
  deletedAt: timestamp("deletedAt", { mode: "string" }),
  // Phase 5 — a rep's explicit language choice, read by the voice agent's
  // TTS language resolution ahead of the state-based guess. Confirmed live
  // via information_schema introspection, 2026-12-17.
  preferredLanguage: text("preferredLanguage"),
});

export const crmLeads = crmSchema.table("Lead", {
  id: text("id").primaryKey(),
  leadNumber: text("leadNumber").notNull(),
  name: text("name").notNull(),
  companyName: text("companyName"),
  contactPerson: text("contactPerson"),
  phone: text("phone").notNull(),
  whatsapp: text("whatsapp"),
  altPhone: text("altPhone"),
  email: text("email"),
  state: text("state").notNull(),
  district: text("district").notNull(),
  pincode: text("pincode"),
  address: text("address"),
  source: crmLeadSource("source").notNull(),
  status: crmLeadStatus("status").notNull(),
  customerType: crmCustomerType("customerType").notNull(),
  interestedProducts: text("interestedProducts"),
  expectedQuantity: text("expectedQuantity"),
  expectedMonthlyValue: numeric("expectedMonthlyValue", { precision: 12, scale: 2 }),
  estimatedValue: numeric("estimatedValue", { precision: 12, scale: 2 }),
  cropInterest: text("cropInterest"),
  isGovernmentTender: boolean("isGovernmentTender").notNull(),
  remarks: text("remarks"),
  lostReason: text("lostReason"),
  doNotCall: boolean("doNotCall").notNull(),
  doNotCallReason: text("doNotCallReason"),
  assignedToId: text("assignedToId"),
  convertedAt: timestamp("convertedAt", { mode: "string" }),
  deletedAt: timestamp("deletedAt", { mode: "string" }),
  createdAt: timestamp("createdAt", { mode: "string" }).notNull(),
  updatedAt: timestamp("updatedAt", { mode: "string" }).notNull(),
  // Phase 5 — see crmCustomers.preferredLanguage above; same rep-set,
  // never-AI-overwritten field, confirmed live the same way.
  preferredLanguage: text("preferredLanguage"),
});

export const crmPipelines = crmSchema.table("Pipeline", {
  id: text("id").primaryKey(),
  leadId: text("leadId").notNull().unique(),
  stage: crmPipelineStage("stage").notNull(),
  enteredStageAt: timestamp("enteredStageAt", { mode: "string" }).notNull(),
  expectedCloseDate: timestamp("expectedCloseDate", { mode: "string" }),
  probability: integer("probability"),
  createdAt: timestamp("createdAt", { mode: "string" }).notNull(),
  updatedAt: timestamp("updatedAt", { mode: "string" }).notNull(),
});

export const crmPipelineStageHistory = crmSchema.table("PipelineStageHistory", {
  id: text("id").primaryKey(),
  pipelineId: text("pipelineId").notNull(),
  fromStage: crmPipelineStage("fromStage"),
  toStage: crmPipelineStage("toStage").notNull(),
  movedById: text("movedById").notNull(),
  movedAt: timestamp("movedAt", { mode: "string" }).notNull(),
});

export const crmLeadActivities = crmSchema.table("LeadActivity", {
  id: text("id").primaryKey(),
  leadId: text("leadId").notNull(),
  type: crmActivityType("type").notNull(),
  description: text("description").notNull(),
  metadata: jsonb("metadata"),
  createdById: text("createdById").notNull(),
  createdAt: timestamp("createdAt", { mode: "string" }).notNull(),
});

export const crmFollowUps = crmSchema.table("FollowUp", {
  id: text("id").primaryKey(),
  leadId: text("leadId"),
  customerId: text("customerId"),
  assignedToId: text("assignedToId").notNull(),
  dueAt: timestamp("dueAt", { mode: "string" }).notNull(),
  priority: crmTaskPriority("priority").notNull(),
  status: crmFollowUpStatus("status").notNull(),
  notes: text("notes"),
  completedAt: timestamp("completedAt", { mode: "string" }),
  // Fire-once guard for the Phase 3e reminder cron (reminder-cron.ts) —
  // confirmed already present on the live crm."FollowUp" table (CRM's own
  // reminder-cron already relies on it), just not previously declared here
  // since nothing in ERP read/wrote it before this release.
  reminderSentAt: timestamp("reminderSentAt", { mode: "string" }),
  createdAt: timestamp("createdAt", { mode: "string" }).notNull(),
  updatedAt: timestamp("updatedAt", { mode: "string" }).notNull(),
});

export const crmTasks = crmSchema.table("Task", {
  id: text("id").primaryKey(),
  title: text("title").notNull(),
  description: text("description"),
  assignedToId: text("assignedToId").notNull(),
  assignedById: text("assignedById").notNull(),
  relatedLeadId: text("relatedLeadId"),
  relatedCustomerId: text("relatedCustomerId"),
  dueAt: timestamp("dueAt", { mode: "string" }),
  priority: crmTaskPriority("priority").notNull(),
  status: crmTaskStatus("status").notNull(),
  completedAt: timestamp("completedAt", { mode: "string" }),
  // Same fire-once guard as crmFollowUps.reminderSentAt above.
  reminderSentAt: timestamp("reminderSentAt", { mode: "string" }),
  createdAt: timestamp("createdAt", { mode: "string" }).notNull(),
  updatedAt: timestamp("updatedAt", { mode: "string" }).notNull(),
});

export const crmNotifications = crmSchema.table("Notification", {
  id: text("id").primaryKey(),
  userId: text("userId").notNull(),
  type: crmNotificationType("type").notNull(),
  channel: crmNotificationChannel("channel").notNull(),
  title: text("title").notNull(),
  body: text("body"),
  relatedLeadId: text("relatedLeadId"),
  relatedCustomerId: text("relatedCustomerId"),
  isRead: boolean("isRead").notNull(),
  createdAt: timestamp("createdAt", { mode: "string" }).notNull(),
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
export const crmProducts = crmSchema.table("Product", {
  id: text("id").primaryKey(),
  sku: text("sku").notNull(),
  name: text("name").notNull(),
  category: crmProductCategory("category").notNull(),
  // Phase 4b: invoicing.ts's prepareLine() needs this to resolve a verified
  // TaxRate. Nullable on the live row — a product without one cannot be
  // invoiced until an accountant fills it in (see tax.ts's refusal-to-guess
  // rule), not defaulted here.
  hsnCode: text("hsnCode"),
  unit: text("unit").notNull(),
  mrp: numeric("mrp", { precision: 12, scale: 2 }).notNull(),
  dealerPrice: numeric("dealerPrice", { precision: 12, scale: 2 }),
  distributorPrice: numeric("distributorPrice", { precision: 12, scale: 2 }),
  gstPercent: numeric("gstPercent", { precision: 5, scale: 2 }).notNull(),
  isActive: boolean("isActive").notNull(),
  description: text("description"),
  packSize: text("packSize"),
  // Phase 5 — agronomy facts the AI voice agent needs to hold a real
  // conversation with a farmer. All nullable, all authored by Urvar's own
  // agronomist; an unfilled field makes the agent say it will confirm and
  // call back rather than invent a dosage. Confirmed already live via
  // information_schema introspection, 2026-12-17.
  targetCrops: text("targetCrops"),
  problemSolved: text("problemSolved"),
  dosage: text("dosage"),
  applicationMethod: text("applicationMethod"),
  nutrientContent: text("nutrientContent"),
  benefits: text("benefits"),
  objectionNotes: text("objectionNotes"),
  availability: text("availability"),
  // Phase 3a (scripts/phase3a-link-products.mjs): nullable FK to this
  // SKU's ERP public.products row (one ERP product -> many CRM SKUs). Null
  // for any CRM SKU not yet mapped by hand.
  productId: integer("productId"),
  // Prisma's @updatedAt — set in the app, not the database (no DB default),
  // same two-id-space-style caveat as everywhere else in this file: any
  // insert from ERP code must supply it explicitly. createdAt does have a
  // DB default (CURRENT_TIMESTAMP) but is declared too, for the same reason
  // every other table here declares both explicitly.
  createdAt: timestamp("createdAt", { mode: "string" }).notNull(),
  updatedAt: timestamp("updatedAt", { mode: "string" }).notNull(),
});

export const crmQuotations = crmSchema.table("Quotation", {
  id: text("id").primaryKey(),
  quotationNumber: text("quotationNumber").notNull(),
  leadId: text("leadId"),
  customerId: text("customerId"),
  createdById: text("createdById").notNull(),
  status: crmQuotationStatus("status").notNull(),
  validUntil: timestamp("validUntil", { mode: "string" }),
  subtotal: numeric("subtotal", { precision: 14, scale: 2 }).notNull(),
  discountPercent: numeric("discountPercent", { precision: 5, scale: 2 }).notNull(),
  discountAmount: numeric("discountAmount", { precision: 14, scale: 2 }).notNull(),
  freightAmount: numeric("freightAmount", { precision: 12, scale: 2 }).notNull(),
  taxAmount: numeric("taxAmount", { precision: 14, scale: 2 }).notNull(),
  totalAmount: numeric("totalAmount", { precision: 14, scale: 2 }).notNull(),
  termsAndConditions: text("termsAndConditions"),
  notes: text("notes"),
  sentAt: timestamp("sentAt", { mode: "string" }),
  respondedAt: timestamp("respondedAt", { mode: "string" }),
  // Phase 6 of CRM's own sales-funnel roadmap: an unguessable bearer token
  // minted when a quotation first moves to SENT, letting the customer
  // accept it via an emailed link (/api/quotations/accept/[token]) with no
  // session. Nullable because DRAFT quotations have none yet.
  acceptToken: text("acceptToken"),
  createdAt: timestamp("createdAt", { mode: "string" }).notNull(),
  updatedAt: timestamp("updatedAt", { mode: "string" }).notNull(),
});

export const crmQuotationItems = crmSchema.table("QuotationItem", {
  id: text("id").primaryKey(),
  quotationId: text("quotationId").notNull(),
  productId: text("productId").notNull(),
  description: text("description"),
  quantity: numeric("quantity", { precision: 12, scale: 2 }).notNull(),
  unitPrice: numeric("unitPrice", { precision: 12, scale: 2 }).notNull(),
  discountPercent: numeric("discountPercent", { precision: 5, scale: 2 }).notNull(),
  lineTotal: numeric("lineTotal", { precision: 14, scale: 2 }).notNull(),
});

export const crmOrders = crmSchema.table("Order", {
  id: text("id").primaryKey(),
  orderNumber: text("orderNumber").notNull(),
  quotationId: text("quotationId"),
  customerId: text("customerId").notNull(),
  leadId: text("leadId"),
  totalAmount: numeric("totalAmount", { precision: 14, scale: 2 }).notNull(),
  status: crmOrderStatus("status").notNull(),
  paymentStatus: crmPaymentStatus("paymentStatus").notNull(),
  state: text("state").notNull(),
  district: text("district").notNull(),
  orderedAt: timestamp("orderedAt", { mode: "string" }).notNull(),
  deliveredAt: timestamp("deliveredAt", { mode: "string" }),
  createdById: text("createdById").notNull(),
  createdAt: timestamp("createdAt", { mode: "string" }).notNull(),
  updatedAt: timestamp("updatedAt", { mode: "string" }).notNull(),
});

export const crmOrderItems = crmSchema.table("OrderItem", {
  id: text("id").primaryKey(),
  orderId: text("orderId").notNull(),
  productId: text("productId"),
  description: text("description").notNull(),
  quantity: numeric("quantity", { precision: 12, scale: 2 }).notNull(),
  unitPrice: numeric("unitPrice", { precision: 12, scale: 2 }).notNull(),
  lineTotal: numeric("lineTotal", { precision: 14, scale: 2 }).notNull(),
  quantityInvoiced: numeric("quantityInvoiced", { precision: 12, scale: 2 }).notNull(),
  lineNumber: integer("lineNumber").notNull(),
});

// Phase 3d. Photos would attach via crm."File" (relatedFieldVisitId, now
// declared below as crmFiles) but no upload UI writes that relation yet —
// this increment is GPS check-in/out only, no photos.
export const crmFieldVisits = crmSchema.table("FieldVisit", {
  id: text("id").primaryKey(),
  leadId: text("leadId"),
  customerId: text("customerId"),
  userId: text("userId").notNull(),
  checkInAt: timestamp("checkInAt", { mode: "string" }).notNull(),
  checkInLat: doublePrecision("checkInLat").notNull(),
  checkInLng: doublePrecision("checkInLng").notNull(),
  checkInAccuracy: doublePrecision("checkInAccuracy"),
  checkOutAt: timestamp("checkOutAt", { mode: "string" }),
  checkOutLat: doublePrecision("checkOutLat"),
  checkOutLng: doublePrecision("checkOutLng"),
  checkOutAccuracy: doublePrecision("checkOutAccuracy"),
  notes: text("notes"),
  createdAt: timestamp("createdAt", { mode: "string" }).notNull(),
  updatedAt: timestamp("updatedAt", { mode: "string" }).notNull(),
});

export const crmCallDirection = crmSchema.enum("CallDirection", ["INBOUND", "OUTBOUND"]);
export const crmCallOutcome = crmSchema.enum("CallOutcome", [
  "CONNECTED", "NOT_REACHABLE", "BUSY", "INTERESTED", "FOLLOW_UP_REQUIRED",
  "QUOTATION_REQUESTED", "CONVERTED", "WRONG_NUMBER", "TRANSFERRED_TO_HUMAN",
]);
export const crmCallProvider = crmSchema.enum("CallProvider", ["MANUAL", "TWILIO", "PLIVO"]);
export const crmMessagePurpose = crmSchema.enum("MessagePurpose", ["QUOTATION_SENT", "FOLLOWUP_REMINDER", "GENERAL"]);
export const crmMessageDeliveryStatus = crmSchema.enum("MessageDeliveryStatus", ["QUEUED", "SENT", "DELIVERED", "FAILED"]);
// Phase 5 (voice agent port) — confirmed already live on crm."Call" via
// information_schema introspection, 2026-12-17 (66 real rows; CRM's own
// voice agent has been writing these columns in production all along).
export const crmCallMode = crmSchema.enum("CallMode", ["HUMAN", "AI_ASSISTED", "AI_AUTONOMOUS"]);
export const crmCallSentiment = crmSchema.enum("CallSentiment", ["POSITIVE", "NEUTRAL", "NEGATIVE", "ESCALATED"]);

export const crmCalls = crmSchema.table("Call", {
  id: text("id").primaryKey(),
  leadId: text("leadId"),
  customerId: text("customerId"),
  userId: text("userId"),
  direction: crmCallDirection("direction").notNull(),
  outcome: crmCallOutcome("outcome"),
  durationSeconds: integer("durationSeconds"),
  notes: text("notes"),
  calledAt: timestamp("calledAt", { mode: "string" }).notNull(),
  createdAt: timestamp("createdAt", { mode: "string" }).notNull(),
  provider: crmCallProvider("provider").notNull(),
  providerCallSid: text("providerCallSid"),
  providerStatus: text("providerStatus"),
  recordingUrl: text("recordingUrl"),
  recordingSid: text("recordingSid"),
  fromNumber: text("fromNumber"),
  toNumber: text("toNumber"),
  // AI Voice Agent fields (Phase 5) — supplementary to the human-picked
  // outcome/notes above, never overwritten by them. A human-logged call
  // (Phase 3d) just leaves all of these null.
  callMode: crmCallMode("callMode").notNull().default("HUMAN"),
  transcript: jsonb("transcript"),
  aiStructured: jsonb("aiStructured"),
  aiMetrics: jsonb("aiMetrics"),
  aiSummary: text("aiSummary"),
  aiSentiment: crmCallSentiment("aiSentiment"),
  aiIntentTags: text("aiIntentTags").array().notNull().default([]),
  aiAgentVersion: text("aiAgentVersion"),
  transferredToUserId: text("transferredToUserId"),
  followUpId: text("followUpId"),
});

export const crmMessageLogs = crmSchema.table("MessageLog", {
  id: text("id").primaryKey(),
  leadId: text("leadId"),
  customerId: text("customerId"),
  quotationId: text("quotationId"),
  sentById: text("sentById"),
  channel: crmNotificationChannel("channel").notNull(),
  purpose: crmMessagePurpose("purpose").notNull(),
  recipient: text("recipient").notNull(),
  subject: text("subject"),
  status: crmMessageDeliveryStatus("status").notNull(),
  providerMessageId: text("providerMessageId"),
  errorMessage: text("errorMessage"),
  createdAt: timestamp("createdAt", { mode: "string" }).notNull(),
  deliveredAt: timestamp("deliveredAt", { mode: "string" }),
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
export const crmFileCategory = crmSchema.enum("FileCategory", ["QUOTATION_PDF", "ATTACHMENT", "FIELD_VISIT_PHOTO"]);

export const crmFiles = crmSchema.table("File", {
  id: text("id").primaryKey(),
  fileName: text("fileName").notNull(),
  filePath: text("filePath").notNull(),
  mimeType: text("mimeType").notNull(),
  sizeBytes: integer("sizeBytes").notNull(),
  category: crmFileCategory("category").notNull(),
  relatedLeadId: text("relatedLeadId"),
  relatedCustomerId: text("relatedCustomerId"),
  relatedQuotationId: text("relatedQuotationId"),
  relatedPurchaseInvoiceId: text("relatedPurchaseInvoiceId"),
  relatedFieldVisitId: text("relatedFieldVisitId"),
  relatedExpenseId: text("relatedExpenseId"),
  uploadedById: text("uploadedById").notNull(),
  createdAt: timestamp("createdAt", { mode: "string" }).notNull(),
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

export const crmLedgerAccountType = crmSchema.enum("LedgerAccountType", ["ASSET", "LIABILITY", "EQUITY", "INCOME", "EXPENSE"]);
export const crmNormalBalance = crmSchema.enum("NormalBalance", ["DEBIT", "CREDIT"]);
export const crmFinancialPeriodStatus = crmSchema.enum("FinancialPeriodStatus", ["OPEN", "CLOSED", "LOCKED"]);
export const crmJournalEntryStatus = crmSchema.enum("JournalEntryStatus", ["DRAFT", "POSTED", "REVERSED"]);
// Every value the live enum actually has, not just the ones Phase 4a posts
// (MANUAL/OPENING_BALANCE/REVERSAL so far) — later phases' sourceType
// values must not need a migration to this type.
export const crmJournalSourceType = crmSchema.enum("JournalSourceType", [
  "MANUAL", "SALES_INVOICE", "RECEIPT", "CREDIT_NOTE", "DEBIT_NOTE", "SUPPLIER_BILL", "SUPPLIER_PAYMENT",
  "EXPENSE", "STOCK_MOVEMENT", "OPENING_BALANCE", "REVERSAL", "CASH_BANK_TRANSFER", "LOAN", "LOAN_REPAYMENT",
  "FIXED_ASSET", "DEPRECIATION", "ASSET_DISPOSAL", "CHEQUE_TRANSFER", "LOAN_TRANSACTION", "OTHER_INCOME",
]);
export const crmPartyType = crmSchema.enum("PartyType", ["CUSTOMER", "SUPPLIER"]);
export const crmTaxTreatment = crmSchema.enum("TaxTreatment", ["TAXABLE", "NIL_RATED", "EXEMPT", "ZERO_RATED", "NON_GST"]);

// Single-entity by design — ERP's own requireCompany() (lib/accounting/company.ts)
// returns the one active row and throws rather than returning null.
export const crmCompany = crmSchema.table("Company", {
  id: text("id").primaryKey(),
  legalName: text("legalName").notNull(),
  tradeName: text("tradeName"),
  gstin: text("gstin"),
  pan: text("pan"),
  addressLine1: text("addressLine1"),
  addressLine2: text("addressLine2"),
  city: text("city"),
  state: text("state").notNull(),
  stateCode: text("stateCode"),
  pincode: text("pincode"),
  phone: text("phone"),
  email: text("email"),
  bankName: text("bankName"),
  bankAccountNo: text("bankAccountNo"),
  bankIfsc: text("bankIfsc"),
  bankBranch: text("bankBranch"),
  fyStartMonth: integer("fyStartMonth").notNull(),
  isActive: boolean("isActive").notNull(),
  tdsCaptureEnabled: boolean("tdsCaptureEnabled").notNull(),
  createdAt: timestamp("createdAt", { mode: "string" }).notNull(),
  updatedAt: timestamp("updatedAt", { mode: "string" }).notNull(),
});

// A node in the chart of accounts. Only leaf accounts (isPostable) may carry
// postings — a parent exists to group/subtotal its children.
export const crmLedgerAccounts = crmSchema.table("LedgerAccount", {
  id: text("id").primaryKey(),
  code: text("code").notNull(),
  name: text("name").notNull(),
  type: crmLedgerAccountType("type").notNull(),
  normalBalance: crmNormalBalance("normalBalance").notNull(),
  parentId: text("parentId"),
  isPostable: boolean("isPostable").notNull(),
  isSystem: boolean("isSystem").notNull(),
  isActive: boolean("isActive").notNull(),
  description: text("description"),
  createdAt: timestamp("createdAt", { mode: "string" }).notNull(),
  updatedAt: timestamp("updatedAt", { mode: "string" }).notNull(),
});

// One month of one financial year (1 April - 31 March). A closed period
// refuses new postings (enforced in posting.ts); a locked one can never be
// reopened.
export const crmFinancialPeriods = crmSchema.table("FinancialPeriod", {
  id: text("id").primaryKey(),
  companyId: text("companyId").notNull(),
  financialYear: integer("financialYear").notNull(),
  periodNumber: integer("periodNumber").notNull(),
  label: text("label").notNull(),
  startDate: timestamp("startDate", { mode: "string" }).notNull(),
  endDate: timestamp("endDate", { mode: "string" }).notNull(),
  status: crmFinancialPeriodStatus("status").notNull(),
  closedAt: timestamp("closedAt", { mode: "string" }),
  closedById: text("closedById"),
  createdAt: timestamp("createdAt", { mode: "string" }).notNull(),
  updatedAt: timestamp("updatedAt", { mode: "string" }).notNull(),
});

// A balanced set of debits and credits. Immutable once POSTED — a mistake is
// corrected by a linked reversing entry (reverseJournalEntry), never by
// editing these rows. See lib/accounting/posting.ts, the only module
// permitted to write this table and crmJournalLines.
export const crmJournalEntries = crmSchema.table("JournalEntry", {
  id: text("id").primaryKey(),
  entryNumber: text("entryNumber").notNull(),
  entryDate: timestamp("entryDate", { mode: "string" }).notNull(),
  periodId: text("periodId").notNull(),
  narration: text("narration").notNull(),
  status: crmJournalEntryStatus("status").notNull(),
  sourceType: crmJournalSourceType("sourceType").notNull(),
  sourceId: text("sourceId"),
  idempotencyKey: text("idempotencyKey").notNull(),
  reversesEntryId: text("reversesEntryId"),
  postedById: text("postedById").notNull(),
  postedAt: timestamp("postedAt", { mode: "string" }).notNull(),
  createdAt: timestamp("createdAt", { mode: "string" }).notNull(),
});

// One side of one entry. Exactly one of debit/credit is non-zero, and both
// are non-negative — enforced in posting.ts, never by a DB constraint, same
// as everywhere else in this codebase that enforces invariants in code.
export const crmJournalLines = crmSchema.table("JournalLine", {
  id: text("id").primaryKey(),
  entryId: text("entryId").notNull(),
  lineNumber: integer("lineNumber").notNull(),
  accountId: text("accountId").notNull(),
  debit: numeric("debit", { precision: 16, scale: 2 }).notNull(),
  credit: numeric("credit", { precision: 16, scale: 2 }).notNull(),
  narration: text("narration"),
  partyType: crmPartyType("partyType"),
  partyId: text("partyId"),
  createdAt: timestamp("createdAt", { mode: "string" }).notNull(),
});

// Named links from a posting role (AccountKey, lib/accounting/account-map.ts)
// to a real account, so no account id/code is ever hardcoded at a call site.
export const crmAccountMappings = crmSchema.table("AccountMapping", {
  id: text("id").primaryKey(),
  key: text("key").notNull(),
  accountId: text("accountId").notNull(),
  description: text("description"),
  createdAt: timestamp("createdAt", { mode: "string" }).notNull(),
  updatedAt: timestamp("updatedAt", { mode: "string" }).notNull(),
});

// GST rate master, keyed by HSN. isVerified defaults false — the tax engine
// (lib/accounting/tax.ts, Phase 4b) refuses to price a line from an
// unverified row, so a rate is never silently invented.
export const crmTaxRates = crmSchema.table("TaxRate", {
  id: text("id").primaryKey(),
  hsnCode: text("hsnCode").notNull(),
  description: text("description"),
  treatment: crmTaxTreatment("treatment").notNull(),
  ratePercent: numeric("ratePercent", { precision: 5, scale: 2 }).notNull(),
  cessPercent: numeric("cessPercent", { precision: 5, scale: 2 }).notNull(),
  effectiveFrom: timestamp("effectiveFrom", { mode: "string" }).notNull(),
  effectiveTo: timestamp("effectiveTo", { mode: "string" }),
  isVerified: boolean("isVerified").notNull(),
  verifiedNote: text("verifiedNote"),
  createdAt: timestamp("createdAt", { mode: "string" }).notNull(),
  updatedAt: timestamp("updatedAt", { mode: "string" }).notNull(),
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

export const crmSalesInvoiceStatus = crmSchema.enum("SalesInvoiceStatus", [
  "DRAFT", "POSTED", "PARTIALLY_PAID", "PAID", "CANCELLED",
]);
export const crmPaymentMethod = crmSchema.enum("PaymentMethod", [
  "CASH", "BANK_TRANSFER", "UPI", "CHEQUE", "CARD", "OTHER",
]);
export const crmReceiptStatus = crmSchema.enum("ReceiptStatus", ["POSTED", "CANCELLED"]);
export const crmCreditNoteReason = crmSchema.enum("CreditNoteReason", [
  "SALES_RETURN", "RATE_DIFFERENCE", "SHORTAGE", "POST_SALE_DISCOUNT", "CANCELLATION", "OTHER",
]);

// A GST tax invoice. placeOfSupply/isInterState/customerGstin/sellerGstin/
// sellerState are a snapshot taken at issue time — never re-derived later
// even if the customer's state changes afterward. isOpeningItem marks a
// Vyapar-migration opening balance (posts to Opening Balance Equity,
// excluded from GST output registers) — Phase 4b writes none of these,
// they predate this port.
export const crmSalesInvoices = crmSchema.table("SalesInvoice", {
  id: text("id").primaryKey(),
  invoiceNumber: text("invoiceNumber").notNull(),
  companyId: text("companyId").notNull(),
  customerId: text("customerId").notNull(),
  orderId: text("orderId"),
  quotationId: text("quotationId"),
  invoiceDate: timestamp("invoiceDate", { mode: "string" }).notNull(),
  dueDate: timestamp("dueDate", { mode: "string" }),
  placeOfSupply: text("placeOfSupply").notNull(),
  isInterState: boolean("isInterState").notNull(),
  customerGstin: text("customerGstin"),
  sellerGstin: text("sellerGstin"),
  sellerState: text("sellerState").notNull(),
  reverseCharge: boolean("reverseCharge").notNull(),
  subtotal: numeric("subtotal", { precision: 14, scale: 2 }).notNull(),
  discountAmount: numeric("discountAmount", { precision: 14, scale: 2 }).notNull(),
  freightAmount: numeric("freightAmount", { precision: 12, scale: 2 }).notNull(),
  cgstAmount: numeric("cgstAmount", { precision: 14, scale: 2 }).notNull(),
  sgstAmount: numeric("sgstAmount", { precision: 14, scale: 2 }).notNull(),
  igstAmount: numeric("igstAmount", { precision: 14, scale: 2 }).notNull(),
  cessAmount: numeric("cessAmount", { precision: 14, scale: 2 }).notNull(),
  roundOff: numeric("roundOff", { precision: 6, scale: 2 }).notNull(),
  totalAmount: numeric("totalAmount", { precision: 14, scale: 2 }).notNull(),
  status: crmSalesInvoiceStatus("status").notNull(),
  isOpeningItem: boolean("isOpeningItem").notNull(),
  notes: text("notes"),
  termsAndConditions: text("termsAndConditions"),
  postedEntryId: text("postedEntryId"),
  postedAt: timestamp("postedAt", { mode: "string" }),
  cancelledAt: timestamp("cancelledAt", { mode: "string" }),
  createdById: text("createdById").notNull(),
  createdAt: timestamp("createdAt", { mode: "string" }).notNull(),
  updatedAt: timestamp("updatedAt", { mode: "string" }).notNull(),
});

// estimatedUnitCost/estimatedCostAmount: informational-only margin snapshot,
// never posted to the ledger. ERP's port always leaves these null for now —
// real weighted-average costing (weightedAverageCost in CRM's costing.ts)
// depends on PurchaseInvoice, which doesn't exist here until Phase 4c/4e.
export const crmSalesInvoiceItems = crmSchema.table("SalesInvoiceItem", {
  id: text("id").primaryKey(),
  invoiceId: text("invoiceId").notNull(),
  productId: text("productId"),
  description: text("description").notNull(),
  hsnCode: text("hsnCode"),
  unit: text("unit").notNull(),
  quantity: numeric("quantity", { precision: 12, scale: 2 }).notNull(),
  unitPrice: numeric("unitPrice", { precision: 12, scale: 2 }).notNull(),
  discountPercent: numeric("discountPercent", { precision: 5, scale: 2 }).notNull(),
  taxableValue: numeric("taxableValue", { precision: 14, scale: 2 }).notNull(),
  taxRatePercent: numeric("taxRatePercent", { precision: 5, scale: 2 }).notNull(),
  cgstAmount: numeric("cgstAmount", { precision: 14, scale: 2 }).notNull(),
  sgstAmount: numeric("sgstAmount", { precision: 14, scale: 2 }).notNull(),
  igstAmount: numeric("igstAmount", { precision: 14, scale: 2 }).notNull(),
  cessAmount: numeric("cessAmount", { precision: 14, scale: 2 }).notNull(),
  lineTotal: numeric("lineTotal", { precision: 14, scale: 2 }).notNull(),
  lineNumber: integer("lineNumber").notNull(),
  estimatedCostAmount: numeric("estimatedCostAmount", { precision: 14, scale: 2 }),
  estimatedUnitCost: numeric("estimatedUnitCost", { precision: 14, scale: 4 }),
  quantityCredited: numeric("quantityCredited", { precision: 12, scale: 2 }).notNull(),
});

// Money received, not tied to one invoice — allocated afterward across
// invoices via crmReceiptAllocations; any unallocated remainder becomes an
// advance (ADVANCE_FROM_CUSTOMER). tdsDeducted (Vyapar parity): withheld TDS
// settles an allocation like cash does, so `amount + tdsDeducted` is the
// real cap on what can be allocated. CHEQUE's special "hold in
// UNDEPOSITED_CHEQUES until it clears" workflow (lib/accounting/cheques.ts)
// is implemented as of Phase 4d — see receipts.ts's recordReceipt().
export const crmReceipts = crmSchema.table("Receipt", {
  id: text("id").primaryKey(),
  receiptNumber: text("receiptNumber").notNull(),
  companyId: text("companyId").notNull(),
  customerId: text("customerId").notNull(),
  receiptDate: timestamp("receiptDate", { mode: "string" }).notNull(),
  amount: numeric("amount", { precision: 14, scale: 2 }).notNull(),
  method: crmPaymentMethod("method").notNull(),
  reference: text("reference"),
  depositAccountId: text("depositAccountId").notNull(),
  status: crmReceiptStatus("status").notNull(),
  notes: text("notes"),
  postedEntryId: text("postedEntryId"),
  cancelledAt: timestamp("cancelledAt", { mode: "string" }),
  createdById: text("createdById").notNull(),
  createdAt: timestamp("createdAt", { mode: "string" }).notNull(),
  updatedAt: timestamp("updatedAt", { mode: "string" }).notNull(),
  tdsDeducted: numeric("tdsDeducted", { precision: 14, scale: 2 }).notNull(),
});

// Unique per (receiptId, invoiceId) pair — enforced in code (recordReceipt),
// not a DB constraint, same as every other invariant in this codebase.
export const crmReceiptAllocations = crmSchema.table("ReceiptAllocation", {
  id: text("id").primaryKey(),
  receiptId: text("receiptId").notNull(),
  invoiceId: text("invoiceId").notNull(),
  amount: numeric("amount", { precision: 14, scale: 2 }).notNull(),
  createdAt: timestamp("createdAt", { mode: "string" }).notNull(),
});

// Adjusts a posted invoice without editing/deleting it (a GST requirement).
// Prices proportionally from the ORIGINAL invoice line's already-frozen
// priced amounts — never re-resolved from the current TaxRate, since the
// original supply's tax rate must be preserved even if the rate master has
// since changed.
export const crmCreditNotes = crmSchema.table("CreditNote", {
  id: text("id").primaryKey(),
  creditNoteNumber: text("creditNoteNumber").notNull(),
  companyId: text("companyId").notNull(),
  customerId: text("customerId").notNull(),
  invoiceId: text("invoiceId"),
  noteDate: timestamp("noteDate", { mode: "string" }).notNull(),
  reason: crmCreditNoteReason("reason").notNull(),
  narration: text("narration"),
  placeOfSupply: text("placeOfSupply").notNull(),
  isInterState: boolean("isInterState").notNull(),
  subtotal: numeric("subtotal", { precision: 14, scale: 2 }).notNull(),
  cgstAmount: numeric("cgstAmount", { precision: 14, scale: 2 }).notNull(),
  sgstAmount: numeric("sgstAmount", { precision: 14, scale: 2 }).notNull(),
  igstAmount: numeric("igstAmount", { precision: 14, scale: 2 }).notNull(),
  cessAmount: numeric("cessAmount", { precision: 14, scale: 2 }).notNull(),
  roundOff: numeric("roundOff", { precision: 6, scale: 2 }).notNull(),
  totalAmount: numeric("totalAmount", { precision: 14, scale: 2 }).notNull(),
  postedEntryId: text("postedEntryId"),
  postedAt: timestamp("postedAt", { mode: "string" }),
  createdById: text("createdById").notNull(),
  createdAt: timestamp("createdAt", { mode: "string" }).notNull(),
  updatedAt: timestamp("updatedAt", { mode: "string" }).notNull(),
  cancelledAt: timestamp("cancelledAt", { mode: "string" }),
});

export const crmCreditNoteItems = crmSchema.table("CreditNoteItem", {
  id: text("id").primaryKey(),
  creditNoteId: text("creditNoteId").notNull(),
  productId: text("productId"),
  description: text("description").notNull(),
  hsnCode: text("hsnCode"),
  unit: text("unit").notNull(),
  quantity: numeric("quantity", { precision: 12, scale: 2 }).notNull(),
  unitPrice: numeric("unitPrice", { precision: 12, scale: 2 }).notNull(),
  taxableValue: numeric("taxableValue", { precision: 14, scale: 2 }).notNull(),
  taxRatePercent: numeric("taxRatePercent", { precision: 5, scale: 2 }).notNull(),
  cgstAmount: numeric("cgstAmount", { precision: 14, scale: 2 }).notNull(),
  sgstAmount: numeric("sgstAmount", { precision: 14, scale: 2 }).notNull(),
  igstAmount: numeric("igstAmount", { precision: 14, scale: 2 }).notNull(),
  cessAmount: numeric("cessAmount", { precision: 14, scale: 2 }).notNull(),
  lineTotal: numeric("lineTotal", { precision: 14, scale: 2 }).notNull(),
  lineNumber: integer("lineNumber").notNull(),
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

export const crmPurchaseInvoiceStatus = crmSchema.enum("PurchaseInvoiceStatus", [
  "DRAFT", "POSTED", "PARTIALLY_PAID", "PAID", "CANCELLED",
]);
export const crmItcEligibility = crmSchema.enum("ItcEligibility", [
  "INPUTS", "CAPITAL_GOODS", "INPUT_SERVICES", "INELIGIBLE",
]);

// CRM's own supplier record. `vendorId` is the Phase 4c merge link — null
// for any CRM supplier not yet matched to an ERP vendor (none, after
// scripts/phase4c-link-suppliers.mjs runs for the one real row that exists
// today, but future suppliers created by hand in CRM's own app would start
// unlinked same as a pre-Phase-3a crm.Product once did).
export const crmSuppliers = crmSchema.table("Supplier", {
  id: text("id").primaryKey(),
  supplierCode: text("supplierCode").notNull(),
  name: text("name").notNull(),
  contactPerson: text("contactPerson"),
  phone: text("phone"),
  email: text("email"),
  gstNumber: text("gstNumber"),
  address: text("address"),
  state: text("state"),
  district: text("district"),
  isActive: boolean("isActive").notNull(),
  notes: text("notes"),
  createdById: text("createdById").notNull(),
  createdAt: timestamp("createdAt", { mode: "string" }).notNull(),
  updatedAt: timestamp("updatedAt", { mode: "string" }).notNull(),
  vendorId: integer("vendorId"),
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
export const crmPurchaseInvoices = crmSchema.table("PurchaseInvoice", {
  id: text("id").primaryKey(),
  invoiceNumber: text("invoiceNumber").notNull(),
  supplierId: text("supplierId").notNull(),
  companyId: text("companyId"),
  invoiceDate: timestamp("invoiceDate", { mode: "string" }).notNull(),
  subtotal: numeric("subtotal", { precision: 14, scale: 2 }).notNull(),
  taxAmount: numeric("taxAmount", { precision: 14, scale: 2 }).notNull(),
  totalAmount: numeric("totalAmount", { precision: 14, scale: 2 }).notNull(),
  isInterState: boolean("isInterState"),
  cgstAmount: numeric("cgstAmount", { precision: 14, scale: 2 }).notNull(),
  sgstAmount: numeric("sgstAmount", { precision: 14, scale: 2 }).notNull(),
  igstAmount: numeric("igstAmount", { precision: 14, scale: 2 }).notNull(),
  cessAmount: numeric("cessAmount", { precision: 14, scale: 2 }).notNull(),
  supplierGstin: text("supplierGstin"),
  placeOfSupply: text("placeOfSupply"),
  isReverseCharge: boolean("isReverseCharge").notNull(),
  itcEligibility: crmItcEligibility("itcEligibility").notNull(),
  status: crmPurchaseInvoiceStatus("status").notNull(),
  isOpeningItem: boolean("isOpeningItem").notNull(),
  postedEntryId: text("postedEntryId"),
  postedAt: timestamp("postedAt", { mode: "string" }),
  cancelledAt: timestamp("cancelledAt", { mode: "string" }),
  notes: text("notes"),
  createdById: text("createdById").notNull(),
  createdAt: timestamp("createdAt", { mode: "string" }).notNull(),
  updatedAt: timestamp("updatedAt", { mode: "string" }).notNull(),
  purchaseOrderId: integer("purchaseOrderId"),
  lotId: integer("lotId"),
});

// taxRatePercent/taxableValue/cgst/sgst/igst/cess are all nullable here
// (unlike SalesInvoiceItem's NOT NULL equivalents): OCR intake never
// extracts a per-line HSN/rate, so an item captured today has none of
// these until — if ever — someone fills in an hsnCode and posting prices
// it line-by-line. Null means "line tax unavailable," never a false zero.
export const crmPurchaseInvoiceItems = crmSchema.table("PurchaseInvoiceItem", {
  id: text("id").primaryKey(),
  invoiceId: text("invoiceId").notNull(),
  productId: text("productId"),
  description: text("description").notNull(),
  quantity: numeric("quantity", { precision: 12, scale: 2 }).notNull(),
  unitPrice: numeric("unitPrice", { precision: 12, scale: 2 }).notNull(),
  lineTotal: numeric("lineTotal", { precision: 14, scale: 2 }).notNull(),
  hsnCode: text("hsnCode"),
  taxRatePercent: numeric("taxRatePercent", { precision: 5, scale: 2 }),
  taxableValue: numeric("taxableValue", { precision: 14, scale: 2 }),
  cgstAmount: numeric("cgstAmount", { precision: 14, scale: 2 }),
  sgstAmount: numeric("sgstAmount", { precision: 14, scale: 2 }),
  igstAmount: numeric("igstAmount", { precision: 14, scale: 2 }),
  cessAmount: numeric("cessAmount", { precision: 14, scale: 2 }),
});

// Mirrors crmReceipts exactly, direction reversed: money leaves a cash/bank
// account, reduces AP_TRADE for what's allocated, and anything unallocated
// becomes an advance in ADVANCE_TO_SUPPLIER. CHEQUE's cheque-hold/
// UNWITHDRAWN_CHEQUES workflow is implemented as of Phase 4d — see
// supplier-payments.ts's recordSupplierPayment().
export const crmSupplierPayments = crmSchema.table("SupplierPayment", {
  id: text("id").primaryKey(),
  paymentNumber: text("paymentNumber").notNull(),
  companyId: text("companyId").notNull(),
  supplierId: text("supplierId").notNull(),
  paymentDate: timestamp("paymentDate", { mode: "string" }).notNull(),
  amount: numeric("amount", { precision: 14, scale: 2 }).notNull(),
  method: crmPaymentMethod("method").notNull(),
  reference: text("reference"),
  paymentAccountId: text("paymentAccountId").notNull(),
  status: crmReceiptStatus("status").notNull(),
  notes: text("notes"),
  postedEntryId: text("postedEntryId"),
  cancelledAt: timestamp("cancelledAt", { mode: "string" }),
  createdById: text("createdById").notNull(),
  createdAt: timestamp("createdAt", { mode: "string" }).notNull(),
  updatedAt: timestamp("updatedAt", { mode: "string" }).notNull(),
  tdsDeducted: numeric("tdsDeducted", { precision: 14, scale: 2 }).notNull(),
});

// Unique per (paymentId, invoiceId) pair — enforced in code
// (recordSupplierPayment), not a DB constraint, same as crmReceiptAllocations.
export const crmSupplierPaymentAllocations = crmSchema.table("SupplierPaymentAllocation", {
  id: text("id").primaryKey(),
  paymentId: text("paymentId").notNull(),
  invoiceId: text("invoiceId").notNull(),
  amount: numeric("amount", { precision: 14, scale: 2 }).notNull(),
  createdAt: timestamp("createdAt", { mode: "string" }).notNull(),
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

export const crmExpenseStatus = crmSchema.enum("ExpenseStatus", ["DRAFT", "SUBMITTED", "APPROVED", "REJECTED", "CANCELLED"]);
export const crmOtherIncomeStatus = crmSchema.enum("OtherIncomeStatus", ["DRAFT", "SUBMITTED", "APPROVED", "REJECTED", "CANCELLED"]);
export const crmChequeDirection = crmSchema.enum("ChequeDirection", ["RECEIVED", "ISSUED"]);
export const crmChequeStatus = crmSchema.enum("ChequeStatus", ["OPEN", "DEPOSITED", "CLEARED", "CANCELLED"]);
export const crmBankStatementLineStatus = crmSchema.enum("BankStatementLineStatus", ["UNMATCHED", "MATCHED", "IGNORED"]);
export const crmCashBankTxnType = crmSchema.enum("CashBankTxnType", [
  "DEPOSIT", "WITHDRAWAL", "TRANSFER", "BANK_CHARGE", "INTEREST_INCOME", "CASH_ADJUSTMENT", "BANK_ADJ_INCREASE", "BANK_ADJ_DECREASE",
]);

// A simple, immediately-paid expense — rent, courier, office supplies — as
// distinct from a PurchaseInvoice, which carries an ongoing AP balance.
// DRAFT -> SUBMITTED -> APPROVED (posts in the same step) or REJECTED/
// CANCELLED. Two shapes coexist: a legacy flat amount (no items, `amount`
// entered directly) or an itemised expense (crmExpenseItems, optional GST).
export const crmExpenses = crmSchema.table("Expense", {
  id: text("id").primaryKey(),
  expenseNumber: text("expenseNumber").notNull(),
  companyId: text("companyId").notNull(),
  expenseDate: timestamp("expenseDate", { mode: "string" }).notNull(),
  categoryAccountId: text("categoryAccountId").notNull(),
  payeeName: text("payeeName").notNull(),
  description: text("description"),
  amount: numeric("amount", { precision: 14, scale: 2 }).notNull(),
  method: crmPaymentMethod("method").notNull(),
  paymentAccountId: text("paymentAccountId").notNull(),
  status: crmExpenseStatus("status").notNull(),
  submittedAt: timestamp("submittedAt", { mode: "string" }),
  approvedById: text("approvedById"),
  approvedAt: timestamp("approvedAt", { mode: "string" }),
  rejectedReason: text("rejectedReason"),
  postedEntryId: text("postedEntryId"),
  cancelledAt: timestamp("cancelledAt", { mode: "string" }),
  createdById: text("createdById").notNull(),
  createdAt: timestamp("createdAt", { mode: "string" }).notNull(),
  updatedAt: timestamp("updatedAt", { mode: "string" }).notNull(),
  cgstAmount: numeric("cgstAmount", { precision: 14, scale: 2 }).notNull(),
  claimInputCredit: boolean("claimInputCredit").notNull(),
  igstAmount: numeric("igstAmount", { precision: 14, scale: 2 }).notNull(),
  isGstApplicable: boolean("isGstApplicable").notNull(),
  roundOff: numeric("roundOff", { precision: 6, scale: 2 }).notNull(),
  sgstAmount: numeric("sgstAmount", { precision: 14, scale: 2 }).notNull(),
  subtotal: numeric("subtotal", { precision: 14, scale: 2 }).notNull(),
  transportAmount: numeric("transportAmount", { precision: 12, scale: 2 }).notNull(),
});

export const crmExpenseItems = crmSchema.table("ExpenseItem", {
  id: text("id").primaryKey(),
  expenseId: text("expenseId").notNull(),
  description: text("description").notNull(),
  quantity: numeric("quantity", { precision: 12, scale: 2 }).notNull(),
  unitPrice: numeric("unitPrice", { precision: 12, scale: 2 }).notNull(),
  taxRatePercent: numeric("taxRatePercent", { precision: 5, scale: 2 }).notNull(),
  taxableValue: numeric("taxableValue", { precision: 14, scale: 2 }).notNull(),
  taxAmount: numeric("taxAmount", { precision: 14, scale: 2 }).notNull(),
  lineTotal: numeric("lineTotal", { precision: 14, scale: 2 }).notNull(),
  lineNumber: integer("lineNumber").notNull(),
});

// The dual of crmExpenses: miscellaneous income that isn't a sale (scrap
// sold, bank interest, a one-off service charge). Same lifecycle, every
// Dr/Cr reversed — money comes IN (depositAccountId), and any GST it
// carries is always output tax owed, never a claimable credit.
export const crmOtherIncome = crmSchema.table("OtherIncome", {
  id: text("id").primaryKey(),
  incomeNumber: text("incomeNumber").notNull(),
  companyId: text("companyId").notNull(),
  incomeDate: timestamp("incomeDate", { mode: "string" }).notNull(),
  categoryAccountId: text("categoryAccountId").notNull(),
  payerName: text("payerName").notNull(),
  description: text("description"),
  amount: numeric("amount", { precision: 14, scale: 2 }).notNull(),
  isGstApplicable: boolean("isGstApplicable").notNull(),
  subtotal: numeric("subtotal", { precision: 14, scale: 2 }).notNull(),
  cgstAmount: numeric("cgstAmount", { precision: 14, scale: 2 }).notNull(),
  sgstAmount: numeric("sgstAmount", { precision: 14, scale: 2 }).notNull(),
  igstAmount: numeric("igstAmount", { precision: 14, scale: 2 }).notNull(),
  roundOff: numeric("roundOff", { precision: 6, scale: 2 }).notNull(),
  method: crmPaymentMethod("method").notNull(),
  depositAccountId: text("depositAccountId").notNull(),
  status: crmOtherIncomeStatus("status").notNull(),
  submittedAt: timestamp("submittedAt", { mode: "string" }),
  approvedById: text("approvedById"),
  approvedAt: timestamp("approvedAt", { mode: "string" }),
  rejectedReason: text("rejectedReason"),
  postedEntryId: text("postedEntryId"),
  cancelledAt: timestamp("cancelledAt", { mode: "string" }),
  createdById: text("createdById").notNull(),
  createdAt: timestamp("createdAt", { mode: "string" }).notNull(),
  updatedAt: timestamp("updatedAt", { mode: "string" }).notNull(),
});

export const crmOtherIncomeItems = crmSchema.table("OtherIncomeItem", {
  id: text("id").primaryKey(),
  otherIncomeId: text("otherIncomeId").notNull(),
  description: text("description").notNull(),
  quantity: numeric("quantity", { precision: 12, scale: 2 }).notNull(),
  unitPrice: numeric("unitPrice", { precision: 12, scale: 2 }).notNull(),
  taxRatePercent: numeric("taxRatePercent", { precision: 5, scale: 2 }).notNull(),
  taxableValue: numeric("taxableValue", { precision: 14, scale: 2 }).notNull(),
  taxAmount: numeric("taxAmount", { precision: 14, scale: 2 }).notNull(),
  lineTotal: numeric("lineTotal", { precision: 14, scale: 2 }).notNull(),
  lineNumber: integer("lineNumber").notNull(),
});

// Bank account master. The money still lives on a crmLedgerAccounts row
// under 1120 Bank Accounts (receipts/payments/transfers keep posting there
// exactly as before) — this adds only identity (number, IFSC, UPI) plus an
// opening balance, posted once against OPENING_BALANCE_EQUITY.
// `isActive` is a display flag for pickers; it does not deactivate the
// underlying ledger account.
export const crmBankAccounts = crmSchema.table("BankAccount", {
  id: text("id").primaryKey(),
  ledgerAccountId: text("ledgerAccountId").notNull(),
  displayName: text("displayName").notNull(),
  bankName: text("bankName"),
  branch: text("branch"),
  accountNumber: text("accountNumber"),
  ifsc: text("ifsc"),
  accountHolderName: text("accountHolderName"),
  upiId: text("upiId"),
  isOverdraft: boolean("isOverdraft").notNull(),
  printOnInvoice: boolean("printOnInvoice").notNull(),
  openingBalance: numeric("openingBalance", { precision: 14, scale: 2 }).notNull(),
  openingDate: timestamp("openingDate", { mode: "string" }),
  openingEntryId: text("openingEntryId"),
  openingRevision: integer("openingRevision").notNull(),
  linkedExistingLedger: boolean("linkedExistingLedger").notNull(),
  isActive: boolean("isActive").notNull(),
  createdById: text("createdById").notNull(),
  createdAt: timestamp("createdAt", { mode: "string" }).notNull(),
  updatedAt: timestamp("updatedAt", { mode: "string" }).notNull(),
  // Saved column-mapping for the next bank-statement import, so the
  // mapping step is skipped after the first upload for this bank.
  statementColumnMap: jsonb("statementColumnMap"),
});

// A cheque held in transit — RECEIVED (sits in UNDEPOSITED_CHEQUES until
// deposited/cleared) or ISSUED (sits in UNWITHDRAWN_CHEQUES until it
// clears the issuer's bank). Exactly one of receiptId/supplierPaymentId is
// set, matching which direction created it. transferRevision lets a
// reopen-then-retransfer cycle post a fresh idempotency key each time.
export const crmCheques = crmSchema.table("Cheque", {
  id: text("id").primaryKey(),
  direction: crmChequeDirection("direction").notNull(),
  status: crmChequeStatus("status").notNull(),
  chequeNumber: text("chequeNumber"),
  amount: numeric("amount", { precision: 14, scale: 2 }).notNull(),
  chequeDate: timestamp("chequeDate", { mode: "string" }).notNull(),
  receiptId: text("receiptId"),
  supplierPaymentId: text("supplierPaymentId"),
  bankLedgerAccountId: text("bankLedgerAccountId"),
  transferDate: timestamp("transferDate", { mode: "string" }),
  transferEntryId: text("transferEntryId"),
  transferRevision: integer("transferRevision").notNull(),
  createdAt: timestamp("createdAt", { mode: "string" }).notNull(),
  updatedAt: timestamp("updatedAt", { mode: "string" }).notNull(),
});

// One row per uploaded bank-statement line, grouped by importBatch.
// Matching links an already-posted crmJournalLines row to a statement row
// confirming it cleared — matching never posts anything new.
// matchedJournalLineId is unique: a journal line can be claimed by at most
// one statement line, enforced by the live DB's own unique index.
export const crmBankStatementLines = crmSchema.table("BankStatementLine", {
  id: text("id").primaryKey(),
  bankAccountId: text("bankAccountId").notNull(),
  importBatch: text("importBatch").notNull(),
  txnDate: timestamp("txnDate", { mode: "string" }).notNull(),
  description: text("description").notNull(),
  reference: text("reference"),
  withdrawal: numeric("withdrawal", { precision: 14, scale: 2 }).notNull(),
  deposit: numeric("deposit", { precision: 14, scale: 2 }).notNull(),
  status: crmBankStatementLineStatus("status").notNull(),
  matchedJournalLineId: text("matchedJournalLineId"),
  matchedAt: timestamp("matchedAt", { mode: "string" }),
  matchedById: text("matchedById"),
  createdById: text("createdById").notNull(),
  createdAt: timestamp("createdAt", { mode: "string" }).notNull(),
});

// The catch-all for cash/bank movement not already captured by a Receipt,
// Expense or SupplierPayment: deposits, withdrawals, inter-account
// transfers, bank charges, interest income, and a physical cash-count
// correction. `type` only decides which side of the entry each account
// landed on at creation time — never branched on again afterward.
export const crmCashBankTransactions = crmSchema.table("CashBankTransaction", {
  id: text("id").primaryKey(),
  type: crmCashBankTxnType("type").notNull(),
  txnDate: timestamp("txnDate", { mode: "string" }).notNull(),
  debitAccountId: text("debitAccountId").notNull(),
  creditAccountId: text("creditAccountId").notNull(),
  amount: numeric("amount", { precision: 14, scale: 2 }).notNull(),
  reference: text("reference"),
  notes: text("notes"),
  postedEntryId: text("postedEntryId"),
  cancelledAt: timestamp("cancelledAt", { mode: "string" }),
  createdById: text("createdById").notNull(),
  createdAt: timestamp("createdAt", { mode: "string" }).notNull(),
});

// ============================================================
// Phase 4e (unification roadmap): loans, fixed assets, depreciation, stock
// valuation. All 7 tables below already existed live from the Phase 2
// cutover (confirmed via direct information_schema introspection,
// 2026-12-12 — all at 0 rows, a clean slate). Columns transcribed 1:1 from
// that introspection, not from schema.prisma.
// ============================================================

export const crmLoanStatus = crmSchema.enum("LoanStatus", ["ACTIVE", "CLOSED", "CANCELLED"]);
export const crmLoanTransactionType = crmSchema.enum("LoanTransactionType", ["PROCESSING_FEE", "CHARGES", "TOP_UP"]);
export const crmFixedAssetStatus = crmSchema.enum("FixedAssetStatus", ["ACTIVE", "DISPOSED", "CANCELLED"]);
export const crmStockValuationStatus = crmSchema.enum("StockValuationStatus", ["DRAFT", "POSTED", "CANCELLED"]);

// The loan register: a FEW, named, accountant-created liabilities, each with
// its OWN LedgerAccount under 2220 Loan Accounts (never 2210 Loans, which
// already carries a real pre-Phase-9 balance and must never be touched).
// outstandingPrincipal (loans.ts) is deliberately never a stored column —
// see that function's own comment.
export const crmLoans = crmSchema.table("Loan", {
  id: text("id").primaryKey(),
  lenderName: text("lenderName").notNull(),
  lenderReference: text("lenderReference"),
  loanAccountId: text("loanAccountId").notNull(),
  disbursedToAccountId: text("disbursedToAccountId").notNull(),
  principal: numeric("principal", { precision: 14, scale: 2 }).notNull(),
  annualRatePercent: numeric("annualRatePercent", { precision: 6, scale: 3 }).notNull(),
  tenureMonths: integer("tenureMonths").notNull(),
  startDate: timestamp("startDate", { mode: "string" }).notNull(),
  emiAmount: numeric("emiAmount", { precision: 14, scale: 2 }).notNull(),
  status: crmLoanStatus("status").notNull(),
  disbursementEntryId: text("disbursementEntryId"),
  closedAt: timestamp("closedAt", { mode: "string" }),
  cancelledAt: timestamp("cancelledAt", { mode: "string" }),
  notes: text("notes"),
  createdById: text("createdById").notNull(),
  createdAt: timestamp("createdAt", { mode: "string" }).notNull(),
  updatedAt: timestamp("updatedAt", { mode: "string" }).notNull(),
});

// One EMI instalment. No DB-level unique on (loanId, installmentNumber) on
// purpose — see loans.ts's recordLoanRepayment comment: the "already has a
// posted repayment" check runs in application code inside the same
// transaction as the insert, so a cancelled instalment number can be repaid.
export const crmLoanRepayments = crmSchema.table("LoanRepayment", {
  id: text("id").primaryKey(),
  loanId: text("loanId").notNull(),
  installmentNumber: integer("installmentNumber").notNull(),
  paidDate: timestamp("paidDate", { mode: "string" }).notNull(),
  totalPaid: numeric("totalPaid", { precision: 14, scale: 2 }).notNull(),
  principalPortion: numeric("principalPortion", { precision: 14, scale: 2 }).notNull(),
  interestPortion: numeric("interestPortion", { precision: 14, scale: 2 }).notNull(),
  paidFromAccountId: text("paidFromAccountId").notNull(),
  postedEntryId: text("postedEntryId"),
  cancelledAt: timestamp("cancelledAt", { mode: "string" }),
  createdById: text("createdById").notNull(),
  createdAt: timestamp("createdAt", { mode: "string" }).notNull(),
});

// Everything on a loan that isn't the disbursement or an EMI: a processing
// fee / ad-hoc charge (never touches the loan balance) or a TOP_UP
// (increases the balance exactly like the original disbursement).
export const crmLoanTransactions = crmSchema.table("LoanTransaction", {
  id: text("id").primaryKey(),
  loanId: text("loanId").notNull(),
  type: crmLoanTransactionType("type").notNull(),
  txnDate: timestamp("txnDate", { mode: "string" }).notNull(),
  amount: numeric("amount", { precision: 14, scale: 2 }).notNull(),
  accountId: text("accountId").notNull(),
  notes: text("notes"),
  postedEntryId: text("postedEntryId"),
  cancelledAt: timestamp("cancelledAt", { mode: "string" }),
  createdById: text("createdById").notNull(),
  createdAt: timestamp("createdAt", { mode: "string" }).notNull(),
});

// The fixed-asset register: a SUB-LEDGER against the shared category
// accounts (1210/1220/1230) and the contra account 1290 — the opposite end
// of the sub-ledger-vs-account axis from loans (one LedgerAccount per loan,
// but many FixedAsset rows share one category account).
export const crmFixedAssets = crmSchema.table("FixedAsset", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  assetAccountId: text("assetAccountId").notNull(),
  purchaseDate: timestamp("purchaseDate", { mode: "string" }).notNull(),
  cost: numeric("cost", { precision: 14, scale: 2 }).notNull(),
  depreciationRatePercent: numeric("depreciationRatePercent", { precision: 6, scale: 3 }).notNull(),
  salvageValue: numeric("salvageValue", { precision: 14, scale: 2 }).notNull(),
  paidFromAccountId: text("paidFromAccountId"),
  sourcePurchaseInvoiceId: text("sourcePurchaseInvoiceId"),
  status: crmFixedAssetStatus("status").notNull(),
  postedEntryId: text("postedEntryId"),
  disposalDate: timestamp("disposalDate", { mode: "string" }),
  disposalProceeds: numeric("disposalProceeds", { precision: 14, scale: 2 }),
  disposalEntryId: text("disposalEntryId"),
  disposalNotes: text("disposalNotes"),
  cancelledAt: timestamp("cancelledAt", { mode: "string" }),
  createdById: text("createdById").notNull(),
  createdAt: timestamp("createdAt", { mode: "string" }).notNull(),
  updatedAt: timestamp("updatedAt", { mode: "string" }).notNull(),
});

// One financial year's WDV charge for one asset. No DB-level unique on
// (fixedAssetId, financialYear) on purpose — see fixed-assets.ts's
// postDepreciation comment, same reasoning as LoanRepayment above.
export const crmDepreciationEntries = crmSchema.table("DepreciationEntry", {
  id: text("id").primaryKey(),
  fixedAssetId: text("fixedAssetId").notNull(),
  financialYear: integer("financialYear").notNull(),
  openingWdv: numeric("openingWdv", { precision: 14, scale: 2 }).notNull(),
  amount: numeric("amount", { precision: 14, scale: 2 }).notNull(),
  closingWdv: numeric("closingWdv", { precision: 14, scale: 2 }).notNull(),
  postedEntryId: text("postedEntryId"),
  cancelledAt: timestamp("cancelledAt", { mode: "string" }),
  createdById: text("createdById").notNull(),
  createdAt: timestamp("createdAt", { mode: "string" }).notNull(),
});

// Periodic closing-stock valuation. One per FinancialPeriod (unique on
// periodId) — posting it reverses the immediately preceding period's
// valuation (opening stock) and posts this period's own closing value.
export const crmStockValuations = crmSchema.table("StockValuation", {
  id: text("id").primaryKey(),
  companyId: text("companyId").notNull(),
  periodId: text("periodId").notNull(),
  valuationDate: timestamp("valuationDate", { mode: "string" }).notNull(),
  totalValue: numeric("totalValue", { precision: 14, scale: 2 }).notNull(),
  notes: text("notes"),
  status: crmStockValuationStatus("status").notNull(),
  postedEntryId: text("postedEntryId"),
  postedAt: timestamp("postedAt", { mode: "string" }),
  cancelledAt: timestamp("cancelledAt", { mode: "string" }),
  createdById: text("createdById").notNull(),
  createdAt: timestamp("createdAt", { mode: "string" }).notNull(),
  updatedAt: timestamp("updatedAt", { mode: "string" }).notNull(),
});

// One product's line within a valuation. costSource is a plain text column
// live ("WEIGHTED_AVERAGE" | "MANUAL" in app code), not a Postgres enum —
// confirmed by introspection, unlike every status column above.
export const crmStockValuationLines = crmSchema.table("StockValuationLine", {
  id: text("id").primaryKey(),
  valuationId: text("valuationId").notNull(),
  productId: text("productId").notNull(),
  quantityOnHand: numeric("quantityOnHand", { precision: 12, scale: 2 }).notNull(),
  unitCost: numeric("unitCost", { precision: 14, scale: 4 }).notNull(),
  costSource: text("costSource").notNull(),
  value: numeric("value", { precision: 14, scale: 2 }).notNull(),
});

// Phase 4f part 4 — a saved custom-report definition (column picks + filters
// over the All Transactions dataset), one per user. Already exists live at
// 0 rows (confirmed by information_schema introspection, 2026-12-17) — CRM's
// own app created it via Prisma migrate before the Phase 2 schema move, same
// situation as the Phase 4e tables. `columns`/`transactionTypes` are
// Postgres text[], Prisma's String[] mapping.
export const crmCustomReportDefinitions = crmSchema.table("CustomReportDefinition", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  columns: text("columns").array().notNull(),
  transactionTypes: text("transactionTypes").array().notNull(),
  partyContains: text("partyContains"),
  minAmount: numeric("minAmount", { precision: 14, scale: 2 }),
  maxAmount: numeric("maxAmount", { precision: 14, scale: 2 }),
  createdById: text("createdById").notNull(),
  createdAt: timestamp("createdAt", { mode: "string" }).notNull(),
  updatedAt: timestamp("updatedAt", { mode: "string" }).notNull(),
});
