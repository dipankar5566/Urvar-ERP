// Phase 4c verification (unification roadmap): purchase-side accounting
// (PurchaseInvoice capture/post/cancel, SupplierPayment + allocation + TDS,
// the supplier->vendor merge), driven through the real UI against a
// DISPOSABLE scratch clone (urvar_erp_verify_phase4c -- a fresh pg_dump/
// pg_restore of urvar_erp_dev, migration 0004 + scripts/phase3a-migrate-
// users.mjs + migration 0006 + scripts/phase4c-link-suppliers.mjs all
// re-applied, NEVER production), served by `next dev` on a spare port with
// NEXT_DIST_DIR=.next-verify. Mirrors phase4b-sales-verify.mjs's shape:
// the lib logic is proven by vitest (156 passing), this proves the UI layer
// (capture form, post/cancel buttons, record-payment dialog, the new
// set-vendor-state fix, the Procurement cross-link) end to end against
// real Postgres state.
import { chromium } from "playwright";
import pg from "pg";
import "dotenv/config";

const BASE = `http://localhost:${process.env.VERIFY_PORT ?? "3014"}`;
const dbUrl = new URL(process.env.DATABASE_URL);
dbUrl.pathname = "/urvar_erp_verify_phase4c";
const db = new pg.Client({ connectionString: dbUrl.toString() });
await db.connect();
if ((await db.query("select current_database() d")).rows[0].d !== "urvar_erp_verify_phase4c") throw new Error("not the scratch DB");

