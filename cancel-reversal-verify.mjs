// Verifies production-order cancel → material reversal, and Start's
// all-materials pre-check. Runs against a SCRATCH clone of the DB
// (urvar_erp_verify) served by `next dev` on VERIFY_PORT — never production.
//   node cancel-reversal-verify.mjs
import { chromium } from "playwright";
import pg from "pg";
import "dotenv/config";

const PORT = process.env.VERIFY_PORT ?? "3017";
const BASE = `http://localhost:${PORT}`;
const dbUrl = new URL(process.env.DATABASE_URL);
dbUrl.pathname = "/urvar_erp_verify";
const db = new pg.Client({ connectionString: dbUrl.toString() });
await db.connect();
if ((await db.query("select current_database() d")).rows[0].d !== "urvar_erp_verify") throw new Error("not the verify DB");

const q = async (sql, params) => (await db.query(sql, params)).rows;
const fails = [];
const check = (cond, msg) => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${msg}`);
  if (!cond) fails.push(msg);
};
const balances = async () =>
  Object.fromEntries(
    (await q("select id, qty from stock_balances order by id")).map((r) => [r.id, Number(r.qty)])
  );
const ledgerFor = (orderId) =>
  q("select type, item_id, warehouse_id, zone_id, lot_id, qty from inventory_transactions where ref_type='production_order' and ref_id=$1 order by id", [orderId]);
const orderId = async (no) => (await q("select id from production_orders where order_no=$1", [no]))[0].id;

const browser = await chromium.launch({ channel: "chrome", headless: true });
const page = await browser.newPage();
const badResponses = [];
page.on("response", (r) => {
  if (r.status() >= 400 && !r.url().includes("favicon")) badResponses.push(`${r.status()} ${r.url()}`);
});

await page.goto(`${BASE}/login`);
await page.fill("#username", "verifybot");
await page.fill("#password", "verify123");
await page.click("button[type=submit]");
await page.waitForURL((u) => !u.pathname.startsWith("/login"));

async function openOrder(id) {
  await page.goto(`${BASE}/production/${id}`);
  await page.waitForSelector("h1");
}
async function cancelViaDialog() {
  await page.click("button:has-text('Cancel')");
  await page.waitForSelector("text=Cancel PO-", { state: "visible" });
  await page.click("button:has-text('Cancel order')");
  await page.waitForSelector("text=Cancel PO-", { state: "detached", timeout: 15000 });
}

// ---- S1: Start with a later material short → nothing issued ----
const o3 = await orderId("PO-2611-002");
let before = await balances();
await openOrder(o3);
await page.click("button:has-text('Start Production')");
await page.waitForSelector("text=Insufficient stock", { timeout: 15000 });
check((await ledgerFor(o3)).length === 0, "S1: shortage on a later material issues nothing");
check(JSON.stringify(await balances()) === JSON.stringify(before), "S1: stock balances unchanged");
check((await q("select status from production_orders where id=$1", [o3]))[0].status === "draft", "S1: order still draft");

// ---- S2: stock up, Start succeeds, then cancel from in_progress → all returned ----
// Liner Bags (item 9, kg) and Labels & Thread (item 8, roll) as loose stock
// in warehouse 1 — verify DB only.
for (const [itemId, qty, uom] of [[9, 50, "kg"], [8, 10, "roll"]]) {
  await q("insert into inventory_transactions (type,item_id,warehouse_id,qty,uom,ref_type,reason,created_by) values ('adjustment',$1,1,$2,$3,'manual','verify setup',1)", [itemId, qty, uom]);
  await q("insert into stock_balances (item_id,warehouse_id,qty,uom) values ($1,1,$2,$3)", [itemId, qty, uom]);
}
before = await balances();
await openOrder(o3);
await page.click("button:has-text('Start Production')");
await page.waitForSelector("button:has-text('Complete Order')", { timeout: 15000 });
const issued = await ledgerFor(o3);
check(issued.length > 0 && issued.every((r) => r.type === "issue_to_production"), `S2: start issued ${issued.length} rows`);
check(new Set(issued.map((r) => r.item_id)).size === 4, "S2: all 4 formula materials issued");

await cancelViaDialog();
await page.waitForSelector("text=Cancelled", { timeout: 15000 });
const after = await ledgerFor(o3);
const returns = after.filter((r) => r.type === "return_from_production");
check(returns.length === issued.length, `S2: ${returns.length} return rows for ${issued.length} issue rows`);
const net = {};
for (const r of after) {
  const k = [r.item_id, r.warehouse_id, r.zone_id, r.lot_id].join("/");
  net[k] = (net[k] ?? 0) + Number(r.qty);
}
check(Object.values(net).every((v) => Math.abs(v) < 1e-9), "S2: net per item/lot/zone is zero");
const restored = await balances();
check(Object.keys(before).every((k) => Math.abs(before[k] - (restored[k] ?? 0)) < 1e-9), "S2: every stock balance restored to pre-start value");
check((await q("select status from production_orders where id=$1", [o3]))[0].status === "cancelled", "S2: order cancelled");
const openStages = await q("select count(*)::int n from order_stages where order_id=$1 and status in ('pending','in_progress')", [o3]);
check(openStages[0].n === 0, "S2: no open stages left (skipped)");
const audit = await q("select after from audit_log where action='production_order.cancel' and entity_id=$1", [o3]);
check(audit.length === 1 && JSON.parse(audit[0].after).returned.length === returns.length, "S2: audit row records the returns");

// Inventory ledger shows the new label
await page.goto(`${BASE}/inventory`);
const ledgerTab = page.locator("[role=tab]:has-text('Ledger')");
if (await ledgerTab.count()) await ledgerTab.first().click();
await page.waitForTimeout(500);
check((await page.locator("text=Return from Production").count()) > 0, "S2: ledger UI shows 'Return from Production'");

// ---- S3: draft cancel with nothing issued ----
const o4 = await orderId("PO-TEST-DRAFT");
const txnCount = (await q("select count(*)::int n from inventory_transactions"))[0].n;
await openOrder(o4);
await cancelViaDialog();
await page.waitForSelector("text=Cancelled", { timeout: 15000 });
check((await q("select status from production_orders where id=$1", [o4]))[0].status === "cancelled", "S3: draft order cancelled");
check((await q("select count(*)::int n from inventory_transactions"))[0].n === txnCount, "S3: no ledger rows written");

// ---- S4: a cancelled order offers no Cancel button ----
await openOrder(o3);
check((await page.locator("button:has-text('Cancel')").count()) === 0, "S4: no Cancel button on a cancelled order");

check(badResponses.length === 0, `no 4xx/5xx sub-resources${badResponses.length ? ": " + badResponses.join(", ") : ""}`);

await browser.close();
await db.end();
console.log(fails.length ? `\n${fails.length} FAILED` : "\nALL PASSED");
process.exit(fails.length ? 1 : 0);
