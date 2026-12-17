// Dashboard redesign, Release 2: date-range filter, per-role sections, production /
// quality / inventory sections. Runs against a SCRATCH clone (urvar_erp_verify)
// served by `next dev -p 3017` — it seeds batches and one production order, so it
// needs a fresh clone per run. Users (password verify123): verifybot=admin,
// verifysup=supervisor, verifyqc=qc, verifystore=store, verifyview=viewer.
//   node dashboard-r2-verify.mjs
import { chromium } from "playwright";
import pg from "pg";
import "dotenv/config";

const BASE = process.env.VERIFY_BASE ?? "http://localhost:3017";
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

// ---------- independent date helpers (not the app's) ----------
const pad = (n) => String(n).padStart(2, "0");
const iso = (d) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
const utc = (s) => Date.UTC(...s.split("-").map((v, i) => (i === 1 ? Number(v) - 1 : Number(v))));
const add = (s, n) => iso(new Date(utc(s) + n * 86400000));
const days = (a, b) => Math.round((utc(b) - utc(a)) / 86400000) + 1;
const now = new Date();
const TODAY = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
const [Y, M] = TODAY.split("-").map(Number);
const firstOf = (y, m1) => iso(new Date(Date.UTC(y, m1 - 1, 1))); // m1 may be <1 or >12
const lfl = (curStart, prevStart) => {
  const elapsed = days(curStart, TODAY);
  const prevEnd = add(curStart, -1);
  const to = add(prevStart, elapsed - 1);
  return { from: prevStart, to: to < prevEnd ? to : prevEnd };
};
const before = (span) => {
  const len = days(span.from, span.to);
  return { from: add(span.from, -len), to: add(span.from, -1) };
};
const qStartMonth = M - (((M - 4 + 12) % 12) % 3);
const fyYear = M >= 4 ? Y : Y - 1;
const CUSTOM = { from: add(TODAY, -50), to: add(TODAY, -45) };
const PRESETS = {
  today: { url: "range=today", cur: { from: TODAY, to: TODAY }, prev: before({ from: TODAY, to: TODAY }) },
  "7d": { url: "range=7d", cur: { from: add(TODAY, -6), to: TODAY }, prev: before({ from: add(TODAY, -6), to: TODAY }) },
  month: { url: "range=month", cur: { from: firstOf(Y, M), to: TODAY }, prev: lfl(firstOf(Y, M), firstOf(Y, M - 1)) },
  quarter: {
    url: "range=quarter",
    cur: { from: firstOf(Y, qStartMonth), to: TODAY },
    prev: lfl(firstOf(Y, qStartMonth), firstOf(Y, qStartMonth - 3)),
  },
  fy: { url: "range=fy", cur: { from: `${fyYear}-04-01`, to: TODAY }, prev: lfl(`${fyYear}-04-01`, `${fyYear - 1}-04-01`) },
  custom: { url: `range=custom&from=${CUSTOM.from}&to=${CUSTOM.to}`, cur: CUSTOM, prev: before(CUSTOM) },
};
const fmtQty = (n) => Number(n).toLocaleString("en-IN", { maximumFractionDigits: 3 });

