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
