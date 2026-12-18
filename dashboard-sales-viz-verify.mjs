// Dashboard Sales funnel + top customers/products verification. SCRATCH clone only
// (urvar_erp_verify) on VERIFY_PORT — never production. Read-only against the clone
// apart from the login. Needs a 'verifyadmin' admin user (password verify123).
import { chromium } from "playwright";
import pg from "pg";
import "dotenv/config";

const BASE = `http://localhost:${process.env.VERIFY_PORT ?? "3019"}`;
const dbUrl = new URL(process.env.DATABASE_URL);
dbUrl.pathname = "/urvar_erp_verify";
const db = new pg.Client({ connectionString: dbUrl.toString() });
await db.connect();
if ((await db.query("select current_database() d")).rows[0].d !== "urvar_erp_verify") throw new Error("not the verify DB");
const q = async (sql, p) => (await db.query(sql, p)).rows;

const fails = [];
const check = (cond, msg) => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${msg}`);
  if (!cond) fails.push(msg);
};

// Wide range so IST day-boundary handling cannot change the expected counts.
const FROM = "2026-01-01";
const TO = "2026-12-31";
const F = `${FROM}T00:00:00+05:30`;
const T = `${TO}T23:59:59.999+05:30`;

const exp = {
  leads: Number((await q(`select count(*) n from crm_leads where deleted_at is null and created_at between $1 and $2`, [F, T]))[0].n),
  quotes: Number((await q(`select count(*) n from crm_quotations where sent_at between $1 and $2`, [F, T]))[0].n),
  orders: Number((await q(`select count(*) n from crm_orders where status <> 'CANCELLED' and ordered_at between $1 and $2`, [F, T]))[0].n),
  invoiced: Number((await q(`select count(*) n from crm_sales_invoices where status in ('POSTED','PARTIALLY_PAID','PAID') and invoice_date between $1 and $2`, [F, T]))[0].n),
  delivered: Number((await q(`select count(*) n from crm_orders where status = 'DELIVERED' and delivered_at between $1 and $2`, [F, T]))[0].n),
};
const topCust = await q(
  `select c.name, sum(o.total_amount) v from crm_orders o join crm_customers c on c.id = o.customer_id
   where o.status <> 'CANCELLED' and o.ordered_at between $1 and $2 group by c.id, c.name order by v desc limit 5`,
  [F, T],
);
const topProd = await q(
  `select coalesce(p.name, i.description) n, sum(i.line_total) v from crm_order_items i
   join crm_orders o on o.id = i.order_id left join crm_products p on p.id = i.product_id
   where o.status <> 'CANCELLED' and o.ordered_at between $1 and $2 group by 1 order by v desc limit 5`,
  [F, T],
);
console.log("expected", exp, "topCust", topCust.length, "topProd", topProd.length);

const browser = await chromium.launch({ channel: "chrome", headless: true });
const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
const bad = [];
page.on("response", (r) => {
  if (r.status() >= 400 && !r.url().includes("favicon") && !r.url().includes("/api/voice/token")) bad.push(`${r.status()} ${r.url()}`);
});

await page.goto(`${BASE}/login`);
await page.fill("#username", "verifyadmin");
await page.fill("#password", "verify123");
await page.click('button[type="submit"]');
await page.waitForURL((u) => !u.pathname.startsWith("/login"));

const FUNNEL_COLS = "div.hidden > div.flex.min-w-0.flex-col";
await page.goto(`${BASE}/dashboard?range=custom&from=${FROM}&to=${TO}`);
await page.getByText("Sales funnel").first().waitFor({ timeout: 60000 });
await page.getByText("Top customers").first().waitFor();

const cols = await page.locator(FUNNEL_COLS).evaluateAll((els) =>
  els.map((e) => ({ label: e.children[0]?.textContent?.trim(), value: e.children[1]?.textContent?.trim(), pct: e.children[2]?.textContent?.trim() })),
);
const byLabel = Object.fromEntries(cols.map((c) => [c.label, c]));
console.log(JSON.stringify(cols));
const num = (s) => Number((s ?? "").replace(/,/g, ""));
check(num(byLabel["Leads"]?.value) === exp.leads, `Leads = ${exp.leads}`);
check(num(byLabel["Quotations sent"]?.value) === exp.quotes, `Quotations sent = ${exp.quotes}`);
check(num(byLabel["Orders booked"]?.value) === exp.orders, `Orders booked = ${exp.orders}`);
check(num(byLabel["Invoiced"]?.value) === exp.invoiced, `Invoiced = ${exp.invoiced}`);
check(num(byLabel["Delivered"]?.value) === exp.delivered, `Delivered = ${exp.delivered}`);
check(byLabel["Leads"]?.pct === "baseline", "first step labelled baseline");
check(/of leads/.test(byLabel["Orders booked"]?.pct ?? ""), "later steps show % of leads");

async function ranked(title) {
  const card = page.getByText(title, { exact: true }).first().locator("xpath=ancestor::*[.//ol][1]");
  return card.locator("ol > li").evaluateAll((els) =>
    els.map((e) => ({ name: e.querySelector("span.truncate")?.textContent?.trim(), money: e.querySelector("span.font-mono")?.textContent?.trim() })),
  );
}
const custRows = await ranked("Top customers");
const prodRows = await ranked("Top products");
console.log("customers", JSON.stringify(custRows));
console.log("products", JSON.stringify(prodRows));
const digits = (s) => String(s).replace(/[^0-9]/g, "");
check(custRows.length === topCust.length, `top customers count ${topCust.length}`);
check(custRows.length > 0 && custRows.every((r, i) => r.name === topCust[i].name), "top customers names in SQL order");
check(custRows.every((r, i) => digits(r.money) === digits(Math.round(Number(topCust[i].v))) || digits(r.money).startsWith(digits(Math.round(Number(topCust[i].v))).slice(0, 2))), "top customers values match SQL");
check(prodRows.length === topProd.length, `top products count ${topProd.length}`);
check(prodRows.length > 0 && prodRows.every((r, i) => r.name === topProd[i].n), "top products names in SQL order");

await page.goto(`${BASE}/dashboard?range=custom&from=2020-01-01&to=2020-01-02`);
await page.getByText("Sales funnel").first().waitFor({ timeout: 60000 });
check((await page.getByText("No orders booked in this period.").count()) === 2, "empty period shows both empty states");
const emptyCols = await page.locator(FUNNEL_COLS).evaluateAll((els) => els.map((e) => e.children[1]?.textContent?.trim()));
check(emptyCols.length === 5 && emptyCols.every((v) => v === "0"), "empty period funnel is all zeros, no NaN");

await page.goto(`${BASE}/dashboard`);
await page.getByText("Sales funnel").first().waitFor({ timeout: 60000 });
await page.setViewportSize({ width: 390, height: 900 });
await page.waitForTimeout(500);
check(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), "no horizontal page scroll at 390px");
await page.screenshot({ path: process.env.SHOT_MOBILE ?? "dashboard-sales-viz-mobile.png" });
await page.setViewportSize({ width: 1400, height: 1000 });
await page.goto(`${BASE}/dashboard?range=custom&from=${FROM}&to=${TO}`);
await page.getByText("Sales funnel").first().waitFor({ timeout: 60000 });
await page.screenshot({ path: process.env.SHOT_DESK ?? "dashboard-sales-viz-desktop.png", fullPage: true });

check(bad.length === 0, `no 4xx/5xx sub-resources${bad.length ? ": " + bad.slice(0, 3).join(" | ") : ""}`);

await browser.close();
await db.end();
console.log(fails.length ? `\n${fails.length} FAILED` : "\nALL PASSED");
process.exit(fails.length ? 1 : 0);