const q = async (sql, params) => (await db.query(sql, params)).rows;
const one = async (sql, params) => (await q(sql, params))[0];
const fails = [];
const check = (cond, msg) => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${msg}`);
  if (!cond) fails.push(msg);
};

const browser = await chromium.launch({ channel: "chrome", headless: true });
const page = await browser.newPage();
const consoleErrors = [];
page.on("console", (msg) => {
  if (msg.type() === "error" && !msg.location()?.url?.includes("/api/voice/token")) consoleErrors.push(msg.text());
});
const badResponses = [];
page.on("response", (res) => {
  if (res.status() >= 400 && !res.url().includes("/api/voice/token")) badResponses.push(`${res.status()} ${res.url()}`);
});

await page.goto(`${BASE}/login`);
await page.fill("#username", "urvar_dipan");
await page.fill("#password", "verify123");
await page.click('button[type="submit"]');
await page.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 15000 });
check(true, "logged in as urvar_dipan (admin, crm-linked)");

// ---------- nav links ----------
await page.goto(`${BASE}/dashboard`);
for (const href of ["/accounting/purchase-invoices", "/accounting/supplier-payments"]) {
  check((await page.locator(`a[href="${href}"]`).count()) > 0, `nav link present: ${href}`);
}

// ========== Scenario 1: capture a brand-new vendor's invoice (header-blended path) ==========
await page.goto(`${BASE}/accounting/purchase-invoices/new`);
await page.waitForSelector('h1:has-text("Capture a Purchase Invoice")').catch(() => {});
await page.fill('input[value=""]', ""); // no-op, just ensure form mounted
await page.locator("label:has-text('Supplier name') + input, label:has-text('Supplier name') ~ input").first().fill("Verify Test Traders").catch(async () => {
  // fall back to position-based fill if label-sibling selector doesn't match this markup
});

// Fill via more robust selectors: the form's own structure (Label then Input as siblings inside a space-y-2 div).
async function fillByLabel(labelText, value) {
  const container = page.locator("div.space-y-2", { has: page.locator(`label:text-is("${labelText}")`) });
  await container.locator("input, textarea").first().fill(String(value));
}

await fillByLabel("Supplier name", "Verify Test Traders");
await fillByLabel("Invoice number", "VT-INV-0001");
await fillByLabel("Subtotal", "1000");
await fillByLabel("Tax amount", "180");
await fillByLabel("Total amount", "1180");
// First line item (no HSN -> header-blended path).
const lineRow = page.locator("div.flex.items-center.gap-2").filter({ has: page.locator('input[placeholder="Description"]') }).first();
await lineRow.locator('input[placeholder="Description"]').fill("Packaging material");
await lineRow.locator('input[placeholder="Qty"]').fill("10");
await lineRow.locator('input[placeholder="Rate"]').fill("100");

await page.click('button:has-text("Save as Draft")');
await page.waitForURL((u) => /\/accounting\/purchase-invoices\/[^/]+$/.test(u.pathname) && !u.pathname.endsWith("/new"), { timeout: 15000 });
const invoice1Id = page.url().split("/").pop();
check(true, `invoice 1 captured as DRAFT, landed on /accounting/purchase-invoices/${invoice1Id}`);

const supplier1 = await one(
  `select s.* from crm."PurchaseInvoice" pi join crm."Supplier" s on s.id = pi."supplierId" where pi.id = $1`,
  [invoice1Id]
);
check(supplier1.name === "Verify Test Traders", `a new crm.Supplier row was created for the new vendor name (${supplier1.name})`);
check(supplier1.vendorId != null, "the new Supplier got a linked vendorId (resolveSupplier's new-supplier-never-disconnected behavior)");

const newVendor = await one(`select * from vendors where id = $1`, [supplier1.vendorId]);
check(!!newVendor && newVendor.name === "Verify Test Traders", `a brand-new vendors row was created in the SAME transaction, matching by name (${newVendor?.name})`);
check(newVendor.state == null, "the brand-new vendor has no state yet (never guessed) -- this should block posting until set");

// Posting should be refused right now (no vendor state on file).
await page.reload();
check((await page.locator('button:has-text("Post")').count()) === 0, "Post button is hidden while the linked vendor has no state on file");
check((await page.locator("text=has no state on file yet").count()) > 0, "the set-vendor-state prompt renders on the DRAFT invoice page");

// Use the (newly added, bug-fix) Set Vendor State form -- Maharashtra, so this invoice tests the IGST path (company is West Bengal).
await page.locator('input[placeholder="Vendor\'s state (e.g. West Bengal)"]').fill("Maharashtra");
await page.click('button:has-text("Save state")');
await page.waitForTimeout(500);

const vendorAfterStateSet = await one(`select state from vendors where id = $1`, [supplier1.vendorId]);
check(vendorAfterStateSet.state === "Maharashtra", `vendor state was saved via the new Set Vendor State form (${vendorAfterStateSet.state})`);

await page.reload();
check((await page.locator('button:has-text("Post")').count()) > 0, "Post button now appears once the vendor has a state");

// Simulate the PO-cross-link field (the capture form doesn't expose
// purchaseOrderId/lotId yet -- a real gap, noted in the report) by setting
// it directly, the way the lib layer already supports.
const realPO = await one(`select id, po_no from purchase_orders order by id limit 1`);
if (realPO) {
  await db.query(`update crm."PurchaseInvoice" set "purchaseOrderId" = $1 where id = $2`, [realPO.id, invoice1Id]);
}

await page.click('button:has-text("Post")');
await page.waitForTimeout(800);

const invoice1AfterPost = await one(`select * from crm."PurchaseInvoice" where id = $1`, [invoice1Id]);
check(invoice1AfterPost.status === "POSTED", `invoice 1 is POSTED (got ${invoice1AfterPost.status})`);
check(invoice1AfterPost.isInterState === true, "invoice 1 correctly resolved as inter-state (West Bengal company vs Maharashtra vendor)");
check(Number(invoice1AfterPost.igstAmount) === 180 && Number(invoice1AfterPost.cgstAmount) === 0 && Number(invoice1AfterPost.sgstAmount) === 0, `header-blended path put the whole tax figure into IGST, none in CGST/SGST (igst=${invoice1AfterPost.igstAmount}, cgst=${invoice1AfterPost.cgstAmount}, sgst=${invoice1AfterPost.sgstAmount})`);

const line1 = await one(`select coalesce(sum(debit),0) d, coalesce(sum(credit),0) c from crm."JournalLine" where "entryId" = $1`, [invoice1AfterPost.postedEntryId]);
check(Math.abs(Number(line1.d) - Number(line1.c)) < 0.01, `invoice 1's journal entry balances: debit ${line1.d} == credit ${line1.c}`);
const apLine1 = await one(`select "partyId" from crm."JournalLine" jl join crm."AccountMapping" am on am."accountId" = jl."accountId" where jl."entryId" = $1 and am.key = 'AP_TRADE'`, [invoice1AfterPost.postedEntryId]);
check(apLine1.partyId === supplier1.id, `AP_TRADE line's partyId is the Supplier's own id (${apLine1.partyId}), not the vendor id -- matches the already-live posting convention`);

