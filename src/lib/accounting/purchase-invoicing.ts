// Ported from D:\urvar-crm\src\app\(dashboard)\purchases\actions.ts +
// src\lib\accounting\purchase-posting.ts, adapted to Drizzle (unification
// roadmap Phase 4c). Two adaptations beyond a straight port:
// 1. `crm.Supplier` is resolved/created exactly like CRM's own
//    createPurchaseInvoice (case-insensitive name match, else create) —
//    but a brand-new Supplier also gets a matching `vendors` row created
//    and linked (`vendorId`) in the same transaction, so a supplier
//    captured through this app's own OCR flow never creates a second,
//    disconnected record. The one pre-existing gap (CRM's real Supplier
//    predating this port) is backfilled once by
//    scripts/phase4c-link-suppliers.mjs, not by this code path.
// 2. `postPurchaseInvoice()` resolves isInterState/gstin/placeOfSupply from
//    the **vendor** (crm.Supplier.vendorId -> public.vendors.state/gstin)
//    instead of crm.Supplier.state directly — vendors.state is the merged
//    source of truth per the roadmap. crm.Supplier.state still exists and
//    is untouched (CRM's own app may still read/write it), just no longer
//    what ERP's own posting path consults.
import { randomUUID } from "crypto";
import { eq, ilike } from "drizzle-orm";
import { atomic, writeAudit } from "@/lib/ledger";
import type { Tx } from "@/db";
import { crmPurchaseInvoiceItems, crmPurchaseInvoices, crmSuppliers } from "@/db/crm-schema";
import { vendors } from "@/db/schema";
import { postJournalEntry, reverseJournalEntry, type PostingLine } from "./posting";
import { isInterState, priceLine, resolveTaxRate, TaxRateError } from "./tax";
import { add, gt, money, mul, round, sub, sum, toAmountString, type Money, type MoneyInput } from "./money";
import { requireCompany } from "./company";

/**
 * Purchase invoice intake (OCR-assisted or manual), and the posting that
 * follows it as a separate, explicit step.
 *
 * Deliberately two steps, not one: `createPurchaseInvoice` records what was
 * read off a photograph (or typed by hand) — a misread total must not reach
 * the books unreviewed. A person opens the DRAFT invoice, checks the
 * numbers, and posts explicitly; only a POSTED invoice can be paid.
 */

export class PurchaseInvoicingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PurchaseInvoicingError";
  }
}

type ItcEligibility = (typeof crmPurchaseInvoices.itcEligibility)["enumValues"][number];

/** Next SUP-#### code — matches CRM's own nextSupplierCode() convention. */
async function nextSupplierCode(tx: Tx): Promise<string> {
  const rows = await tx.select({ supplierCode: crmSuppliers.supplierCode }).from(crmSuppliers).orderBy(crmSuppliers.supplierCode).limit(1000);
  const current = rows.reduce((max, r) => Math.max(max, Number.parseInt(r.supplierCode.replace(/\D/g, "") || "0", 10)), 0);
  return `SUP-${String(current + 1).padStart(4, "0")}`;
}

/**
 * Match an existing crm.Supplier by name (case-insensitive) or create one —
 * invoices are captured one at a time over months, so without this the same
 * supplier accumulates a duplicate record per invoice, same reasoning as
 * CRM's own createPurchaseInvoice. A brand-new Supplier also gets a linked
 * `vendors` row (matched by name first, created if none), so this merge
 * never regresses for anything captured from here on.
 */
