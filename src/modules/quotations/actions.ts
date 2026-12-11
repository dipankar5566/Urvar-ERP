"use server";

import { randomUUID, randomBytes } from "crypto";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { eq, inArray } from "drizzle-orm";
import { db, type Tx } from "@/db";
import {
  crmQuotations,
  crmQuotationItems,
  crmProducts,
  crmOrders,
  crmOrderItems,
  crmLeads,
  crmPipelines,
  crmPipelineStageHistory,
  crmCustomers,
} from "@/db/crm-schema";
import { requireCapability } from "@/lib/session";
import { atomic, writeAudit } from "@/lib/ledger";
import { nextQuotationNumber, nextOrderNumber } from "@/lib/numbering";
import { sendEmail, isEmailConfigured } from "@/lib/email";
import { createProductionRequestsFromOrder } from "@/lib/production-handoff";
import { renderQuotationPdf, type QuotationPdfData } from "@/modules/quotations/pdf";
import type { ActionResult } from "@/modules/masters/actions";

function fail(e: unknown): { ok: false; error: string } {
  return { ok: false, error: e instanceof Error ? e.message : "Something went wrong" };
}

// Deliberately duplicated per this repo's "no shared action-local helper"
// convention — same as sales/actions.ts and customers/actions.ts's own copy.
async function requireCrmIdentity() {
  const user = await requireCapability("sales");
  if (!user.crmUserId) {
    throw new Error("Your account isn't linked to a CRM identity yet — ask an admin to run the Phase 3a user migration");
  }
  return { ...user, crmUserId: user.crmUserId };
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

const quotationItemInputSchema = z.object({
  productId: z.string().trim().min(1),
  description: z.string().trim().optional(),
  quantity: z.coerce.number().positive("Quantity must be greater than zero"),
  unitPrice: z.coerce.number().nonnegative(),
  discountPercent: z.coerce.number().min(0).max(100).default(0),
});

const quotationFormSchema = z
  .object({
    leadId: z.string().trim().optional(),
    customerId: z.string().trim().optional(),
    validUntil: z.string().trim().optional(),
    discountPercent: z.coerce.number().min(0).max(100).default(0),
    freightAmount: z.coerce.number().nonnegative().default(0),
    termsAndConditions: z.string().trim().optional(),
    notes: z.string().trim().optional(),
    items: z.array(quotationItemInputSchema).min(1, "Add at least one item"),
  })
  .refine((v) => v.leadId || v.customerId, { message: "A quotation needs a lead or a customer" });

export type QuotationFormInput = z.input<typeof quotationFormSchema>;

// Mirrors D:\urvar-crm's computeTotals (leads/quotations/actions.ts):
// per-line discount folds into lineTotal; the quotation-level discount
// applies to the subtotal; GST (from each line's own product.gstPercent)
// is computed per line on its post-discount value, then summed.
async function computeTotals(
  tx: Tx,
  items: z.infer<typeof quotationItemInputSchema>[],
  overallDiscountPercent: number,
  freightAmount: number
) {
  const productIds = [...new Set(items.map((i) => i.productId))];
  const products = await tx.select().from(crmProducts).where(inArray(crmProducts.id, productIds));
  const gstByProduct = new Map(products.map((p) => [p.id, Number(p.gstPercent)]));

  let subtotal = 0;
  let taxAmount = 0;
  const lineTotals: number[] = [];
  for (const item of items) {
    const lineTotal = round2(item.quantity * item.unitPrice * (1 - item.discountPercent / 100));
    lineTotals.push(lineTotal);
    subtotal += lineTotal;
    const gstPercent = gstByProduct.get(item.productId);
    if (gstPercent === undefined) throw new Error(`Unknown product in quotation items`);
    taxAmount += lineTotal * (1 - overallDiscountPercent / 100) * (gstPercent / 100);
  }
  subtotal = round2(subtotal);
  taxAmount = round2(taxAmount);
  const discountAmount = round2(subtotal * (overallDiscountPercent / 100));
  const totalAmount = round2(subtotal - discountAmount + taxAmount + freightAmount);

  return { lineTotals, subtotal, discountAmount, taxAmount, totalAmount };
}

export async function createQuotation(input: QuotationFormInput): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  try {
    const user = await requireCrmIdentity();
    const data = quotationFormSchema.parse(input);

    let quotationId = "";
    await atomic(async (tx: Tx) => {
      const { lineTotals, subtotal, discountAmount, taxAmount, totalAmount } = await computeTotals(
        tx,
        data.items,
        data.discountPercent,
        data.freightAmount
      );

      quotationId = randomUUID();
      const quotationNumber = await nextQuotationNumber(tx);
      const now = new Date().toISOString();

      await tx.insert(crmQuotations).values({
        id: quotationId,
        quotationNumber,
        leadId: data.leadId ?? null,
        customerId: data.customerId ?? null,
        createdById: user.crmUserId,
        status: "DRAFT",
        validUntil: data.validUntil ? new Date(data.validUntil).toISOString() : null,
        subtotal: String(subtotal),
        discountPercent: String(data.discountPercent),
        discountAmount: String(discountAmount),
        freightAmount: String(data.freightAmount),
        taxAmount: String(taxAmount),
        totalAmount: String(totalAmount),
        termsAndConditions: data.termsAndConditions ?? null,
        notes: data.notes ?? null,
        sentAt: null,
        respondedAt: null,
        acceptToken: null,
        createdAt: now,
        updatedAt: now,
      });

      for (let i = 0; i < data.items.length; i++) {
        const item = data.items[i];
        await tx.insert(crmQuotationItems).values({
          id: randomUUID(),
          quotationId,
          productId: item.productId,
          description: item.description ?? null,
          quantity: String(item.quantity),
          unitPrice: String(item.unitPrice),
          discountPercent: String(item.discountPercent),
          lineTotal: String(lineTotals[i]),
        });
      }

      await writeAudit(tx, {
        actorId: user.id,
        action: "sales.create_quotation",
        entity: "crm.Quotation",
        after: { quotationId, quotationNumber, totalAmount },
      });
    });

    revalidatePath("/quotations");
    return { ok: true, id: quotationId };
  } catch (e) {
    return fail(e);
  }
}

