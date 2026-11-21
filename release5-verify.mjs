// Release 5 verification — dispatch: vehicle / challan fields + history, and
// the limit comes from the batch's real stock (adjustments counted, stock
// split across warehouses after a transfer). SCRATCH clone only
// (urvar_erp_verify) on VERIFY_PORT — never production.
import { chromium } from "playwright";
import pg from "pg";
import { scryptSync, randomBytes } from "crypto";
import "dotenv/config";

const BASE = `http://localhost:${process.env.VERIFY_PORT ?? "3017"}`;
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

// ---------- setup (clone only) ----------
const salt = randomBytes(16).toString("hex");
await q("insert into users (username, name, password_hash, role) values ('verifystore','verifystore',$1,'store')", [
  `${salt}:${scryptSync("verify123", salt, 64).toString("hex")}`,
]);
const admin = (await one("select id from users where username='verifybot'")).id;
const fg = await one("select id, product_id, uom from items where category='finished_good' and product_id is not null order by id limit 1");
if (!fg) throw new Error("clone has no finished-good item linked to a product");
const order = await one(
  `insert into production_orders (order_no, product_id, formula_id, template_id, warehouse_id, target_qty, uom, supervisor_id, shift, status, created_by)
   select 'PO-TEST-R5', $1, formula_id, template_id, 1, 10, $2, supervisor_id, shift, 'completed', $3 from production_orders where id=3 returning id`,
  [fg.product_id, fg.uom, admin]
);
const batch = await one(
  `insert into batches (batch_no, order_id, product_id, mfg_date, expiry_date, qty_produced, uom, expected_qty, yield_pct, warehouse_id, qc_status)
   values ('UV-TEST-R5-01', $1, $2, to_char(current_date,'YYYY-MM-DD'), to_char(current_date+365,'YYYY-MM-DD'), 10, $3, 10, 100, 1, 'released') returning id`,
  [order.id, fg.product_id, fg.uom]
);
// produced 10 → adjusted -2 → transfer 3 to warehouse 2  ⇒  wh1: 5, wh2: 3 (8 on hand)
const post = async (type, wh, qty, reason) => {
  await q(
    `insert into inventory_transactions (type,item_id,warehouse_id,batch_id,qty,uom,ref_type,reason,created_by) values ($1,$2,$3,$4,$5,$6,'manual',$7,$8)`,
    [type, fg.id, wh, batch.id, qty, fg.uom, reason, admin]
  );
};
await post("production_output", 1, 10, null);
await post("adjustment", 1, -2, "verify: damaged bags");
await post("transfer_out", 1, -3, null);
await post("transfer_in", 2, 3, null);
await q(`insert into stock_balances (item_id,warehouse_id,batch_id,qty,uom) values ($1,1,$2,5,$3),($1,2,$2,3,$3)`, [fg.id, batch.id, fg.uom]);
const bal = async () => Object.fromEntries((await q("select warehouse_id, qty from stock_balances where batch_id=$1", [batch.id])).map((r) => [r.warehouse_id, Number(r.qty)]));

const browser = await chromium.launch({ channel: "chrome", headless: true });
const bad = [];
const page = await (await browser.newContext()).newPage();
page.on("response", (r) => r.status() >= 500 && bad.push(`${r.status()} ${r.url()}`));
page.on("pageerror", (e) => bad.push(`pageerror ${e.message}`));
page.on("console", (m) => m.text().includes("Base UI") && bad.push(`console ${m.text().slice(0, 120)}`));
await page.goto(`${BASE}/login`);
await page.fill("#username", "verifystore");
await page.fill("#password", "verify123");
await page.click("button[type=submit]");
await page.waitForURL((u) => !u.pathname.startsWith("/login"));
const dialog = page.locator("[data-slot=dialog-content]");

await page.goto(`${BASE}/batches/${batch.id}`);
await page.click("button:has-text('Mark Dispatched')");
check((await dialog.locator("label[for=dispatch-qty]").innerText()).includes("8"), "dialog shows 8 in stock (10 produced − 2 adjusted), not 10");

// Over the real stock (the old rule would have allowed up to 10).
await dialog.locator("#dispatch-qty").evaluate((el) => el.removeAttribute("max"));
await dialog.locator("#dispatch-qty").fill("9");
await dialog.locator("button[type=submit]").click();
check(await page.waitForSelector("text=only 8", { timeout: 15000 }).then(() => true, () => false), "9 refused: only 8 in stock");
check(JSON.stringify(await bal()) === JSON.stringify({ 1: 5, 2: 3 }), "refused dispatch moved no stock");

// Dispatch 6 with paperwork: takes all 5 from the batch's own warehouse, 1 from warehouse 2.
// (React 19 resets the form after the failed submit — fill everything again.)
await dialog.locator("#dispatch-qty").fill("6");
await dialog.locator("#dispatch-vehicle").fill("WB-23-TEST");
await dialog.locator("#dispatch-ref").fill("CH-1001");
await dialog.locator("button[type=submit]").click();
await dialog.waitFor({ state: "detached", timeout: 15000 });
const b1 = await bal();
check(b1[1] === 0 && b1[2] === 2, `stock drawn from both warehouses, own warehouse first (wh1 ${b1[1]}, wh2 ${b1[2]})`);
const rec = await one("select qty, vehicle_no, reference_no from batch_dispatches where batch_id=$1", [batch.id]);
check(rec?.qty === 6 && rec.vehicle_no === "WB-23-TEST" && rec.reference_no === "CH-1001", "dispatch record keeps vehicle + challan no.");
check((await one("select dispatch_status from batches where id=$1", [batch.id])).dispatch_status === "partial", "status partial (2 left)");
const ledger = await q("select warehouse_id, qty, reason from inventory_transactions where batch_id=$1 and type='dispatch_out' order by id", [batch.id]);
check(ledger.length === 2 && ledger.every((l) => l.reason.includes("CH-1001") && l.reason.includes("WB-23-TEST")), "ledger entries carry the reference");
await page.reload();
check(
  await until(async () => (await page.locator("[data-testid=dispatch-row]").count()) === 1 && (await page.locator("[data-testid=dispatch-row]").innerText()).includes("CH-1001")),
  "dispatch history shows the record"
);

// Dispatch the remaining 2 → fully dispatched, button gone.
await page.click("button:has-text('Mark Dispatched')");
check((await dialog.locator("label[for=dispatch-qty]").innerText()).includes("2"), "dialog now shows 2 in stock");
await dialog.locator("#dispatch-qty").fill("2");
await dialog.locator("button[type=submit]").click();
await dialog.waitFor({ state: "detached", timeout: 15000 });
check((await one("select dispatch_status from batches where id=$1", [batch.id])).dispatch_status === "dispatched", "status dispatched once stock is 0");
await page.reload();
check((await page.locator("button:has-text('Mark Dispatched')").count()) === 0, "no Mark Dispatched once nothing is in stock");
check((await page.locator("[data-testid=dispatch-row]").count()) === 2, "history lists both dispatches");

check(bad.length === 0, `no 5xx, page errors or Base UI warnings${bad.length ? ": " + bad.slice(0, 5).join(" | ") : ""}`);
await browser.close();
await db.end();
console.log(fails.length ? `\n${fails.length} FAILED` : "\nALL PASSED");
process.exit(fails.length ? 1 : 0);