async function resolveSupplier(tx: Tx, args: { name: string; gstin?: string | null; phone?: string | null; createdById: string }): Promise<{ id: string }> {
  const existing = (await tx.select({ id: crmSuppliers.id }).from(crmSuppliers).where(ilike(crmSuppliers.name, args.name)))[0];
  if (existing) return { id: existing.id };

  const existingVendorRows = await tx.select({ id: vendors.id }).from(vendors).where(ilike(vendors.name, args.name));
  const vendorId =
    existingVendorRows[0]?.id ??
    (
      await tx
        .insert(vendors)
        .values({ name: args.name, phone: args.phone ?? null, gstin: args.gstin ?? null, active: true })
        .returning({ id: vendors.id })
    )[0].id;

  const supplierId = randomUUID();
  const now = new Date().toISOString();
  await tx.insert(crmSuppliers).values({
    id: supplierId,
    supplierCode: await nextSupplierCode(tx),
    name: args.name,
    contactPerson: null,
    phone: args.phone ?? null,
    email: null,
    gstNumber: args.gstin ?? null,
    address: null,
    state: null,
    district: null,
    isActive: true,
    notes: null,
    createdById: args.createdById,
    createdAt: now,
    updatedAt: now,
    vendorId,
  });

  return { id: supplierId };
}

export type PurchaseInvoiceLineInput = {
  description: string;
  quantity: MoneyInput;
  unitPrice: MoneyInput;
  /** Never extracted by OCR — filled in by hand at review. Empty/omitted
   * means "line tax unavailable" at posting time (see postPurchaseInvoice). */
  hsnCode?: string | null;
  productId?: string | null;
};

export type CreatePurchaseInvoiceInput = {
  supplierName: string;
  supplierGstin?: string | null;
  supplierPhone?: string | null;
  invoiceNumber: string;
  invoiceDate: Date;
  /** Header-level figures captured at intake (OCR reads one blended tax
   * figure, not a per-line rate). Overridden at posting if every line ends
   * up with an hsnCode — see postPurchaseInvoice's dual path. */
  subtotal: MoneyInput;
  taxAmount: MoneyInput;
  totalAmount: MoneyInput;
  lines: PurchaseInvoiceLineInput[];
  /** Optional link to the PO / goods-receipt (lots row) this invoice bills. */
  purchaseOrderId?: number | null;
  lotId?: number | null;
  itcEligibility?: ItcEligibility;
  isReverseCharge?: boolean;
  notes?: string | null;
  /** crm."User" id — the PurchaseInvoice.createdById column. */
  createdById: string;
  /** ERP's own numeric users.id — for writeAudit(), never stored on the invoice. */
  actorId: number;
};

export type CreatePurchaseInvoiceResult = { invoiceId: string };

/** Capture a purchase invoice as DRAFT. Never posts — see postPurchaseInvoice. */
export async function createPurchaseInvoice(input: CreatePurchaseInvoiceInput, existingTx?: Tx): Promise<CreatePurchaseInvoiceResult> {
  const run = async (tx: Tx): Promise<CreatePurchaseInvoiceResult> => {
    const supplierName = input.supplierName.trim();
    if (!supplierName) throw new PurchaseInvoicingError("Supplier name is required.");
    const invoiceNumber = input.invoiceNumber.trim();
    if (!invoiceNumber) throw new PurchaseInvoicingError("Invoice number is required.");

    const lines = input.lines.filter((l) => l.description.trim() !== "");
    if (lines.length === 0) throw new PurchaseInvoicingError("Add at least one line item.");

    const supplier = await resolveSupplier(tx, { name: supplierName, gstin: input.supplierGstin, phone: input.supplierPhone, createdById: input.createdById });

    const invoiceId = randomUUID();
    const now = new Date().toISOString();

    try {
      await tx.insert(crmPurchaseInvoices).values({
        id: invoiceId,
        invoiceNumber,
        supplierId: supplier.id,
        companyId: null,
        invoiceDate: input.invoiceDate.toISOString(),
        subtotal: toAmountString(input.subtotal),
        taxAmount: toAmountString(input.taxAmount),
        totalAmount: toAmountString(input.totalAmount),
        isInterState: null,
        cgstAmount: "0.00",
        sgstAmount: "0.00",
        igstAmount: "0.00",
        cessAmount: "0.00",
        supplierGstin: null,
        placeOfSupply: null,
        isReverseCharge: input.isReverseCharge ?? false,
        itcEligibility: input.itcEligibility ?? "INPUTS",
        status: "DRAFT",
        isOpeningItem: false,
        postedEntryId: null,
        postedAt: null,
        cancelledAt: null,
        notes: input.notes ?? null,
        createdById: input.createdById,
        createdAt: now,
        updatedAt: now,
        purchaseOrderId: input.purchaseOrderId ?? null,
        lotId: input.lotId ?? null,
      });
    } catch (err) {
      // crm."PurchaseInvoice_supplierId_invoiceNumber_key" — the likeliest
      // mistake when invoices are captured by photographing them.
      if (err instanceof Error && "code" in err && (err as { code?: string }).code === "23505") {
        throw new PurchaseInvoicingError("That invoice number is already recorded for this supplier.");
      }
      throw err;
    }

    await tx.insert(crmPurchaseInvoiceItems).values(
      lines.map((l) => ({
        id: randomUUID(),
        invoiceId,
        productId: l.productId ?? null,
        description: l.description.trim(),
        quantity: toAmountString(l.quantity),
        unitPrice: toAmountString(l.unitPrice),
        lineTotal: toAmountString(mul(money(l.quantity), money(l.unitPrice))),
        hsnCode: l.hsnCode?.trim() || null,
        taxRatePercent: null,
        taxableValue: null,
        cgstAmount: null,
        sgstAmount: null,
        igstAmount: null,
        cessAmount: null,
      }))
    );

    await writeAudit(tx, {
      actorId: input.actorId,
      action: "accounting.create_purchase_invoice",
      entity: "crm.PurchaseInvoice",
      after: { invoiceId, invoiceNumber, supplierId: supplier.id, totalAmount: toAmountString(input.totalAmount) },
    });

    return { invoiceId };
  };

  if (existingTx) return run(existingTx);
  return atomic(run);
}