if (realPO) {
  await page.goto(`${BASE}/procurement`);
  const eyeIcons = page.locator('button[aria-label="View"]');
  // Find the row for realPO by its po_no text, then open its eye icon.
  const poRow = page.locator("tr", { has: page.locator(`text=${realPO.po_no}`) });
  const openedPO = (await poRow.count()) > 0;
  if (openedPO) {
    await poRow.locator('button[aria-label="View"]').click();
    await page.waitForSelector("[data-slot=dialog-content]");
    check((await page.locator("text=Purchase Invoices").count()) > 0, "Procurement PO detail dialog shows the new 'Purchase Invoices' section");
    check((await page.locator("text=VT-INV-0001").count()) > 0, "the linked purchase invoice's number appears in that section");
    await page.keyboard.press("Escape");
  } else {
    check(false, `could not find PO row ${realPO.po_no} on /procurement to test the cross-link`);
  }
}

// ========== Scenario 2: Mahashakti invoice, line-based path (every line has an hsnCode) ==========
const mahashakti = await one(`select * from crm."Supplier" where name = 'Mahashakti Vermicompost'`);
check(mahashakti.vendorId != null, "Mahashakti is already linked to a vendor (via scripts/phase4c-link-suppliers.mjs, applied to this scratch clone)");

// A verified TaxRate must exist for whatever HSN code we use, or posting throws TaxRateError.
const hsn = "99999999";
const existingRate = await one(`select id from crm."TaxRate" where "hsnCode" = $1`, [hsn]);
if (!existingRate) {
  await db.query(
    `insert into crm."TaxRate" (id, "hsnCode", description, treatment, "ratePercent", "cessPercent", "effectiveFrom", "effectiveTo", "isVerified", "verifiedNote", "createdAt", "updatedAt")
     values (gen_random_uuid()::text, $1, 'Verify fixture', 'TAXABLE', '18', '0', '2000-01-01', null, true, 'verify script fixture', now(), now())`,
    [hsn]
  );
}

await page.goto(`${BASE}/accounting/purchase-invoices/new`);
await fillByLabel("Supplier name", "Mahashakti Vermicompost");
await fillByLabel("Invoice number", "MSV-INV-0002");
await fillByLabel("Subtotal", "2000");
await fillByLabel("Tax amount", "360");
await fillByLabel("Total amount", "2360");
const lineRow2 = page.locator("div.flex.items-center.gap-2").filter({ has: page.locator('input[placeholder="Description"]') }).first();
await lineRow2.locator('input[placeholder="Description"]').fill("Vermicompost raw material");
await lineRow2.locator('input[placeholder="Qty"]').fill("20");
await lineRow2.locator('input[placeholder="Rate"]').fill("100");
await lineRow2.locator('input[placeholder="HSN (opt.)"]').fill(hsn);

await page.click('button:has-text("Save as Draft")');
await page.waitForURL((u) => /\/accounting\/purchase-invoices\/[^/]+$/.test(u.pathname) && !u.pathname.endsWith("/new"), { timeout: 15000 });
const invoice2Id = page.url().split("/").pop();
check(true, `invoice 2 (Mahashakti, line-based) captured, landed on /accounting/purchase-invoices/${invoice2Id}`);

