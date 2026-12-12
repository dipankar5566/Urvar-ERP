// Phase 4b verification (unification roadmap): sales invoicing, receipts
// and credit notes, driven through the real UI against a DISPOSABLE scratch
// clone (urvar_erp_verify_phase4b — a fresh pg_dump/pg_restore of
// urvar_erp_dev, migration 0004 + scripts/phase3a-migrate-users.mjs
// re-applied, NEVER production), served by `next dev` on a spare port
// with NEXT_DIST_DIR=.next-verify. Unlike phase4a-accounting-verify.mjs
// (deliberately read-only, reusing the persistent urvar_erp_test fixture),
// this one actually submits forms — the lib logic is proven by vitest
// (tests/invoicing.test.ts etc, 128 passing), but the UI layer (the actual
// invoice form, the receipt auto-allocate dialog, the credit-note dialog,
// cancel buttons, cross-links from Order and to batch_dispatches) has never
// been driven end to end before this.
import { chromium } from "playwright";
import pg from "pg";
import "dotenv/config";

const BASE = `http://localhost:${process.env.VERIFY_PORT ?? "3013"}`;
const dbUrl = new URL(process.env.DATABASE_URL);
dbUrl.pathname = "/urvar_erp_verify_phase4b";
const db = new pg.Client({ connectionString: dbUrl.toString() });
await db.connect();
if ((await db.query("select current_database() d")).rows[0].d !== "urvar_erp_verify_phase4b") throw new Error("not the scratch DB");

