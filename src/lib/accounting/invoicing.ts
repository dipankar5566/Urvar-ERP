// Ported from D:\urvar-crm\src\lib\accounting\invoicing.ts, adapted to
// Drizzle (unification roadmap Phase 4b). Two deliberate scope cuts from the
// CRM original:
// 1. `estimatedUnitCost`/`estimatedCostAmount` are always null here.
//    CRM computes them from `weightedAverageCost()` (its costing.ts), which
//    depends on PurchaseInvoice history that doesn't exist in ERP until
//    Phase 4c/4e — this is an informational-only margin snapshot, never
//    posted to the ledger, so leaving it null (unknown, never a fake zero)
//    is the correct AGENTS.md-consistent choice rather than inventing a cost.
// 2. The two id spaces this repo's posting.ts already established:
//    `createdById` (crm."User" id, the SalesInvoice.createdById column) and
//    `actorId` (ERP's own numeric users.id, for writeAudit()).
import { randomUUID } from "crypto";
import { eq } from "drizzle-orm";
import { atomic, writeAudit } from "@/lib/ledger";
import type { DbOrTx, Tx } from "@/db";
import { crmCustomers, crmOrderItems, crmOrders, crmProducts, crmReceiptAllocations, crmSalesInvoiceItems, crmSalesInvoices } from "@/db/crm-schema";
import { postJournalEntry, reverseJournalEntry, type PostingLine } from "./posting";
import { requireCompany } from "./company";
import { financialYearOf } from "./fiscal";
import { allocateDocumentNumber, DOCUMENT_TYPES } from "./numbering";
import { isInterState, priceLine, resolvePlaceOfSupply, resolveTaxRate, TaxRateError } from "./tax";
import { add, money, round, roundToRupee, sub, sum, toAmountString, type Money, type MoneyInput } from "./money";
import { syncCustomerOutstanding } from "./receivables";

/**
 * Order -> Invoice conversion, and the posting that follows it.
 *
 * Everything here runs inside one transaction: pricing an invoice with a
 * stale tax rate is a data-integrity bug the same way an unbalanced journal
 * entry is, so create-and-post are atomic, never two steps a caller could
 * interleave with something else.
 */

export class InvoicingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvoicingError";
  }
}

export type InvoiceLineInput = {
  orderItemId: string;
  /** Defaults to the order item's remaining uninvoiced quantity. */
  quantity?: MoneyInput;
};

export type CreateInvoiceFromOrderInput = {
  orderId: string;
  invoiceDate: Date;
  dueDate?: Date | null;
  /** Omit to invoice every line's full remaining quantity. */
  lines?: InvoiceLineInput[];
  freightAmount?: MoneyInput;
  discountAmount?: MoneyInput;
  notes?: string | null;
  termsAndConditions?: string | null;
  /** crm."User" id — the SalesInvoice.createdById column. */
  createdById: string;
  /** ERP's own numeric users.id — for writeAudit(), never stored on the invoice. */
  actorId: number;
};

export type CreateInvoiceResult = {
  invoiceId: string;
  invoiceNumber: string;
  totalAmount: string;
  journalEntryId: string;
  journalEntryNumber: string;
};

type OrderItemRow = typeof crmOrderItems.$inferSelect;

async function prepareLine(db: DbOrTx, item: OrderItemRow, qty: Money, asOf: Date, interState: boolean) {
  const product = item.productId ? (await db.select({ hsnCode: crmProducts.hsnCode, unit: crmProducts.unit }).from(crmProducts).where(eq(crmProducts.id, item.productId)))[0] : null;
  const hsnCode = product?.hsnCode;
  if (!hsnCode) {
    throw new TaxRateError(`"${item.description}" has no HSN code on its product record. An HSN code is required before this line can be invoiced.`);
  }
  const rate = await resolveTaxRate(hsnCode, asOf, db);
  const priced = priceLine({ quantity: qty, unitPrice: item.unitPrice }, rate, interState);

  return { item, qty, hsnCode, unit: product?.unit ?? "unit", priced };
}