// Mahashakti already has a vendor+state, so Post should be available immediately.
check((await page.locator('button:has-text("Post")').count()) > 0, "Post button available immediately for Mahashakti (already has a vendor state)");
await page.click('button:has-text("Post")');
await page.waitForTimeout(800);

const invoice2AfterPost = await one(`select * from crm."PurchaseInvoice" where id = $1`, [invoice2Id]);
check(invoice2AfterPost.status === "POSTED", `invoice 2 is POSTED (got ${invoice2AfterPost.status})`);
check(invoice2AfterPost.isInterState === false, "invoice 2 correctly resolved as intra-state (West Bengal company == West Bengal vendor)");
// Line-based: 2000 * 18% = 360, split evenly CGST/SGST = 180 each -- and this OVERRIDES the 2000/360/2360 header figures with the line-summed ones (same numbers here, by design of this fixture, but exercising the actual override code path).
check(Math.abs(Number(invoice2AfterPost.cgstAmount) - 180) < 0.01 && Math.abs(Number(invoice2AfterPost.sgstAmount) - 180) < 0.01 && Number(invoice2AfterPost.igstAmount) === 0, `line-based path split 18% evenly into CGST+SGST (cgst=${invoice2AfterPost.cgstAmount}, sgst=${invoice2AfterPost.sgstAmount}, igst=${invoice2AfterPost.igstAmount})`);

const item2 = await one(`select * from crm."PurchaseInvoiceItem" where "invoiceId" = $1`, [invoice2Id]);
check(item2.taxRatePercent != null && Number(item2.taxRatePercent) === 18, `invoice item's own taxRatePercent was filled in by the line-based posting path (${item2.taxRatePercent})`);

const line2 = await one(`select coalesce(sum(debit),0) d, coalesce(sum(credit),0) c from crm."JournalLine" where "entryId" = $1`, [invoice2AfterPost.postedEntryId]);
check(Math.abs(Number(line2.d) - Number(line2.c)) < 0.01, `invoice 2's journal entry balances: debit ${line2.d} == credit ${line2.c}`);

// ========== Scenario 3: supplier payment, partial -> full, then overpay on invoice 1 ==========
await page.goto(`${BASE}/accounting/purchase-invoices/${invoice2Id}`);
await page.click('button:has-text("Record Payment")');
await page.waitForSelector("[data-slot=dialog-content]");
const payDialog = page.locator("[data-slot=dialog-content]");
const half2 = (Number(invoice2AfterPost.totalAmount) / 2).toFixed(2);
await payDialog.locator('input[type="number"]').first().fill(half2);
await page.waitForTimeout(150);
await payDialog.locator('button:has-text("Post Payment")').click();
await page.waitForSelector("[data-slot=dialog-content]", { state: "detached", timeout: 15000 });

const invoice2AfterPartialPay = await one(`select status from crm."PurchaseInvoice" where id = $1`, [invoice2Id]);
check(invoice2AfterPartialPay.status === "PARTIALLY_PAID", `invoice 2 is PARTIALLY_PAID after a half-amount payment (got ${invoice2AfterPartialPay.status})`);

await page.reload();
await page.click('button:has-text("Record Payment")');
await page.waitForSelector("[data-slot=dialog-content]");
const payDialog2 = page.locator("[data-slot=dialog-content]");
await payDialog2.locator('button:has-text("Post Payment")').click(); // default amount = current outstanding
await page.waitForSelector("[data-slot=dialog-content]", { state: "detached", timeout: 15000 });

const invoice2AfterFullPay = await one(`select status from crm."PurchaseInvoice" where id = $1`, [invoice2Id]);
check(invoice2AfterFullPay.status === "PAID", `invoice 2 is PAID after the remainder is paid (got ${invoice2AfterFullPay.status})`);

const payments2 = await q(`select * from crm."SupplierPayment" where "supplierId" = $1 order by "createdAt"`, [mahashakti.id]);
check(payments2.length === 2, `2 SupplierPayment rows exist for Mahashakti (got ${payments2.length})`);

