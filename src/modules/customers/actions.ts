"use server";

import { randomUUID } from "crypto";
import { Readable } from "node:stream";
import { revalidatePath } from "next/cache";
import ExcelJS from "exceljs";
import { z } from "zod";
import { eq, and, inArray, isNull } from "drizzle-orm";
import { db, type Tx } from "@/db";
import { crmCustomers, crmLeads, crmPipelines, crmPipelineStageHistory, crmLeadActivities } from "@/db/crm-schema";
import { requireCapability } from "@/lib/session";
import { atomic, writeAudit } from "@/lib/ledger";
import { nextCustomerNumber } from "@/lib/numbering";
import { CUSTOMER_TYPES } from "@/modules/sales/types";
import { DEALER_TIERS, type CustomerImportField } from "@/modules/customers/types";
import type { ActionResult } from "@/modules/masters/actions";

function fail(e: unknown): ActionResult {
  return { ok: false, error: e instanceof Error ? e.message : "Something went wrong" };
}

// Every mutation here needs the acting ERP user mapped to a crm."User" row
// (Phase 3a), same reason src/modules/sales/actions.ts's own copy of this
// exists — deliberately duplicated per this repo's "no shared action-local
// helper" convention (see AGENTS.md's actions.ts fail() note).
async function requireCrmIdentity() {
  const user = await requireCapability("sales");
  if (!user.crmUserId) {
    throw new Error("Your account isn't linked to a CRM identity yet — ask an admin to run the Phase 3a user migration");
  }
  return { ...user, crmUserId: user.crmUserId };
}

const optionalText = z
  .string()
  .trim()
  .nullish()
  .transform((v) => (v && v !== "" ? v : null));

const optionalNumber = z.coerce.number().nonnegative().nullish().transform((v) => (v ?? null));

const customerFormSchema = z.object({
  name: z.string().trim().min(2, "Name is required"),
  phone: z.string().trim().min(10, "Valid phone number required (min 10 digits)").max(15),
  customerType: z.enum(CUSTOMER_TYPES),
  state: z.string().trim().min(1, "State is required"),
  district: z.string().trim().min(1, "District is required"),
  companyName: optionalText,
  contactPerson: optionalText,
  whatsapp: optionalText,
  email: optionalText,
  pincode: optionalText,
  address: optionalText,
  gstNumber: optionalText,
  panNumber: optionalText,
  creditLimit: optionalNumber,
  dealerTier: z.enum(DEALER_TIERS).nullish().transform((v) => v ?? null),
  territoryAssigned: optionalText,
});

