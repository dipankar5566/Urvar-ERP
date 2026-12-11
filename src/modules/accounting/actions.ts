"use server";

// Phase 4a (unification roadmap) — ledger core mutations. Manual journal
// entries/reversal ported from D:\urvar-crm's
// src\app\(dashboard)\accounting\journal\actions.ts; period management and
// tax-rate verification from src\app\(dashboard)\accounting\actions.ts.
import { randomUUID } from "crypto";
import { revalidatePath } from "next/cache";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { atomic, writeAudit } from "@/lib/ledger";
import { requireCapability } from "@/lib/session";
import type { Tx } from "@/db";
import { crmFinancialPeriods, crmJournalEntries, crmTaxRates } from "@/db/crm-schema";
import { postJournalEntry, reverseJournalEntry, PostingError, type PostingLine } from "@/lib/accounting/posting";
import { periodsForYear, financialYearLabel } from "@/lib/accounting/fiscal";
import { profitAndLoss } from "@/lib/accounting/financial-reports";
import { requireCompany } from "@/lib/accounting/company";
import { toAmountString } from "@/lib/accounting/money";
import type { ActionResult } from "@/modules/masters/actions";

function fail(e: unknown): ActionResult {
  return { ok: false, error: e instanceof Error ? e.message : "Something went wrong" };
}

// Every crm-schema-writing action in this repo resolves both id spaces the
// same way (requireCapability + the session's own crmUserId) — see
// modules/sales/actions.ts's requireCrmIdentity() for the original pattern.
async function requireAccountingIdentity() {
  const user = await requireCapability("accounts");
  if (!user.crmUserId) {
    throw new Error("Your account isn't linked to a CRM identity yet — ask an admin to run the Phase 3a user migration");
  }
  return { ...user, crmUserId: user.crmUserId };
}

// ---------- Manual journal entries ----------

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const lineSchema = z
  .object({
    accountId: z.string().min(1),
    debit: z.coerce.number().min(0).optional(),
    credit: z.coerce.number().min(0).optional(),
    narration: z.string().optional(),
    partyType: z.enum(["CUSTOMER", "SUPPLIER"]).optional(),
    partyId: z.string().optional(),
  })
  .refine((l) => (l.debit ?? 0) > 0 !== (l.credit ?? 0) > 0, { message: "Each line needs exactly one of debit or credit." });

const createSchema = z.object({
  entryDate: z.string().min(1, "Date is required"),
  narration: z.string().min(1, "A narration is required"),
  lines: z.array(lineSchema).min(2, "A journal entry needs at least two lines"),
  // A manual entry has no source document, so this must be a real UUID from
  // the client (minted once when the form mounts) rather than free text —
  // otherwise a caller could compose an idempotencyKey that collides with a
  // document's own key space (e.g. "SALES_INVOICE:xyz:1").
  clientToken: z.string().regex(UUID_PATTERN, "Invalid submission token"),
});

export async function createManualJournalEntryAction(input: z.infer<typeof createSchema>): Promise<{ ok: true; entryId: string; alreadyPosted: boolean } | { ok: false; error: string }> {
  try {
    const user = await requireAccountingIdentity();
    const data = createSchema.parse(input);

    const lines: PostingLine[] = data.lines.map((l) => ({
      accountId: l.accountId,
      debit: l.debit,
      credit: l.credit,
      narration: l.narration || undefined,
      partyType: l.partyType,
      partyId: l.partyType ? l.partyId : undefined,
    }));

    const result = await postJournalEntry({
      entryDate: new Date(data.entryDate),
      narration: data.narration.trim(),
      sourceType: "MANUAL",
      idempotencyKey: `MANUAL:${data.clientToken}:1`,
      postedById: user.crmUserId,
      actorId: user.id,
      lines,
    });
    revalidatePath("/accounting/journal");
    return { ok: true, entryId: result.entryId, alreadyPosted: result.alreadyPosted };
  } catch (e) {
    if (e instanceof PostingError) return { ok: false, error: e.message };
    return { ok: false, error: e instanceof Error ? e.message : "Something went wrong" };
  }
}

