// Release 6: admin backdating of production start & completion. Runs against
// a SCRATCH clone of the DB (urvar_erp_verify) served by `next dev` on
// VERIFY_PORT — never production. Needs a fresh clone per run, with users
// verifybot (admin) and verifysup (supervisor), password verify123.
//   node release6-verify.mjs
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
const pad = (n) => String(n).padStart(2, "0");
const dtInput = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
const localDate = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const near = (a, b, ms = 1000) => Math.abs(a - b) <= ms;

// ---- Setup (verify DB only): stock for two 1-unit orders + two drafts ----
const sup = (await q("select id from users where username='verifysup'"))[0].id;
for (const itemId of [1, 6]) {
  const { uom } = (await q("select uom from items where id=$1", [itemId]))[0];
  const qty = itemId === 1 ? 5 : 100;
  await q("insert into inventory_transactions (type,item_id,warehouse_id,qty,uom,ref_type,reason,created_by) values ('adjustment',$1,1,$2,$3,'manual','verify setup',1)", [itemId, qty, uom]);
  await q("insert into stock_balances (item_id,warehouse_id,qty,uom) values ($1,1,$2,$3)", [itemId, qty, uom]);
}
async function makeDraft(no) {
  const o = (
    await q(
      "insert into production_orders (order_no,product_id,formula_id,template_id,warehouse_id,target_qty,uom,supervisor_id,created_by) values ($1,2,1,1,1,1,(select output_uom from formulas where id=1),$2,1) returning id",
      [no, sup]
    )
  )[0].id;
  await q("insert into order_stages (order_id,seq,name,requires_readings) select $1,seq,name,requires_readings from workflow_template_stages where template_id=1", [o]);
  return o;
}
const A = await makeDraft("PO-TEST-BACKDATE");
const B = await makeDraft("PO-TEST-NORMAL");
const freeBeds = (
  await q(
    "select b.id from beds b where b.active and b.id not in (select ob.bed_id from order_beds ob join production_orders po on po.id=ob.order_id where po.status='in_progress') order by b.id limit 2"
  )
).map((r) => r.id);
for (const bedId of freeBeds) await q("insert into order_beds (order_id,bed_id) values ($1,$2)", [A, bedId]);

const browser = await chromium.launch({ channel: "chrome", headless: true });
const badResponses = [];
const consoleBad = [];
async function login(user) {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  page.on("response", (r) => {
    if (r.status() >= 400 && !r.url().includes("favicon")) badResponses.push(`${r.status()} ${r.url()}`);
  });
  page.on("console", (m) => {
    if (m.text().includes("Base UI")) consoleBad.push(m.text());
  });
  await page.goto(`${BASE}/login`);
  await page.fill("#username", user);
  await page.fill("#password", "verify123");
  await page.click("button[type=submit]");
  await page.waitForURL((u) => !u.pathname.startsWith("/login"));
  return page;
}
const ledger = (id) =>
  q("select type, qty, extract(epoch from created_at)*1000 as ms from inventory_transactions where ref_type='production_order' and ref_id=$1 order by id", [id]);

// ---- S1: admin start, future rejected, then 10 days back ----
const admin = await login("verifybot");
await admin.goto(`${BASE}/production/${A}`);
await admin.click("button:has-text('Start Production')");
const dialog = admin.locator("[data-slot=dialog-content]");
await dialog.waitFor();
await admin.waitForFunction(() => document.querySelector("#so-date")?.value !== "");

const future = new Date(Date.now() + 2 * 86_400_000);
await admin.fill("#so-date", dtInput(future));
await dialog.locator("button:has-text('Start & issue materials')").click();
await admin.waitForSelector("text=cannot be in the future", { timeout: 15000 });
check((await ledger(A)).length === 0, "S1: future start rejected, nothing issued");
check((await q("select status from production_orders where id=$1", [A]))[0].status === "draft", "S1: order still draft");

const start = new Date();
start.setDate(start.getDate() - 10);
start.setHours(8, 30, 0, 0);
await admin.fill("#so-date", dtInput(start));
check((await admin.inputValue("#so-date")) === dtInput(start), "S1: backdate value stuck in the input");
await admin.fill("#so-reason", "verify: cycle began earlier");
await dialog.locator("button:has-text('Start & issue materials')").click();
await admin.waitForSelector("button:has-text('Complete Order')", { timeout: 20000 });

const oA = (await q("select status, started_at from production_orders where id=$1", [A]))[0];
check(oA.status === "in_progress", "S1: order in progress");
check(near(new Date(oA.started_at).getTime(), start.getTime()), `S1: order started_at = backdate (${oA.started_at})`);
const st1 = (await q("select status, started_at from order_stages where order_id=$1 order by seq limit 1", [A]))[0];
check(st1.status === "in_progress" && near(new Date(st1.started_at).getTime(), start.getTime()), "S1: first stage started_at = backdate");
const issuesA = await ledger(A);
check(issuesA.length > 0 && issuesA.every((r) => r.type === "issue_to_production" && near(Number(r.ms), start.getTime())), `S1: ${issuesA.length} issue rows dated at backdate`);
const bedsA = await q("select extract(epoch from assigned_at)*1000 as ms from order_beds where order_id=$1", [A]);
check(bedsA.length === freeBeds.length && bedsA.every((r) => near(Number(r.ms), start.getTime())), "S1: assigned beds' assigned_at = backdate");
const auditS = (await q("select after, created_at from audit_log where action='production_order.start' and entity_id=$1", [A]))[0];
const afterS = JSON.parse(auditS.after);
check(near(new Date(afterS.backdatedTo).getTime(), start.getTime()) && afterS.reason === "verify: cycle began earlier", "S1: audit records backdatedTo + reason");
check(Date.now() - new Date(auditS.created_at).getTime() < 120_000, "S1: audit row itself carries the real (current) time");