export async function createCustomer(formData: FormData): Promise<ActionResult> {
  try {
    const user = await requireCrmIdentity();
    const raw = Object.fromEntries(formData);
    const data = customerFormSchema.parse(raw);

    await atomic(async (tx: Tx) => {
      const customerId = randomUUID();
      const customerNumber = await nextCustomerNumber(tx);
      const now = new Date().toISOString();

      await tx.insert(crmCustomers).values({
        id: customerId,
        customerNumber,
        name: data.name,
        companyName: data.companyName,
        contactPerson: data.contactPerson,
        customerType: data.customerType,
        phone: data.phone,
        whatsapp: data.whatsapp,
        altPhone: null,
        email: data.email,
        state: data.state,
        district: data.district,
        pincode: data.pincode,
        address: data.address,
        gstNumber: data.gstNumber,
        panNumber: data.panNumber,
        creditLimit: data.creditLimit === null ? null : String(data.creditLimit),
        outstandingAmount: "0",
        annualPurchase: null,
        dealerTier: data.dealerTier,
        territoryAssigned: data.territoryAssigned,
        annualTargetValue: null,
        assignedToId: user.crmUserId,
        sourceLeadId: null,
        isActive: true,
        createdAt: now,
        updatedAt: now,
        latitude: null,
        longitude: null,
        deletedAt: null,
      });

      await writeAudit(tx, {
        actorId: user.id,
        action: "sales.create_customer",
        entity: "crm.Customer",
        after: { customerId, customerNumber, name: data.name, phone: data.phone },
      });
    });

    revalidatePath("/customers");
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

export async function updateCustomer(customerId: string, formData: FormData): Promise<ActionResult> {
  try {
    const user = await requireCrmIdentity();
    const raw = Object.fromEntries(formData);
    const data = customerFormSchema.parse(raw);

    await atomic(async (tx: Tx) => {
      const before = (await tx.select().from(crmCustomers).where(eq(crmCustomers.id, customerId)))[0];
      if (!before) throw new Error("Customer not found");

      await tx
        .update(crmCustomers)
        .set({
          name: data.name,
          companyName: data.companyName,
          contactPerson: data.contactPerson,
          customerType: data.customerType,
          phone: data.phone,
          whatsapp: data.whatsapp,
          email: data.email,
          state: data.state,
          district: data.district,
          pincode: data.pincode,
          address: data.address,
          gstNumber: data.gstNumber,
          panNumber: data.panNumber,
          creditLimit: data.creditLimit === null ? null : String(data.creditLimit),
          dealerTier: data.dealerTier,
          territoryAssigned: data.territoryAssigned,
          updatedAt: new Date().toISOString(),
        })
        .where(eq(crmCustomers.id, customerId));

      await writeAudit(tx, {
        actorId: user.id,
        action: "sales.update_customer",
        entity: "crm.Customer",
        before,
        after: data,
      });
    });

    revalidatePath("/customers");
    revalidatePath(`/customers/${customerId}`);
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

const locationSchema = z.object({
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
});

export async function updateCustomerLocation(customerId: string, latitude: number, longitude: number): Promise<ActionResult> {
  try {
    const user = await requireCrmIdentity();
    const data = locationSchema.parse({ latitude, longitude });

    await atomic(async (tx: Tx) => {
      await tx
        .update(crmCustomers)
        .set({ latitude: data.latitude, longitude: data.longitude, updatedAt: new Date().toISOString() })
        .where(eq(crmCustomers.id, customerId));

      await writeAudit(tx, {
        actorId: user.id,
        action: "sales.update_customer_location",
        entity: "crm.Customer",
        after: { customerId, ...data },
      });
    });

    revalidatePath(`/customers/${customerId}`);
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

// ---------- Convert a Lead to a Customer ----------
// Mirrors D:\urvar-crm's convertLead (src/app/(dashboard)/leads/actions.ts):
// creates the Customer from the lead's fields, marks the lead converted +
// WON, advances its pipeline to WON (with stage history), and logs a
// LEAD_CONVERTED activity — same shape, ERP-native plumbing (atomic +
// writeAudit instead of a bare prisma.$transaction).
export async function convertLeadToCustomer(leadId: string): Promise<ActionResult & { customerId?: string }> {
  try {
    const user = await requireCrmIdentity();

    let customerId = "";
    await atomic(async (tx: Tx) => {
      const lead = (await tx.select().from(crmLeads).where(eq(crmLeads.id, leadId)))[0];
      if (!lead) throw new Error("Lead not found");
      if (lead.convertedAt) throw new Error("This lead has already been converted");

      const pipeline = (await tx.select().from(crmPipelines).where(eq(crmPipelines.leadId, leadId)))[0] ?? null;
      const now = new Date().toISOString();
      customerId = randomUUID();
      const customerNumber = await nextCustomerNumber(tx);

      await tx.insert(crmCustomers).values({
        id: customerId,
        customerNumber,
        name: lead.name,
        companyName: lead.companyName,
        contactPerson: lead.contactPerson,
        customerType: lead.customerType,
        phone: lead.phone,
        whatsapp: lead.whatsapp,
        altPhone: null,
        email: lead.email,
        state: lead.state,
        district: lead.district,
        pincode: lead.pincode,
        address: lead.address,
        gstNumber: null,
        panNumber: null,
        creditLimit: null,
        outstandingAmount: "0",
        annualPurchase: null,
        dealerTier: null,
        territoryAssigned: null,
        annualTargetValue: null,
        assignedToId: lead.assignedToId,
        sourceLeadId: lead.id,
        isActive: true,
        createdAt: now,
        updatedAt: now,
        latitude: null,
        longitude: null,
        deletedAt: null,
      });

      await tx.update(crmLeads).set({ convertedAt: now, status: "WON", updatedAt: now }).where(eq(crmLeads.id, leadId));

      if (pipeline && pipeline.stage !== "WON") {
        await tx
          .update(crmPipelines)
          .set({ stage: "WON", enteredStageAt: now, updatedAt: now })
          .where(eq(crmPipelines.id, pipeline.id));
        await tx.insert(crmPipelineStageHistory).values({
          id: randomUUID(),
          pipelineId: pipeline.id,
          fromStage: pipeline.stage,
          toStage: "WON",
          movedById: user.crmUserId,
          movedAt: now,
        });
      }

      await tx.insert(crmLeadActivities).values({
        id: randomUUID(),
        leadId,
        type: "LEAD_CONVERTED",
        description: `Converted to customer ${customerNumber}.`,
        createdById: user.crmUserId,
        createdAt: now,
      });

      await writeAudit(tx, {
        actorId: user.id,
        action: "sales.convert_lead",
        entity: "crm.Customer",
        after: { leadId, customerId, customerNumber },
      });
    });

    revalidatePath("/sales");
    revalidatePath(`/sales/${leadId}`);
    revalidatePath("/customers");
    return { ok: true, customerId };
  } catch (e) {
    return fail(e);
  }
}

// ---------- Customer import (XLSX/CSV) ----------
// Same scoped-down pattern as sales/actions.ts's lead import — auto-mapped
// columns/values, no interactive remapping, dedupe by phone against
// existing customers (and leads, so an imported "customer" row that's
// really still a lead doesn't silently fork into two records).

function normalizeHeader(h: string): string {
  return h.toLowerCase().replace(/[^a-z0-9]/g, "");
}

const HEADER_SYNONYMS: Record<string, CustomerImportField> = {
  name: "name",
  customername: "name",
  phone: "phone",
  phonenumber: "phone",
  mobile: "phone",
  mobilenumber: "phone",
  customertype: "customerType",
  type: "customerType",
  state: "state",
  district: "district",
  companyname: "companyName",
  company: "companyName",
  contactperson: "contactPerson",
  contact: "contactPerson",
  whatsapp: "whatsapp",
  whatsappnumber: "whatsapp",
  email: "email",
  emailaddress: "email",
  pincode: "pincode",
  pin: "pincode",
  zipcode: "pincode",
  address: "address",
  gstnumber: "gstNumber",
  gst: "gstNumber",
  gstin: "gstNumber",
  pannumber: "panNumber",
  pan: "panNumber",
  creditlimit: "creditLimit",
  outstandingamount: "outstandingAmount",
  outstanding: "outstandingAmount",
  dealertier: "dealerTier",
  tier: "dealerTier",
  territoryassigned: "territoryAssigned",
  territory: "territoryAssigned",
};

function autoMapColumns(headers: string[]): Partial<Record<CustomerImportField, string>> {
  const mapping: Partial<Record<CustomerImportField, string>> = {};
  for (const header of headers) {
    const field = HEADER_SYNONYMS[normalizeHeader(header)];
    if (field && !mapping[field]) mapping[field] = header;
  }
  return mapping;
}

const CUSTOMER_TYPE_KEYWORDS: [RegExp, (typeof CUSTOMER_TYPES)[number]][] = [
  [/farm/i, "B2C_FARMER"],
  [/distrib/i, "B2B_DISTRIBUTOR"],
  [/dealer/i, "B2B_DEALER"],
  [/agri.?input/i, "AGRI_INPUT_SHOP"],
  [/retail|shop/i, "B2B_RETAILER"],
  [/fpo|coop/i, "FPO_COOPERATIVE"],
  [/ngo/i, "NGO"],
  [/govt|government|tender/i, "GOVERNMENT"],
  [/corporate/i, "CORPORATE_FARM"],
  [/plantation/i, "PLANTATION"],
];

const DEALER_TIER_KEYWORDS: [RegExp, (typeof DEALER_TIERS)[number]][] = [
  [/gold/i, "GOLD"],
  [/silver/i, "SILVER"],
  [/bronze/i, "BRONZE"],
];

function guessFromKeywords<T extends string>(value: string | undefined, keywords: [RegExp, T][]): T | null {
  if (!value) return null;
  for (const [pattern, result] of keywords) {
    if (pattern.test(value)) return result;
  }
  return null;
}

async function parseSpreadsheet(file: File): Promise<{ headers: string[]; rows: Record<string, string>[] }> {
  const buffer = Buffer.from(await file.arrayBuffer());
  const workbook = new ExcelJS.Workbook();
  const isCsv = file.name.toLowerCase().endsWith(".csv");

  // exceljs's .d.ts wants Buffer<ArrayBuffer>; Buffer.from() in this
  // project's @types/node version returns the wider Buffer<ArrayBufferLike>
  // — same real Buffer at runtime, `as any` only bypasses the type-level
  // generic mismatch (no runtime effect).
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const exceljsBuffer = buffer as any;
  let worksheet: ExcelJS.Worksheet | undefined;
  if (isCsv) {
    worksheet = await workbook.csv.read(Readable.from(exceljsBuffer));
  } else {
    await workbook.xlsx.load(exceljsBuffer);
    worksheet = workbook.worksheets[0];
  }
  if (!worksheet) throw new Error("No data found in the uploaded file");

  const headers: string[] = [];
  worksheet.getRow(1).eachCell({ includeEmpty: false }, (cell, colNumber) => {
    headers[colNumber - 1] = String(cell.value ?? "").trim();
  });

  const cellText = (value: ExcelJS.CellValue): string => {
    if (value === null || value === undefined) return "";
    if (typeof value === "object" && "text" in value) return String((value as { text: unknown }).text ?? "").trim();
    if (typeof value === "object" && "result" in value) return String((value as { result: unknown }).result ?? "").trim();
    return String(value).trim();
  };

  const rows: Record<string, string>[] = [];
  worksheet.eachRow((row, rowNumber) => {
    if (rowNumber === 1) return;
    const record: Record<string, string> = {};
    let hasAny = false;
    headers.forEach((header, i) => {
      if (!header) return;
      const text = cellText(row.getCell(i + 1).value);
      if (text) hasAny = true;
      record[header] = text;
    });
    if (hasAny) rows.push(record);
  });

  return { headers: headers.filter(Boolean), rows };
}

const customerImportRowSchema = z.object({
  name: z.string().trim().min(2, "Name is required"),
  phone: z.string().trim().min(10, "Valid phone number required (min 10 digits)").max(15),
  customerType: z.enum(CUSTOMER_TYPES),
  state: z.string().trim().min(1, "State is required"),
  district: z.string().trim().min(1, "District is required"),
  companyName: optionalText,
  contactPerson: optionalText,
  whatsapp: optionalText,
  email: optionalText,
  pincode: optionalText,
  address: optionalText,
  gstNumber: optionalText,
  panNumber: optionalText,
  creditLimit: optionalNumber,
  outstandingAmount: optionalNumber,
  dealerTier: z.enum(DEALER_TIERS).nullish().transform((v) => v ?? null),
  territoryAssigned: optionalText,
});

export type CustomerImportRow = z.infer<typeof customerImportRowSchema>;

export type CustomerImportVerdict =
  | { rowIndex: number; status: "READY"; name: string; phone: string; data: CustomerImportRow }
  | { rowIndex: number; status: "MISSING_FIELD" | "DUPLICATE"; name: string; phone: string; reason: string };

async function findExistingPhones(phones: string[]): Promise<{ customerByPhone: Map<string, string>; leadByPhone: Map<string, string> }> {
  if (phones.length === 0) return { customerByPhone: new Map(), leadByPhone: new Map() };

  const [existingCustomers, existingLeads] = await Promise.all([
    db
      .select({ phone: crmCustomers.phone, customerNumber: crmCustomers.customerNumber })
      .from(crmCustomers)
      .where(and(inArray(crmCustomers.phone, phones), isNull(crmCustomers.deletedAt))),
    db
      .select({ phone: crmLeads.phone, leadNumber: crmLeads.leadNumber })
      .from(crmLeads)
      .where(and(inArray(crmLeads.phone, phones), isNull(crmLeads.deletedAt))),
  ]);
  return {
    customerByPhone: new Map(existingCustomers.map((c) => [c.phone, c.customerNumber])),
    leadByPhone: new Map(existingLeads.map((l) => [l.phone, l.leadNumber])),
  };
}

async function evaluateImportRows(
  rawRows: Record<string, string>[],
  mapping: Partial<Record<CustomerImportField, string>>
): Promise<CustomerImportVerdict[]> {
  const get = (raw: Record<string, string>, field: CustomerImportField): string | undefined => {
    const header = mapping[field];
    if (!header) return undefined;
    const value = raw[header]?.trim();
    return value ? value : undefined;
  };

  const candidates = rawRows.map((raw) => ({
    name: get(raw, "name"),
    phone: get(raw, "phone"),
    customerType: guessFromKeywords(get(raw, "customerType"), CUSTOMER_TYPE_KEYWORDS) ?? ("B2C_FARMER" as const),
    state: get(raw, "state"),
    district: get(raw, "district"),
    companyName: get(raw, "companyName"),
    contactPerson: get(raw, "contactPerson"),
    whatsapp: get(raw, "whatsapp"),
    email: get(raw, "email"),
    pincode: get(raw, "pincode"),
    address: get(raw, "address"),
    gstNumber: get(raw, "gstNumber"),
    panNumber: get(raw, "panNumber"),
    creditLimit: get(raw, "creditLimit"),
    outstandingAmount: get(raw, "outstandingAmount"),
    dealerTier: guessFromKeywords(get(raw, "dealerTier"), DEALER_TIER_KEYWORDS),
    territoryAssigned: get(raw, "territoryAssigned"),
  }));

  const phonesToCheck = [...new Set(candidates.map((c) => c.phone).filter((p): p is string => !!p))];
  const { customerByPhone, leadByPhone } = await findExistingPhones(phonesToCheck);
  const seenPhones = new Set<string>();

  return candidates.map((candidate, rowIndex): CustomerImportVerdict => {
    const name = candidate.name ?? "";
    const phone = candidate.phone ?? "";

    if (phone && customerByPhone.has(phone)) {
      return { rowIndex, status: "DUPLICATE", name, phone, reason: `Matches existing customer ${customerByPhone.get(phone)}` };
    }
    if (phone && leadByPhone.has(phone)) {
      return { rowIndex, status: "DUPLICATE", name, phone, reason: `Matches an existing lead ${leadByPhone.get(phone)} — convert it instead of importing as a new customer` };
    }
    if (phone && seenPhones.has(phone)) {
      return { rowIndex, status: "DUPLICATE", name, phone, reason: "Duplicate phone number elsewhere in this file" };
    }

    const parsed = customerImportRowSchema.safeParse(candidate);
    if (!parsed.success) {
      return { rowIndex, status: "MISSING_FIELD", name, phone, reason: parsed.error.issues[0]?.message ?? "Invalid row" };
    }

    if (phone) seenPhones.add(phone);
    return { rowIndex, status: "READY", name: parsed.data.name, phone: parsed.data.phone, data: parsed.data };
  });
}

async function reverifyReadyRows(rows: CustomerImportRow[]): Promise<CustomerImportRow[]> {
  const phones = [...new Set(rows.map((r) => r.phone))];
  const { customerByPhone, leadByPhone } = await findExistingPhones(phones);
  const seenPhones = new Set<string>();
  const ready: CustomerImportRow[] = [];

  for (const row of rows) {
    const parsed = customerImportRowSchema.safeParse(row);
    if (!parsed.success) continue;
    const { phone } = parsed.data;
    if (customerByPhone.has(phone) || leadByPhone.has(phone) || seenPhones.has(phone)) continue;
    seenPhones.add(phone);
    ready.push(parsed.data);
  }
  return ready;
}

export async function parseCustomerImportFile(
  formData: FormData
): Promise<{ ok: true; verdicts: CustomerImportVerdict[] } | { ok: false; error: string }> {
  try {
    await requireCapability("sales");
    const file = formData.get("file");
    if (!(file instanceof File) || file.size === 0) return { ok: false, error: "No file uploaded" };

    const { headers, rows } = await parseSpreadsheet(file);
    if (rows.length === 0) return { ok: false, error: "No data rows found in the file" };
    if (rows.length > 2000) return { ok: false, error: "Too many rows (max 2000 per import)" };

    const mapping = autoMapColumns(headers);
    if (!mapping.name || !mapping.phone || !mapping.state || !mapping.district) {
      return {
        ok: false,
        error: `Could not recognize required columns (Name, Phone, State, District) from the header row: ${headers.join(", ")}`,
      };
    }

    const verdicts = await evaluateImportRows(rows, mapping);
    return { ok: true, verdicts };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Could not read that file" };
  }
}

export async function commitCustomerImport(
  rows: CustomerImportRow[]
): Promise<{ ok: true; createdCount: number; skippedCount: number } | { ok: false; error: string }> {
  try {
    const user = await requireCrmIdentity();
    if (rows.length === 0) return { ok: false, error: "Nothing to import" };
    if (rows.length > 2000) return { ok: false, error: "Too many rows (max 2000 per import)" };

    const readyRows = await reverifyReadyRows(rows);

    let createdCount = 0;
    for (const data of readyRows) {
      await atomic(async (tx: Tx) => {
        const customerId = randomUUID();
        const customerNumber = await nextCustomerNumber(tx);
        const now = new Date().toISOString();

        await tx.insert(crmCustomers).values({
          id: customerId,
          customerNumber,
          name: data.name,
          companyName: data.companyName,
          contactPerson: data.contactPerson,
          customerType: data.customerType,
          phone: data.phone,
          whatsapp: data.whatsapp,
          altPhone: null,
          email: data.email,
          state: data.state,
          district: data.district,
          pincode: data.pincode,
          address: data.address,
          gstNumber: data.gstNumber,
          panNumber: data.panNumber,
          creditLimit: data.creditLimit === null ? null : String(data.creditLimit),
          outstandingAmount: data.outstandingAmount === null ? "0" : String(data.outstandingAmount),
          annualPurchase: null,
          dealerTier: data.dealerTier,
          territoryAssigned: data.territoryAssigned,
          annualTargetValue: null,
          assignedToId: null,
          sourceLeadId: null,
          isActive: true,
          createdAt: now,
          updatedAt: now,
          latitude: null,
          longitude: null,
          deletedAt: null,
        });

        await writeAudit(tx, {
          actorId: user.id,
          action: "sales.import_customer",
          entity: "crm.Customer",
          after: { customerId, customerNumber, name: data.name, phone: data.phone },
        });
      });

      createdCount++;
    }

    revalidatePath("/customers");
    return { ok: true, createdCount, skippedCount: rows.length - createdCount };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Import failed" };
  }
}