export async function updateQuotation(quotationId: string, input: QuotationFormInput): Promise<ActionResult> {
  try {
    const user = await requireCrmIdentity();
    const data = quotationFormSchema.parse(input);

    await atomic(async (tx: Tx) => {
      const existing = (await tx.select().from(crmQuotations).where(eq(crmQuotations.id, quotationId)))[0];
      if (!existing) throw new Error("Quotation not found");
      if (existing.status !== "DRAFT") throw new Error("Only a draft quotation can be edited");

      const { lineTotals, subtotal, discountAmount, taxAmount, totalAmount } = await computeTotals(
        tx,
        data.items,
        data.discountPercent,
        data.freightAmount
      );
      const now = new Date().toISOString();

      await tx
        .update(crmQuotations)
        .set({
          leadId: data.leadId ?? null,
          customerId: data.customerId ?? null,
          validUntil: data.validUntil ? new Date(data.validUntil).toISOString() : null,
          subtotal: String(subtotal),
          discountPercent: String(data.discountPercent),
          discountAmount: String(discountAmount),
          freightAmount: String(data.freightAmount),
          taxAmount: String(taxAmount),
          totalAmount: String(totalAmount),
          termsAndConditions: data.termsAndConditions ?? null,
          notes: data.notes ?? null,
          updatedAt: now,
        })
        .where(eq(crmQuotations.id, quotationId));

      await tx.delete(crmQuotationItems).where(eq(crmQuotationItems.quotationId, quotationId));
      for (let i = 0; i < data.items.length; i++) {
        const item = data.items[i];
        await tx.insert(crmQuotationItems).values({
          id: randomUUID(),
          quotationId,
          productId: item.productId,
          description: item.description ?? null,
          quantity: String(item.quantity),
          unitPrice: String(item.unitPrice),
          discountPercent: String(item.discountPercent),
          lineTotal: String(lineTotals[i]),
        });
      }

      await writeAudit(tx, {
        actorId: user.id,
        action: "sales.update_quotation",
        entity: "crm.Quotation",
        before: existing,
        after: { quotationId, totalAmount },
      });
    });

    revalidatePath("/quotations");
    revalidatePath(`/quotations/${quotationId}`);
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

// Builds OrderItems from QuotationItems, same as D:\urvar-crm's
// orderItemsFromQuotation (src/lib/order-from-quotation.ts): quantity
// copied as-is; unitPrice folds the line discount in (OrderItem has no
// discount column of its own), so a discounted line's unit price on the
// order reflects what the customer actually pays per unit.
async function orderItemsFromQuotation(tx: Tx, quotationId: string) {
  const rows = await tx
    .select({ item: crmQuotationItems, product: crmProducts })
    .from(crmQuotationItems)
    .innerJoin(crmProducts, eq(crmProducts.id, crmQuotationItems.productId))
    .where(eq(crmQuotationItems.quotationId, quotationId));

  return rows.map(({ item, product }, index) => {
    const quantity = Number(item.quantity);
    const lineTotal = Number(item.lineTotal);
    const discountPercent = Number(item.discountPercent);
    const unitPrice = discountPercent > 0 ? round2(lineTotal / quantity) : Number(item.unitPrice);
    return {
      id: randomUUID(),
      productId: item.productId,
      description: item.description ?? product.name,
      quantity: item.quantity,
      unitPrice: String(unitPrice),
      lineTotal: item.lineTotal,
      quantityInvoiced: "0",
      lineNumber: index + 1,
    };
  });
}

const statusUpdateSchema = z.object({ status: z.enum(["SENT", "ACCEPTED", "REJECTED"]) });

export async function updateQuotationStatus(
  quotationId: string,
  status: "SENT" | "ACCEPTED" | "REJECTED"
): Promise<{ ok: true; orderId?: string } | { ok: false; error: string }> {
  try {
    const user = await requireCrmIdentity();
    const data = statusUpdateSchema.parse({ status });

    let orderId: string | undefined;
    await atomic(async (tx: Tx) => {
      const quotation = (await tx.select().from(crmQuotations).where(eq(crmQuotations.id, quotationId)))[0];
      if (!quotation) throw new Error("Quotation not found");

      const now = new Date().toISOString();

      if (data.status === "ACCEPTED") {
        if (quotation.status !== "SENT") throw new Error("Only a sent quotation can be accepted");
        if (!quotation.customerId) throw new Error("Convert the lead to a customer before accepting");

        const customer = (await tx.select().from(crmCustomers).where(eq(crmCustomers.id, quotation.customerId)))[0];
        if (!customer) throw new Error("Customer not found");

        await tx.update(crmQuotations).set({ status: "ACCEPTED", respondedAt: now, updatedAt: now }).where(eq(crmQuotations.id, quotationId));

        orderId = randomUUID();
        const orderNumber = await nextOrderNumber(tx);
        const items = await orderItemsFromQuotation(tx, quotationId);

        await tx.insert(crmOrders).values({
          id: orderId,
          orderNumber,
          quotationId,
          customerId: quotation.customerId,
          leadId: quotation.leadId,
          totalAmount: quotation.totalAmount,
          status: "CONFIRMED",
          paymentStatus: "PENDING",
          state: customer.state,
          district: customer.district,
          orderedAt: now,
          deliveredAt: null,
          createdById: user.crmUserId,
          createdAt: now,
          updatedAt: now,
        });
        for (const item of items) {
          await tx.insert(crmOrderItems).values({ ...item, orderId });
        }

        await createProductionRequestsFromOrder(tx, orderId);
      } else if (data.status === "REJECTED") {
        await tx.update(crmQuotations).set({ status: "REJECTED", respondedAt: now, updatedAt: now }).where(eq(crmQuotations.id, quotationId));
      } else {
        if (quotation.status !== "DRAFT" && quotation.status !== "SENT") throw new Error("This quotation can no longer be sent");
        const acceptToken = quotation.acceptToken ?? randomBytes(24).toString("base64url");
        await tx
          .update(crmQuotations)
          .set({ status: "SENT", sentAt: now, acceptToken, updatedAt: now })
          .where(eq(crmQuotations.id, quotationId));

        if (quotation.leadId) {
          const pipeline = (await tx.select().from(crmPipelines).where(eq(crmPipelines.leadId, quotation.leadId)))[0];
          const STAGE_ORDER = [
            "NEW_LEAD", "FIRST_CONTACT", "REQUIREMENT_GATHERING", "PRODUCT_DISCUSSION",
            "SAMPLE_SENT", "QUOTATION_SENT", "NEGOTIATION", "ORDER_RECEIVED", "WON", "LOST",
          ];
          if (pipeline && STAGE_ORDER.indexOf(pipeline.stage) < STAGE_ORDER.indexOf("QUOTATION_SENT")) {
            await tx
              .update(crmPipelines)
              .set({ stage: "QUOTATION_SENT", enteredStageAt: now, updatedAt: now })
              .where(eq(crmPipelines.id, pipeline.id));
            await tx.insert(crmPipelineStageHistory).values({
              id: randomUUID(),
              pipelineId: pipeline.id,
              fromStage: pipeline.stage,
              toStage: "QUOTATION_SENT",
              movedById: user.crmUserId,
              movedAt: now,
            });
          }
          await tx.update(crmLeads).set({ status: "QUOTATION_SENT", updatedAt: now }).where(eq(crmLeads.id, quotation.leadId));
        }
      }

      await writeAudit(tx, {
        actorId: user.id,
        action: `sales.quotation_${data.status.toLowerCase()}`,
        entity: "crm.Quotation",
        before: { status: quotation.status },
        after: { status: data.status, orderId },
      });
    });

    revalidatePath("/quotations");
    revalidatePath(`/quotations/${quotationId}`);
    if (orderId) revalidatePath("/orders");
    return { ok: true, orderId };
  } catch (e) {
    return fail(e);
  }
}

// ---------- Email ----------

async function buildPdfData(quotationId: string): Promise<QuotationPdfData> {
  const quotation = (await db.select().from(crmQuotations).where(eq(crmQuotations.id, quotationId)))[0];
  if (!quotation) throw new Error("Quotation not found");

  let recipientName = "";
  let recipientReference = "";
  let recipientLocation = "";
  if (quotation.customerId) {
    const customer = (await db.select().from(crmCustomers).where(eq(crmCustomers.id, quotation.customerId)))[0];
    if (customer) {
      recipientName = customer.name;
      recipientReference = customer.customerNumber;
      recipientLocation = `${customer.district}, ${customer.state}`;
    }
  } else if (quotation.leadId) {
    const lead = (await db.select().from(crmLeads).where(eq(crmLeads.id, quotation.leadId)))[0];
    if (lead) {
      recipientName = lead.name;
      recipientReference = lead.leadNumber;
      recipientLocation = `${lead.district}, ${lead.state}`;
    }
  }

  const itemRows = await db
    .select({ item: crmQuotationItems, product: crmProducts })
    .from(crmQuotationItems)
    .innerJoin(crmProducts, eq(crmProducts.id, crmQuotationItems.productId))
    .where(eq(crmQuotationItems.quotationId, quotationId));

  return {
    quotationNumber: quotation.quotationNumber,
    status: quotation.status,
    createdAt: quotation.createdAt,
    validUntil: quotation.validUntil,
    subtotal: quotation.subtotal,
    discountPercent: quotation.discountPercent,
    discountAmount: quotation.discountAmount,
    freightAmount: quotation.freightAmount,
    taxAmount: quotation.taxAmount,
    totalAmount: quotation.totalAmount,
    termsAndConditions: quotation.termsAndConditions,
    notes: quotation.notes,
    recipientName,
    recipientReference,
    recipientLocation,
    items: itemRows.map(({ item, product }) => ({
      productName: product.name,
      sku: product.sku,
      category: product.category,
      unit: product.unit,
      quantity: item.quantity,
      unitPrice: item.unitPrice,
      discountPercent: item.discountPercent,
      lineTotal: item.lineTotal,
    })),
  };
}

export async function emailQuotation(quotationId: string): Promise<ActionResult> {
  try {
    await requireCrmIdentity();
    if (!isEmailConfigured()) return { ok: false, error: "Email is not configured on this server (SMTP_HOST/SMTP_FROM)" };

    const quotation = (await db.select().from(crmQuotations).where(eq(crmQuotations.id, quotationId)))[0];
    if (!quotation) return { ok: false, error: "Quotation not found" };

    let recipientEmail: string | null = null;
    if (quotation.customerId) {
      recipientEmail = (await db.select({ email: crmCustomers.email }).from(crmCustomers).where(eq(crmCustomers.id, quotation.customerId)))[0]?.email ?? null;
    } else if (quotation.leadId) {
      recipientEmail = (await db.select({ email: crmLeads.email }).from(crmLeads).where(eq(crmLeads.id, quotation.leadId)))[0]?.email ?? null;
    }
    if (!recipientEmail) return { ok: false, error: "This lead/customer has no email address on file" };

    const pdfData = await buildPdfData(quotationId);
    const pdfBuffer = await renderQuotationPdf(pdfData);

    const result = await sendEmail({
      to: recipientEmail,
      subject: `Quotation ${quotation.quotationNumber} from Urvar Natural`,
      text: `Dear ${pdfData.recipientName},\n\nPlease find attached quotation ${quotation.quotationNumber} for your reference.\n\nRegards,\nUrvar Natural Pvt. Ltd.`,
      attachments: [{ filename: `${quotation.quotationNumber}.pdf`, content: pdfBuffer, contentType: "application/pdf" }],
    });

    if (!result.success) return { ok: false, error: result.error ?? "Could not send email" };
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

export { buildPdfData };

// ---------- Order status (CRM never had an Orders UI; these are new here) ----------

const orderStatusSchema = z.object({
  status: z.enum(["CONFIRMED", "DELIVERED", "CANCELLED"]).optional(),
  paymentStatus: z.enum(["PENDING", "PARTIAL", "PAID"]).optional(),
});

export async function updateOrderStatus(
  orderId: string,
  input: { status?: "CONFIRMED" | "DELIVERED" | "CANCELLED"; paymentStatus?: "PENDING" | "PARTIAL" | "PAID" }
): Promise<ActionResult> {
  try {
    const user = await requireCrmIdentity();
    const data = orderStatusSchema.parse(input);
    if (!data.status && !data.paymentStatus) return { ok: false, error: "Nothing to update" };

    await atomic(async (tx: Tx) => {
      const existing = (await tx.select().from(crmOrders).where(eq(crmOrders.id, orderId)))[0];
      if (!existing) throw new Error("Order not found");

      const now = new Date().toISOString();
      await tx
        .update(crmOrders)
        .set({
          status: data.status ?? existing.status,
          paymentStatus: data.paymentStatus ?? existing.paymentStatus,
          deliveredAt: data.status === "DELIVERED" ? now : existing.deliveredAt,
          updatedAt: now,
        })
        .where(eq(crmOrders.id, orderId));

      await writeAudit(tx, {
        actorId: user.id,
        action: "sales.update_order_status",
        entity: "crm.Order",
        before: { status: existing.status, paymentStatus: existing.paymentStatus },
        after: data,
      });
    });

    revalidatePath("/orders");
    revalidatePath(`/orders/${orderId}`);
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}
