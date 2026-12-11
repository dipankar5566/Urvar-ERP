import type { InferSelectModel } from "drizzle-orm";
import { crmFieldVisits } from "@/db/crm-schema";

export type FieldVisit = InferSelectModel<typeof crmFieldVisits>;

export type GeoPoint = { lat: number; lng: number; accuracy?: number };