const q = async (sql, params) => (await db.query(sql, params)).rows;
const one = async (sql, params) => (await q(sql, params))[0];
const fails = [];
const check = (cond, msg) => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${msg}`);
  if (!cond) fails.push(msg);
};

// Fixtures created by scripts/scratch-fixtures4b.cjs (printed to stdout when it ran).
const ADMIN_USERNAME = process.env.V4B_ADMIN_USERNAME;
const ADMIN_PASSWORD = process.env.V4B_ADMIN_PASSWORD;
const ORDER_A_ID = process.env.V4B_ORDER_A_ID; // receipt partial -> full -> cancel receipt -> cancel invoice
const ORDER_B_ID = process.env.V4B_ORDER_B_ID; // credit note -> cancel credit note
const ORDER_C_ID = process.env.V4B_ORDER_C_ID; // receipt allocated -> cancel-invoice must be refused
const ORDER_D_ID = process.env.V4B_ORDER_D_ID; // deliberate overpay -> advance booking
for (const [k, v] of Object.entries({ ADMIN_USERNAME, ADMIN_PASSWORD, ORDER_A_ID, ORDER_B_ID, ORDER_C_ID, ORDER_D_ID })) {
  if (!v) throw new Error(`Missing env var for fixture ${k} — run scripts/scratch-fixtures4b.cjs first and export its output.`);
}

const browser = await chromium.launch({ channel: "chrome", headless: true });
const page = await browser.newPage();
const consoleErrors = [];
page.on("console", (msg) => {
  // Same exclusion phase4a-accounting-verify.mjs uses: Plivo's token route
  // 500s in any scratch clone without real PLIVO_* credentials — a known,
  // already-documented pre-existing condition, not something this phase
  // introduced or is responsible for proving.
  if (msg.type() === "error" && !msg.location()?.url?.includes("/api/voice/token")) consoleErrors.push(msg.text());
});
const badResponses = [];
page.on("response", (res) => {
  if (res.status() >= 400 && !res.url().includes("/api/voice/token")) badResponses.push(`${res.status()} ${res.url()}`);
});

await page.goto(`${BASE}/login`);
await page.fill("#username", ADMIN_USERNAME);
await page.fill("#password", ADMIN_PASSWORD);
await page.click('button[type="submit"]');
await page.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 15000 });
check(true, `logged in as ${ADMIN_USERNAME} (admin, crm-linked)`);

// ---------- nav links ----------
await page.goto(`${BASE}/dashboard`);
for (const href of ["/accounting/invoices", "/accounting/receipts", "/accounting/credit-notes"]) {
  check((await page.locator(`a[href="${href}"]`).count()) > 0, `nav link present: ${href}`);
}

async function createInvoiceFromOrder(orderId, orderLabel) {
  await page.goto(`${BASE}/accounting/invoices/new`);
  await page.waitForSelector('h1:has-text("New Sales Invoice")');
  const select = page.locator("select").first();
  const optionCount = await select.locator("option").count();
  let found = false;
  for (let i = 0; i < optionCount; i++) {
    const val = await select.locator("option").nth(i).getAttribute("value");
    if (val === orderId) {
      await select.selectOption(orderId);
      found = true;
      break;
    }
  }
  check(found, `order ${orderLabel} appears in the invoiceable-orders picker`);
  if (!found) return null;

  await page.click('button:has-text("Create & Post Invoice")');
  await page.waitForURL((u) => /\/accounting\/invoices\/[^/]+$/.test(u.pathname) && !u.pathname.endsWith("/new"), { timeout: 15000 });
  const invoiceId = page.url().split("/").pop();
  check(true, `invoice created from order ${orderLabel}, landed on /accounting/invoices/${invoiceId}`);
  return invoiceId;
}

async function crossCheckInvoice(invoiceId, orderId, orderLabel) {
  const invoice = await one(`select * from crm."SalesInvoice" where id=$1`, [invoiceId]);
  check(!!invoice, `crm.SalesInvoice row exists for ${orderLabel}'s invoice`);
  check(invoice.status === "POSTED", `invoice status is POSTED (got ${invoice?.status})`);

  const items = await q(`select * from crm."SalesInvoiceItem" where "invoiceId"=$1`, [invoiceId]);
  check(items.length > 0, `invoice has ${items.length} line item(s)`);
  const item = items[0];
  const orderItem = await one(`select * from crm."OrderItem" where "orderId"=$1`, [orderId]);

  // West Bengal company, West Bengal customer -> intra-state: CGST+SGST split evenly, no IGST.
  const expectedTaxable = (Number(orderItem.quantity) * Number(orderItem.unitPrice)).toFixed(2);
  check(Math.abs(Number(item.taxableValue) - Number(expectedTaxable)) < 0.01, `taxable value matches qty*rate (${item.taxableValue} ~= ${expectedTaxable})`);
  const expectedCgst = (Number(expectedTaxable) * 0.025).toFixed(2);
  check(Math.abs(Number(item.cgstAmount) - Number(expectedCgst)) < 0.02, `CGST ~2.5% of taxable (${item.cgstAmount} ~= ${expectedCgst})`);
  check(Number(item.cgstAmount) === Number(item.sgstAmount), `CGST equals SGST (intra-state split): ${item.cgstAmount} == ${item.sgstAmount}`);
  check(Number(item.igstAmount) === 0, `IGST is zero for an intra-state invoice (${item.igstAmount})`);

  const line = await q(
    `select coalesce(sum(debit),0) d, coalesce(sum(credit),0) c from crm."JournalLine" where "entryId" = $1`,
    [invoice.postedEntryId]
  );
  const d = Number(line[0].d), c = Number(line[0].c);
  check(invoice.postedEntryId != null, "invoice has a postedEntryId");
  check(Math.abs(d - c) < 0.01, `journal entry balances: debit ${d} == credit ${c}`);
  check(Math.abs(d - Number(invoice.totalAmount)) < 0.01, `journal entry total (${d}) matches invoice totalAmount (${invoice.totalAmount})`);

  const refreshedOrderItem = await one(`select "quantityInvoiced" from crm."OrderItem" where id=$1`, [orderItem.id]);
  check(Number(refreshedOrderItem.quantityInvoiced) === Number(orderItem.quantity), `order item's quantityInvoiced now equals its full quantity (${refreshedOrderItem.quantityInvoiced})`);

  await page.goto(`${BASE}/orders/${orderId}`);
  check((await page.locator(`a[href="/accounting/invoices/${invoiceId}"]`).count()) > 0, `order detail page's "Invoices" section links to this invoice`);

  await page.goto(`${BASE}/accounting/invoices/${invoiceId}`);
  check((await page.locator(`a[href="/orders/${orderId}"]`).count()) > 0, `invoice detail page's "From order" backlink points at the order`);

  return { invoice, item, orderItem };
}

