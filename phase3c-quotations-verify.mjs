// Phase 3c (unification roadmap) quotations/orders verification: drives
// the real Quotations module (create, totals computation, PDF download,
// email best-effort error path, Send -> Accept -> Order creation) and the
// public accept-token route, against the scratch urvar_erp_verify_3c2
// clone on port 3012. Never touches the live app/DB, never sends a real
// email (SMTP is deliberately left unconfigured in this scratch env, so
// the email path is tested for graceful failure, not delivery).
import { chromium } from "playwright";
import { Client } from "pg";
import { readFileSync } from "node:fs";

const BASE = "http://localhost:3012";
const dotenv = readFileSync(".env", "utf8");
const dbUrl = new URL(dotenv.match(/DATABASE_URL=(.*)/)[1].trim());
dbUrl.pathname = "/urvar_erp_verify_3c2";

const browser = await chromium.launch({ channel: "chrome", headless: true });
const page = await browser.newPage();
const errors = [];
page.on("console", (msg) => {
  if (msg.type() === "error") errors.push(msg.text());
});
page.on("response", (res) => {
  if (res.status() >= 400 && !res.url().includes("/api/quotations/accept/")) errors.push(`${res.status()} ${res.url()}`);
});

async function step(name, fn) {
  try {
    await fn();
    console.log(`OK   ${name}`);
  } catch (e) {
    console.log(`FAIL ${name}: ${e.message}`);
    await page.screenshot({ path: `phase3c-quot-fail-${name.replace(/\W+/g, "_")}.png` });
    throw e;
  }
}

await step("login as urvar_dipan", async () => {
  await page.goto(`${BASE}/login`);
  await page.fill("#username", "urvar_dipan");
  await page.fill("#password", "verify-pass-123");
  await page.click('button[type="submit"]');
  await page.waitForURL(`${BASE}/dashboard`, { timeout: 10000 });
});

await step("Quotations page loads with nav item", async () => {
  await page.goto(`${BASE}/quotations`);
  await page.waitForSelector('h1:has-text("Quotations")');
});

async function createQuotation(qty, discountPercent) {
  await page.goto(`${BASE}/quotations`);
  await page.click('button:has-text("New Quotation")');
  await page.waitForSelector('[data-slot="dialog-content"]');
  await page.fill('input[type="number"][placeholder="Qty"]', String(qty));
  if (discountPercent) {
    const discInput = page.locator('label:has-text("Discount %") + input, label:has-text("Discount %")').locator("xpath=following-sibling::input[1]");
    await discInput.fill(String(discountPercent));
  }
  await page.click('button:has-text("Create Quotation")');
  await page.waitForURL(/\/quotations\/.+/, { timeout: 10000 });
  return page.url();
}

let quotationAUrl;
await step("create quotation A (qty 10, no discount) and verify totals", async () => {
  quotationAUrl = await createQuotation(10, 0);
  await page.waitForSelector("h1");
  const parseMoney = (s) => Number(s.replace(/[^\d.]/g, ""));
  const subtotalText = await page.locator(".mt-4.ml-auto div:has-text('Subtotal') span").last().innerText();
  const taxText = await page.locator(".mt-4.ml-auto div:has-text('Tax (GST)') span").last().innerText();
  const totalText = await page.locator(".font-semibold:has-text('Total') span").last().innerText();
  const subtotal = parseMoney(subtotalText);
  const tax = parseMoney(taxText);
  const total = parseMoney(totalText);
  if (!subtotal || !total) throw new Error(`could not read totals: subtotal="${subtotalText}" tax="${taxText}" total="${totalText}"`);
  if (Math.abs(subtotal + tax - total) > 0.5) throw new Error(`totals don't add up: subtotal=${subtotal} tax=${tax} total=${total}`);
  console.log(`  subtotal=${subtotal} tax=${tax} total=${total}`);
});

await step("download quotation PDF (real request, check content-type)", async () => {
  const resp = await page.request.get(`${quotationAUrl}`.replace("/quotations/", "/api/quotations/") + "/pdf");
  if (resp.status() !== 200) throw new Error(`pdf download failed: ${resp.status()}`);
  const contentType = resp.headers()["content-type"];
  if (!contentType.includes("application/pdf")) throw new Error(`unexpected content-type: ${contentType}`);
  const body = await resp.body();
  if (body.length < 500) throw new Error(`pdf suspiciously small: ${body.length} bytes`);
  console.log(`  pdf size: ${body.length} bytes`);
});

await step("email button fails gracefully (SMTP not configured in scratch env)", async () => {
  await page.click('button:has-text("Email")');
  await page.waitForSelector("text=not configured", { timeout: 10000 });
});

