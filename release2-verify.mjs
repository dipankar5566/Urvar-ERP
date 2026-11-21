// Release 2 verification — mistake correction:
//   1 void goods receipt, 2 over-receipt guard, 3 issue more / return unused,
//   4 edit draft order, 5 correct / delete readings (+ audit on record).
// Runs against a SCRATCH clone (urvar_erp_verify, users verifybot=admin and
// verifysup=supervisor, password verify123) served by `next dev` on
// VERIFY_PORT — never production.
import { chromium } from "playwright";
import pg from "pg";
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
const uid = async (u) => (await one("select id from users where username=$1", [u])).id;
const admin = await uid("verifybot");
const sup = await uid("verifysup");

const browser = await chromium.launch({ channel: "chrome", headless: true });
const bad = [];
async function login(username) {
  const page = await (await browser.newContext()).newPage();
  page.on("response", (r) => r.status() >= 400 && !r.url().includes("favicon") && bad.push(`${r.status()} ${r.url()}`));
  page.on("pageerror", (e) => bad.push(`pageerror ${e.message}`));
  page.on("console", (m) => m.text().includes("Base UI") && bad.push(`console ${m.text().slice(0, 120)}`));
  await page.goto(`${BASE}/login`);
  await page.fill("#username", username);
  await page.fill("#password", "verify123");
  await page.click("button[type=submit]");
  await page.waitForURL((u) => !u.pathname.startsWith("/login"));
  return page;
}
const dialog = (page) => page.locator("[data-slot=dialog-content]");
async function submitDialog(page, label) {
  await dialog(page).locator(`button[type=submit]:has-text('${label}')`).click();
}

// ---------- setup (clone only) ----------
const po = await one(
  `insert into purchase_orders (po_no, vendor_id, status, created_by) values ('PUR-TEST-R2', (select min(id) from vendors), 'approved', $1) returning id`,
  [admin]
);
const line = await one(
  `insert into purchase_order_lines (po_id, item_id, qty, uom, rate) values ($1, 6, 100, 'nos', 5) returning id`,
  [po.id]
);
const order = await one(
  `insert into production_orders (order_no, product_id, formula_id, template_id, warehouse_id, target_qty, uom, supervisor_id, shift, created_by)
   select 'PO-TEST-R2', product_id, formula_id, template_id, 1, 10, uom, supervisor_id, shift, $1 from production_orders where id=3 returning id`,
  [admin]
);
await q(
  `insert into order_stages (order_id, seq, name, requires_readings) select $1, seq, name, true from workflow_template_stages where template_id=1`,
  [order.id]
);

const pa = await login("verifybot");
const ps = await login("verifysup");

// ---------- 2. over-receipt guard ----------
await pa.goto(`${BASE}/inventory`);
await pa.click("button:has-text('Goods Receipt')");
await pa.selectOption("#gr-po", String(line.id));
await pa.waitForFunction(() => document.querySelector("#gr-qty")?.value === "100");
await pa.fill("#gr-qty", "115");
await submitDialog(pa, "Receive");
await pa.waitForSelector("text=by more than 10%", { timeout: 15000 });
check((await one("select received_qty from purchase_order_lines where id=$1", [line.id])).received_qty === 0, "2: 115 on a 100 line (>10%) refused, nothing received");
await pa.fill("#gr-qty", "105");
await submitDialog(pa, "Receive");
await dialog(pa).waitFor({ state: "detached", timeout: 15000 });
const lot = await one("select id, lot_no, received_qty from lots where po_line_id=$1", [line.id]);
check(lot?.received_qty === 105, "2: 105 on a 100 line (within 10%) accepted");
check((await one("select status from purchase_orders where id=$1", [po.id])).status === "closed", "2: PO auto-closed when fully received");

