import type { CALL_OUTCOMES } from "@/modules/calls/types";

type CallOutcome = (typeof CALL_OUTCOMES)[number];

export const CALL_OUTCOME_LABELS: Record<CallOutcome, string> = {
  CONNECTED: "Connected",
  NOT_REACHABLE: "Not Reachable",
  BUSY: "Busy",
  INTERESTED: "Interested",
  FOLLOW_UP_REQUIRED: "Follow-up Required",
  QUOTATION_REQUESTED: "Quotation Requested",
  CONVERTED: "Converted",
  WRONG_NUMBER: "Wrong Number",
  TRANSFERRED_TO_HUMAN: "Transferred",
};

export const CALL_OUTCOME_VARIANT: Record<CallOutcome, "default" | "secondary" | "destructive" | "outline"> = {
  CONNECTED: "default",
  NOT_REACHABLE: "outline",
  BUSY: "outline",
  INTERESTED: "default",
  FOLLOW_UP_REQUIRED: "secondary",
  QUOTATION_REQUESTED: "secondary",
  CONVERTED: "default",
  WRONG_NUMBER: "destructive",
  TRANSFERRED_TO_HUMAN: "secondary",
};