await step("mark quotation A as Sent", async () => {
  await page.click('button:has-text("Mark as Sent")');
  await page.waitForSelector("text=Sent", { timeout: 10000 });
});

await step("accept quotation A via the authenticated button -> creates Order", async () => {
  await page.click('button:has-text("Accept (creates Order)")');
  await page.waitForURL(/\/orders\/.+/, { timeout: 10000 });
  await page.waitForSelector("h1");
});

await step("order detail page shows correct status and allows status change", async () => {
  await page.waitForSelector("text=Confirmed");
  await page.waitForSelector("text=Pending");
  const selects = page.locator("select");
  await selects.nth(1).selectOption("PAID"); // payment status select
  await page.waitForSelector("text=Updated", { timeout: 10000 });
});

await step("orders list shows the new order", async () => {
  await page.goto(`${BASE}/orders`);
  await page.waitForSelector("table tbody tr");
  const rowCount = await page.locator("table tbody tr").count();
  if (rowCount === 0) throw new Error("no order rows rendered");
  console.log(`  order rows: ${rowCount}`);
});

// --- Quotation B: test the public, unauthenticated accept-token route ---
let quotationBId;
await step("create quotation B and mark Sent (for the public accept-link test)", async () => {
  const url = await createQuotation(5, 10);
  quotationBId = url.split("/").pop();
  await page.click('button:has-text("Mark as Sent")');
  await page.waitForSelector("text=Sent", { timeout: 10000 });
});

let acceptToken;
await step("fetch quotation B's acceptToken directly from Postgres", async () => {
  const c = new Client({ connectionString: dbUrl.href });
  await c.connect();
  const r = await c.query('select "acceptToken" from crm."Quotation" where id = $1', [quotationBId]);
  await c.end();
  acceptToken = r.rows[0]?.acceptToken;
  if (!acceptToken) throw new Error("no acceptToken minted on SENT");
  console.log(`  acceptToken length: ${acceptToken.length}`);
});

await step("GET the public accept page never mutates (status still SENT after)", async () => {
  const resp = await page.request.get(`${BASE}/api/quotations/accept/${acceptToken}`);
  if (resp.status() !== 200) throw new Error(`GET failed: ${resp.status()}`);
  const body = await resp.text();
  if (!body.includes("Accept this quotation")) throw new Error("confirm page missing accept button");

  const c = new Client({ connectionString: dbUrl.href });
  await c.connect();
  const r = await c.query('select status from crm."Quotation" where id = $1', [quotationBId]);
  await c.end();
  if (r.rows[0].status !== "SENT") throw new Error(`GET mutated status to ${r.rows[0].status}`);
});

await step("POST to the public accept route creates an Order with no session", async () => {
  const resp = await page.request.post(`${BASE}/api/quotations/accept/${acceptToken}`);
  if (resp.status() !== 200) throw new Error(`POST failed: ${resp.status()}`);
  const body = await resp.text();
  if (!body.includes("Thank you")) throw new Error("accept confirmation page missing");

  const c = new Client({ connectionString: dbUrl.href });
  await c.connect();
  const q = await c.query('select status, "respondedAt" from crm."Quotation" where id = $1', [quotationBId]);
  if (q.rows[0].status !== "ACCEPTED") throw new Error(`quotation B status is ${q.rows[0].status}, expected ACCEPTED`);
  const order = await c.query('select "orderNumber", "totalAmount" from crm."Order" where "quotationId" = $1', [quotationBId]);
  if (order.rows.length !== 1) throw new Error(`expected 1 order for quotation B, found ${order.rows.length}`);
  console.log(`  quotation B accepted via public link -> order ${order.rows[0].orderNumber}`);
  await c.end();
});

await step("replaying the same token (double-accept) is rejected, not double-created", async () => {
  const resp = await page.request.post(`${BASE}/api/quotations/accept/${acceptToken}`);
  const body = await resp.text();
  if (!body.includes("no longer valid")) throw new Error("replay did not show the invalid-link page");

  const c = new Client({ connectionString: dbUrl.href });
  await c.connect();
  const order = await c.query('select count(*) from crm."Order" where "quotationId" = $1', [quotationBId]);
  if (Number(order.rows[0].count) !== 1) throw new Error(`replay created a second order: count=${order.rows[0].count}`);
  await c.end();
});

if (errors.length) {
  console.log("\nConsole/network errors seen:");
  for (const e of errors) console.log(" -", e);
}

await browser.close();
console.log(errors.length ? "\nDONE WITH ERRORS" : "\nALL STEPS PASSED, NO ERRORS");
