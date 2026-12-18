import type { crmProductCategory } from "@/db/crm-schema";

type Category = (typeof crmProductCategory)[number];

export const SALES_PRODUCT_CATEGORY_LABELS: Record<Category, string> = {
  VERMICOMPOST: "Vermicompost",
  PROM: "PROM",
  HUMIC_ACID: "Humic Acid",
  ORGANIC_FERTILIZER: "Organic Fertilizer",
  MICRONUTRIENT: "Micronutrient",
  SOIL_CONDITIONER: "Soil Conditioner",
  BIO_FERTILIZER: "Bio Fertilizer",
  CROP_NUTRITION: "Crop Nutrition",
};

export const SALES_PRODUCT_CATEGORIES = Object.keys(SALES_PRODUCT_CATEGORY_LABELS) as Category[];