const reverseSchema = z.object({
  entryId: z.string().min(1),
  reason: z.string().min(3, "Give a reason for the reversal."),
});

/**
 * `reverseJournalEntry()` will happily reverse ANY posted entry, including
 * one backing a live business document — and then the document would still
 * read POSTED while its ledger effect is gone. Every future document type
 * will need its own cancel path that reverses the entry AND updates the
 * document atomically (Phase 4b+). So this UI action refuses anything
 * except MANUAL and OPENING_BALANCE entries (the latter has no document
 * status to desync) and points elsewhere for everything else, same gate
 * CRM's own journal/actions.ts uses.
 */
export async function reverseManualEntryAction(input: z.infer<typeof reverseSchema>): Promise<ActionResult> {
  try {
    const user = await requireAccountingIdentity();
    const data = reverseSchema.parse(input);

    const entry = (await db.select({ sourceType: crmJournalEntries.sourceType, entryNumber: crmJournalEntries.entryNumber }).from(crmJournalEntries).where(eq(crmJournalEntries.id, data.entryId)))[0];
    if (!entry) return { ok: false, error: "That journal entry does not exist." };
    if (entry.sourceType !== "MANUAL" && entry.sourceType !== "OPENING_BALANCE") {
      return {
        ok: false,
        error: `${entry.entryNumber} was posted from a ${entry.sourceType.replaceAll("_", " ").toLowerCase()} document — cancel it there instead, once that document type exists. Reversing it here would leave the document's own status out of sync with the ledger.`,
      };
    }

    await reverseJournalEntry({ entryId: data.entryId, reason: data.reason, postedById: user.crmUserId, actorId: user.id });
    revalidatePath("/accounting/journal");
    return { ok: true };
  } catch (e) {
    if (e instanceof PostingError) return { ok: false, error: e.message };
    return fail(e);
  }
}

// ---------- Financial periods ----------

/**
 * Close a financial period. Postings dated inside it are refused afterwards
 * (enforced in the posting service, not here — hiding the button is not the
 * control). Closing is reversible; LOCKED is not.
 */
export async function closePeriod(periodId: string): Promise<ActionResult> {
  try {
    const user = await requireAccountingIdentity();

    const result = await atomic(async (tx: Tx) => {
      const period = (await tx.select().from(crmFinancialPeriods).where(eq(crmFinancialPeriods.id, periodId)))[0];
      if (!period) return { ok: false as const, error: "That period does not exist." };
      if (period.status !== "OPEN") return { ok: false as const, error: `${period.label} is already ${period.status.toLowerCase()}.` };

      const now = new Date().toISOString();
      await tx.update(crmFinancialPeriods).set({ status: "CLOSED", closedAt: now, closedById: user.crmUserId, updatedAt: now }).where(eq(crmFinancialPeriods.id, periodId));
      await writeAudit(tx, { actorId: user.id, action: "accounting.close_period", entity: "crm.FinancialPeriod", before: { status: period.status }, after: { status: "CLOSED", label: period.label } });
      return { ok: true as const };
    });
    if (result.ok) revalidatePath("/accounting/periods");
    return result;
  } catch (e) {
    return fail(e);
  }
}

/** Reopen a closed period. A LOCKED period is permanently sealed. */
export async function reopenPeriod(periodId: string): Promise<ActionResult> {
  try {
    const user = await requireAccountingIdentity();
    if (user.role !== "admin") return { ok: false, error: "Only an admin can reopen a closed period." };

    const result = await atomic(async (tx: Tx) => {
      const period = (await tx.select().from(crmFinancialPeriods).where(eq(crmFinancialPeriods.id, periodId)))[0];
      if (!period) return { ok: false as const, error: "That period does not exist." };
      if (period.status === "LOCKED") return { ok: false as const, error: `${period.label} is locked — returns have been filed against it. It cannot be reopened.` };
      if (period.status === "OPEN") return { ok: false as const, error: `${period.label} is already open.` };

      await tx.update(crmFinancialPeriods).set({ status: "OPEN", closedAt: null, closedById: null, updatedAt: new Date().toISOString() }).where(eq(crmFinancialPeriods.id, periodId));
      await writeAudit(tx, { actorId: user.id, action: "accounting.reopen_period", entity: "crm.FinancialPeriod", before: { status: period.status }, after: { status: "OPEN", label: period.label } });
      return { ok: true as const };
    });
    if (result.ok) revalidatePath("/accounting/periods");
    return result;
  } catch (e) {
    return fail(e);
  }
}

