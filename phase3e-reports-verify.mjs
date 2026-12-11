// Phase 3e verification: sales reports (unification roadmap). Drives the
// real /reports page + /api/reports/export route against a scratch clone
// (urvar_erp_verify_reports) served by `next dev` on a spare port —
// NEVER production. Cross-checks the headline numbers against Postgres
// directly rather than trusting the rendered page alone.
import { chromium } from "playwright";
import pg from "pg";
import { scryptSync, randomBytes } from "crypto";
import "dotenv/config";

const BASE = `http://localhost:${process.env.VERIFY_PORT ?? "3011"}`;
const dbUrl = new URL(process.env.DATABASE_URL);
dbUrl.pathname = "/urvar_erp_verify_reports";
const db = new pg.Client({ connectionString: dbUrl.toString() });
await db.connect();
if ((await db.query("select current_database() d")).rows[0].d !== "urvar_erp_verify_reports") throw new Error("not the verify DB");

const q = async (sql, params) => (await db.query(sql, params)).rows;
const one = async (sql, params) => (await q(sql, params))[0];
const fails = [];
const check = (cond, msg) => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${msg}`);
  if (!cond) fails.push(msg);
};

// ---------- setup (clone only) ----------
const salt = randomBytes(16).toString("hex");
await q("insert into users (username, name, password_hash, role) values ('verifyrep','verifyrep',$1,'admin') on conflict (username) do nothing", [
  `${salt}:${scryptSync("verify123", salt, 64).toString("hex")}`,
]);

const browser = await chromium.launch({ channel: "chrome", headless: true });
const page = await browser.newPage();
const consoleErrors = [];
page.on("console", (msg) => {
  // Chrome's auto-logged "Failed to load resource: ... 500" for a failed
  // fetch carries the URL in msg.location(), not msg.text() — the same
  // /api/voice/token exclusion as badResponses below, just via a different
  // field since this message type doesn't put the URL in the text.
  if (msg.type() === "error" && !msg.location()?.url?.includes("/api/voice/token")) consoleErrors.push(msg.text());
});
const badResponses = [];
page.on("response", (res) => {
  // /api/voice/token 500s because PLIVO_AUTH_ID/TOKEN/APP_ID aren't configured
  // in this verify environment (same as live, until those keys are added) —
  // every admin page mounts <CallProvider> and hits this on load (Phase 3d),
  // unrelated to the Reports feature under test here.
  if (res.status() >= 400 && !res.url().includes("/api/reports/export") && !res.url().includes("/api/voice/token")) {
    badResponses.push(`${res.status()} ${res.url()}`);
  }
});

await page.goto(`${BASE}/login`);
await page.fill("#username", "verifyrep");
await page.fill("#password", "verify123");
await page.click('button[type="submit"]');
await page.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 15000 });
check(true, "logged in as verifyrep (admin)");

// ---------- nav link ----------
await page.goto(`${BASE}/dashboard`);
const reportsLink = page.locator('a[href="/reports"]');
check((await reportsLink.count()) > 0, "Reports nav link present");

// ---------- page loads with real data ----------
await page.goto(`${BASE}/reports`);
await page.waitForSelector('h1:has-text("Reports")');
await page.waitForTimeout(500); // let recharts finish its first render pass
check(consoleErrors.length === 0, `no console errors on first load (${consoleErrors.join(" | ").slice(0, 300)})`);
check(badResponses.length === 0, `no 4xx/5xx sub-resources (${badResponses.join(", ")})`);

const leadCountText = await page.locator('[data-slot="card"]', { has: page.locator("text=Leads (pipeline value)") }).locator("[data-slot=card-content] .text-2xl").innerText();
console.log("  Leads card count:", leadCountText);

// Cross-check against Postgres directly for the default 30-day window.
const dbLeadCount = Number(
  (
    await one(
      `select count(*) c from crm."Lead" where "deletedAt" is null and "createdAt" >= now() - interval '30 days'`
    )
  ).c
);
check(Number(leadCountText) === dbLeadCount || Math.abs(Number(leadCountText) - dbLeadCount) <= 1, `lead count matches DB (page=${leadCountText}, db~=${dbLeadCount})`);

// ---------- filters update the page ----------
const aState = (await one(`select state from crm."Lead" where "deletedAt" is null group by state order by count(*) desc limit 1`)).state;
await page.goto(`${BASE}/reports?state=${encodeURIComponent(aState)}`);
await page.waitForSelector('h1:has-text("Reports")');
const filteredLeadCountText = await page.locator('[data-slot="card"]', { has: page.locator("text=Leads (pipeline value)") }).locator("[data-slot=card-content] .text-2xl").innerText();
const dbFilteredCount = Number(
  (await one(`select count(*) c from crm."Lead" where "deletedAt" is null and state=$1 and "createdAt" >= now() - interval '30 days'`, [aState])).c
);
check(Number(filteredLeadCountText) === dbFilteredCount, `state filter (${aState}) matches DB (page=${filteredLeadCountText}, db=${dbFilteredCount})`);

// A wide date range should show the full historical lead count.
await page.goto(`${BASE}/reports?from=2000-01-01`);
await page.waitForSelector('h1:has-text("Reports")');
const allTimeCountText = await page.locator('[data-slot="card"]', { has: page.locator("text=Leads (pipeline value)") }).locator("[data-slot=card-content] .text-2xl").innerText();
const dbAllTimeCount = Number((await one(`select count(*) c from crm."Lead" where "deletedAt" is null`)).c);
check(Number(allTimeCountText) === dbAllTimeCount, `wide date range shows all leads (page=${allTimeCountText}, db=${dbAllTimeCount})`);

// With real data in range, the charts and leaderboard should render actual
// bars/rows, not just the "No ... in range" empty states.
await page.waitForTimeout(400); // recharts re-render after navigation
const barCount = await page.locator(".recharts-bar-rectangle").count();
check(barCount > 0, `charts render real bars with data in range (${barCount} bars)`);
const leaderboardRows = await page
  .locator('[data-slot="card"]', { has: page.locator("text=Rep Leaderboard") })
  .locator('[data-slot="card-content"] > div')
  .count();
check(leaderboardRows > 0, `Rep Leaderboard shows real rows (${leaderboardRows} rows)`);
const topProductRows = await page
  .locator('[data-slot="card"]', { has: page.locator("text=Top Products") })
  .locator('[data-slot="card-content"] > div')
  .count();
check(topProductRows > 0, `Top Products shows real rows (${topProductRows} rows)`);

// ---------- CSV export ----------
const cookies = await page.context().cookies();
const cookieHeader = cookies.map((c) => `${c.name}=${c.value}`).join("; ");
const csvRes = await fetch(`${BASE}/api/reports/export?type=leads&format=csv&from=2000-01-01`, { headers: { Cookie: cookieHeader } });
check(csvRes.status === 200, `CSV export responds 200 (got ${csvRes.status})`);
check(csvRes.headers.get("content-type")?.includes("text/csv"), "CSV export has text/csv content-type");
const csvText = await csvRes.text();
const csvLines = csvText.trim().split("\n");
check(csvLines[0].includes("Lead #") && csvLines[0].includes("Name"), "CSV header row looks right");
check(csvLines.length - 1 === dbAllTimeCount, `CSV row count matches DB (${csvLines.length - 1} vs ${dbAllTimeCount})`);

// ---------- XLSX export ----------
const xlsxRes = await fetch(`${BASE}/api/reports/export?type=orders&format=xlsx&from=2000-01-01`, { headers: { Cookie: cookieHeader } });
check(xlsxRes.status === 200, `XLSX export responds 200 (got ${xlsxRes.status})`);
check(
  xlsxRes.headers.get("content-type")?.includes("spreadsheetml"),
  "XLSX export has the right content-type"
);
const xlsxBuf = Buffer.from(await xlsxRes.arrayBuffer());
check(xlsxBuf.length > 1000, `XLSX export has real content (${xlsxBuf.length} bytes)`);

// ---------- quotations export (CSV) + totals sanity ----------
const quotCsvRes = await fetch(`${BASE}/api/reports/export?type=quotations&format=csv&from=2000-01-01`, { headers: { Cookie: cookieHeader } });
const quotCsvText = await quotCsvRes.text();
const dbQuotCount = Number((await one(`select count(*) c from crm."Quotation"`)).c);
check(quotCsvText.trim().split("\n").length - 1 === dbQuotCount, `Quotations CSV row count matches DB (db=${dbQuotCount})`);

await browser.close();
await db.end();

console.log(fails.length ? `\n${fails.length} FAILURE(S)` : "\nALL CHECKS PASSED");
process.exit(fails.length ? 1 : 0);
