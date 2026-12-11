"use server";

import { randomUUID } from "crypto";
import { Readable } from "node:stream";
import { revalidatePath } from "next/cache";
import ExcelJS from "exceljs";
import { z } from "zod";
import { eq, and, inArray, isNull } from "drizzle-orm";
import { db, type Tx } from "@/db";
import {
  crmPipelines,
  crmPipelineStageHistory,
  crmLeadActivities,
  crmFollowUps,
  crmTasks,
  crmNotifications,
  crmLeads,
  crmCustomers,
  crmFiles,
} from "@/db/crm-schema";
import { requireCapability } from "@/lib/session";
import { atomic, writeAudit } from "@/lib/ledger";
import { nextLeadNumber } from "@/lib/numbering";
import { PIPELINE_STAGES, LEAD_SOURCES, CUSTOMER_TYPES, type LeadImportField } from "@/modules/sales/types";
import type { ActionResult } from "@/modules/masters/actions";
import { assertUploadAllowed, saveDocument, UploadRejected } from "@/lib/documents";
import { extractLeadFromDocument, DOCUMENT_EXTRACT_FIELDS } from "@/lib/lead-document-extract";
import { SarvamVisionError } from "@/lib/sarvam-vision";

function fail(e: unknown): ActionResult {
  return { ok: false, error: e instanceof Error ? e.message : "Something went wrong" };
}

// Every mutation here needs the acting ERP user mapped to a crm."User" row
// (Phase 3a) so activities/history can attribute a real person. An ERP-native
// admin created before that mapping runs (or never run as part of Phase 3a)
// has no crmUserId yet — fail clearly rather than writing a null/garbage id.
async function requireCrmIdentity() {
  const user = await requireCapability("sales");
  if (!user.crmUserId) {
    throw new Error("Your account isn't linked to a CRM identity yet — ask an admin to run the Phase 3a user migration");
  }
  return { ...user, crmUserId: user.crmUserId };
}

const stageSchema = z.enum(PIPELINE_STAGES);