/** Seal a period permanently. Separate from CLOSED because filing a return
 * is a one-way door: after this nothing can post into, or reopen, it. */
export async function lockPeriod(periodId: string): Promise<ActionResult> {
  try {
    const user = await requireAccountingIdentity();
    if (user.role !== "admin") return { ok: false, error: "Only an admin can lock a period." };

    const result = await atomic(async (tx: Tx) => {
      const period = (await tx.select().from(crmFinancialPeriods).where(eq(crmFinancialPeriods.id, periodId)))[0];
      if (!period) return { ok: false as const, error: "That period does not exist." };
      if (period.status === "LOCKED") return { ok: false as const, error: `${period.label} is already locked.` };

      const now = new Date().toISOString();
      await tx
        .update(crmFinancialPeriods)
        .set({ status: "LOCKED", closedAt: period.closedAt ?? now, closedById: period.closedById ?? user.crmUserId, updatedAt: now })
        .where(eq(crmFinancialPeriods.id, periodId));
      await writeAudit(tx, { actorId: user.id, action: "accounting.lock_period", entity: "crm.FinancialPeriod", before: { status: period.status }, after: { status: "LOCKED", label: period.label } });
      return { ok: true as const };
    });
    if (result.ok) revalidatePath("/accounting/periods");
    return result;
  } catch (e) {
    return fail(e);
  }
}

/**
 * Close Books — locks every one of a financial year's twelve periods in one
 * step. Deliberately does NOT post a journal entry moving net profit into
 * Retained Earnings — see financial-reports.ts's profitAndLoss() docstring
 * for why that's unnecessary here (it's always a correct derived number,
 * not a stored running balance). Requires every period in the FY to already
 * be CLOSED first.
 */
