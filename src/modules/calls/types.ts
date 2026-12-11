import type { InferSelectModel } from "drizzle-orm";
import { crmCalls, crmMessageLogs } from "@/db/crm-schema";

export type Call = InferSelectModel<typeof crmCalls>;
export type MessageLog = InferSelectModel<typeof crmMessageLogs>;

export const CALL_DIRECTIONS = ["INBOUND", "OUTBOUND"] as const;
export const CALL_OUTCOMES = [
  "CONNECTED",
  "NOT_REACHABLE",
  "BUSY",
  "INTERESTED",
  "FOLLOW_UP_REQUIRED",
  "QUOTATION_REQUESTED",
  "CONVERTED",
  "WRONG_NUMBER",
  "TRANSFERRED_TO_HUMAN",
] as const;
