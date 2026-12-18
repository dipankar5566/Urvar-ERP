// Sales SKU screen verification — create/edit/deactivate a Sales SKU linked to an ERP
// product, duplicate-SKU guard, and the Masters "Sales SKUs" column. SCRATCH clone only
// (urvar_erp_verify) on VERIFY_PORT — never production. Needs a fresh clone per run and a
// 'verifyadmin' admin user (password verify123) inserted into it.
import { chromium } from "playwright";
import pg from "pg";
import "dotenv/config";

const BASE = `http://localhost:${process.env.VERIFY_PORT ?? "3019"}`;
const dbUrl = new URL(process.env.DATABASE_URL);
dbUrl.pathname = "/urvar_erp_verify";
const db = new pg.Client({ connectionString: dbUrl.toString() });
await db.connect();
if ((await db.query("select current_database() d")).rows[0].d !== "urvar_erp_verify") throw new Error("not the verify DB");

const q = async (sql, params) => (await db.query(sql, params)).rows;
const one = async (sql, params) => (await q(sql, params))[0];
const fails = [];
const check = (cond, msg) => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${msg}`);
  if (!cond) fails.push(msg);
};
async function until(fn, timeout = 15000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (await fn()) return true;
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}

const SKU = "VERIFY-VC";
const browser = await chromium.launch({ channel: "chrome", headless: true });
const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
const bad = [];
let step = "login";
page.on("response", (r) => {
  if (r.status() >= 400 && !r.url().includes("favicon") && !r.url().includes("/api/voice/token")) bad.push(`${r.status()} ${r.url()}`);
});
page.on("console", (m) => {
  if (m.type() === "error" && /Base UI/.test(m.text())) bad.push(`console[${step}]: ${m.text().slice(0, 60)}`);
});

await page.goto(`${BASE}/login`);
await page.fill("#username", "verifyadmin");
await page.fill("#password", "verify123");
await page.click('button[type="submit"]');
await page.waitForURL((u) => !u.pathname.startsWith("/login"));

// ---- 1. list + unlinked banner ----
await page.goto(`${BASE}/sales?tab=products`);
await page.getByText("URNP0108").first().waitFor();
const bodyText = await page.locator("body").innerText();
check(["URNP0108", "URNP0109", "URNP0110", "URNP0111"].every((s) => bodyText.includes(s)), "4 existing SKUs listed");
const banner = await page.getByText("ERP products with no active Sales SKU").innerText();
check(["Vermicompost", "Potting Mix", "Organic Soil Conditioner", "Micronutrient Mix"].every((n) => bodyText.includes(n)) && banner.length > 0, "banner lists the 4 ERP products with no SKU");
check(!(await page.getByText("Unlinked").count()), "no SKU shows Unlinked");

step = "create";
// ---- 2. create linked SKU ----
await page.getByRole("button", { name: "Add SKU" }).first().click();
let dlg = page.getByRole("dialog");
await dlg.locator("#sp-sku").waitFor();
await dlg.locator("#sp-sku").fill(SKU);
await dlg.locator("#sp-name").fill("Verify Vermicompost");
await dlg.locator("#sp-erp").selectOption("1");
await dlg.locator("#sp-unit").fill("50kg bag");
await dlg.locator("#sp-mrp").fill("350");
await dlg.getByRole("button", { name: "Save" }).click();
const created = await until(async () => !!(await one("select 1 from crm_products where sku=$1", [SKU])));
check(created, "SKU row created");
const row = await one("select * from crm_products where sku=$1", [SKU]);
check(row?.product_id === 1, "linked to ERP product 1 (Vermicompost)");
check(Number(row?.mrp) === 350 && row?.is_active === true, "mrp 350, active");
check(!!row?.created_at && !!row?.updated_at && /^[0-9a-f-]{36}$/.test(row?.id ?? ""), "uuid id + created_at/updated_at populated");
check(!!(await one("select 1 from audit_log where action='sales.save_product' and after like $1", [`%${SKU}%`])), "audit_log row sales.save_product written");

step = "dup";
// ---- 3. duplicate SKU rejected ----
await page.waitForTimeout(800);
await page.getByRole("button", { name: "Add SKU" }).first().click();
dlg = page.getByRole("dialog");
await dlg.locator("#sp-sku").waitFor();
await dlg.locator("#sp-sku").fill(SKU);
await dlg.locator("#sp-name").fill("Dup");
await dlg.locator("#sp-unit").fill("kg");
await dlg.locator("#sp-mrp").fill("1");
await dlg.getByRole("button", { name: "Save" }).click();
const toastSeen = await page.getByText(`SKU ${SKU} already exists`).first().waitFor({ timeout: 8000 }).then(() => true, () => false);
check(toastSeen, "duplicate SKU shows error");
check(Number((await one("select count(*) n from crm_products where sku=$1", [SKU])).n) === 1, "no duplicate row created");
await page.keyboard.press("Escape");

step = "edit";
// ---- 4. edit price ----
await page.reload();
const newRow = page.getByRole("row").filter({ hasText: SKU });
await newRow.getByRole("button", { name: "Edit SKU" }).first().click();
dlg = page.getByRole("dialog");
await dlg.locator("#sp-mrp").waitFor();
check((await dlg.locator("#sp-sku").inputValue()) === SKU, "edit dialog prefilled");
await dlg.locator("#sp-mrp").fill("400");
await dlg.getByRole("button", { name: "Save" }).click();
check(await until(async () => Number((await one("select mrp from crm_products where sku=$1", [SKU])).mrp) === 400), "edit saved (mrp 400)");

step = "masters/deactivate";
// ---- 5. Masters shows the SKU, then not after deactivate ----
await page.goto(`${BASE}/masters`);
await page.getByRole("cell", { name: "Vermicompost", exact: true }).waitFor();
const vcRow = page.getByRole("row").filter({ has: page.getByRole("cell", { name: "Vermicompost", exact: true }) });
check((await vcRow.innerText()).includes(SKU), "Masters > Products shows linked SKU on Vermicompost");

await page.goto(`${BASE}/sales?tab=products`);
await page.getByRole("row").filter({ hasText: SKU }).getByRole("button", { name: "Deactivate" }).click();
check(await until(async () => (await one("select is_active from crm_products where sku=$1", [SKU])).is_active === false), "deactivated in DB");
check(!!(await one("select 1 from audit_log where action='sales.set_product_active' and after like $1", ['%"isActive":false%'])), "audit_log row sales.set_product_active written");
await page.goto(`${BASE}/masters`);
const vcRow2 = page.getByRole("row").filter({ has: page.getByRole("cell", { name: "Vermicompost", exact: true }) });
await vcRow2.waitFor();
check((await vcRow2.innerText()).includes("No Sales SKU"), "Masters shows 'No Sales SKU' once deactivated");

// ---- 6. the 4 other SKUs untouched ----
check(Number((await one("select count(*) n from crm_products where product_id is not null and sku like 'URNP%'")).n) === 4, "original 4 SKUs still linked");

check(bad.length === 0, `no 4xx/5xx or Base UI console errors${bad.length ? ": " + bad.slice(0, 3).join(" | ") : ""}`);

await browser.close();
await db.end();
console.log(fails.length ? `\n${fails.length} FAILED` : "\nALL PASSED");
process.exit(fails.length ? 1 : 0);
