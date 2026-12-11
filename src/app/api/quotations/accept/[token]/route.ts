// Public, unauthenticated by design — the token itself is the entire auth.
// Lives under /api so the session-redirect logic in proxy.ts never
// intercepts it. Ported from D:\urvar-crm's
// src/app/api/quotations/accept/[token]/route.ts: GET renders a neutral
// confirm page and never mutates anything (avoids the "confirm via GET"
// bug class — an email client's link-prefetcher hitting GET must not
// silently accept the quotation); POST re-validates the token + status
// itself (never trusts the GET's earlier read — a second tab, or a race
// with the rep rejecting it, is possible between the two requests) and
// creates the Order. An invalid/expired/already-responded token gets the
// exact same neutral page on both verbs — no information disclosure about
// why.
import { randomUUID } from "crypto";
import { eq } from "drizzle-orm";
import { db, type Tx } from "@/db";
import { users } from "@/db/schema";
import { crmQuotations, crmQuotationItems, crmProducts, crmCustomers, crmOrders, crmOrderItems } from "@/db/crm-schema";
import { atomic, writeAudit } from "@/lib/ledger";
import { nextOrderNumber } from "@/lib/numbering";
import { createProductionRequestsFromOrder } from "@/lib/production-handoff";
import { fmtMoney } from "@/lib/format";

function page(body: string): Response {
  return new Response(
    `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
      <title>Quotation</title>
      <style>body{font-family:system-ui,sans-serif;max-width:640px;margin:40px auto;padding:0 16px;color:#1a1a1a}
      table{width:100%;border-collapse:collapse;margin:16px 0}td,th{padding:6px 8px;border-bottom:1px solid #eee;text-align:left}
      .total{font-weight:700}button{font-size:1rem;padding:10px 20px;border-radius:6px;border:none;background:#16a34a;color:#fff;cursor:pointer}</style>
    </head><body>${body}</body></html>`,
    { headers: { "Content-Type": "text/html; charset=utf-8" } }
  );
}

const INVALID_PAGE = page("<h1>Link no longer valid</h1><p>This quotation link has expired or has already been responded to.</p>");

async function findAcceptableQuotation(token: string) {
  const quotation = (await db.select().from(crmQuotations).where(eq(crmQuotations.acceptToken, token)))[0];
  if (!quotation || quotation.status !== "SENT" || !quotation.customerId) return null;
  return quotation;
}

export async function GET(_request: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const quotation = await findAcceptableQuotation(token);
  if (!quotation) return INVALID_PAGE;

  const items = await db
    .select({ item: crmQuotationItems, product: crmProducts })
    .from(crmQuotationItems)
    .innerJoin(crmProducts, eq(crmProducts.id, crmQuotationItems.productId))
    .where(eq(crmQuotationItems.quotationId, quotation.id));

  const rows = items
    .map(
      ({ item, product }) =>
        `<tr><td>${product.name}</td><td>${item.quantity} ${product.unit}</td><td>${fmtMoney(Number(item.unitPrice))}</td><td>${fmtMoney(Number(item.lineTotal))}</td></tr>`
    )
    .join("");

  return page(`
    <h1>Quotation ${quotation.quotationNumber}</h1>
    <table><thead><tr><th>Product</th><th>Qty</th><th>Unit Price</th><th>Line Total</th></tr></thead><tbody>${rows}</tbody></table>
    <p class="total">Total: ${fmtMoney(Number(quotation.totalAmount))}</p>
    <form method="POST" action="">
      <button type="submit">Accept this quotation</button>
    </form>
  `);
}

export async function POST(_request: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const quotation = await findAcceptableQuotation(token);
  if (!quotation) return INVALID_PAGE;

  const creator = (await db.select().from(users).where(eq(users.crmUserId, quotation.createdById)))[0];
  if (!creator) return INVALID_PAGE;

  let orderNumber = "";
  try {
    await atomic(async (tx: Tx) => {
      const current = (await tx.select().from(crmQuotations).where(eq(crmQuotations.id, quotation.id)))[0];
      if (!current || current.status !== "SENT" || !current.customerId) throw new Error("ALREADY_RESPONDED");

      const customer = (await tx.select().from(crmCustomers).where(eq(crmCustomers.id, current.customerId)))[0];
      if (!customer) throw new Error("CUSTOMER_NOT_FOUND");

      const now = new Date().toISOString();
      await tx.update(crmQuotations).set({ status: "ACCEPTED", respondedAt: now, updatedAt: now }).where(eq(crmQuotations.id, current.id));

      const orderId = randomUUID();
      orderNumber = await nextOrderNumber(tx);
      const itemRows = await tx
        .select({ item: crmQuotationItems, product: crmProducts })
        .from(crmQuotationItems)
        .innerJoin(crmProducts, eq(crmProducts.id, crmQuotationItems.productId))
        .where(eq(crmQuotationItems.quotationId, current.id));

      await tx.insert(crmOrders).values({
        id: orderId,
        orderNumber,
        quotationId: current.id,
        customerId: current.customerId,
        leadId: current.leadId,
        totalAmount: current.totalAmount,
        status: "CONFIRMED",
        paymentStatus: "PENDING",
        state: customer.state,
        district: customer.district,
        orderedAt: now,
        deliveredAt: null,
        createdById: current.createdById,
        createdAt: now,
        updatedAt: now,
      });

      for (let index = 0; index < itemRows.length; index++) {
        const { item, product } = itemRows[index];
        const quantity = Number(item.quantity);
        const lineTotal = Number(item.lineTotal);
        const discountPercent = Number(item.discountPercent);
        const unitPrice = discountPercent > 0 ? Math.round((lineTotal / quantity) * 100) / 100 : Number(item.unitPrice);
        await tx.insert(crmOrderItems).values({
          id: randomUUID(),
          orderId,
          productId: item.productId,
          description: item.description ?? product.name,
          quantity: item.quantity,
          unitPrice: String(unitPrice),
          lineTotal: item.lineTotal,
          quantityInvoiced: "0",
          lineNumber: index + 1,
        });
      }

      await createProductionRequestsFromOrder(tx, orderId);

      await writeAudit(tx, {
        actorId: creator.id,
        action: "sales.quotation_accepted",
        entity: "crm.Quotation",
        before: { status: "SENT" },
        after: { status: "ACCEPTED", orderId, orderNumber, source: "customer_accept_link" },
      });
    });
  } catch {
    return INVALID_PAGE;
  }

  return page(`<h1>Thank you</h1><p>Quotation ${quotation.quotationNumber} has been accepted. Order ${orderNumber} has been created.</p>`);
}