// ========== Scenario A: invoice -> partial receipt -> full receipt -> cancel receipt -> cancel invoice ==========
const invoiceAId = await createInvoiceFromOrder(ORDER_A_ID, "A");
let invoiceAInfo = null;
if (invoiceAId) {
  invoiceAInfo = await crossCheckInvoice(invoiceAId, ORDER_A_ID, "A");
  const totalA = Number(invoiceAInfo.invoice.totalAmount);

  // Partial receipt: half.
  await page.goto(`${BASE}/accounting/invoices/${invoiceAId}`);
  await page.click('button:has-text("Record Receipt")');
  await page.waitForSelector('[data-slot=dialog-content]');
  const dialog = page.locator("[data-slot=dialog-content]");
  const partialAmount = (totalA / 2).toFixed(2);
  const amountInput = dialog.locator('input[type="number"]').first();
  await amountInput.fill(partialAmount);
  // The allocation input for this invoice (the only row) auto-fills via autoAllocate() on the amount change.
  await page.waitForTimeout(150);
  await dialog.locator('button:has-text("Post Receipt")').click();
  await page.waitForSelector("[data-slot=dialog-content]", { state: "detached", timeout: 15000 });

  const invoiceAfterPartial = await one(`select status from crm."SalesInvoice" where id=$1`, [invoiceAId]);
  check(invoiceAfterPartial.status === "PARTIALLY_PAID", `invoice A status is PARTIALLY_PAID after a half-amount receipt (got ${invoiceAfterPartial.status})`);

  const receipt1 = await one(`select * from crm."Receipt" where "customerId" = (select "customerId" from crm."SalesInvoice" where id=$1) order by "createdAt" desc limit 1`, [invoiceAId]);
  check(Math.abs(Number(receipt1.amount) - Number(partialAmount)) < 0.01, `first receipt amount matches what was entered (${receipt1.amount} ~= ${partialAmount})`);
  const alloc1 = await one(`select amount from crm."ReceiptAllocation" where "receiptId"=$1 and "invoiceId"=$2`, [receipt1.id, invoiceAId]);
  check(!!alloc1, "ReceiptAllocation row exists linking receipt 1 to invoice A");

  // Full remainder receipt.
  await page.reload();
  const outstandingAfterPartial = totalA - Number(partialAmount);
  await page.click('button:has-text("Record Receipt")');
  await page.waitForSelector('[data-slot=dialog-content]');
  const dialog2 = page.locator("[data-slot=dialog-content]");
  await dialog2.locator('button:has-text("Post Receipt")').click(); // default amount is the current outstanding
  await page.waitForSelector("[data-slot=dialog-content]", { state: "detached", timeout: 15000 });

  const invoiceAfterFull = await one(`select status from crm."SalesInvoice" where id=$1`, [invoiceAId]);
  check(invoiceAfterFull.status === "PAID", `invoice A status is PAID after the remainder is received (got ${invoiceAfterFull.status})`);

  const orderAStatus = await one(`select "paymentStatus" from crm."Order" where id=$1`, [ORDER_A_ID]);
  check(orderAStatus.paymentStatus === "PAID", `order A's paymentStatus derived to PAID (got ${orderAStatus.paymentStatus})`);

  const receipt2 = await one(`select * from crm."Receipt" where "customerId" = (select "customerId" from crm."SalesInvoice" where id=$1) order by "createdAt" desc limit 1`, [invoiceAId]);
  check(Math.abs(Number(receipt2.amount) - outstandingAfterPartial) < 0.01, `second receipt amount matches the remaining outstanding (${receipt2.amount} ~= ${outstandingAfterPartial.toFixed(2)})`);

  // Cancel the second receipt — invoice should fall back to PARTIALLY_PAID.
  await page.goto(`${BASE}/accounting/receipts`);
  const receipt2Row = page.locator("tr", { has: page.locator(`text=${receipt2.receiptNumber}`) });
  await receipt2Row.locator('button:has-text("Cancel")').click();
  await receipt2Row.locator('input[placeholder="Reason"]').fill("Verify script test cancellation");
  await receipt2Row.locator('button:has-text("Confirm")').click();
  await page.waitForTimeout(500);

  const receipt2AfterCancel = await one(`select status from crm."Receipt" where id=$1`, [receipt2.id]);
  check(receipt2AfterCancel.status === "CANCELLED", "second receipt is CANCELLED after cancel button");
  const allocationsForReceipt2 = await q(`select id from crm."ReceiptAllocation" where "receiptId"=$1`, [receipt2.id]);
  check(allocationsForReceipt2.length === 0, "cancelling the receipt removed its ReceiptAllocation row(s)");

  const invoiceAfterReceiptCancel = await one(`select status from crm."SalesInvoice" where id=$1`, [invoiceAId]);
  check(invoiceAfterReceiptCancel.status === "PARTIALLY_PAID", `invoice A reverted to PARTIALLY_PAID after that receipt was cancelled (got ${invoiceAfterReceiptCancel.status})`);

  // Cancel the first (remaining) receipt too, so invoice A has zero allocations and can itself be cancelled.
  await page.goto(`${BASE}/accounting/receipts`);
  const receipt1Row = page.locator("tr", { has: page.locator(`text=${receipt1.receiptNumber}`) });
  await receipt1Row.locator('button:has-text("Cancel")').click();
  await receipt1Row.locator('input[placeholder="Reason"]').fill("Verify script test cancellation");
  await receipt1Row.locator('button:has-text("Confirm")').click();
  await page.waitForTimeout(500);

  const remainingAllocations = await q(`select id from crm."ReceiptAllocation" where "invoiceId"=$1`, [invoiceAId]);
  check(remainingAllocations.length === 0, "invoice A has zero ReceiptAllocation rows after both receipts are cancelled");

  // Now cancel invoice A — should succeed (no allocations left).
  await page.goto(`${BASE}/accounting/invoices/${invoiceAId}`);
  await page.click('button:has-text("Cancel Invoice")');
  await page.fill('input[placeholder="Reason for cancellation"]', "Verify script test cancellation");
  await page.click('button:has-text("Confirm")');
  await page.waitForTimeout(500);

  const invoiceAAfterCancel = await one(`select status, "cancelledAt" from crm."SalesInvoice" where id=$1`, [invoiceAId]);
  check(invoiceAAfterCancel.status === "CANCELLED" && invoiceAAfterCancel.cancelledAt != null, "invoice A is CANCELLED with a cancelledAt timestamp once nothing is allocated against it");

  const orderAItemAfterCancel = await one(`select "quantityInvoiced" from crm."OrderItem" where "orderId"=$1`, [ORDER_A_ID]);
  check(Number(orderAItemAfterCancel.quantityInvoiced) === 0, `order A's quantityInvoiced released back to 0 after invoice cancellation (got ${orderAItemAfterCancel.quantityInvoiced})`);
}

