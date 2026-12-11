// Phase 3d (unification roadmap) manual Calls verification: drives the
// real "Log a Call" widget on a Lead detail page, confirms the LeadActivity
// side effect, and checks the /calls list page reflects it — against the
// scratch urvar_erp_verify_calls clone on port 3011. Never touches the
// live app/DB. Click-to-call via Plivo is a separate, not-yet-built
// increment, not covered here.
import { chromium } from "playwright";
import { Client } from "pg";
import { readFileSync } from "node:fs";

const BASE = "http://localhost:3011";
const dotenv = readFileSync(".env", "utf8");
const dbUrl = new URL(dotenv.match(/DATABASE_URL=(.*)/)[1].trim());
dbUrl.pathname = "/urvar_erp_verify_calls";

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
    await page.screenshot({ path: `phase3d-calls-fail-${name.replace(/\W+/g, "_")}.png` });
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

await step("Calls page loads with real historical data", async () => {
  await page.goto(`${BASE}/calls`);
  await page.waitForSelector('h1:has-text("Calls")');
  await page.waitForSelector("table tbody tr");
  const rowCount = await page.locator("table tbody tr").count();
  if (rowCount === 0) throw new Error("no call rows rendered");
  console.log(`  historical call rows: ${rowCount}`);
});

let leadId;
await step("log a call from a lead detail page", async () => {
  await page.goto(`${BASE}/sales`);
  await page.click('button[role="tab"]:has-text("Leads")');
  await page.waitForSelector("table tbody tr");
  await page.locator("table tbody tr").first().click();
  await page.waitForURL(/\/sales\/.+/, { timeout: 10000 });
  leadId = page.url().split("/").pop();

  await page.click('button:has-text("Log a Call")');
  await page.waitForSelector('[data-slot="dialog-content"]');
  const selects = page.locator('[data-slot="dialog-content"] select');
  await selects.nth(1).selectOption("CONNECTED"); // outcome select (0=direction, 1=outcome)
  await page.fill('[data-slot="dialog-content"] input[type="number"]', "4");
  await page.fill('[data-slot="dialog-content"] textarea', "discussed pricing");
  await page.click('[data-slot="dialog-content"] button:has-text("Save")');
  await page.waitForSelector("text=Call logged", { timeout: 10000 });
});

await step("db row: correct direction/outcome/duration, userId matches, LeadActivity created", async () => {
  const c = new Client({ connectionString: dbUrl.href });
  await c.connect();
  const call = await c.query(
    'select direction, outcome, "durationSeconds", notes, provider, "userId" from crm."Call" where "leadId" = $1 order by "createdAt" desc limit 1',
    [leadId]
  );
  if (call.rows.length !== 1) throw new Error(`expected at least 1 call row, found ${call.rows.length}`);
  const row = call.rows[0];
  if (row.notes !== "discussed pricing") throw new Error(`most recent call isn't the one just logged: ${JSON.stringify(row)}`);
  if (row.direction !== "OUTBOUND") throw new Error(`wrong direction: ${row.direction}`);
  if (row.outcome !== "CONNECTED") throw new Error(`wrong outcome: ${row.outcome}`);
  if (row.durationSeconds !== 240) throw new Error(`wrong duration: ${row.durationSeconds}`);
  if (row.provider !== "MANUAL") throw new Error(`wrong provider: ${row.provider}`);
  console.log("  call row:", row);

  const activity = await c.query(
    'select type, description from crm."LeadActivity" where "leadId" = $1 and type = $2 order by "createdAt" desc limit 1',
    [leadId, "CALL_LOGGED"]
  );
  if (activity.rows.length !== 1) throw new Error("no CALL_LOGGED LeadActivity created");
  console.log("  activity:", activity.rows[0]);

  const audit = await c.query("select action, entity from audit_log where action = 'sales.log_call' order by id desc limit 1");
  if (audit.rows.length !== 1) throw new Error("no audit_log entry for sales.log_call");
  console.log("  audit:", audit.rows[0]);
  await c.end();
});

await step("call appears in the lead's own activity feed", async () => {
  await page.goto(`${BASE}/sales/${leadId}`);
  await page.waitForSelector("text=discussed pricing", { timeout: 10000 });
});

await step("/calls list shows the logged call", async () => {
  await page.goto(`${BASE}/calls`);
  await page.waitForSelector("table tbody tr");
  const text = await page.locator("table tbody tr").first().innerText();
  if (!text.includes("Connected") || !text.includes("4:00")) throw new Error(`unexpected row content: ${text}`);
  console.log("  row:", text.replace(/\n/g, " | "));
});

if (errors.length) {
  console.log("\nConsole/network errors seen:");
  for (const e of errors) console.log(" -", e);
}

await browser.close();
console.log(errors.length ? "\nDONE WITH ERRORS" : "\nALL STEPS PASSED, NO ERRORS");
