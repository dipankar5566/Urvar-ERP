// Release 4 verification — roles (admin / supervisor / qc / store / viewer)
// and self-service password change. Runs against a SCRATCH clone
// (urvar_erp_verify; clone-db adds verifybot=admin, verifysup=supervisor;
// this script adds verifyqc, verifystore, verifyview — all password
// verify123) on VERIFY_PORT — never production.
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
const hash = (pw) => {
  const salt = randomBytes(16).toString("hex");
  return `${salt}:${scryptSync(pw, salt, 64).toString("hex")}`;
};

// ---------- setup (clone only) ----------
for (const [u, role] of [["verifyqc", "qc"], ["verifystore", "store"], ["verifyview", "viewer"]]) {
  await q("insert into users (username, name, password_hash, role) values ($1,$1,$2,$3)", [u, hash("verify123"), role]);
}
const admin = (await one("select id from users where username='verifybot'")).id;
// An open PO so Receive PO is enabled, and a pending batch for the QC section.
await q(`insert into purchase_orders (po_no, vendor_id, status, created_by) values ('PUR-TEST-R4', (select min(id) from vendors), 'approved', $1)`, [admin]);
await q(`insert into purchase_order_lines (po_id, item_id, qty, uom, rate) select id, 6, 10, 'nos', 4 from purchase_orders where po_no='PUR-TEST-R4'`);
const order = await one(
  `insert into production_orders (order_no, product_id, formula_id, template_id, warehouse_id, target_qty, uom, supervisor_id, shift, status, created_by)
   select 'PO-TEST-R4', product_id, formula_id, template_id, 1, 1, uom, supervisor_id, shift, 'completed', $1 from production_orders where id=3 returning id, product_id`,
  [admin]
);
const batch = await one(
  `insert into batches (batch_no, order_id, product_id, mfg_date, expiry_date, qty_produced, uom, expected_qty, yield_pct, warehouse_id)
   values ('UV-TEST-R4-01', $1, $2, to_char(current_date, 'YYYY-MM-DD'), to_char(current_date + 365, 'YYYY-MM-DD'), 1, 'ton', 1, 100, 1)
   returning id`,
  [order.id, order.product_id]
);

const browser = await chromium.launch({ channel: "chrome", headless: true });
const bad = [];
async function login(username, password = "verify123") {
  const page = await (await browser.newContext()).newPage();
  page.on("response", (r) => r.status() >= 500 && bad.push(`${r.status()} ${r.url()}`));
  page.on("pageerror", (e) => bad.push(`pageerror ${e.message}`));
  page.on("console", (m) => m.text().includes("Base UI") && bad.push(`console ${m.text().slice(0, 120)}`));
  await page.goto(`${BASE}/login`);
  await page.fill("#username", username);
  await page.fill("#password", password);
  await page.click("button[type=submit]");
  await page.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 15000 }).catch(() => {});
  return page;
}
const dialog = (page) => page.locator("[data-slot=dialog-content]");
const has = async (page, path, selector) => {
  await page.goto(`${BASE}${path}`);
  await page.waitForSelector("h1");
  return (await page.locator(selector).count()) > 0;
};

// What each role should (true) / shouldn't (false) see.
const expect = {
  verifybot: { newOrder: true, receipt: true, transfer: true, newPo: true, inspect: true, qcButtons: true, tasksNav: true },
  verifysup: { newOrder: true, receipt: false, transfer: false, newPo: false, inspect: false, qcButtons: false, tasksNav: true },
  verifyqc: { newOrder: false, receipt: false, transfer: false, newPo: false, inspect: true, qcButtons: true, tasksNav: false },
  verifystore: { newOrder: false, receipt: true, transfer: true, newPo: true, inspect: false, qcButtons: false, tasksNav: false },
  verifyview: { newOrder: false, receipt: false, transfer: false, newPo: false, inspect: false, qcButtons: false, tasksNav: false },
};

const pages = {};
for (const [user, want] of Object.entries(expect)) {
  const p = await login(user);
  pages[user] = p;
  const got = {};
  got.newOrder = await has(p, "/production", "button:has-text('New Order')");
  got.receipt =
    (await has(p, "/inventory", "button:has-text('Goods Receipt')")) && (await p.locator("button:has-text('Receive PO')").count()) > 0;
  got.transfer = (await p.locator("button:has-text('Transfer')").count()) > 0;
  got.newPo = await has(p, "/procurement", "button:has-text('New PO')");
  got.inspect = await has(p, "/quality", "button:text-is('Inspect'), button:text-is('Re-inspect')");
  got.qcButtons = await has(p, `/batches/${batch.id}`, "button:has-text('Collect Sample')");
  got.tasksNav = (await p.locator("a[href='/tasks']").count()) > 0;
  const wrong = Object.keys(want).filter((k) => want[k] !== got[k]);
  check(wrong.length === 0, `${user}: UI shows exactly its role's actions${wrong.length ? " — mismatched: " + wrong.map((k) => `${k}=${got[k]}`).join(", ") : ""}`);
}