// ========== Scenario D: deliberate overpay -> advance ==========
const invoiceDId = await createInvoiceFromOrder(ORDER_D_ID, "D");
if (invoiceDId) {
  const invoiceD = await one(`select * from crm."SalesInvoice" where id=$1`, [invoiceDId]);
  const overpayAmount = (Number(invoiceD.totalAmount) + 50).toFixed(2);

  await page.goto(`${BASE}/accounting/invoices/${invoiceDId}`);
  await page.click('button:has-text("Record Receipt")');
  await page.waitForSelector('[data-slot=dialog-content]');
  const dialogD = page.locator("[data-slot=dialog-content]");
  await dialogD.locator('input[type="number"]').first().fill(overpayAmount);
  await page.waitForTimeout(150);
  const advanceText = await dialogD.locator("p.text-xs.text-muted-foreground", { hasText: "advance" }).textContent().catch(() => null);
  check(advanceText != null, `dialog shows an on-account-advance notice when amount (${overpayAmount}) exceeds the invoice total (${invoiceD.totalAmount})`);
  await dialogD.locator('button:has-text("Post Receipt")').click();
  await page.waitForSelector("[data-slot=dialog-content]", { state: "detached", timeout: 15000 });

  const receiptD = await one(`select * from crm."Receipt" where "customerId"=$1 order by "createdAt" desc limit 1`, [invoiceD.customerId]);
  const allocD = await one(`select amount from crm."ReceiptAllocation" where "receiptId"=$1 and "invoiceId"=$2`, [receiptD.id, invoiceDId]);
  check(Math.abs(Number(allocD.amount) - Number(invoiceD.totalAmount)) < 0.01, `allocation caps at the invoice total, not the overpaid amount (${allocD.amount} ~= ${invoiceD.totalAmount})`);

  const advanceMapping = await one(`select am."accountId" from crm."AccountMapping" am where am.key='ADVANCE_FROM_CUSTOMER'`);
  const advancePosted = await one(`select coalesce(sum(credit),0) c from crm."JournalLine" where "entryId"=$1 and "accountId"=$2`, [receiptD.postedEntryId, advanceMapping.accountId]);
  check(Math.abs(Number(advancePosted.c) - 50) < 0.01, `ADVANCE_FROM_CUSTOMER credited for exactly the ₹50 overpayment (got ${advancePosted.c})`);

  const invoiceDAfter = await one(`select status from crm."SalesInvoice" where id=$1`, [invoiceDId]);
  check(invoiceDAfter.status === "PAID", `overpaid invoice D is still just PAID, not some "overpaid" state (got ${invoiceDAfter.status})`);
}