/**
 * Create a SalesInvoice from an Order (optionally a subset of its lines, for
 * partial invoicing), price every line through the tax engine, and post
 * it — one transaction, one function.
 */
export async function createInvoiceFromOrder(input: CreateInvoiceFromOrderInput, existingTx?: Tx): Promise<CreateInvoiceResult> {
  const run = async (tx: Tx): Promise<CreateInvoiceResult> => {
    const orderRows = await tx.select().from(crmOrders).where(eq(crmOrders.id, input.orderId));
    const order = orderRows[0];
    if (!order) throw new InvoicingError("Order not found.");
    if (order.status === "CANCELLED") throw new InvoicingError("Cannot invoice a cancelled order.");

    const customerRows = await tx.select().from(crmCustomers).where(eq(crmCustomers.id, order.customerId));
    const customer = customerRows[0];
    if (!customer) throw new InvoicingError("Order's customer not found.");

    const items = await tx.select().from(crmOrderItems).where(eq(crmOrderItems.orderId, order.id)).orderBy(crmOrderItems.lineNumber);
    if (items.length === 0) {
      throw new InvoicingError("This order has no line items to invoice. Orders created before Phase 2 carry only a total and cannot be invoiced until backfilled.");
    }

    const company = await requireCompany(tx);
    const placeOfSupply = resolvePlaceOfSupply(customer.state);
    const interState = isInterState(company.state, placeOfSupply);

    const requested = new Map((input.lines ?? []).map((l) => [l.orderItemId, l]));
    const toInvoice = input.lines ? items.filter((i) => requested.has(i.id)) : items;
    if (toInvoice.length === 0) throw new InvoicingError("No matching order lines to invoice.");

    const prepared: Awaited<ReturnType<typeof prepareLine>>[] = [];
    for (const item of toInvoice) {
      const req = requested.get(item.id);
      const remaining = sub(item.quantity, item.quantityInvoiced);
      const qty = req?.quantity !== undefined ? money(req.quantity) : remaining;

      if (qty.lessThanOrEqualTo(0)) {
        throw new InvoicingError(`Line "${item.description}" has nothing left to invoice.`);
      }
      if (qty.greaterThan(remaining)) {
        throw new InvoicingError(`Cannot invoice ${toAmountString(qty)} of "${item.description}" — only ${toAmountString(remaining)} remains uninvoiced.`);
      }
      prepared.push(await prepareLine(tx, item, qty, input.invoiceDate, interState));
    }

    const subtotal = round(sum(prepared.map((p) => p.priced.taxableValue)));
    const cgst = round(sum(prepared.map((p) => p.priced.cgstAmount)));
    const sgst = round(sum(prepared.map((p) => p.priced.sgstAmount)));
    const igst = round(sum(prepared.map((p) => p.priced.igstAmount)));
    const cess = round(sum(prepared.map((p) => p.priced.cessAmount)));
    const freight = round(input.freightAmount ?? 0);
    const discount = round(input.discountAmount ?? 0);

    const beforeRounding = add(sub(add(subtotal, freight), discount), add(add(cgst, sgst), add(igst, cess)));
    const { rounded: totalAmount, adjustment: roundOff } = roundToRupee(beforeRounding);

    const financialYear = financialYearOf(input.invoiceDate, company.fyStartMonth);
    const invoiceNumber = await allocateDocumentNumber(tx, {
      companyId: company.id,
      documentType: DOCUMENT_TYPES.SALES_INVOICE,
      financialYear,
      fyStartMonth: company.fyStartMonth,
    });

    const invoiceId = randomUUID();
    const now = new Date().toISOString();
    await tx.insert(crmSalesInvoices).values({
      id: invoiceId,
      invoiceNumber,
      companyId: company.id,
      customerId: order.customerId,
      orderId: order.id,
      quotationId: order.quotationId,
      invoiceDate: input.invoiceDate.toISOString(),
      dueDate: input.dueDate ? input.dueDate.toISOString() : null,
      placeOfSupply,
      isInterState: interState,
      customerGstin: customer.gstNumber,
      sellerGstin: company.gstin,
      sellerState: company.state,
      reverseCharge: false,
      subtotal: toAmountString(subtotal),
      discountAmount: toAmountString(discount),
      freightAmount: toAmountString(freight),
      cgstAmount: toAmountString(cgst),
      sgstAmount: toAmountString(sgst),
      igstAmount: toAmountString(igst),
      cessAmount: toAmountString(cess),
      roundOff: toAmountString(roundOff),
      totalAmount: toAmountString(totalAmount),
      status: "POSTED",
      isOpeningItem: false,
      notes: input.notes ?? null,
      termsAndConditions: input.termsAndConditions ?? null,
      createdById: input.createdById,
      createdAt: now,
      updatedAt: now,
    });

    await tx.insert(crmSalesInvoiceItems).values(
      prepared.map((p, i) => ({
        id: randomUUID(),
        invoiceId,
        productId: p.item.productId,
        description: p.item.description,
        hsnCode: p.hsnCode,
        unit: p.unit,
        quantity: toAmountString(p.qty),
        unitPrice: toAmountString(p.item.unitPrice),
        discountPercent: "0.00",
        taxableValue: toAmountString(p.priced.taxableValue),
        taxRatePercent: toAmountString(p.priced.taxRatePercent),
        cgstAmount: toAmountString(p.priced.cgstAmount),
        sgstAmount: toAmountString(p.priced.sgstAmount),
        igstAmount: toAmountString(p.priced.igstAmount),
        cessAmount: toAmountString(p.priced.cessAmount),
        lineTotal: toAmountString(p.priced.lineTotal),
        lineNumber: i + 1,
        estimatedCostAmount: null,
        estimatedUnitCost: null,
        quantityCredited: "0.00",
      }))
    );

    for (const p of prepared) {
      await tx.update(crmOrderItems).set({ quantityInvoiced: toAmountString(add(p.item.quantityInvoiced, p.qty)) }).where(eq(crmOrderItems.id, p.item.id));
    }

    const lines: PostingLine[] = [
      { accountKey: "AR_TRADE", debit: totalAmount, partyType: "CUSTOMER", partyId: order.customerId },
      { accountKey: "SALES_REVENUE", credit: subtotal },
    ];
    if (freight.greaterThan(0)) lines.push({ accountKey: "FREIGHT_RECOVERED", credit: freight });
    if (discount.greaterThan(0)) lines.push({ accountKey: "DISCOUNT_ALLOWED", debit: discount });
    if (cgst.greaterThan(0)) lines.push({ accountKey: "GST_OUTPUT_CGST", credit: cgst });
    if (sgst.greaterThan(0)) lines.push({ accountKey: "GST_OUTPUT_SGST", credit: sgst });
    if (igst.greaterThan(0)) lines.push({ accountKey: "GST_OUTPUT_IGST", credit: igst });
    if (cess.greaterThan(0)) lines.push({ accountKey: "GST_OUTPUT_CESS", credit: cess });
    if (!roundOff.isZero()) {
      // roundOff = rounded - exact. AR_TRADE was just debited the ROUNDED
      // total, while SALES_REVENUE + tax only sum to the exact pre-rounding
      // amount — so when rounding UP increased the total (roundOff positive),
      // AR captured more than revenue accounts for, and ROUND_OFF must be
      // CREDITED to make up the difference. Rounding DOWN is the mirror case.
      lines.push(roundOff.isPositive() ? { accountKey: "ROUND_OFF", credit: roundOff } : { accountKey: "ROUND_OFF", debit: roundOff.abs() });
    }

    const posted = await postJournalEntry(
      {
        entryDate: input.invoiceDate,
        narration: `Sales invoice ${invoiceNumber} to ${customer.name}`,
        sourceType: "SALES_INVOICE",
        sourceId: invoiceId,
        idempotencyKey: `SALES_INVOICE:${invoiceId}:1`,
        postedById: input.createdById,
        actorId: input.actorId,
        lines,
      },
      tx
    );

    await tx.update(crmSalesInvoices).set({ postedEntryId: posted.entryId, postedAt: new Date().toISOString() }).where(eq(crmSalesInvoices.id, invoiceId));

    await writeAudit(tx, {
      actorId: input.actorId,
      action: "accounting.create_invoice",
      entity: "crm.SalesInvoice",
      after: { invoiceId, invoiceNumber, orderId: order.id, totalAmount: toAmountString(totalAmount) },
    });

    await syncCustomerOutstanding(order.customerId, tx);

    return {
      invoiceId,
      invoiceNumber,
      totalAmount: toAmountString(totalAmount),
      journalEntryId: posted.entryId,
      journalEntryNumber: posted.entryNumber,
    };
  };

  if (existingTx) return run(existingTx);
  return atomic(run);
}