export async function moveLeadStage(leadId: string, toStage: string): Promise<ActionResult> {
  try {
    const user = await requireCrmIdentity();
    const stage = stageSchema.parse(toStage);

    await atomic(async (tx: Tx) => {
      const pipeline = (await tx.select().from(crmPipelines).where(eq(crmPipelines.leadId, leadId)))[0];
      if (!pipeline) throw new Error("This lead has no pipeline row");
      const fromStage = pipeline.stage;
      if (fromStage === stage) return;

      const now = new Date().toISOString();
      await tx
        .update(crmPipelines)
        .set({ stage, enteredStageAt: now, updatedAt: now })
        .where(eq(crmPipelines.id, pipeline.id));

      await tx.insert(crmPipelineStageHistory).values({
        id: randomUUID(),
        pipelineId: pipeline.id,
        fromStage,
        toStage: stage,
        movedById: user.crmUserId,
        movedAt: now,
      });

      await tx.insert(crmLeadActivities).values({
        id: randomUUID(),
        leadId,
        type: "STAGE_CHANGE",
        description: `Stage moved from ${fromStage} to ${stage}`,
        createdById: user.crmUserId,
        createdAt: now,
      });

      await writeAudit(tx, {
        actorId: user.id,
        action: "sales.move_lead_stage",
        entity: "crm.Pipeline",
        before: { leadId, stage: fromStage },
        after: { leadId, stage },
      });
    });

    revalidatePath("/sales");
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

const noteSchema = z.object({ leadId: z.string().trim().min(1), note: z.string().trim().min(1, "Note cannot be empty") });

export async function addLeadNote(formData: FormData): Promise<ActionResult> {
  try {
    const user = await requireCrmIdentity();
    const data = noteSchema.parse(Object.fromEntries(formData));

    await atomic(async (tx: Tx) => {
      await tx.insert(crmLeadActivities).values({
        id: randomUUID(),
        leadId: data.leadId,
        type: "NOTE",
        description: data.note,
        createdById: user.crmUserId,
        createdAt: new Date().toISOString(),
      });
      await writeAudit(tx, { actorId: user.id, action: "sales.add_lead_note", entity: "crm.LeadActivity", after: data });
    });

    revalidatePath(`/sales/${data.leadId}`);
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

const followUpSchema = z.object({
  leadId: z.string().trim().min(1),
  dueAt: z.string().trim().min(1, "Due date is required"),
  priority: z.enum(["LOW", "MEDIUM", "HIGH"]).default("MEDIUM"),
  notes: z.string().trim().optional(),
});

export async function createFollowUp(formData: FormData): Promise<ActionResult> {
  try {
    const user = await requireCrmIdentity();
    const raw = Object.fromEntries(formData);
    if (raw.notes === "") delete raw.notes;
    const data = followUpSchema.parse(raw);

    await atomic(async (tx: Tx) => {
      await tx.insert(crmFollowUps).values({
        id: randomUUID(),
        leadId: data.leadId,
        assignedToId: user.crmUserId,
        dueAt: new Date(data.dueAt).toISOString(),
        priority: data.priority,
        status: "PENDING",
        notes: data.notes ?? null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      });
      await writeAudit(tx, { actorId: user.id, action: "sales.create_followup", entity: "crm.FollowUp", after: data });
    });

    revalidatePath(`/sales/${data.leadId}`);
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

export async function completeFollowUp(followUpId: string, leadId: string): Promise<ActionResult> {
  try {
    const user = await requireCrmIdentity();
    await atomic(async (tx: Tx) => {
      await tx
        .update(crmFollowUps)
        .set({ status: "COMPLETED", completedAt: new Date().toISOString(), updatedAt: new Date().toISOString() })
        .where(eq(crmFollowUps.id, followUpId));
      await writeAudit(tx, { actorId: user.id, action: "sales.complete_followup", entity: "crm.FollowUp", after: { followUpId } });
    });
    revalidatePath(`/sales/${leadId}`);
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

const taskSchema = z.object({
  leadId: z.string().trim().min(1),
  title: z.string().trim().min(1, "Title is required"),
  dueAt: z.string().trim().optional(),
  priority: z.enum(["LOW", "MEDIUM", "HIGH"]).default("MEDIUM"),
});

export async function createTask(formData: FormData): Promise<ActionResult> {
  try {
    const user = await requireCrmIdentity();
    const raw = Object.fromEntries(formData);
    if (raw.dueAt === "") delete raw.dueAt;
    const data = taskSchema.parse(raw);

    await atomic(async (tx: Tx) => {
      await tx.insert(crmTasks).values({
        id: randomUUID(),
        title: data.title,
        assignedToId: user.crmUserId,
        assignedById: user.crmUserId,
        relatedLeadId: data.leadId,
        dueAt: data.dueAt ? new Date(data.dueAt).toISOString() : null,
        priority: data.priority,
        status: "OPEN",
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      });
      await tx.insert(crmLeadActivities).values({
        id: randomUUID(),
        leadId: data.leadId,
        type: "TASK_CREATED",
        description: `Task created: ${data.title}`,
        createdById: user.crmUserId,
        createdAt: new Date().toISOString(),
      });
      await writeAudit(tx, { actorId: user.id, action: "sales.create_task", entity: "crm.Task", after: data });
    });

    revalidatePath(`/sales/${data.leadId}`);
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

export async function completeTask(taskId: string, leadId: string): Promise<ActionResult> {
  try {
    const user = await requireCrmIdentity();
    await atomic(async (tx: Tx) => {
      await tx
        .update(crmTasks)
        .set({ status: "DONE", completedAt: new Date().toISOString(), updatedAt: new Date().toISOString() })
        .where(eq(crmTasks.id, taskId));
      await writeAudit(tx, { actorId: user.id, action: "sales.complete_task", entity: "crm.Task", after: { taskId } });
    });
    revalidatePath(`/sales/${leadId}`);
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

export async function markNotificationRead(notificationId: string): Promise<ActionResult> {
  try {
    await requireCapability("sales");
    await db.update(crmNotifications).set({ isRead: true }).where(eq(crmNotifications.id, notificationId));
    revalidatePath("/sales");
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

export async function markAllNotificationsRead(): Promise<ActionResult> {
  try {
    const user = await requireCrmIdentity();
    await db
      .update(crmNotifications)
      .set({ isRead: true })
      .where(and(eq(crmNotifications.userId, user.crmUserId), eq(crmNotifications.isRead, false)));
    revalidatePath("/sales");
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

// ---------- Lead import (XLSX/CSV) ----------
// Mirrors D:\urvar-crm's own lead-import wizard (src/lib/lead-import.ts,
// src/app/(dashboard)/leads/import/*) but scoped down: columns and
// source/customerType values are auto-detected from header names/keywords
// rather than an interactive remapping step, and lead-document OCR (Sarvam
// Vision) stays Phase 3d. "Parse" is a Server Action per the unification
// roadmap's one addition to "mutations are Server Actions, not API routes".
// KML import (for Customer locations) lands with the Leaflet map in 3c.

function normalizeHeader(h: string): string {
  return h.toLowerCase().replace(/[^a-z0-9]/g, "");
}

const HEADER_SYNONYMS: Record<string, LeadImportField> = {
  name: "name",
  leadname: "name",
  fullname: "name",
  phone: "phone",
  phonenumber: "phone",
  mobile: "phone",
  mobilenumber: "phone",
  contactnumber: "phone",
  source: "source",
  leadsource: "source",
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
  interestedproducts: "interestedProducts",
  interestedproduct: "interestedProducts",
  products: "interestedProducts",
  expectedquantity: "expectedQuantity",
  quantity: "expectedQuantity",
  expectedmonthlyvalue: "expectedMonthlyValue",
  monthlyvalue: "expectedMonthlyValue",
  estimatedvalue: "estimatedValue",
  dealvalue: "estimatedValue",
  value: "estimatedValue",
  cropinterest: "cropInterest",
  crop: "cropInterest",
  remarks: "remarks",
  notes: "remarks",
  comment: "remarks",
  comments: "remarks",
};

function autoMapColumns(headers: string[]): Partial<Record<LeadImportField, string>> {
  const mapping: Partial<Record<LeadImportField, string>> = {};
  for (const header of headers) {
    const field = HEADER_SYNONYMS[normalizeHeader(header)];
    if (field && !mapping[field]) mapping[field] = header;
  }
  return mapping;
}

const LEAD_SOURCE_KEYWORDS: [RegExp, (typeof LEAD_SOURCES)[number]][] = [
  [/website|web ?site/i, "WEBSITE"],
  [/meta|facebook|instagram/i, "META_ADS"],
  [/google/i, "GOOGLE_ADS"],
  [/trade ?show|exhibition/i, "TRADE_SHOW"],
  [/referral/i, "REFERRAL"],
  [/distrib/i, "DISTRIBUTOR"],
  [/call|phone/i, "DIRECT_CALL"],
  [/whatsapp/i, "WHATSAPP"],
  [/organic|search/i, "ORGANIC_SEARCH"],
  [/govt|government|tender/i, "GOVERNMENT_TENDER"],
];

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

function guessFromKeywords<T extends string>(value: string | undefined, keywords: [RegExp, T][], fallback: T): T {
  if (!value) return fallback;
  for (const [pattern, result] of keywords) {
    if (pattern.test(value)) return result;
  }
  return fallback;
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

// .nullish() (not .optional()) on both: these schemas validate a freshly
// parsed spreadsheet row (where an unmapped/blank field is undefined) AND,
// at commit time, a LeadImportRow already round-tripped through this same
// schema once (where an unset field is null, per the transform below) —
// commitLeadImport re-validates client-supplied rows defensively, so the
// schema must accept its own output as valid input.
const optionalText = z
  .string()
  .trim()
  .nullish()
  .transform((v) => (v && v !== "" ? v : null));

const optionalNumber = z.coerce.number().nonnegative().nullish().transform((v) => (v ?? null));

const leadImportRowSchema = z.object({
  name: z.string().trim().min(2, "Name is required"),
  phone: z.string().trim().min(10, "Valid phone number required (min 10 digits)").max(15),
  source: z.enum(LEAD_SOURCES),
  customerType: z.enum(CUSTOMER_TYPES),
  state: z.string().trim().min(1, "State is required"),
  district: z.string().trim().min(1, "District is required"),
  companyName: optionalText,
  contactPerson: optionalText,
  whatsapp: optionalText,
  email: optionalText,
  pincode: optionalText,
  address: optionalText,
  interestedProducts: optionalText,
  expectedQuantity: optionalText,
  expectedMonthlyValue: optionalNumber,
  estimatedValue: optionalNumber,
  cropInterest: optionalText,
  remarks: optionalText,
});

export type LeadImportRow = z.infer<typeof leadImportRowSchema>;

export type LeadImportVerdict =
  | { rowIndex: number; status: "READY"; name: string; phone: string; data: LeadImportRow }
  | { rowIndex: number; status: "MISSING_FIELD" | "DUPLICATE"; name: string; phone: string; reason: string };

async function findPhoneDuplicates(phones: string[]): Promise<{ leadByPhone: Map<string, string>; customerByPhone: Map<string, string> }> {
  if (phones.length === 0) return { leadByPhone: new Map(), customerByPhone: new Map() };

  const [existingLeads, existingCustomers] = await Promise.all([
    db
      .select({ phone: crmLeads.phone, leadNumber: crmLeads.leadNumber })
      .from(crmLeads)
      .where(and(inArray(crmLeads.phone, phones), isNull(crmLeads.deletedAt))),
    db
      .select({ phone: crmCustomers.phone, customerNumber: crmCustomers.customerNumber })
      .from(crmCustomers)
      .where(and(inArray(crmCustomers.phone, phones), isNull(crmCustomers.deletedAt))),
  ]);
  return {
    leadByPhone: new Map(existingLeads.map((l) => [l.phone, l.leadNumber])),
    customerByPhone: new Map(existingCustomers.map((c) => [c.phone, c.customerNumber])),
  };
}

async function evaluateImportRows(
  rawRows: Record<string, string>[],
  mapping: Partial<Record<LeadImportField, string>>
): Promise<LeadImportVerdict[]> {
  const get = (raw: Record<string, string>, field: LeadImportField): string | undefined => {
    const header = mapping[field];
    if (!header) return undefined;
    const value = raw[header]?.trim();
    return value ? value : undefined;
  };

  const candidates = rawRows.map((raw) => ({
    name: get(raw, "name"),
    phone: get(raw, "phone"),
    source: guessFromKeywords(get(raw, "source"), LEAD_SOURCE_KEYWORDS, "DIRECT_CALL" as const),
    customerType: guessFromKeywords(get(raw, "customerType"), CUSTOMER_TYPE_KEYWORDS, "B2C_FARMER" as const),
    state: get(raw, "state"),
    district: get(raw, "district"),
    companyName: get(raw, "companyName"),
    contactPerson: get(raw, "contactPerson"),
    whatsapp: get(raw, "whatsapp"),
    email: get(raw, "email"),
    pincode: get(raw, "pincode"),
    address: get(raw, "address"),
    interestedProducts: get(raw, "interestedProducts"),
    expectedQuantity: get(raw, "expectedQuantity"),
    expectedMonthlyValue: get(raw, "expectedMonthlyValue"),
    estimatedValue: get(raw, "estimatedValue"),
    cropInterest: get(raw, "cropInterest"),
    remarks: get(raw, "remarks"),
  }));

  const phonesToCheck = [...new Set(candidates.map((c) => c.phone).filter((p): p is string => !!p))];
  const { leadByPhone, customerByPhone } = await findPhoneDuplicates(phonesToCheck);
  const seenPhones = new Set<string>();

  return candidates.map((candidate, rowIndex): LeadImportVerdict => {
    const name = candidate.name ?? "";
    const phone = candidate.phone ?? "";

    if (phone && leadByPhone.has(phone)) {
      return { rowIndex, status: "DUPLICATE", name, phone, reason: `Matches existing lead ${leadByPhone.get(phone)}` };
    }
    if (phone && customerByPhone.has(phone)) {
      return { rowIndex, status: "DUPLICATE", name, phone, reason: `Matches existing customer ${customerByPhone.get(phone)}` };
    }
    if (phone && seenPhones.has(phone)) {
      return { rowIndex, status: "DUPLICATE", name, phone, reason: "Duplicate phone number elsewhere in this file" };
    }

    const parsed = leadImportRowSchema.safeParse(candidate);
    if (!parsed.success) {
      return { rowIndex, status: "MISSING_FIELD", name, phone, reason: parsed.error.issues[0]?.message ?? "Invalid row" };
    }

    if (phone) seenPhones.add(phone);
    return { rowIndex, status: "READY", name: parsed.data.name, phone: parsed.data.phone, data: parsed.data };
  });
}

// Re-validates rows the client already parsed once (LeadImportRow, typed —
// not raw spreadsheet strings) and re-checks duplicates against current
// data, since the preview may be stale by the time Confirm is pressed
// (another import, or a lead created by someone else, in the meantime).
async function reverifyReadyRows(rows: LeadImportRow[]): Promise<LeadImportRow[]> {
  const phones = [...new Set(rows.map((r) => r.phone))];
  const { leadByPhone, customerByPhone } = await findPhoneDuplicates(phones);
  const seenPhones = new Set<string>();
  const ready: LeadImportRow[] = [];

  for (const row of rows) {
    const parsed = leadImportRowSchema.safeParse(row);
    if (!parsed.success) continue;
    const { phone } = parsed.data;
    if (leadByPhone.has(phone) || customerByPhone.has(phone) || seenPhones.has(phone)) continue;
    seenPhones.add(phone);
    ready.push(parsed.data);
  }
  return ready;
}

export async function parseLeadImportFile(
  formData: FormData
): Promise<{ ok: true; verdicts: LeadImportVerdict[]; mapping: Partial<Record<LeadImportField, string>> } | { ok: false; error: string }> {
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
    return { ok: true, verdicts, mapping };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Could not read that file" };
  }
}

export async function commitLeadImport(
  rows: LeadImportRow[]
): Promise<{ ok: true; createdCount: number; skippedCount: number } | { ok: false; error: string }> {
  try {
    const user = await requireCrmIdentity();
    if (rows.length === 0) return { ok: false, error: "Nothing to import" };
    if (rows.length > 2000) return { ok: false, error: "Too many rows (max 2000 per import)" };

    const readyRows = await reverifyReadyRows(rows);

    let createdCount = 0;
    for (const data of readyRows) {
      await atomic(async (tx: Tx) => {
        const leadId = randomUUID();
        const leadNumber = await nextLeadNumber(tx);
        const now = new Date().toISOString();

        await tx.insert(crmLeads).values({
          id: leadId,
          leadNumber,
          name: data.name,
          companyName: data.companyName,
          contactPerson: data.contactPerson,
          phone: data.phone,
          whatsapp: data.whatsapp,
          email: data.email,
          state: data.state,
          district: data.district,
          pincode: data.pincode,
          address: data.address,
          source: data.source,
          status: "NEW",
          customerType: data.customerType,
          interestedProducts: data.interestedProducts,
          expectedQuantity: data.expectedQuantity,
          expectedMonthlyValue: data.expectedMonthlyValue === null ? null : String(data.expectedMonthlyValue),
          estimatedValue: data.estimatedValue === null ? null : String(data.estimatedValue),
          cropInterest: data.cropInterest,
          isGovernmentTender: false,
          remarks: data.remarks,
          lostReason: null,
          doNotCall: false,
          doNotCallReason: null,
          assignedToId: null,
          convertedAt: null,
          deletedAt: null,
          createdAt: now,
          updatedAt: now,
        });

        await tx.insert(crmPipelines).values({
          id: randomUUID(),
          leadId,
          stage: "NEW_LEAD",
          enteredStageAt: now,
          expectedCloseDate: null,
          probability: null,
          createdAt: now,
          updatedAt: now,
        });

        await tx.insert(crmLeadActivities).values({
          id: randomUUID(),
          leadId,
          type: "STATUS_CHANGE",
          description: "Lead created via XLSX/CSV import.",
          createdById: user.crmUserId,
          createdAt: now,
        });

        await writeAudit(tx, {
          actorId: user.id,
          action: "sales.import_lead",
          entity: "crm.Lead",
          after: { leadId, leadNumber, name: data.name, phone: data.phone },
        });
      });

      createdCount++;
    }

    revalidatePath("/sales");
    return { ok: true, createdCount, skippedCount: rows.length - createdCount };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Import failed" };
  }
}

// ---------- Lead-document OCR (Sarvam Vision), Phase 3d ----------
// Turns one photographed/scanned enquiry document into a single-row
// candidate lead, riding the exact same dedupe/validation path as a
// spreadsheet row (evaluateImportRows above) — see the rationale in
// src/lib/lead-document-extract.ts. The row is never written on its own;
// it goes through the same preview-then-commitLeadImport confirmation a
// spreadsheet row does.
const identityDocumentMapping: Partial<Record<LeadImportField, string>> = Object.fromEntries(DOCUMENT_EXTRACT_FIELDS.map((f) => [f, f]));

export async function parseLeadDocument(
  formData: FormData
): Promise<{ ok: true; verdicts: LeadImportVerdict[]; fileId: string; pagesProcessed: number | null } | { ok: false; error: string }> {
  try {
    const user = await requireCrmIdentity();
    const file = formData.get("file");
    if (!(file instanceof File) || file.size === 0) return { ok: false, error: "No file uploaded" };

    try {
      assertUploadAllowed(file);
    } catch (err) {
      if (err instanceof UploadRejected) return { ok: false, error: err.message };
      throw err;
    }

    let extracted: Awaited<ReturnType<typeof extractLeadFromDocument>>;
    try {
      extracted = await extractLeadFromDocument(file);
    } catch (err) {
      if (err instanceof SarvamVisionError) return { ok: false, error: err.message };
      console.error("Lead document extraction failed", err);
      return { ok: false, error: "Could not read that document. Try a clearer photo or a PDF." };
    }

    // Stored only after extraction succeeds, so a failed read doesn't leave
    // an orphaned file on disk. relatedLeadId stays null — the lead doesn't
    // exist yet; the rep still has to review and confirm the row below.
    const fileId = randomUUID();
    const filePath = await saveDocument(fileId, file.type, Buffer.from(await file.arrayBuffer()));
    await db.insert(crmFiles).values({
      id: fileId,
      fileName: file.name,
      filePath,
      mimeType: file.type,
      sizeBytes: file.size,
      category: "ATTACHMENT",
      relatedLeadId: null,
      relatedCustomerId: null,
      relatedQuotationId: null,
      relatedPurchaseInvoiceId: null,
      relatedFieldVisitId: null,
      relatedExpenseId: null,
      uploadedById: user.crmUserId,
      createdAt: new Date().toISOString(),
    });

    const verdicts = await evaluateImportRows([extracted.row], identityDocumentMapping);
    return { ok: true, verdicts, fileId, pagesProcessed: extracted.pagesProcessed };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Could not read that document" };
  }
}
