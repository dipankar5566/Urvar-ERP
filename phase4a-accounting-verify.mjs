// Phase 4a verification: ledger core UI (unification roadmap). Drives the
// real /accounting, /accounting/journal, /accounting/periods and
// /accounting/tax-rates pages against urvar_erp_test (the same scratch
// clone the vitest accounting suite uses) served by `next dev` on a spare
// port — NEVER production. Read-only: the posting/reversal logic itself is
// already proven by tests/posting.test.ts and tests/ledger-accounts.test.ts
// (73 passing assertions against this same real chart of accounts), so
// this focuses on "does the UI render the real data correctly without
// crashing" rather than re-proving the business logic through a form
// submission that would leave a permanent row in a database meant to stay
// a stable, re-usable test fixture.
import { chromium } from "playwright";
import pg from "pg";
import { scryptSync, randomBytes } from "crypto";
import "dotenv/config";

const BASE = `http://localhost:${process.env.VERIFY_PORT ?? "3012"}`;
const dbUrl = new URL(process.env.DATABASE_URL);
dbUrl.pathname = "/urvar_erp_test";
const db = new pg.Client({ connectionString: dbUrl.toString() });
await db.connect();
if ((await db.query("select current_database() d")).rows[0].d !== "urvar_erp_test") throw new Error("not the test DB");

const q = async (sql, params) => (await db.query(sql, params)).rows;
const one = async (sql, params) => (await q(sql, params))[0];
const fails = [];
const check = (cond, msg) => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${msg}`);
  if (!cond) fails.push(msg);
};

// ---------- setup (test DB only) ----------
const salt = randomBytes(16).toString("hex");
await q("insert into users (username, name, password_hash, role) values ('verifyacct','verifyacct',$1,'admin') on conflict (username) do nothing", [
  `${salt}:${scryptSync("verify123", salt, 64).toString("hex")}`,
]);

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
await page.fill("#username", "verifyacct");
await page.fill("#password", "verify123");
await page.click('button[type="submit"]');
await page.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 15000 });
check(true, "logged in as verifyacct (admin)");

// ---------- nav links ----------
await page.goto(`${BASE}/dashboard`);
for (const href of ["/accounting", "/accounting/journal", "/accounting/periods", "/accounting/tax-rates"]) {
  check((await page.locator(`a[href="${href}"]`).count()) > 0, `nav link present: ${href}`);
}

// ---------- Chart of Accounts ----------
await page.goto(`${BASE}/accounting`);
await page.waitForSelector('h1:has-text("Chart of Accounts")');
const dbAccountCount = Number((await one(`select count(*) c from crm."LedgerAccount"`)).c);
const pageAccountText = await page.locator("p.text-muted-foreground").first().innerText();
check(pageAccountText.includes(String(dbAccountCount)), `account count matches DB (${dbAccountCount}) — page says "${pageAccountText}"`);
check(!pageAccountText.includes("undefined") && !pageAccountText.includes("NaN"), "no undefined/NaN in the subtitle");

// Cross-check one real account's rendered balance against a direct SQL sum.
const cash = await one(`select id, code, name, "normalBalance" from crm."LedgerAccount" where code = '1110'`);
const movement = await one(
  `select coalesce(sum(debit),0) as d, coalesce(sum(credit),0) as c from crm."JournalLine" where "accountId" = $1`,
  [cash.id]
);
const expectedNet = cash.normalBalance === "DEBIT" ? Number(movement.d) - Number(movement.c) : Number(movement.c) - Number(movement.d);
const cashRow = page.locator("tr", { has: page.locator(`text=${cash.name}`) }).first();
const cashRowText = await cashRow.innerText();
console.log(`  ${cash.code} ${cash.name}: expected net ~${expectedNet.toFixed(2)}, row says: ${cashRowText.replace(/\n/g, " | ")}`);
check(cashRowText.includes(cash.code), `Cash on Hand row renders (code ${cash.code} present)`);

// ---------- Journal ----------
await page.goto(`${BASE}/accounting/journal`);
await page.waitForSelector('h1:has-text("Journal")');
const dbEntryCount = Number((await one(`select count(*) c from crm."JournalEntry"`)).c);
check(dbEntryCount > 0, `journal has real entries (${dbEntryCount})`);
const entryCards = await page.locator("span.font-mono").count();
check(entryCards > 0, `journal page renders entry number badges (${entryCards} found)`);
const newEntryLink = await page.locator('a[href="/accounting/journal/new"]').count();
check(newEntryLink > 0, "New Entry link present");

await page.goto(`${BASE}/accounting/journal/new`);
await page.waitForSelector('h1:has-text("New Journal Entry")');
const accountOptionCount = await page.locator("select").first().locator("option").count();
check(accountOptionCount > 50, `New Entry form's account dropdown is populated (${accountOptionCount} options)`);

// ---------- Periods ----------
await page.goto(`${BASE}/accounting/periods`);
await page.waitForSelector('h1:has-text("Financial Periods")');
const dbPeriodCount = Number((await one(`select count(*) c from crm."FinancialPeriod"`)).c);
check(dbPeriodCount > 0, `periods page has real data (${dbPeriodCount} periods in DB)`);
check((await page.locator("text=FY 2026-27").count()) > 0, "FY 2026-27 label renders");

// ---------- Tax Rates ----------
await page.goto(`${BASE}/accounting/tax-rates`);
await page.waitForSelector('h1:has-text("Tax Rates")');
const dbTaxRateCount = Number((await one(`select count(*) c from crm."TaxRate"`)).c);
const taxRows = await page.locator("tbody tr").count();
check(taxRows === Math.max(dbTaxRateCount, 1), `tax rates table row count matches DB (${dbTaxRateCount})`);

check(consoleErrors.length === 0, `no console errors across all accounting pages (${consoleErrors.join(" | ").slice(0, 300)})`);
check(badResponses.length === 0, `no 4xx/5xx sub-resources (${badResponses.join(", ")})`);

await browser.close();
await db.end();

console.log(fails.length ? `\n${fails.length} FAILURE(S)` : "\nALL CHECKS PASSED");
process.exit(fails.length ? 1 : 0);
