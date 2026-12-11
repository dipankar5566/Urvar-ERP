import type { InferSelectModel } from "drizzle-orm";
import { crmCustomers } from "@/db/crm-schema";

export type Customer = InferSelectModel<typeof crmCustomers>;

export const DEALER_TIERS = ["GOLD", "SILVER", "BRONZE"] as const;

// Target fields a customer-import spreadsheet row can map onto, same set
// CRM's own import wizard uses (src/lib/customer-import.ts in
// D:\urvar-crm) minus preferredLanguage (Phase 5, not ERP's sales module).
export const CUSTOMER_IMPORT_FIELDS = [
  "name",
  "phone",
  "customerType",
  "state",
  "district",
  "companyName",
  "contactPerson",
  "whatsapp",
  "email",
  "pincode",
  "address",
  "gstNumber",
  "panNumber",
  "creditLimit",
  "outstandingAmount",
  "dealerTier",
  "territoryAssigned",
] as const;

export type CustomerImportField = (typeof CUSTOMER_IMPORT_FIELDS)[number];