// ---------- seed (scratch clone only) ----------
await q("delete from batches where batch_no like 'R2-TEST-%'");
await q("delete from production_orders where order_no='PO-TEST-R2TZ'");
const orders = await q("select id, product_id from production_orders order by id");
const prodIds = [...new Set(orders.map((o) => o.product_id))].slice(0, 2);
check(prodIds.length >= 1, `setup: clone has products with orders (${prodIds.join(",")})`);
const orderOf = (pid) => orders.find((o) => o.product_id === pid).id;
const OFFSETS = [0, 3, 10, 20, 35, 60, 90, 130, 200, 260, 330, 400];
let n = 0;
for (const off of OFFSETS) {
  const pid = prodIds[n % prodIds.length];
  const uom = (await q("select coalesce((select uom from items where product_id=$1 and category='finished_good' limit 1),'ton') u", [pid]))[0].u;
  const status = off === 3 ? "hold" : off === 10 ? "testing" : "pending";
  await q(
    `insert into batches (batch_no, order_id, product_id, mfg_date, expiry_date, qty_produced, uom, expected_qty, yield_pct, warehouse_id, qc_status)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,1,$10)`,
    [`R2-TEST-${n}`, orderOf(pid), pid, add(TODAY, -off), add(TODAY, 365 - off), 7 + n * 3 + (n % 2) * 0.5, uom, 10, 70 + n * 2, status]
  );
  n++;
}
// Timezone boundary: an order created 01:00 IST today is yesterday in UTC.
const tzProduct = orders[0].product_id;
await q(
  `insert into production_orders (order_no, product_id, formula_id, template_id, warehouse_id, target_qty, uom, supervisor_id, shift, status, created_by, created_at)
   select 'PO-TEST-R2TZ', product_id, formula_id, template_id, warehouse_id, 7777, uom, supervisor_id, shift, 'completed', created_by, $1::timestamptz
   from production_orders where id=$2`,
  [`${TODAY} 01:00:00+05:30`, orders[0].id]
);