// Overpay invoice 1 (Maharashtra vendor, 1180 total) by 50 -- the excess should book to ADVANCE_TO_SUPPLIER.
await page.goto(`${BASE}/accounting/purchase-invoices/${invoice1Id}`);
await page.click('button:has-text("Record Payment")');
await page.waitForSelector("[data-slot=dialog-content]");
const payDialog3 = page.locator("[data-slot=dialog-content]");
const overpay = (Number(invoice1AfterPost.totalAmount) + 50).toFixed(2);
await payDialog3.locator('input[type="number"]').first().fill(overpay);
await page.waitForTimeout(150);
const advanceText = await payDialog3.locator("p.text-xs.text-muted-foreground", { hasText: "advance" }).textContent().catch(() => null);
check(advanceText != null, `dialog shows an on-account-advance notice when amount (${overpay}) exceeds invoice 1's total (${invoice1AfterPost.totalAmount})`);
await payDialog3.locator('button:has-text("Post Payment")').click();
await page.waitForSelector("[data-slot=dialog-content]", { state: "detached", timeout: 15000 });

const paymentOverpay = await one(`select * from crm."SupplierPayment" where "supplierId" = $1 order by "createdAt" desc limit 1`, [supplier1.id]);
const allocOverpay = await one(`select amount from crm."SupplierPaymentAllocation" where "paymentId" = $1 and "invoiceId" = $2`, [paymentOverpay.id, invoice1Id]);
check(Math.abs(Number(allocOverpay.amount) - Number(invoice1AfterPost.totalAmount)) < 0.01, `allocation caps at invoice 1's total, not the overpaid amount (${allocOverpay.amount} ~= ${invoice1AfterPost.totalAmount})`);

const advanceMapping = await one(`select "accountId" from crm."AccountMapping" where key = 'ADVANCE_TO_SUPPLIER'`);
const advancePosted = await one(`select coalesce(sum(debit),0) d from crm."JournalLine" where "entryId" = $1 and "accountId" = $2`, [paymentOverpay.postedEntryId, advanceMapping.accountId]);
check(Math.abs(Number(advancePosted.d) - 50) < 0.01, `ADVANCE_TO_SUPPLIER debited for exactly the ₹50 overpayment (got ${advancePosted.d})`);

const invoice1AfterOverpay = await one(`select status from crm."PurchaseInvoice" where id = $1`, [invoice1Id]);
check(invoice1AfterOverpay.status === "PAID", `overpaid invoice 1 is still just PAID, not some "overpaid" state (got ${invoice1AfterOverpay.status})`);

// ========== Scenario 4: cancellations ==========
// Cancel the second (remainder) payment on invoice 2 -- should revert to PARTIALLY_PAID.
await page.goto(`${BASE}/accounting/supplier-payments`);
const payment2Last = payments2[1];
const payment2Row = page.locator("tr", { has: page.locator(`text=${payment2Last.paymentNumber}`) });
await payment2Row.locator('button:has-text("Cancel")').click();
await payment2Row.locator('input[placeholder="Reason"]').fill("Verify script test cancellation");
await payment2Row.locator('button:has-text("Confirm")').click();
await page.waitForTimeout(500);

const payment2AfterCancel = await one(`select status from crm."SupplierPayment" where id = $1`, [payment2Last.id]);
check(payment2AfterCancel.status === "CANCELLED", "the remainder payment is CANCELLED after cancel button");
const allocsAfterCancel = await q(`select id from crm."SupplierPaymentAllocation" where "paymentId" = $1`, [payment2Last.id]);
check(allocsAfterCancel.length === 0, "cancelling the payment removed its SupplierPaymentAllocation row(s)");

const invoice2AfterPaymentCancel = await one(`select status from crm."PurchaseInvoice" where id = $1`, [invoice2Id]);
check(invoice2AfterPaymentCancel.status === "PARTIALLY_PAID", `invoice 2 reverted to PARTIALLY_PAID after that payment was cancelled (got ${invoice2AfterPaymentCancel.status})`);