export type PostPurchaseInvoiceInput = {
  invoiceId: string;
  /** crm."User" id — the JournalEntry.postedById column. */
  postedById: string;
  /** ERP's own numeric users.id — for writeAudit(). */
  actorId: number;
};

export type PostPurchaseInvoiceResult = { journalEntryId: string; journalEntryNumber: string };

/**
 * Post a DRAFT purchase invoice to the ledger.
 *
 * Two posting paths, never mixed on one invoice (Vyapar parity):
 * - Line-based: every item has an hsnCode (filled in by hand — OCR extracts
 *   none). Tax is resolved and split line-by-line exactly like a sales
 *   line, and that line-summed figure becomes the invoice's authoritative
 *   subtotal/tax/total — more accurate than the header figure captured at
 *   intake, overriding it (safe: nothing can have been paid against a
 *   still-DRAFT invoice).
 * - Header-blended: any line lacks an hsnCode. The one blended tax figure
 *   captured at intake is split proportionally (CGST+SGST halves, or IGST
 *   whole, by place-of-supply) rather than computed per line.
 */
export async function postPurchaseInvoice(input: PostPurchaseInvoiceInput, existingTx?: Tx): Promise<PostPurchaseInvoiceResult> {
  const run = async (tx: Tx): Promise<PostPurchaseInvoiceResult> => {
    const invoiceRows = await tx.select().from(crmPurchaseInvoices).where(eq(crmPurchaseInvoices.id, input.invoiceId));
    const invoice = invoiceRows[0];
    if (!invoice) throw new PurchaseInvoicingError("Purchase invoice not found.");
    if (invoice.status !== "DRAFT") {
      throw new PurchaseInvoicingError(`Only a DRAFT invoice can be posted; this one is ${invoice.status}.`);
    }

    const supplierRows = await tx.select().from(crmSuppliers).where(eq(crmSuppliers.id, invoice.supplierId));
    const supplier = supplierRows[0];
    if (!supplier) throw new PurchaseInvoicingError("Supplier not found.");

    // vendors.state is the merged source of truth, not crm.Supplier.state —
    // see this module's header comment.
    const vendorRows = supplier.vendorId ? await tx.select().from(vendors).where(eq(vendors.id, supplier.vendorId)) : [];
    const vendor = vendorRows[0] ?? null;
    const state = vendor?.state ?? null;
    if (!state) {
      throw new PurchaseInvoicingError(`${supplier.name} has no state on file. Link it to a vendor with a state set before posting — it decides CGST+SGST vs IGST and is never guessed.`);
    }
    const supplierGstin = vendor?.gstin || supplier.gstNumber || null;

    const company = await requireCompany(tx);
    const interState = isInterState(company.state, state);

    const items = await tx.select().from(crmPurchaseInvoiceItems).where(eq(crmPurchaseInvoiceItems.invoiceId, invoice.id));
    const lineBased = items.length > 0 && items.every((i) => !!i.hsnCode);

    let subtotal: Money;
    let cgst: Money;
    let sgst: Money;
    let igst: Money;
    let cess: Money;
    let total: Money;
    const itemUpdates: { id: string; taxRatePercent: Money; taxableValue: Money; cgstAmount: Money; sgstAmount: Money; igstAmount: Money; cessAmount: Money }[] = [];

    if (lineBased) {
      for (const item of items) {
        let rate;
        try {
          rate = await resolveTaxRate(item.hsnCode!, new Date(invoice.invoiceDate), tx);
        } catch (err) {
          if (err instanceof TaxRateError) throw new PurchaseInvoicingError(err.message);
          throw err;
        }
        const p = priceLine({ quantity: item.quantity, unitPrice: item.unitPrice }, rate, interState);
        itemUpdates.push({ id: item.id, taxRatePercent: p.taxRatePercent, taxableValue: p.taxableValue, cgstAmount: p.cgstAmount, sgstAmount: p.sgstAmount, igstAmount: p.igstAmount, cessAmount: p.cessAmount });
      }
      subtotal = round(sum(itemUpdates.map((u) => u.taxableValue)));
      cgst = round(sum(itemUpdates.map((u) => u.cgstAmount)));
      sgst = round(sum(itemUpdates.map((u) => u.sgstAmount)));
      igst = round(sum(itemUpdates.map((u) => u.igstAmount)));
      cess = round(sum(itemUpdates.map((u) => u.cessAmount)));
      total = round(sum([subtotal, cgst, sgst, igst, cess]));
    } else {
      // The header captures one blended tax figure (OCR asks for a single
      // number, not a rate or HSN per line), so ITC is split proportionally
      // from it rather than computed line-by-line the way sales tax is.
      subtotal = round(invoice.subtotal);
      const tax = round(invoice.taxAmount);
      total = round(invoice.totalAmount);
      cess = money(0);
      if (interState) {
        cgst = money(0);
        sgst = money(0);
        igst = tax;
      } else {
        const half = tax.dividedBy(2);
        cgst = round(half);
        sgst = round(half);
        igst = money(0);
        // Rounding both halves independently can leave a paisa unaccounted
        // for against the header tax figure; fold it into SGST so the
        // three GST lines always sum to exactly `tax`.
        const drift = sub(tax, add(cgst, sgst));
        if (!drift.isZero()) sgst = add(sgst, drift);
      }
    }

    const lines: PostingLine[] = [{ accountKey: "PURCHASES", debit: subtotal }];
    if (gt(cgst, 0)) lines.push({ accountKey: "GST_INPUT_CGST", debit: cgst });
    if (gt(sgst, 0)) lines.push({ accountKey: "GST_INPUT_SGST", debit: sgst });
    if (gt(igst, 0)) lines.push({ accountKey: "GST_INPUT_IGST", debit: igst });
    if (gt(cess, 0)) lines.push({ accountKey: "GST_INPUT_CESS", debit: cess });
    // partyId is the crm.Supplier id (text), NOT a vendor id — matching the
    // already-live posted entry's own convention (confirmed via direct
    // introspection before writing this module).
    lines.push({ accountKey: "AP_TRADE", credit: total, partyType: "SUPPLIER", partyId: invoice.supplierId });

    const posted = await postJournalEntry(
      {
        entryDate: new Date(invoice.invoiceDate),
        narration: `Purchase invoice ${invoice.invoiceNumber} from ${supplier.name}`,
        sourceType: "SUPPLIER_BILL",
        sourceId: invoice.id,
        idempotencyKey: `PURCHASE_INVOICE:${invoice.id}:1`,
        postedById: input.postedById,
        actorId: input.actorId,
        lines,
      },
      tx
    );

    await tx
      .update(crmPurchaseInvoices)
      .set({
        status: "POSTED",
        isInterState: interState,
        cgstAmount: toAmountString(cgst),
        sgstAmount: toAmountString(sgst),
        igstAmount: toAmountString(igst),
        cessAmount: toAmountString(cess),
        supplierGstin,
        placeOfSupply: state,
        ...(lineBased ? { subtotal: toAmountString(subtotal), taxAmount: toAmountString(add(add(cgst, sgst), add(igst, cess))), totalAmount: toAmountString(total) } : {}),
        postedEntryId: posted.entryId,
        postedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      })
      .where(eq(crmPurchaseInvoices.id, invoice.id));

    for (const u of itemUpdates) {
      await tx
        .update(crmPurchaseInvoiceItems)
        .set({
          taxRatePercent: toAmountString(u.taxRatePercent),
          taxableValue: toAmountString(u.taxableValue),
          cgstAmount: toAmountString(u.cgstAmount),
          sgstAmount: toAmountString(u.sgstAmount),
          igstAmount: toAmountString(u.igstAmount),
          cessAmount: toAmountString(u.cessAmount),
        })
        .where(eq(crmPurchaseInvoiceItems.id, u.id));
    }

    await writeAudit(tx, {
      actorId: input.actorId,
      action: "accounting.post_purchase_invoice",
      entity: "crm.PurchaseInvoice",
      after: { invoiceId: invoice.id, invoiceNumber: invoice.invoiceNumber, totalAmount: toAmountString(total) },
    });

    return { journalEntryId: posted.entryId, journalEntryNumber: posted.entryNumber };
  };

  if (existingTx) return run(existingTx);
  return atomic(run);
}