// Viewer is redirected away from /tasks.
await pages.verifyview.goto(`${BASE}/tasks`);
check(new URL(pages.verifyview.url()).pathname === "/dashboard", "viewer: /tasks redirects to dashboard");

// QC can actually act (server agrees with the UI).
await pages.verifyqc.goto(`${BASE}/batches/${batch.id}`);
await pages.verifyqc.click("button:has-text('Collect Sample')");
check(await until(async () => (await one("select qc_status from batches where id=$1", [batch.id])).qc_status === "sample_collected"), "qc: Collect Sample allowed by the server");

// ---------- server-side enforcement ----------
// Open a dialog while allowed, then change the user's role in the DB and
// submit. Every request re-reads the role, so the action must refuse.
const sup = pages.verifysup;
const ordersBefore = (await one("select count(*)::int n from production_orders")).n;
await sup.goto(`${BASE}/production`);
await sup.click("button:has-text('New Order')");
await dialog(sup).waitFor();
await sup.selectOption("#po-product", String(order.product_id));
await sup.waitForFunction(() => document.querySelector("#po-formula")?.value !== "");
await q("update users set role='viewer' where username='verifysup'");
await dialog(sup).locator("#po-qty").fill("1");
await dialog(sup).locator("button[type=submit]").click();
await sup.waitForSelector("text=Your role doesn't allow this action", { timeout: 15000 });
check((await one("select count(*)::int n from production_orders")).n === ordersBefore, "server refuses New Order once supervisor is demoted to viewer");
await q("update users set role='supervisor' where username='verifysup'");

const store = pages.verifystore;
const lotsBefore = (await one("select count(*)::int n from lots")).n;
await store.goto(`${BASE}/inventory`);
await store.click("button:has-text('Goods Receipt')");
await dialog(store).waitFor();
await q("update users set role='qc' where username='verifystore'");
await dialog(store).locator("#gr-qty").fill("1");
await dialog(store).locator("#gr-supplier").fill("Test supplier");
await dialog(store).locator("button[type=submit]").click();
await store.waitForSelector("text=Your role doesn't allow this action", { timeout: 15000 });
check((await one("select count(*)::int n from lots")).n === lotsBefore, "server refuses Goods Receipt once store user is switched to qc");
await q("update users set role='store' where username='verifystore'");

// ---------- password change ----------
const pv = pages.verifyview;
await pv.goto(`${BASE}/dashboard`);
await pv.locator("button:has-text('Change password')").first().click();
await dialog(pv).locator("#cp-current").fill("wrong-password");
await dialog(pv).locator("#cp-new").fill("newpass456");
await dialog(pv).locator("#cp-confirm").fill("newpass456");
await dialog(pv).locator("button[type=submit]").click();
check(await pv.waitForSelector("text=Current password is incorrect", { timeout: 15000 }).then(() => true, () => false), "password: wrong current password refused");
// React 19 form actions reset the fields after every submit, so refill all three.
await dialog(pv).locator("#cp-current").fill("verify123");
await dialog(pv).locator("#cp-new").fill("newpass456");
await dialog(pv).locator("#cp-confirm").fill("different789");
await dialog(pv).locator("button[type=submit]").click();
check(await pv.waitForSelector("text=New passwords don't match", { timeout: 15000 }).then(() => true, () => false), "password: mismatched confirmation refused");
await dialog(pv).locator("#cp-current").fill("verify123");
await dialog(pv).locator("#cp-new").fill("newpass456");
await dialog(pv).locator("#cp-confirm").fill("newpass456");
await dialog(pv).locator("button[type=submit]").click();
await dialog(pv).waitFor({ state: "detached", timeout: 15000 });
const relog = await login("verifyview", "newpass456");
check(new URL(relog.url()).pathname === "/dashboard", "password: a read-only viewer can change own password and log in with it");
const oldPw = await login("verifyview", "verify123");
check(new URL(oldPw.url()).pathname === "/login", "password: old password no longer works");
check((await one("select count(*)::int n from audit_log where action='user.change_own_password'")).n === 1, "password: change audited");

// ---------- masters offers every role ----------
const pa = pages.verifybot;
await pa.goto(`${BASE}/masters`);
await pa.locator("[role=tab]", { hasText: "Users" }).click();
await pa.click("button:has-text('Add User')");
const options = await dialog(pa).locator("#u-role option").allTextContents();
check(["Admin", "Supervisor", "QC / Lab", "Store", "Viewer (read-only)"].every((o) => options.includes(o)), `masters: role picker lists all five roles (${options.join(", ")})`);

check(bad.length === 0, `no 5xx, page errors or Base UI warnings${bad.length ? ": " + bad.slice(0, 5).join(" | ") : ""}`);
await browser.close();
await db.end();
console.log(fails.length ? `\n${fails.length} FAILED` : "\nALL PASSED");
process.exit(fails.length ? 1 : 0);
