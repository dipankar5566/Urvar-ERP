import type { InferSelectModel } from "drizzle-orm";
import { crmLeads, crmPipelines, crmFollowUps, crmTasks, crmNotifications } from "@/db/crm-schema";

export type Lead = InferSelectModel<typeof crmLeads>;
export type Pipeline = InferSelectModel<typeof crmPipelines>;
export type FollowUp = InferSelectModel<typeof crmFollowUps>;
export type Task = InferSelectModel<typeof crmTasks>;
export type Notification = InferSelectModel<typeof crmNotifications>;

export const PIPELINE_STAGES = [
  "NEW_LEAD",
  "FIRST_CONTACT",
  "REQUIREMENT_GATHERING",
  "PRODUCT_DISCUSSION",
  "SAMPLE_SENT",
  "QUOTATION_SENT",
  "NEGOTIATION",
  "ORDER_RECEIVED",
  "WON",
  "LOST",
] as const;

export const LEAD_STATUSES = [
  "NEW",
  "CONTACTED",
  "INTERESTED",
  "FOLLOW_UP",
  "QUOTATION_SENT",
  "NEGOTIATION",
  "WON",
  "LOST",
] as const;

// Mirrors crmLeadSource/crmCustomerType in src/db/crm-schema.ts — kept as a
// plain string-literal array (not read off the Drizzle enum object) so Zod
// schemas and client components can import it without pulling in Drizzle,
// same split already used for PIPELINE_STAGES vs crmPipelineStage above.
export const LEAD_SOURCES = [
  "WEBSITE",
  "META_ADS",
  "GOOGLE_ADS",
  "TRADE_SHOW",
  "REFERRAL",
  "DISTRIBUTOR",
  "DIRECT_CALL",
  "WHATSAPP",
  "ORGANIC_SEARCH",
  "GOVERNMENT_TENDER",
  "OTHER",
] as const;

export const CUSTOMER_TYPES = [
  "B2C_FARMER",
  "B2B_RETAILER",
  "B2B_DEALER",
  "B2B_DISTRIBUTOR",
  "AGRI_INPUT_SHOP",
  "FPO_COOPERATIVE",
  "NGO",
  "GOVERNMENT",
  "CORPORATE_FARM",
  "PLANTATION",
] as const;

// Target fields a lead-import spreadsheet row can map onto, same set CRM's
// own import wizard uses (src/lib/lead-import.ts in D:\urvar-crm) minus the
// fields ERP doesn't carry yet (preferredLanguage — Plivo/voice-agent is
// Phase 5, not ERP's sales module).
export const LEAD_IMPORT_FIELDS = [
  "name",
  "phone",
  "source",
  "customerType",
  "state",
  "district",
  "companyName",
  "contactPerson",
  "whatsapp",
  "email",
  "pincode",
  "address",
  "interestedProducts",
  "expectedQuantity",
  "expectedMonthlyValue",
  "estimatedValue",
  "cropInterest",
  "remarks",
] as const;

export type LeadImportField = (typeof LEAD_IMPORT_FIELDS)[number];