// ========== Scenario B: credit note -> cancel credit note ==========
const invoiceBId = await createInvoiceFromOrder(ORDER_B_ID, "B");
if (invoiceBId) {
  const itemsBeforeCredit = await q(`select * from crm."SalesInvoiceItem" where "invoiceId"=$1`, [invoiceBId]);
  const itemB = itemsBeforeCredit[0];

  await page.goto(`${BASE}/accounting/invoices/${invoiceBId}`);
  await page.click('button:has-text("Create Credit Note")');
  await page.waitForSelector('[data-slot=dialog-content]');
  const cnDialog = page.locator("[data-slot=dialog-content]");
  await cnDialog.locator("select").selectOption("SALES_RETURN");
  await cnDialog.locator('button:has-text("Post Credit Note")').click();
  await page.waitForSelector("[data-slot=dialog-content]", { state: "detached", timeout: 15000 });

  const creditNote = await one(`select * from crm."CreditNote" where "invoiceId"=$1`, [invoiceBId]);
  check(!!creditNote, "crm.CreditNote row created against invoice B");
  check(creditNote.reason === "SALES_RETURN", `credit note reason is SALES_RETURN (got ${creditNote.reason})`);

  const cnItem = await one(`select * from crm."CreditNoteItem" where "creditNoteId"=$1`, [creditNote.id]);
  // Full-line credit (qty == original invoice item's full quantity) -> amounts should match the invoice item's own frozen amounts exactly (proportion = 1).
  check(Math.abs(Number(cnItem.taxableValue) - Number(itemB.taxableValue)) < 0.01, `credit note line's taxable value matches the original invoice line's frozen amount (full-line credit): ${cnItem.taxableValue} ~= ${itemB.taxableValue}`);
  check(Math.abs(Number(cnItem.cgstAmount) - Number(itemB.cgstAmount)) < 0.01, `credit note CGST matches invoice line's frozen CGST (not re-resolved): ${cnItem.cgstAmount} ~= ${itemB.cgstAmount}`);

  const itemBAfterCredit = await one(`select "quantityCredited" from crm."SalesInvoiceItem" where id=$1`, [itemB.id]);
  check(Math.abs(Number(itemBAfterCredit.quantityCredited) - Number(itemB.quantity)) < 0.01, `invoice line's quantityCredited now equals its full quantity (${itemBAfterCredit.quantityCredited})`);

  const cnLine = await q(`select coalesce(sum(debit),0) d, coalesce(sum(credit),0) c from crm."JournalLine" where "entryId"=$1`, [creditNote.postedEntryId]);
  check(Math.abs(Number(cnLine[0].d) - Number(cnLine[0].c)) < 0.01, `credit note's journal entry balances: debit ${cnLine[0].d} == credit ${cnLine[0].c}`);

  // Cancel the credit note.
  await page.goto(`${BASE}/accounting/credit-notes`);
  const cnRow = page.locator("tr", { has: page.locator(`text=${creditNote.creditNoteNumber}`) });
  await cnRow.locator('button:has-text("Cancel")').click();
  await cnRow.locator('input[placeholder="Reason"]').fill("Verify script test cancellation");
  await cnRow.locator('button:has-text("Confirm")').click();
  await page.waitForTimeout(500);

  const cnAfterCancel = await one(`select "cancelledAt" from crm."CreditNote" where id=$1`, [creditNote.id]);
  check(cnAfterCancel.cancelledAt != null, "credit note has a cancelledAt timestamp after Cancel");
  const itemBAfterCnCancel = await one(`select "quantityCredited" from crm."SalesInvoiceItem" where id=$1`, [itemB.id]);
  check(Number(itemBAfterCnCancel.quantityCredited) === 0, `invoice line's quantityCredited released back to 0 after credit note cancellation (got ${itemBAfterCnCancel.quantityCredited})`);
}

