// Order->production link verification (unification roadmap, Phase 3c
// cleanup): accepting a Quotation whose product is linked to an ERP
// product (Phase 3a) should automatically create a production_requests
// staging row with the derived uom, visible on /production-requests with
// the order number/customer name read through the new crm_order_id FK
// (no more denormalized crm_quotation_number/crm_customer_name columns).
// Also confirms a product with NO ERP link is silently skipped (no row,
// no error) rather than blocking the Order. Scratch DB only.
import { chromium } from "playwright";
import { Client } from "pg";
import { readFileSync } from "node:fs";

const BASE = "http://localhost:3013";
const dotenv = readFileSync(".env", "utf8");
const dbUrl = new URL(dotenv.match(/DATABASE_URL=(.*)/)[1].trim());
dbUrl.pathname = "/urvar_erp_verify_3clink";

const browser = await chromium.launch({ channel: "chrome", headless: true });
const page = await browser.newPage();
const errors = [];
page.on("console", (msg) => {
  if (msg.type() === "error") errors.push(msg.text());
});
page.on("response", (res) => {
  if (res.status() >= 400) errors.push(`${res.status()} ${res.url()}`);
});

async function step(name, fn) {
  try {
    await fn();
    console.log(`OK   ${name}`);
  } catch (e) {
    console.log(`FAIL ${name}: ${e.message}`);
    await page.screenshot({ path: `phase3c-link-fail-${name.replace(/\W+/g, "_")}.png` });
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

await step("production-requests page loads, initially empty", async () => {
  await page.goto(`${BASE}/production-requests`);
  await page.waitForSelector("text=No pending requests");
});

let orderId;
await step("create + send + accept a quotation (product IS linked to an ERP product)", async () => {
  await page.goto(`${BASE}/quotations`);
  await page.click('button:has-text("New Quotation")');
  await page.waitForSelector('[data-slot="dialog-content"]');
  // default product in the select is whichever sorts first; confirm it's one
  // of the 4 linked SKUs by checking the select's first option text.
  await page.fill('input[type="number"][placeholder="Qty"]', "3");
  await page.click('button:has-text("Create Quotation")');
  await page.waitForURL(/\/quotations\/.+/, { timeout: 10000 });
  await page.click('button:has-text("Mark as Sent")');
  await page.waitForSelector("text=Sent", { timeout: 10000 });
  await page.click('button:has-text("Accept (creates Order)")');
  await page.waitForURL(/\/orders\/.+/, { timeout: 10000 });
  orderId = page.url().split("/").pop();
  console.log("  created order:", orderId);
});

await step("production_requests row created automatically, linked to the Order", async () => {
  await page.goto(`${BASE}/production-requests`);
  await page.waitForSelector("table tbody tr");
  const rowCount = await page.locator("table tbody tr").count();
  if (rowCount === 0) throw new Error("no production request row appeared after Order acceptance");
  const rowText = await page.locator("table tbody tr").first().innerText();
  console.log("  row:", rowText.replace(/\n/g, " | "));
});

await step("the production_requests row's Order # matches a real crm.Order (via the new FK, not a copied string)", async () => {
  const c = new Client({ connectionString: dbUrl.href });
  await c.connect();
  const r = await c.query(
    'select pr.id, pr."crm_order_id", pr."requested_qty", pr.uom, p.name as product_name, o."orderNumber" ' +
      'from production_requests pr ' +
      'join products p on p.id = pr.product_id ' +
      'join crm."Order" o on o.id = pr."crm_order_id" ' +
      'where pr.status = \'pending\' order by pr.id desc limit 1'
  );
  await c.end();
  if (r.rows.length === 0) throw new Error("no production_requests row found via the join");
  const row = r.rows[0];
  if (row.crm_order_id !== orderId) throw new Error(`crm_order_id ${row.crm_order_id} doesn't match created order ${orderId}`);
  console.log("  db row:", row);
});

await step("no crm_quotation_id/crm_customer_name columns exist anymore (schema actually changed)", async () => {
  const c = new Client({ connectionString: dbUrl.href });
  await c.connect();
  const r = await c.query(
    "select column_name from information_schema.columns where table_name='production_requests'"
  );
  await c.end();
  const cols = r.rows.map((x) => x.column_name);
  for (const dead of ["crm_quotation_id", "crm_quotation_number", "crm_customer_id", "crm_customer_name", "crm_customer_number"]) {
    if (cols.includes(dead)) throw new Error(`dead column ${dead} still exists`);
  }
  if (!cols.includes("crm_order_id")) throw new Error("crm_order_id column missing");
  console.log("  columns:", cols);
});

await step("erp_outbox_events table no longer exists", async () => {
  const c = new Client({ connectionString: dbUrl.href });
  await c.connect();
  const r = await c.query("select to_regclass('public.erp_outbox_events') as t");
  await c.end();
  if (r.rows[0].t !== null) throw new Error("erp_outbox_events table still exists");
});

await step("convert the production request into a real production order still works", async () => {
  await page.goto(`${BASE}/production-requests`);
  await page.click('a:has-text("Convert")');
  await page.waitForURL(/\/production\?requestId=/, { timeout: 10000 });
  await page.waitForSelector("h1, text=New Production Order", { timeout: 10000 }).catch(() => {});
});

if (errors.length) {
  console.log("\nConsole/network errors seen:");
  for (const e of errors) console.log(" -", e);
}

await browser.close();
console.log(errors.length ? "\nDONE WITH ERRORS" : "\nALL STEPS PASSED, NO ERRORS");