// ---------- expected values straight from SQL / JS ----------
async function expected(span, prev) {
  const rows = await q(
    `select p.id, p.name,
       coalesce(sum(b.qty_produced) filter (where b.mfg_date between $1 and $2),0)::float as cur,
       coalesce(sum(b.qty_produced) filter (where b.mfg_date between $3 and $4),0)::float as prev,
       coalesce(sum(b.qty_produced) filter (where b.mfg_date = $5),0)::float as today,
       avg(b.yield_pct) filter (where b.mfg_date between $1 and $2)::float as yld,
       count(b.id) filter (where b.mfg_date between $1 and $2)::int as nb
     from products p left join batches b on b.product_id=p.id where p.active group by p.id, p.name`,
    [span.from, span.to, prev.from, prev.to, TODAY]
  );
  const all = await q(
    `select product_id, target_qty::float as t, status, extract(epoch from created_at)*1000 as ms from production_orders`
  );
  const istDate = (ms) => new Date(Number(ms) + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
  const targets = new Map();
  for (const o of all) {
    if (!["in_progress", "completed"].includes(o.status)) continue;
    const d = istDate(o.ms);
    if (d >= span.from && d <= span.to) targets.set(o.product_id, (targets.get(o.product_id) ?? 0) + o.t);
  }
  const kpi = (
    await q(
      `select count(*) filter (where mfg_date between $1 and $2)::int c from batches`,
      [span.from, span.to]
    )
  )[0];
  return { rows, targets, kpi };
}
function deltaText(cur, prev) {
  if (prev === 0) return cur === 0 ? "" : "new";
  const ch = ((cur - prev) / prev) * 100;
  if (Math.abs(ch) < 0.05) return "no change";
  return `${ch > 0 ? "+" : "−"}${Math.abs(ch).toFixed(0)}%`;
}

// ---------- browser ----------
const browser = await chromium.launch({ channel: "chrome", headless: true });
const bad = [];
async function login(user, viewport, mobile) {
  const ctx = await browser.newContext({ viewport, isMobile: mobile, hasTouch: mobile });
  const page = await ctx.newPage();
  page.on("response", (r) => {
    if (r.status() >= 400 && !r.url().includes("favicon")) bad.push(`${user}: ${r.status()} ${r.url()}`);
  });
  page.on("console", (m) => {
    if ((m.type() === "error" && !m.text().includes("PlivoSDK")) || m.text().includes("Base UI")) bad.push(`${user} console: ${m.text()}`);
  });
  page.on("pageerror", (e) => bad.push(`${user} pageerror: ${e.message}`));
  await page.goto(`${BASE}/login`);
  await page.fill("#username", user);
  await page.fill("#password", "verify123");
  await page.click("button[type=submit]");
  await page.waitForURL((u) => !u.pathname.startsWith("/login"));
  return page;
}
async function load(page, qs = "") {
  await page.goto(`${BASE}/dashboard${qs ? `?${qs}` : ""}`);
  await page.waitForSelector("main h2", { timeout: 90000 });
  await page.waitForFunction(() => !document.querySelector('[role=status][aria-label="Loading section"]'), null, { timeout: 60000 });
}
const headings = (page) => page.locator("main h2").allInnerTexts();
const kpiValue = async (page, label) => {
  const loc = page.locator(`a:has(div:text-is("${label}")) div.text-2xl`);
  return (await loc.count()) ? (await loc.first().innerText()).trim() : null;
};
const prodRows = (page) =>
  page.evaluate(() => {
    const sec = [...document.querySelectorAll("main section")].find((s) => s.querySelector("h2")?.textContent === "Production");
    const t = sec?.querySelector("table");
    if (!t) return null;
    return [...t.querySelectorAll("tbody tr")].map((tr) => [...tr.children].map((td) => td.innerText.trim().replace(/\s+/g, " ")));
  });
const num = (s) => Number(String(s).replace(/,/g, "").match(/^-?[\d.]+/)?.[0]);

// ===== R2-1: section headings per role =====
const EXPECT = {
  verifybot: ["Production", "Quality", "Inventory"],
  verifysup: ["Production", "Quality", "Inventory"],
  verifyqc: ["Quality", "Production", "Inventory"],
  verifystore: ["Inventory", "Production"],
  verifyview: ["Production", "Quality", "Inventory"],
};
const lowStockCount = (
  await q(
    `select count(*)::int c from (select i.id from items i left join stock_balances sb on sb.item_id=i.id
     where i.active and i.reorder_level > 0 group by i.id, i.reorder_level having coalesce(sum(sb.qty),0) <= i.reorder_level) t`
  )
)[0].c;
const vendorName = (await q("select name from vendors order by id limit 1"))[0]?.name;
for (const [user, want] of Object.entries(EXPECT)) {
  const page = await login(user, { width: 1280, height: 900 }, false);
  await load(page);
  const got = await headings(page);
  check(JSON.stringify(got) === JSON.stringify(want), `R2-1 ${user}: sections ${JSON.stringify(got)} == ${JSON.stringify(want)}`);
  // Quick-PO data must reach the browser only for roles with purchasing.
  const html = await (await page.request.get(`${BASE}/dashboard`)).text();
  const canBuy = user === "verifybot" || user === "verifystore";
  if (vendorName) check(html.includes(vendorName) === canBuy, `R2-1 ${user}: vendor data ${canBuy ? "present" : "absent"} in page payload`);
  if (lowStockCount > 0) {
    const orderBtns = await page.locator('button[aria-label^="Order "]').count();
    check(canBuy ? orderBtns > 0 : orderBtns === 0, `R2-1 ${user}: Quick-PO buttons ${canBuy ? "shown" : "hidden"} (${orderBtns})`);
  }
  await page.context().close();
}

// ===== R2-2: quality + inventory KPI parity (admin) =====
const admin = await login("verifybot", { width: 1280, height: 900 }, false);
await load(admin);
const qc = (
  await q(
    `select (select count(*) from lots where qc_status='pending')::int a,
            (select count(*) from batches where qc_status in ('pending','sample_collected','testing'))::int b,
            (select count(*) from batches where qc_status='hold')::int c,
            (select count(*) from capas where status!='closed')::int d`
  )
)[0];
check((await kpiValue(admin, "Inspections pending")) === fmtQty(qc.a), `R2-2 Inspections pending == ${qc.a}`);
check((await kpiValue(admin, "Batches awaiting QC")) === fmtQty(qc.b), `R2-2 Batches awaiting QC == ${qc.b}`);
check((await kpiValue(admin, "Batches on hold")) === fmtQty(qc.c) && qc.c >= 1, `R2-2 Batches on hold == ${qc.c} (seeded 1)`);
check((await kpiValue(admin, "Open CAPAs")) === fmtQty(qc.d), `R2-2 Open CAPAs == ${qc.d}`);
check(
  (await admin.locator('a[href="/quality?tab=testing"]').count()) >= 1 && (await admin.locator('a[href="/inventory?tab=expiry"]').count()) >= 1,
  "R2-2 drill-down links point at module tabs"
);
const lowLabel = await kpiValue(admin, "Low-stock items");
if (lowStockCount >= 0) check(lowLabel === fmtQty(lowStockCount), `R2-2 Low-stock items ${lowLabel} == SQL ${lowStockCount}`);
else console.log(`INFO  low-stock SQL parity skipped (card shows ${lowLabel})`);

// ===== R2-3: production parity for every preset =====
for (const [name, p] of Object.entries(PRESETS)) {
  await load(admin, p.url);
  const exp = await expected(p.cur, p.prev);
  const rows = (await prodRows(admin)) ?? [];
  const byName = new Map(rows.map((r) => [r[0], r]));
  const problems = [];
  for (const r of exp.rows) {
    const row = byName.get(r.name);
    const tgt = exp.targets.get(r.id) ?? 0;
    const shouldShow = r.nb > 0 || tgt > 0;
    if (!shouldShow) {
      if (row) problems.push(`${r.name} shown but has no activity`);
      continue;
    }
    if (!row) {
      problems.push(`${r.name} missing`);
      continue;
    }
    if (Math.abs(num(row[2]) - r.cur) > 0.0005) problems.push(`${r.name} produced ${row[2]} != ${fmtQty(r.cur)}`);
    if (Math.abs(num(row[1]) - r.today) > 0.0005) problems.push(`${r.name} today ${row[1]} != ${fmtQty(r.today)}`);
    const want = deltaText(r.cur, r.prev);
    if (want && !row[3].includes(want)) problems.push(`${r.name} delta "${row[3]}" lacks "${want}"`);
    if (tgt > 0 ? !row[4].includes(`of ${fmtQty(tgt)}`) : !row[4].includes("no target set")) problems.push(`${r.name} target "${row[4]}" vs ${tgt}`);
    if (r.yld === null ? !row[5].includes("—") : Math.abs(parseFloat(row[5]) - r.yld) > 0.06) problems.push(`${r.name} yield "${row[5]}" vs ${r.yld}`);
  }
  check(problems.length === 0, `R2-3 ${name} (${p.cur.from}..${p.cur.to}): per-product rows match SQL${problems.length ? " — " + problems.join("; ") : ""}`);
  check((await kpiValue(admin, "Batches produced")) === fmtQty(exp.kpi.c), `R2-3 ${name}: Batches produced == ${exp.kpi.c}`);
  const labelText = await admin.locator("main p.text-xs").first().innerText();
  check(labelText.length > 0, `R2-3 ${name}: period label shown ("${labelText}")`);
  if (name === "custom") {
    check((await admin.locator("text=No production between").count()) === 1, "R2-3 custom: empty-range trend message shown");
    check((await kpiValue(admin, "Average yield")) === "—", "R2-3 custom: yield shows — when no batches");
  } else if (name !== "today") {
    check((await admin.locator("text=No production between").count()) === 0, `R2-3 ${name}: trend has data`);
  }
}

// IST boundary: today's range must include the 01:00-IST order's 7,777 target.
await load(admin, "range=today");
const tzName = (await q("select name from products where id=$1", [tzProduct]))[0].name;
const tzRow = ((await prodRows(admin)) ?? []).find((r) => r[0] === tzName);
check(!!tzRow && tzRow[4].includes("7,777"), `R2-3 IST boundary: 01:00-IST order counted under today (${tzRow?.[4]})`);

// ===== R2-4: filter UI, URL state, invalid input =====
await load(admin);
check((await admin.locator('button[aria-pressed="true"]').first().innerText()) === "This month", "R2-4 default range is This month");
await admin.getByRole("button", { name: "7 days", exact: true }).click();
await admin.waitForURL(/range=7d/);
check(true, "R2-4 clicking '7 days' sets ?range=7d");
await admin.getByRole("button", { name: "Custom", exact: true }).click();
await admin.waitForURL(/range=custom&from=\d{4}-\d{2}-\d{2}&to=/);
check((await admin.locator('input[aria-label="From date"]').count()) === 1, "R2-4 Custom reveals date inputs");
await admin.locator('input[aria-label="From date"]').fill(CUSTOM.from);
await admin.waitForURL(new RegExp(`from=${CUSTOM.from}`));
check(true, "R2-4 editing From date updates the URL");
await admin.goBack();
await admin.waitForSelector("main h2");
check(!admin.url().includes(`from=${CUSTOM.from}`), "R2-4 Back returns to the previous range");
for (const bq of ["range=bogus", "range=custom&from=2026-12-20&to=2026-12-01", "range=custom&from=2020-01-01&to=2026-12-01", "range=custom&from=nope&to=2026-12-01"]) {
  await load(admin, bq);
  check((await admin.locator('button[aria-pressed="true"]').first().innerText()) === "This month", `R2-4 invalid "${bq}" falls back to This month`);
}

// ===== R2-5: no crm.* queries for non-sales roles (viewer); positive control =====
const crmReads = async () =>
  Number((await q("select coalesce(sum(coalesce(seq_scan,0)+coalesce(idx_scan,0)),0)::bigint s from pg_stat_user_tables where schemaname='crm'"))[0].s);
const settle = () => new Promise((r) => setTimeout(r, 12000));
{
  const viewer = await login("verifyview", { width: 1280, height: 900 }, false);
  await load(viewer);
  await settle();
  const s1 = await crmReads();
  await load(viewer, "range=quarter");
  await load(viewer, "range=fy");
  await settle();
  const s2 = await crmReads();
  check(s1 === s2, `R2-5 viewer dashboard loads run no crm.* reads (${s1} -> ${s2})`);
  const c1 = await crmReads();
  await admin.goto(`${BASE}/sales`);
  await admin.waitForSelector("main");
  await settle();
  check((await crmReads()) > c1, "R2-5 control: admin /sales does move the crm counters (measurement works)");
  await viewer.context().close();
}

// ===== R2-6: layout =====
for (const [vp, mobile] of [
  [{ width: 390, height: 844 }, true],
  [{ width: 1280, height: 800 }, false],
]) {
  const page = await login("verifybot", vp, mobile);
  for (const qs of ["", "range=today", "range=fy", PRESETS.custom.url]) {
    await load(page, qs);
    const m = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }));
    check(m.sw <= vp.width && m.iw === vp.width, `R2-6 ${vp.width}px /dashboard?${qs}: no horizontal overflow (scrollWidth=${m.sw}, innerWidth=${m.iw})`);
  }
  if (mobile) {
    await load(page);
    await page.selectOption('select[aria-label="Date range"]', "7d");
    await page.waitForURL(/range=7d/);
    check(true, "R2-6 mobile: select switches range");
  }
  await page.context().close();
}
for (const user of ["verifysup", "verifyqc", "verifystore", "verifyview"]) {
  const page = await login(user, { width: 390, height: 844 }, true);
  await load(page);
  const m = await page.evaluate(() => document.documentElement.scrollWidth);
  check(m <= 390, `R2-6 ${user} 390px: no horizontal overflow (${m})`);
  await page.context().close();
}

check(bad.length === 0, `no 4xx/5xx sub-resources or console errors${bad.length ? ": " + [...new Set(bad)].slice(0, 8).join(" | ") : ""}`);

await admin.context().close();
await browser.close();
await db.end();
console.log(fails.length ? `\n${fails.length} FAILED` : "\nALL PASSED");
process.exit(fails.length ? 1 : 0);
