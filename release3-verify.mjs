// Release 3 verification — daily friction:
//   6 receive a whole PO, 7 ledger filters + Show more, 8 warn on completing a
//   stage that has no readings, 9 My Tasks page (supervisor, phone viewport).
// Runs against a SCRATCH clone (urvar_erp_verify; verifybot=admin,
// verifysup=supervisor, password verify123) on VERIFY_PORT — never production.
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
async function login(username, viewport) {
  const page = await (await browser.newContext(viewport ? { viewport } : {})).newPage();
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
const submitDialog = (page, label) => dialog(page).locator(`button[type=submit]:has-text('${label}')`).click();
const ledgerCount = async (page) => (await page.textContent("[data-testid=ledger-count]"))?.trim();

// ---------- setup (clone only) ----------
const po = await one(
  `insert into purchase_orders (po_no, vendor_id, status, created_by) values ('PUR-TEST-R3', (select min(id) from vendors), 'approved', $1) returning id`,
  [admin]
);
const l1 = await one(`insert into purchase_order_lines (po_id, item_id, qty, uom, rate) values ($1, 6, 50, 'nos', 4) returning id`, [po.id]);
const l2 = await one(`insert into purchase_order_lines (po_id, item_id, qty, uom, rate) values ($1, 9, 5, 'kg', 30) returning id`, [po.id]);

async function newOrder(no, supervisorId, qty) {
  const o = await one(
    `insert into production_orders (order_no, product_id, formula_id, template_id, warehouse_id, target_qty, uom, supervisor_id, shift, created_by)
     select $1, product_id, formula_id, template_id, 1, $3, uom, $2, shift, $2 from production_orders where id=3 returning id`,
    [no, supervisorId, qty]
  );
  await q(`insert into order_stages (order_id, seq, name, requires_readings) select $1, seq, name, true from workflow_template_stages where template_id=1`, [o.id]);
  return o.id;
}
const supOrder = await newOrder("PO-TEST-SUP", sup, 2);
const admOrder = await newOrder("PO-TEST-ADM", admin, 2);
// A free bed, assigned 10 days ago so its maintenance is overdue.
const bed = await one(
  `select b.id, b.code from beds b where b.active and not exists (
     select 1 from order_beds ob join production_orders po on po.id=ob.order_id where ob.bed_id=b.id and po.status='in_progress')
   order by b.id limit 1`
);
await q(`insert into order_beds (order_id, bed_id, assigned_at) values ($1, $2, now() - interval '10 days')`, [supOrder, bed.id]);

const pa = await login("verifybot");
const ps = await login("verifysup", { width: 390, height: 844 });

// ---------- 6. receive a whole PO ----------
const lotsBefore = (await one("select count(*)::int n from lots")).n;
await pa.goto(`${BASE}/inventory`);
await pa.click("button:has-text('Receive PO')");
await pa.selectOption("#rp-po", String(po.id));
check(
  await until(() =>
    pa.evaluate(([a, b]) => document.querySelector(`#rp-qty-${a}`)?.value === "50" && document.querySelector(`#rp-qty-${b}`)?.value === "5", [l1.id, l2.id])
  ),
  "6: both open lines pre-filled with the outstanding qty (50, 5)"
);
await pa.fill(`#rp-qty-${l2.id}`, "6");
await submitDialog(pa, "Receive");
await pa.waitForSelector("text=Receipt of Liner Bags exceeds", { timeout: 15000 });
check((await one("select count(*)::int n from lots")).n === lotsBefore, "6: one line >10% over → whole receipt refused, nothing written");
await pa.fill(`#rp-qty-${l2.id}`, "5.5");
await pa.fill("#rp-vehicle", "WB-TEST-1");
await submitDialog(pa, "Receive");
await dialog(pa).waitFor({ state: "detached", timeout: 15000 });
const newLots = await q("select item_id, received_qty, vehicle_no, rate from lots where po_id=$1 order by item_id", [po.id]);
check(newLots.length === 2 && newLots[0].received_qty === 50 && newLots[1].received_qty === 5.5, "6: two lots created (50 nos, 5.5 kg)");
check(newLots.every((l) => l.vehicle_no === "WB-TEST-1") && newLots[0].rate === 4 && newLots[1].rate === 30, "6: shared vehicle no., rate copied from each PO line");
check((await one("select status from purchase_orders where id=$1", [po.id])).status === "closed", "6: PO closed (all lines received)");
const grTxns = (await one("select count(*)::int n from inventory_transactions t join lots l on l.id=t.lot_id where l.po_id=$1 and t.type='goods_receipt'", [po.id])).n;
check(grTxns === 2, "6: one goods_receipt ledger entry per line");

// ---------- 7. ledger filters ----------
await pa.goto(`${BASE}/inventory?tab=ledger`);
const allCount = (await one("select count(*)::int n from inventory_transactions")).n;
check((await ledgerCount(pa)) === `${Math.min(200, allCount)} of ${allCount}`, `7: unfiltered ledger shows ${Math.min(200, allCount)} of ${allCount}`);
await pa.selectOption("#lf-item", "1");
const cowCount = (await one("select count(*)::int n from inventory_transactions where item_id=1")).n;
check(await until(async () => (await ledgerCount(pa)) === `${cowCount} of ${cowCount}`), `7: item filter (Cow Dung) → ${cowCount} rows`);
check(pa.url().includes("ledgerItem=1") && pa.url().includes("tab=ledger"), "7: filter kept in the URL");
await pa.selectOption("#lf-type", "return_from_production");
const cowRet = (await one("select count(*)::int n from inventory_transactions where item_id=1 and type='return_from_production'")).n;
check(await until(async () => (await ledgerCount(pa)) === `${cowRet} of ${cowRet}`), `7: + type filter → ${cowRet} rows`);
await pa.fill("#lf-from", "2099-01-01");
check(await until(async () => (await ledgerCount(pa)) === "0 of 0"), "7: date filter in the future → 0 of 0");
await pa.click("button:has-text('Clear')");
check(await until(async () => (await ledgerCount(pa)) === `${Math.min(200, allCount)} of ${allCount}`), "7: Clear resets filters");
await pa.goto(`${BASE}/inventory?tab=ledger&ledgerLimit=1`);
check((await ledgerCount(pa)) === `1 of ${allCount}`, "7: page size honoured (1 of N)");
await pa.click("button:has-text('Show more')");
check(await until(async () => (await ledgerCount(pa)) === `${Math.min(201, allCount)} of ${allCount}`), "7: Show more loads the next 200");

// ---------- 9. My Tasks (supervisor on a phone) ----------
await ps.goto(`${BASE}/production/${supOrder}`);
await ps.click("button:has-text('Start Production')");
await ps.waitForSelector("button:has-text('Complete Order')", { timeout: 15000 });
await pa.goto(`${BASE}/production/${admOrder}`);
await pa.click("button:has-text('Start Production')");
await pa.waitForSelector("button:has-text('Complete Order')", { timeout: 15000 });

await ps.goto(`${BASE}/tasks`);
await ps.waitForSelector("h1:has-text('My Tasks')");
const supText = await ps.locator("main").innerText();
check(supText.includes("PO-TEST-SUP") && !supText.includes("PO-TEST-ADM"), "9: supervisor sees only orders they supervise");
check(supText.includes("No reading today"), "9: stage owing a reading is flagged");
check((await ps.locator("text=Overdue").count()) >= 1 && supText.includes(`Bed ${bed.code}`), `9: overdue maintenance listed for bed ${bed.code}`);
check(await ps.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), "9: no horizontal scroll at 390px");
await pa.goto(`${BASE}/tasks`);
const admText = await pa.locator("main").innerText();
check(admText.includes("PO-TEST-SUP") && admText.includes("PO-TEST-ADM"), "9: admin sees all in-progress orders");