export async function closeBooks(financialYear: number): Promise<ActionResult> {
  try {
    const user = await requireAccountingIdentity();
    if (user.role !== "admin") return { ok: false, error: "Only an admin can close the books for a financial year." };

    const company = await requireCompany(db);
    const periods = await db.select().from(crmFinancialPeriods).where(eq(crmFinancialPeriods.companyId, company.id));
    const yearPeriods = periods.filter((p) => p.financialYear === financialYear);
    const label = financialYearLabel(financialYear, company.fyStartMonth);
    if (yearPeriods.length === 0) return { ok: false, error: `FY ${label} has not been opened.` };
    if (yearPeriods.every((p) => p.status === "LOCKED")) return { ok: false, error: `FY ${label} is already closed.` };

    const stillOpen = yearPeriods.filter((p) => p.status === "OPEN");
    if (stillOpen.length > 0) {
      return { ok: false, error: `Close every period first: ${stillOpen.map((p) => p.label).join(", ")} ${stillOpen.length === 1 ? "is" : "are"} still open.` };
    }

    const fyStart = yearPeriods.reduce((min, p) => (p.startDate < min ? p.startDate : min), yearPeriods[0].startDate);
    const fyEnd = yearPeriods.reduce((max, p) => (p.endDate > max ? p.endDate : max), yearPeriods[0].endDate);
    const pnl = await profitAndLoss(new Date(fyStart), new Date(fyEnd), db);

    await atomic(async (tx: Tx) => {
      const now = new Date().toISOString();
      for (const p of yearPeriods) {
        await tx.update(crmFinancialPeriods).set({ status: "LOCKED", closedAt: p.closedAt ?? now, closedById: p.closedById ?? user.crmUserId, updatedAt: now }).where(eq(crmFinancialPeriods.id, p.id));
      }
      await writeAudit(tx, {
        actorId: user.id,
        action: "accounting.close_books",
        entity: "crm.FinancialPeriod",
        after: { financialYear: label, periodsLocked: yearPeriods.length, netProfit: toAmountString(pnl.netProfit) },
      });
    });

    revalidatePath("/accounting/periods");
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

/** Create the twelve periods of a financial year. Idempotent. */
export async function openFinancialYear(financialYear: number): Promise<ActionResult> {
  try {
    const user = await requireAccountingIdentity();

    if (!Number.isInteger(financialYear) || financialYear < 2000 || financialYear > 2100) {
      return { ok: false, error: "That is not a plausible financial year." };
    }

    const company = await requireCompany(db);
    const periods = periodsForYear(financialYear, company.fyStartMonth);

    const created = await atomic(async (tx: Tx) => {
      const existingYear = await tx.select({ periodNumber: crmFinancialPeriods.periodNumber }).from(crmFinancialPeriods).where(eq(crmFinancialPeriods.companyId, company.id));
      const alreadyThisYear = new Set(existingYear.map((p) => p.periodNumber));

      const toCreate = periods.filter((p) => !alreadyThisYear.has(p.periodNumber));
      if (toCreate.length === 0) return 0;

      const now = new Date().toISOString();
      await tx.insert(crmFinancialPeriods).values(
        toCreate.map((p) => ({
          id: randomUUID(),
          companyId: company.id,
          financialYear: p.financialYear,
          periodNumber: p.periodNumber,
          label: p.label,
          startDate: p.startDate.toISOString(),
          endDate: p.endDate.toISOString(),
          status: "OPEN" as const,
          closedAt: null,
          closedById: null,
          createdAt: now,
          updatedAt: now,
        }))
      );
      await writeAudit(tx, {
        actorId: user.id,
        action: "accounting.open_financial_year",
        entity: "crm.FinancialPeriod",
        after: { financialYear: financialYearLabel(financialYear, company.fyStartMonth), periodsCreated: toCreate.length },
      });
      return toCreate.length;
    });

    if (created === 0) {
      return { ok: false, error: `FY ${financialYearLabel(financialYear, company.fyStartMonth)} is already open.` };
    }

    revalidatePath("/accounting/periods");
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

// ---------- Tax rates ----------

/**
 * Sign off a TaxRate row so the tax engine will price invoices against it.
 * resolveTaxRate() (lib/accounting/tax.ts) refuses to price a line from any
 * row with isVerified: false — seeded rates start unverified on purpose.
 * This requires a note recording the basis for sign-off rather than
 * treating it as a formality.
 */
export async function verifyTaxRate(taxRateId: string, note: string): Promise<ActionResult> {
  try {
    const user = await requireAccountingIdentity();
    if (!note.trim()) return { ok: false, error: "A verification note is required." };

    const result = await atomic(async (tx: Tx) => {
      const rate = (await tx.select().from(crmTaxRates).where(eq(crmTaxRates.id, taxRateId)))[0];
      if (!rate) return { ok: false as const, error: "That tax rate does not exist." };
      if (rate.isVerified) return { ok: false as const, error: "Already verified." };

      await tx.update(crmTaxRates).set({ isVerified: true, verifiedNote: note.trim(), updatedAt: new Date().toISOString() }).where(eq(crmTaxRates.id, taxRateId));
      await writeAudit(tx, {
        actorId: user.id,
        action: "accounting.verify_tax_rate",
        entity: "crm.TaxRate",
        before: { isVerified: false },
        after: { isVerified: true, hsnCode: rate.hsnCode, ratePercent: rate.ratePercent, note: note.trim() },
      });
      return { ok: true as const };
    });
    if (result.ok) revalidatePath("/accounting/tax-rates");
    return result;
  } catch (e) {
    return fail(e);
  }
}
