import type { PIPELINE_STAGES, LEAD_STATUSES } from "@/modules/sales/types";

type Stage = (typeof PIPELINE_STAGES)[number];
type LeadStatus = (typeof LEAD_STATUSES)[number];

export const STAGE_LABELS: Record<Stage, string> = {
  NEW_LEAD: "New Lead",
  FIRST_CONTACT: "First Contact",
  REQUIREMENT_GATHERING: "Requirement Gathering",
  PRODUCT_DISCUSSION: "Product Discussion",
  SAMPLE_SENT: "Sample Sent",
  QUOTATION_SENT: "Quotation Sent",
  NEGOTIATION: "Negotiation",
  ORDER_RECEIVED: "Order Received",
  WON: "Won",
  LOST: "Lost",
};

export const LEAD_STATUS_LABELS: Record<LeadStatus, string> = {
  NEW: "New",
  CONTACTED: "Contacted",
  INTERESTED: "Interested",
  FOLLOW_UP: "Follow-up",
  QUOTATION_SENT: "Quotation Sent",
  NEGOTIATION: "Negotiation",
  WON: "Won",
  LOST: "Lost",
};

export const LEAD_STATUS_VARIANT: Record<LeadStatus, "default" | "secondary" | "destructive" | "outline"> = {
  NEW: "outline",
  CONTACTED: "default",
  INTERESTED: "default",
  FOLLOW_UP: "secondary",
  QUOTATION_SENT: "secondary",
  NEGOTIATION: "secondary",
  WON: "secondary",
  LOST: "destructive",
};
