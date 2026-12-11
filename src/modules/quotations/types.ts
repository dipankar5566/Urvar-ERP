import type { InferSelectModel } from "drizzle-orm";
import { crmQuotations, crmQuotationItems, crmOrders, crmOrderItems, crmProducts } from "@/db/crm-schema";

export type Quotation = InferSelectModel<typeof crmQuotations>;
export type QuotationItem = InferSelectModel<typeof crmQuotationItems>;
export type Order = InferSelectModel<typeof crmOrders>;
export type OrderItem = InferSelectModel<typeof crmOrderItems>;
export type Product = InferSelectModel<typeof crmProducts>;

export const QUOTATION_STATUSES = ["DRAFT", "SENT", "ACCEPTED", "REJECTED", "EXPIRED"] as const;
export const ORDER_STATUSES = ["CONFIRMED", "DELIVERED", "CANCELLED"] as const;
export const PAYMENT_STATUSES = ["PENDING", "PARTIAL", "PAID"] as const;