export type CancelInvoiceInput = {
  invoiceId: string;
  reason: string;
  cancelledById: string;
  actorId: number;
};

/**
 * Cancel a posted invoice by reversing its journal entry.
 *
 * The invoice row is never deleted and its lines are never edited — only its
 * status changes and a linked reversal appears in the ledger. Refuses once
 * any payment has been allocated: unwind the receipt first, because a
 * cancelled invoice with money still allocated to it is a reconciliation
 * trap, not a convenience.
 */
export async function cancelInvoice(input: CancelInvoiceInput, existingTx?: Tx): Promise<void> {
  const run = async (tx: Tx): Promise<void> => {
    const invoiceRows = await tx.select().from(crmSalesInvoices).where(eq(crmSalesInvoices.id, input.invoiceId));
    const invoice = invoiceRows[0];
    if (!invoice) throw new InvoicingError("Invoice not found.");
    if (invoice.status === "CANCELLED") throw new InvoicingError("Invoice is already cancelled.");

    const allocations = await tx.select({ id: crmReceiptAllocations.id }).from(crmReceiptAllocations).where(eq(crmReceiptAllocations.invoiceId, invoice.id));
    if (allocations.length > 0) {
      throw new InvoicingError("This invoice has receipts allocated against it. Unwind the allocation before cancelling.");
    }
    if (!invoice.postedEntryId) throw new InvoicingError("This invoice was never posted — nothing to reverse.");

    await reverseJournalEntry({ entryId: invoice.postedEntryId, reason: input.reason, postedById: input.cancelledById, actorId: input.actorId }, tx);

    await tx.update(crmSalesInvoices).set({ status: "CANCELLED", cancelledAt: new Date().toISOString() }).where(eq(crmSalesInvoices.id, invoice.id));

    // Release the invoiced quantity back onto the order lines it came from,
    // so the order can be re-invoiced.
    if (invoice.orderId) {
      const items = await tx.select().from(crmSalesInvoiceItems).where(eq(crmSalesInvoiceItems.invoiceId, invoice.id));
      const orderItems = await tx.select().from(crmOrderItems).where(eq(crmOrderItems.orderId, invoice.orderId));
      for (const oi of orderItems) {
        const matched = items.find((i) => i.productId === oi.productId && i.description === oi.description);
        if (matched) {
          await tx.update(crmOrderItems).set({ quantityInvoiced: toAmountString(sub(oi.quantityInvoiced, matched.quantity)) }).where(eq(crmOrderItems.id, oi.id));
        }
      }
    }

    await writeAudit(tx, {
      actorId: input.actorId,
      action: "accounting.cancel_invoice",
      entity: "crm.SalesInvoice",
      before: { status: invoice.status },
      after: { status: "CANCELLED", reason: input.reason },
    });

    await syncCustomerOutstanding(invoice.customerId, tx);
  };

  if (existingTx) return run(existingTx);
  return atomic(run);
}