// ========== Scenario C: receipt allocated -> cancel-invoice must be refused ==========
const invoiceCId = await createInvoiceFromOrder(ORDER_C_ID, "C");
if (invoiceCId) {
  await page.goto(`${BASE}/accounting/invoices/${invoiceCId}`);
  await page.click('button:has-text("Record Receipt")');
  await page.waitForSelector('[data-slot=dialog-content]');
  await page.locator("[data-slot=dialog-content]").locator('button:has-text("Post Receipt")').click();
  await page.waitForSelector("[data-slot=dialog-content]", { state: "detached", timeout: 15000 });

  await page.reload();
  check((await page.locator('button:has-text("Cancel Invoice")').count()) > 0, "invoice C still shows a Cancel Invoice button in the UI (the UI doesn't hide it based on allocations — the server-side refusal is the real gate)");
  await page.click('button:has-text("Cancel Invoice")');
  await page.fill('input[placeholder="Reason for cancellation"]', "Attempting to cancel with a live allocation");
  await page.click('button:has-text("Confirm")');
  await page.waitForTimeout(500);

  const invoiceCAfter = await one(`select status from crm."SalesInvoice" where id=$1`, [invoiceCId]);
  check(invoiceCAfter.status !== "CANCELLED", `invoice C's cancel is correctly REFUSED server-side while a receipt is allocated against it (status stayed ${invoiceCAfter.status})`);
}

// ========== batch_dispatches text-match link ==========
if (invoiceBId) {
  // batches.orderId is a FK to production_orders (NOT the sales order this
  // invoice came from — a different "order" entirely), so building a fresh
  // batch from scratch means building a whole production-order chain too.
  // Simpler and just as valid a test of the loose text-match: attach a new
  // batch_dispatches row to any REAL existing batch already in this clone
  // (it's a pg_dump of production, so real batches exist) with a referenceNo
  // naming invoice B's number.
  const invoiceBNumber = (await one(`select "invoiceNumber" from crm."SalesInvoice" where id=$1`, [invoiceBId])).invoiceNumber;
  // This clone's `batches` table is genuinely empty (confirmed: 0 rows —
  // production has no real batch history yet), so build the minimal
  // production_order -> batch chain from whatever masters already exist
  // (products/warehouses/formulas/workflow_templates are seeded even with
  // no production history).
  const masterProduct = await one(`select id from products limit 1`);
  const masterWarehouse = await one(`select id from warehouses limit 1`);
  const masterFormula = await one(`select id from formulas limit 1`);
  const masterTemplate = await one(`select id from workflow_templates limit 1`);
  const anyUser = await one(`select id from users limit 1`);
  if (masterProduct && masterWarehouse && masterFormula && masterTemplate && anyUser) {
    const po = await one(
      `insert into production_orders (order_no, product_id, formula_id, template_id, warehouse_id, target_qty, uom, supervisor_id, status, created_by)
       values ('V4B-TEST-PO', $1, $2, $3, $4, 10, 'kg', $5, 'completed', $5) returning id`,
      [masterProduct.id, masterFormula.id, masterTemplate.id, masterWarehouse.id, anyUser.id]
    );
    const batch = await one(
      `insert into batches (batch_no, order_id, product_id, mfg_date, expiry_date, qty_produced, uom, expected_qty, yield_pct, warehouse_id, qc_status)
       values ('V4B-TEST-BATCH', $1, $2, now(), now() + interval '1 year', 10, 'kg', 10, 100, $3, 'released') returning id`,
      [po.id, masterProduct.id, masterWarehouse.id]
    );
    await db.query(
      `insert into batch_dispatches (batch_id, qty, uom, vehicle_no, reference_no, created_by, created_at) values ($1, 5, 'kg', 'WB-TEST-0001', $2, $3, now())`,
      [batch.id, invoiceBNumber, anyUser.id]
    );
    await page.goto(`${BASE}/accounting/invoices/${invoiceBId}`);
    check((await page.locator("text=Linked Dispatches").count()) > 0, "invoice detail page renders a Linked Dispatches section once a batch_dispatches row's referenceNo matches the invoice number");
    check((await page.locator("text=V4B-TEST-BATCH").count()) > 0, "the matched dispatch's batch number appears in that section");
  } else {
    check(false, "could not find existing masters (product/warehouse/formula/template/user) to build a minimal batch fixture — batch_dispatches text-match link NOT exercised");
  }
}

check(consoleErrors.length === 0, `no console errors across the whole run (${consoleErrors.slice(0, 5).join(" | ").slice(0, 500)})`);
check(badResponses.length === 0, `no 4xx/5xx sub-resources (${badResponses.slice(0, 5).join(", ")})`);

await browser.close();
await db.end();

console.log(fails.length ? `\n${fails.length} FAILURE(S):\n- ${fails.join("\n- ")}` : "\nALL CHECKS PASSED");
process.exit(fails.length ? 1 : 0);