// Invoice 2 still has one live allocation (the first, half-amount payment) -- cancel must be REFUSED.
await page.goto(`${BASE}/accounting/purchase-invoices/${invoice2Id}`);
check((await page.locator('button:has-text("Cancel")').count()) > 0, "invoice 2 still shows a Cancel button in the UI (server-side refusal is the real gate)");
await page.click('button:has-text("Cancel")');
await page.fill('input[placeholder="Reason for cancellation"]', "Attempting to cancel with a live allocation");
await page.click('button:has-text("Confirm")');
await page.waitForTimeout(500);

const invoice2AfterRefusedCancel = await one(`select status from crm."PurchaseInvoice" where id = $1`, [invoice2Id]);
check(invoice2AfterRefusedCancel.status !== "CANCELLED", `invoice 2's cancel is correctly REFUSED server-side while a payment is still allocated (status stayed ${invoice2AfterRefusedCancel.status})`);

// A fresh DRAFT invoice (never posted, postedEntryId null) cancels outright with no journal reversal attempt.
await page.goto(`${BASE}/accounting/purchase-invoices/new`);
await fillByLabel("Supplier name", "Mahashakti Vermicompost");
await fillByLabel("Invoice number", "MSV-INV-0003-DRAFT-CANCEL");
await fillByLabel("Subtotal", "500");
await fillByLabel("Tax amount", "90");
await fillByLabel("Total amount", "590");
const lineRow3 = page.locator("div.flex.items-center.gap-2").filter({ has: page.locator('input[placeholder="Description"]') }).first();
await lineRow3.locator('input[placeholder="Description"]').fill("Draft-only test line");
await lineRow3.locator('input[placeholder="Qty"]').fill("1");
await lineRow3.locator('input[placeholder="Rate"]').fill("500");
await page.click('button:has-text("Save as Draft")');
await page.waitForURL((u) => /\/accounting\/purchase-invoices\/[^/]+$/.test(u.pathname) && !u.pathname.endsWith("/new"), { timeout: 15000 });
const draftInvoiceId = page.url().split("/").pop();

await page.click('button:has-text("Cancel")');
await page.fill('input[placeholder="Reason for cancellation"]', "Verify script test -- cancel a never-posted DRAFT");
await page.click('button:has-text("Confirm")');
await page.waitForTimeout(500);

const draftAfterCancel = await one(`select status, "postedEntryId", "cancelledAt" from crm."PurchaseInvoice" where id = $1`, [draftInvoiceId]);
check(draftAfterCancel.status === "CANCELLED" && draftAfterCancel.cancelledAt != null, "a never-posted DRAFT invoice cancels outright (no postedEntryId to reverse, no crash)");

// ========== Payables correctness ==========
const vendor1Payable = await one(
  `select coalesce(sum(jl.credit),0) - coalesce(sum(jl.debit),0) as net
   from crm."JournalLine" jl
   join crm."AccountMapping" am on am."accountId" = jl."accountId"
   join crm."JournalEntry" je on je.id = jl."entryId"
   where am.key = 'AP_TRADE' and jl."partyId" = $1 and je.status != 'DRAFT'`,
  [supplier1.id]
);
// Invoice 1 fully paid (overpaid, in fact) -> AP_TRADE for this supplier should now net to ~0.
check(Math.abs(Number(vendor1Payable.net)) < 0.01, `direct SQL sum of AP_TRADE JournalLines for the new vendor's supplier nets to ~0 now that invoice 1 is fully paid (got ${vendor1Payable.net})`);

check(consoleErrors.length === 0, `no console errors across the whole run (${consoleErrors.slice(0, 5).join(" | ").slice(0, 500)})`);
check(badResponses.length === 0, `no 4xx/5xx sub-resources (${badResponses.slice(0, 5).join(", ")})`);

await browser.close();
await db.end();

console.log(fails.length ? `\n${fails.length} FAILURE(S):\n- ${fails.join("\n- ")}` : "\nALL CHECKS PASSED");
process.exit(fails.length ? 1 : 0);