// ---------- 1. void receipt ----------
const stockBefore = Number((await one("select coalesce(sum(qty),0) s from stock_balances where item_id=6")).s);
await pa.reload();
await pa.click("[role=tab]:has-text('Receipts')");
const row = pa.locator("tr", { hasText: lot.lot_no });
check((await pa.locator("tr", { hasText: "LOT-2611-001" }).locator("text=In use").count()) === 1, "1: a lot already consumed shows 'In use', no Void");
await row.locator("button:has-text('Void')").click();
await dialog(pa).locator("textarea[name=reason]").fill("Wrong vehicle entered — duplicate receipt");
await submitDialog(pa, "Void receipt");
await dialog(pa).waitFor({ state: "detached", timeout: 15000 });
const voided = await one("select voided_at, voided_by, void_reason from lots where id=$1", [lot.id]);
check(voided.voided_at && voided.voided_by === admin, "1: lot marked voided by admin");
const stockAfter = Number((await one("select coalesce(sum(qty),0) s from stock_balances where item_id=6")).s);
check(Math.abs(stockBefore - stockAfter - 105) < 1e-9, "1: 105 nos removed from stock");
check((await one("select count(*)::int n from inventory_transactions where lot_id=$1 and type='goods_receipt_void' and qty=-105", [lot.id])).n === 1, "1: goods_receipt_void ledger entry");
check((await one("select received_qty from purchase_order_lines where id=$1", [line.id])).received_qty === 0, "1: PO line received qty rolled back");
check((await one("select status from purchase_orders where id=$1", [po.id])).status === "approved", "1: auto-closed PO reopened to approved");
await pa.reload();
await pa.click("[role=tab]:has-text('Receipts')");
check((await pa.locator("tr", { hasText: lot.lot_no }).locator("text=Voided").count()) === 1, "1: Receipts tab shows Voided");
check((await one("select count(*)::int n from audit_log where action='inventory.goods_receipt_void' and entity_id=$1", [lot.id])).n === 1, "1: void audited");
await ps.goto(`${BASE}/inventory`);
await ps.click("[role=tab]:has-text('Receipts')");
check((await ps.locator("button:has-text('Void')").count()) === 0, "1: supervisor gets no Void button");

// ---------- 4. edit draft order ----------
await pa.goto(`${BASE}/production/${order.id}`);
await pa.click("button:has-text('Edit')");
await pa.waitForFunction(() => document.querySelector("#eo-qty")?.value === "10");
await pa.fill("#eo-qty", "12");
await pa.fill("#eo-remarks", "Edited in verify");
await submitDialog(pa, "Save changes");
await dialog(pa).waitFor({ state: "detached", timeout: 15000 });
const edited = await one("select target_qty, remarks from production_orders where id=$1", [order.id]);
check(edited.target_qty === 12 && edited.remarks === "Edited in verify", "4: draft order edited (qty 10→12, remarks)");
const editAudit = await one("select before, after from audit_log where action='production_order.update' and entity_id=$1", [order.id]);
check(editAudit && JSON.parse(editAudit.before).targetQty === 10 && JSON.parse(editAudit.after).targetQty === 12, "4: edit audited with before/after");

// ---------- start ----------
await pa.reload();
await pa.click("button:has-text('Start Production')");
await pa.waitForSelector("button:has-text('Complete Order')", { timeout: 15000 });
check((await pa.locator("button:has-text('Edit')").count()) === 0, "4: Edit gone once order started");
const net = async (itemId) =>
  Number((await one(`select coalesce(-sum(qty),0) s from inventory_transactions where ref_type='production_order' and ref_id=$1 and item_id=$2 and type in ('issue_to_production','return_from_production')`, [order.id, itemId])).s);
check(Math.abs((await net(1)) - 12) < 1e-9, "start: 12 tractors Cow Dung issued");

// ---------- 3. issue more / return unused ----------
await pa.click("button:has-text('Issue more')");
await dialog(pa).locator("select[name=itemId]").selectOption("1");
await dialog(pa).locator("input[name=qty]").fill("2");
await submitDialog(pa, "Issue");
await dialog(pa).waitFor({ state: "detached", timeout: 15000 });
check(await until(async () => Math.abs((await net(1)) - 14) < 1e-9), "3: issue more +2 → 14 held");

await pa.click("button:has-text('Return unused')");
await dialog(pa).locator("select[name=itemId]").selectOption("1");
await dialog(pa).locator("input[name=qty]").evaluate((el) => el.removeAttribute("max"));
await dialog(pa).locator("input[name=qty]").fill("50");
await submitDialog(pa, "Return");
await pa.waitForSelector("text=is issued to this order", { timeout: 15000 });
check(Math.abs((await net(1)) - 14) < 1e-9, "3: returning more than held is refused (server-side)");
await dialog(pa).locator("input[name=qty]").fill("3");
await submitDialog(pa, "Return");
await dialog(pa).waitFor({ state: "detached", timeout: 15000 });
check(await until(async () => Math.abs((await net(1)) - 11) < 1e-9), "3: return unused 3 → 11 held");
const ret = await q(
  `select t.lot_id from inventory_transactions t where t.ref_id=$1 and t.ref_type='production_order' and t.type='return_from_production' order by t.id`,
  [order.id]
);
const heldLots = await q(
  `select t.lot_id, l.received_date from inventory_transactions t join lots l on l.id=t.lot_id
    where t.ref_id=$1 and t.ref_type='production_order' and t.type='issue_to_production' and t.item_id=1
    group by 1,2 order by 2 desc, 1 desc`,
  [order.id]
);
check(ret.length >= 1 && ret[0].lot_id === heldLots[0].lot_id, `3: return went to the newest lot held (lot ${heldLots[0]?.lot_id})`);
await pa.reload();
check((await pa.locator("text=Materials Issued").count()) === 1, "3: Materials card shown");