export type CancelPurchaseInvoiceInput = {
  invoiceId: string;
  reason: string;
  cancelledById: string;
  actorId: number;
};

/**
 * Cancel a purchase invoice. A DRAFT invoice is cancelled outright (nothing
 * was ever posted); a POSTED one is cancelled by reversing its journal
 * entry. Refuses once any payment has been allocated — unwind the payment
 * first, same reasoning as cancelInvoice on the sales side.
 */
export async function cancelPurchaseInvoice(input: CancelPurchaseInvoiceInput, existingTx?: Tx): Promise<void> {
  const run = async (tx: Tx): Promise<void> => {
    const invoiceRows = await tx.select().from(crmPurchaseInvoices).where(eq(crmPurchaseInvoices.id, input.invoiceId));
    const invoice = invoiceRows[0];
    if (!invoice) throw new PurchaseInvoicingError("Purchase invoice not found.");
    if (invoice.status === "CANCELLED") throw new PurchaseInvoicingError("Already cancelled.");

    const { crmSupplierPaymentAllocations } = await import("@/db/crm-schema");
    const allocations = await tx.select({ id: crmSupplierPaymentAllocations.id }).from(crmSupplierPaymentAllocations).where(eq(crmSupplierPaymentAllocations.invoiceId, invoice.id));
    if (allocations.length > 0) {
      throw new PurchaseInvoicingError("This invoice has payments allocated against it. Unwind the allocation before cancelling.");
    }

    if (invoice.postedEntryId) {
      await reverseJournalEntry({ entryId: invoice.postedEntryId, reason: input.reason, postedById: input.cancelledById, actorId: input.actorId }, tx);
    }

    await tx.update(crmPurchaseInvoices).set({ status: "CANCELLED", cancelledAt: new Date().toISOString(), updatedAt: new Date().toISOString() }).where(eq(crmPurchaseInvoices.id, invoice.id));

    await writeAudit(tx, {
      actorId: input.actorId,
      action: "accounting.cancel_purchase_invoice",
      entity: "crm.PurchaseInvoice",
      before: { status: invoice.status },
      after: { status: "CANCELLED", reason: input.reason },
    });
  };

  if (existingTx) return run(existingTx);
  return atomic(run);
}