// log watering from the tasks page
const maintBefore = (await one("select count(*)::int n from bed_maintenance_log")).n;
const waterRow = ps.locator("div.flex.items-center", { hasText: `Watering · Bed ${bed.code}` }).last();
await waterRow.locator("button:has-text('Log')").click();
check((await dialog(ps).locator("#bm-task").inputValue()) === "watering", "9: Log opens with the due task pre-selected");
await submitDialog(ps, "Log");
await dialog(ps).waitFor({ state: "detached", timeout: 15000 });
check((await one("select count(*)::int n from bed_maintenance_log")).n === maintBefore + 1, "9: maintenance logged from My Tasks");
check(await until(async () => (await ps.locator(`text=Watering · Bed ${bed.code}`).count()) === 0), "9: logged task drops off the list");

// record a reading from the tasks page
const supStage = await one("select id from order_stages where order_id=$1 and status='in_progress'", [supOrder]);
await ps.locator("button:has-text('Reading')").first().click();
await dialog(ps).locator("#rd-value").fill("38");
await submitDialog(ps, "Record");
await dialog(ps).waitFor({ state: "detached", timeout: 15000 });
check((await one("select count(*)::int n from stage_readings where order_stage_id=$1", [supStage.id])).n === 1, "9: reading recorded from My Tasks");
check(await until(async () => !(await ps.locator("main").innerText()).includes("No reading today")), "9: 'No reading today' clears");
// A render error inside a server action's refresh doesn't surface as an HTTP
// failure — reload to make sure the page itself still renders with a reading.
const reload = await ps.reload();
check(reload?.status() === 200 && (await ps.locator("h1:has-text('My Tasks')").count()) === 1, "9: My Tasks renders after a reading exists");
check(!(await ps.locator("main").innerText()).includes("No reading today"), "9: flag gone after a full reload too");

// ---------- 8. warn when completing a stage with no readings ----------
const admStage = await one("select id from order_stages where order_id=$1 and status='in_progress'", [admOrder]);
await pa.goto(`${BASE}/production/${admOrder}`);
await pa.click("button:has-text('Done')");
await dialog(pa).locator("text=No readings recorded").waitFor({ timeout: 10000 });
await dialog(pa).locator("button:has-text('Go back')").click();
await dialog(pa).waitFor({ state: "detached", timeout: 10000 });
check((await one("select status from order_stages where id=$1", [admStage.id])).status === "in_progress", "8: warning shown; Go back leaves the stage open");
await pa.click("button:has-text('Done')");
await dialog(pa).locator("button:has-text('Complete anyway')").click();
check(await until(async () => (await one("select status from order_stages where id=$1", [admStage.id])).status === "completed"), "8: Complete anyway completes it");
await ps.goto(`${BASE}/production/${supOrder}`);
await ps.click("button:has-text('Done')");
check(await until(async () => (await one("select status from order_stages where id=$1", [supStage.id])).status === "completed"), "8: stage that has readings completes with no prompt");

check(bad.length === 0, `no 4xx/5xx, page errors or Base UI warnings${bad.length ? ": " + bad.slice(0, 5).join(" | ") : ""}`);
await browser.close();
await db.end();
console.log(fails.length ? `\n${fails.length} FAILED` : "\nALL PASSED");
process.exit(fails.length ? 1 : 0);
