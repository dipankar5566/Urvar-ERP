import type { CUSTOMER_TYPES } from "@/modules/sales/types";
import type { DEALER_TIERS } from "@/modules/customers/types";

type CustomerType = (typeof CUSTOMER_TYPES)[number];
type DealerTier = (typeof DEALER_TIERS)[number];

export const CUSTOMER_TYPE_LABELS: Record<CustomerType, string> = {
  B2C_FARMER: "Farmer",
  B2B_RETAILER: "Retailer",
  B2B_DEALER: "Dealer",
  B2B_DISTRIBUTOR: "Distributor",
  AGRI_INPUT_SHOP: "Agri Input Shop",
  FPO_COOPERATIVE: "FPO / Cooperative",
  NGO: "NGO",
  GOVERNMENT: "Government",
  CORPORATE_FARM: "Corporate Farm",
  PLANTATION: "Plantation",
};

export const DEALER_TIER_LABELS: Record<DealerTier, string> = {
  GOLD: "Gold",
  SILVER: "Silver",
  BRONZE: "Bronze",
};

export const DEALER_TIER_VARIANT: Record<DealerTier, "default" | "secondary" | "outline"> = {
  GOLD: "default",
  SILVER: "secondary",
  BRONZE: "outline",
};