// ---------- 5. readings ----------
async function recordReading(page, value) {
  await page.goto(`${BASE}/production/${order.id}`);
  await page.click("button:has-text('Reading')");
  await dialog(page).locator("#rd-value").fill(String(value));
  await submitDialog(page, "Record");
  await dialog(page).waitFor({ state: "detached", timeout: 15000 });
}
await recordReading(ps, 41);
await recordReading(pa, 55);
const rSup = await one("select id from stage_readings where recorded_by=$1 order by id desc limit 1", [sup]);
const rAdm = await one("select id from stage_readings where recorded_by=$1 order by id desc limit 1", [admin]);
check(rSup && rAdm, "5: readings recorded by supervisor and admin");
check((await one("select count(*)::int n from audit_log where action='stage_reading.create' and entity_id in ($1,$2)", [rSup.id, rAdm.id])).n === 2, "5: recordReading now audited");

await ps.goto(`${BASE}/production/${order.id}`);
check((await ps.locator("[aria-label='Edit reading']").count()) === 1, "5: supervisor can edit only their own reading");
await ps.click("[aria-label='Edit reading']");
await ps.waitForFunction(() => document.querySelector("[role=dialog] input[name=value]")?.value === "41");
await dialog(ps).locator("input[name=value]").fill("42.5");
await submitDialog(ps, "Save");
await dialog(ps).waitFor({ state: "detached", timeout: 15000 });
check((await one("select value from stage_readings where id=$1", [rSup.id])).value === 42.5, "5: supervisor corrected own reading 41 → 42.5");
const upd = await one("select before, after from audit_log where action='stage_reading.update' and entity_id=$1", [rSup.id]);
check(upd && JSON.parse(upd.before).value === 41 && JSON.parse(upd.after).value === 42.5, "5: correction audited before/after");

await pa.goto(`${BASE}/production/${order.id}`);
check((await pa.locator("[aria-label='Delete reading']").count()) === 2, "5: admin can change every reading");
// Reading log is newest-first, so the admin's 55 reading is the first delete button.
await pa.locator("[aria-label='Delete reading']").first().click();
await dialog(pa).locator("button:has-text('Delete')").click();
check(await until(async () => (await one("select count(*)::int n from stage_readings where id=$1", [rAdm.id])).n === 0), "5: admin deleted their 55 reading");
check((await one("select count(*)::int n from stage_readings where id=$1", [rSup.id])).n === 1, "5: the other reading untouched");
check((await one("select count(*)::int n from audit_log where action='stage_reading.delete' and entity_id=$1", [rAdm.id])).n === 1, "5: deletion audited");

// ---------- complete: traceability uses the net ----------
await pa.goto(`${BASE}/production/${order.id}`);
await pa.click("button:has-text('Complete Order')");
await dialog(pa).locator("#co-qty").fill("11");
await submitDialog(pa, "Complete & Create Batch");
await dialog(pa).waitFor({ state: "detached", timeout: 20000 });
const batch = await one("select id from batches where order_id=$1", [order.id]);
check(!!batch, "complete: batch created");
const traced = batch ? Number((await one("select coalesce(sum(qty_consumed),0) s from batch_inputs where batch_id=$1 and item_id=1", [batch.id])).s) : NaN;
check(Math.abs(traced - 11) < 1e-9, `complete: batch traces 11 tractors Cow Dung (net of extra issue and return), got ${traced}`);

check(bad.length === 0, `no 4xx/5xx or page errors${bad.length ? ": " + bad.slice(0, 5).join(" | ") : ""}`);
await browser.close();
await db.end();
console.log(fails.length ? `\n${fails.length} FAILED` : "\nALL PASSED");
process.exit(fails.length ? 1 : 0);