const bedCode = (await q("select code from beds where id=$1", [freeBeds[0]]))[0].code;
await admin.goto(`${BASE}/layout-map`);
await admin.waitForLoadState("networkidle");
check((await admin.content()).includes(bedCode), `S1: layout map renders (bed ${bedCode})`);

// ---- S2: complete — before start rejected server-side, then 2 days back ----
async function openComplete() {
  await admin.goto(`${BASE}/production/${A}`);
  await admin.click("button:has-text('Complete Order')");
  await admin.locator("[data-slot=dialog-content]").waitFor();
  await admin.fill("#co-qty", "0.9");
}
await openComplete();
// Strip the native min so the server-side guard is what's tested.
await admin.evaluate(() => document.querySelector("#co-date")?.removeAttribute("min"));
const tooEarly = new Date(start.getTime() - 86_400_000);
await admin.fill("#co-date", dtInput(tooEarly));
await admin.click("[data-slot=dialog-content] button[type=submit]");
await admin.waitForSelector("text=cannot be before the order's start", { timeout: 15000 });
check((await q("select count(*)::int n from batches where order_id=$1", [A]))[0].n === 0, "S2: completion before start rejected, no batch");

const done = new Date();
done.setDate(done.getDate() - 2);
done.setHours(17, 15, 0, 0);
await openComplete();
await admin.fill("#co-date", dtInput(done));
await admin.fill("#co-reason", "verify: finished earlier");
await admin.click("[data-slot=dialog-content] button[type=submit]");
for (let i = 0; i < 40; i++) {
  if ((await q("select status from production_orders where id=$1", [A]))[0].status === "completed") break;
  await admin.waitForTimeout(500);
}

const batch = (await q("select batch_no, mfg_date, expiry_date from batches where order_id=$1", [A]))[0];
const shelf = (await q("select shelf_life_months m from products where id=2"))[0].m;
const exp = new Date(done);
exp.setMonth(exp.getMonth() + shelf);
const yymmdd = localDate(done).slice(2).replaceAll("-", "");
check(batch && batch.mfg_date === localDate(done), `S2: mfg_date = completion date (${batch?.mfg_date})`);
check(batch && batch.expiry_date === localDate(exp), `S2: expiry from completion date (${batch?.expiry_date})`);
check(batch && batch.batch_no.includes(`-${yymmdd}-`), `S2: batch no carries completion day (${batch?.batch_no})`);
const out = (await ledger(A)).filter((r) => r.type === "production_output");
check(out.length === 1 && near(Number(out[0].ms), done.getTime()), "S2: production_output ledger row dated at completion");
const oA2 = (await q("select status, completed_at from production_orders where id=$1", [A]))[0];
check(oA2.status === "completed" && near(new Date(oA2.completed_at).getTime(), done.getTime()), "S2: order completed_at = backdate");
const openStages = await q("select count(*)::int n from order_stages where order_id=$1 and status<>'completed'", [A]);
check(openStages[0].n === 0, "S2: all stages closed");
const auditC = JSON.parse((await q("select after from audit_log where action='production_order.complete' and entity_id=$1", [A]))[0].after);
check(auditC.reason === "verify: finished earlier" && !!auditC.backdatedTo, "S2: complete audit records backdate");

// ---- S3: supervisor — no date fields, start stamps now ----
const supPage = await login("verifysup");
await supPage.goto(`${BASE}/production/${B}`);
await supPage.waitForSelector("button:has-text('Start Production')");
const t0 = Date.now();
await supPage.click("button:has-text('Start Production')");
await supPage.waitForSelector("button:has-text('Complete Order')", { timeout: 20000 });
check((await supPage.locator("#so-date").count()) === 0, "S3: supervisor gets no start-date dialog");
const oB = (await q("select started_at from production_orders where id=$1", [B]))[0];
check(Math.abs(new Date(oB.started_at).getTime() - t0) < 60_000, "S3: supervisor start stamped now");
check((await ledger(B)).every((r) => Math.abs(Number(r.ms) - t0) < 60_000), "S3: supervisor issue rows dated now");
const auditB = (await q("select after from audit_log where action='production_order.start' and entity_id=$1", [B]))[0];
check(auditB.after === null, "S3: normal start audit has no backdate");
await supPage.click("button:has-text('Complete Order')");
await supPage.locator("[data-slot=dialog-content]").waitFor();
check((await supPage.locator("#co-date").count()) === 0, "S3: supervisor complete dialog has no date field");
await supPage.keyboard.press("Escape");

check(badResponses.length === 0, `no 4xx/5xx sub-resources${badResponses.length ? ": " + badResponses.join(", ") : ""}`);
check(consoleBad.length === 0, `no Base UI console warnings${consoleBad.length ? ": " + consoleBad[0] : ""}`);

await browser.close();
await db.end();
console.log(fails.length ? `\n${fails.length} FAILED` : "\nALL PASSED");
process.exit(fails.length ? 1 : 0);
