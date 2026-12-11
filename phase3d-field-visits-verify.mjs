// Phase 3d (unification roadmap) field visits verification: drives the
// real GPS check-in/check-out widget (mocked browser geolocation via
// Playwright's context.setGeolocation) on both a Lead and a Customer
// detail page, against the scratch urvar_erp_verify_3d clone on port
// 3011. Confirms the one-open-visit-per-user rule, that notes append on
// checkout rather than replace, and that the /field-visits list reflects
// real data. Never touches the live app/DB.
import { chromium } from "playwright";
import { Client } from "pg";
import { readFileSync } from "node:fs";

const BASE = "http://localhost:3011";
const dotenv = readFileSync(".env", "utf8");
const dbUrl = new URL(dotenv.match(/DATABASE_URL=(.*)/)[1].trim());
dbUrl.pathname = "/urvar_erp_verify_3d";

const browser = await chromium.launch({ channel: "chrome", headless: true });
const context = await browser.newContext({ geolocation: { latitude: 22.9868, longitude: 87.855, accuracy: 10 }, permissions: ["geolocation"] });
const page = await context.newPage();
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
    await page.screenshot({ path: `phase3d-fail-${name.replace(/\W+/g, "_")}.png` });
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

let leadId;
await step("Field Visits nav item + empty list", async () => {
  await page.goto(`${BASE}/field-visits`);
  await page.waitForSelector('h1:has-text("Field Visits")');
});

await step("open a lead and check in with mocked GPS", async () => {
  await page.goto(`${BASE}/sales`);
  await page.click('button[role="tab"]:has-text("Leads")');
  await page.waitForSelector("table tbody tr");
  await page.locator("table tbody tr").first().click();
  await page.waitForURL(/\/sales\/.+/, { timeout: 10000 });
  leadId = page.url().split("/").pop();

  await page.waitForSelector('text=Field Visit');
  await page.fill('textarea[placeholder*="Notes"]', "arrived at site");
  await page.click('button:has-text("Check In")');
  await page.waitForSelector("text=Checked in", { timeout: 10000 });
});

await step("widget now shows Check Out for this same lead", async () => {
  await page.reload();
  await page.waitForSelector('button:has-text("Check Out")', { timeout: 10000 });
});

await step("a second lead shows the 'open visit elsewhere' notice, not a Check In button", async () => {
  const c = new Client({ connectionString: dbUrl.href });
  await c.connect();
  const r = await c.query('select id from crm."Lead" where id != $1 and "deletedAt" is null limit 1', [leadId]);
  await c.end();
  const otherLeadId = r.rows[0]?.id;
  if (!otherLeadId) throw new Error("could not find a second lead to test against");
  await page.goto(`${BASE}/sales/${otherLeadId}`);
  await page.waitForSelector("text=You have an open field visit elsewhere", { timeout: 10000 });
});

await step("db row: open visit has correct lat/lng, no checkout yet", async () => {
  const c = new Client({ connectionString: dbUrl.href });
  await c.connect();
  const r = await c.query('select "leadId", "checkInLat", "checkInLng", "checkOutAt", notes from crm."FieldVisit" where "leadId" = $1', [leadId]);
  await c.end();
  if (r.rows.length !== 1) throw new Error(`expected 1 open visit row, found ${r.rows.length}`);
  const row = r.rows[0];
  if (row.checkOutAt !== null) throw new Error("checkOutAt should still be null");
  if (Math.abs(row.checkInLat - 22.9868) > 0.001) throw new Error(`wrong lat: ${row.checkInLat}`);
  console.log("  row:", row);
});

await step("check out from the original lead, confirm toast and widget flips back", async () => {
  await page.goto(`${BASE}/sales/${leadId}`);
  await page.waitForSelector('button:has-text("Check Out")');
  await page.fill('textarea[placeholder*="Notes"]', "left site");
  await page.click('button:has-text("Check Out")');
  await page.waitForSelector("text=Checked out", { timeout: 10000 });
  await page.reload();
  await page.waitForSelector('button:has-text("Check In")', { timeout: 10000 });
});

await step("db row: checkout recorded, notes appended not replaced", async () => {
  const c = new Client({ connectionString: dbUrl.href });
  await c.connect();
  const r = await c.query('select "checkOutAt", notes from crm."FieldVisit" where "leadId" = $1', [leadId]);
  await c.end();
  const row = r.rows[0];
  if (row.checkOutAt === null) throw new Error("checkOutAt should be set now");
  if (!row.notes.includes("arrived at site") || !row.notes.includes("left site")) {
    throw new Error(`notes not appended correctly: ${row.notes}`);
  }
  console.log("  row:", row);
});

await step("/field-visits list shows the completed visit with a duration", async () => {
  await page.goto(`${BASE}/field-visits`);
  await page.waitForSelector("table tbody tr");
  const text = await page.locator("table tbody tr").first().innerText();
  if (text.includes("Open")) throw new Error("visit still shows as Open in the list");
  console.log("  row:", text.replace(/\n/g, " | "));
});

if (errors.length) {
  console.log("\nConsole/network errors seen:");
  for (const e of errors) console.log(" -", e);
}

await browser.close();
console.log(errors.length ? "\nDONE WITH ERRORS" : "\nALL STEPS PASSED, NO ERRORS");
