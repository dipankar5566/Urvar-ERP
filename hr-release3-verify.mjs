// HR redesign Release 3: reports — attendance register (totals, footer, legend, not-employed
// cells, print), employee attendance, salary register, leave summary, dues & payments,
// per-report .xlsx export, report picker. Every on-screen figure is cross-checked against
// independent SQL. Runs against a SCRATCH clone (urvar_erp_verify, admin verifybot / verify123)
// served by `next dev` on VERIFY_PORT with NEXT_DIST_DIR=.next-verify — never production.
// The clone is mutated (one over-quota leave row is inserted); use a fresh clone per run.
//   node hr-release3-verify.mjs
import { chromium } from "playwright";
import ExcelJS from "exceljs";
import pg from "pg";
import "dotenv/config";

const PORT = process.env.VERIFY_PORT ?? "3011";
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
const now = new Date();
const today = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
const thisYear = String(now.getFullYear());
const lastMonth = (() => {
  const d = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
})();
const dim = (m) => new Date(Number(m.slice(0, 4)), Number(m.slice(5)), 0).getDate();
const numOf = (t) => {
  const s = String(t).trim();
  if (s === "–" || s === "") return 0;
  return Number(s.replace(/[^0-9.\-]/g, "")) || 0;
};

const browser = await chromium.launch({ channel: "chrome", headless: true });
const badResponses = [];
const consoleBad = [];
const ctx = await browser.newContext();
const page = await ctx.newPage();
page.on("response", (r) => {
  if (r.status() >= 400 && !r.url().includes("favicon")) badResponses.push(`${r.status()} ${r.url()}`);
});
page.on("console", (m) => {
  if (m.text().includes("Base UI") || (m.type() === "error" && !m.text().includes("PlivoSDK"))) consoleBad.push(m.text());
});
await page.goto(`${BASE}/login`, { timeout: 120000 });
await page.fill("#username", "verifybot");
await page.fill("#password", "verify123");
await page.click("button[type=submit]");
await page.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 120000 });

async function open(path, ready) {
  await page.goto(`${BASE}${path}`, { timeout: 120000 });
  await page.locator(ready).first().waitFor({ timeout: 120000 });
}
const rowsOf = (section) =>
  page.locator(`table ${section} tr`).evaluateAll((trs) => trs.map((tr) => [...tr.children].map((c) => c.textContent.trim())));
const tiles = async () =>
  Object.fromEntries(
    await page.$$eval("div.rounded-lg.border.px-3.py-2", (els) => els.map((e) => [e.children[0].textContent.trim(), e.children[1].textContent.trim()]))
  );

const employeesAll = await q("select id, name, join_date from employees order by name");
const verifyUser = (await q("select id from users where username='verifybot'"))[0].id;

// ---------- S1: attendance register ----------
console.log(`\n== Attendance register ${lastMonth}`);
await open(`/hr/reports?report=register&month=${lastMonth}`, "table tbody tr");
const N = dim(lastMonth);
const head = (await rowsOf("thead"))[0];
check(head.length === 1 + N + 9 + 1, `header has name + ${N} days + 9 totals + Att % (${head.length})`);
check(/\d/.test(head[1]), `weekday initials in the day header ("${head[1]}")`);
check(["P", "½", "A", "Leave", "LWP", "WO", "H", "Un", "Unpaid"].every((h) => head.includes(h)), "total columns P ½ A Leave LWP WO H Un Unpaid present");
const reg = await rowsOf("tbody");
check(reg.length === employeesAll.length, `one row per employee (${reg.length}/${employeesAll.length})`);
check((await page.locator('[data-testid="register-legend"]').count()) === 1, "legend is shown");
check((await page.locator("tbody td.sticky").count()) === reg.length, "name column is sticky on every row");
check((await page.locator(`tbody a[href="/hr/attendance?date=${lastMonth}-01"]`).count()) === reg.length, "day cells link to /hr/attendance?date=…");

const exp = await q(
  `select e.name,
     count(*) filter (where a.status='present' and coalesce(a.shift,'full')='full') p,
     count(*) filter (where a.status='half_day' or (a.status='present' and coalesce(a.shift,'full')<>'full')) h,
     count(*) filter (where a.status='absent') ab
   from employees e left join attendance a on a.employee_id=e.id and a.date like $1 || '-%' and a.date >= e.join_date
   group by e.id, e.name`,
  [lastMonth]
);
const expByName = new Map(exp.map((r) => [r.name, r]));
let totalsOk = true;
const regUnpaid = new Map();
for (const r of reg) {
  const t = r.slice(1 + N);
  const e = expByName.get(r[0]);
  regUnpaid.set(r[0], numOf(t[8]));
  if (!e || numOf(t[0]) !== Number(e.p) || numOf(t[1]) !== Number(e.h) || numOf(t[2]) !== Number(e.ab)) {
    totalsOk = false;
    console.log(`   mismatch ${r[0]}: page P/½/A = ${t[0]}/${t[1]}/${t[2]}, sql ${e?.p}/${e?.h}/${e?.ab}`);
  }
}
check(totalsOk, "every employee's P, ½ and A totals equal an independent SQL count");
const withMarks = exp.filter((e) => Number(e.p) + Number(e.h) + Number(e.ab) > 0).length;
check(withMarks > 0, `register month has real attendance (${withMarks} employees with marks)`);

const dayExp = await q(
  `select a.date,
     count(*) filter (where a.status in ('present','half_day')) pres,
     count(*) filter (where a.status='absent') ab
   from attendance a join employees e on e.id=a.employee_id
   where a.date like $1 || '-%' and a.date >= e.join_date group by a.date`,
  [lastMonth]
);
const dayMap = new Map(dayExp.map((r) => [r.date, r]));
const foot = await rowsOf("tfoot");
let footOk = true;
for (let d = 1; d <= N; d++) {
  const e = dayMap.get(`${lastMonth}-${pad(d)}`);
  if (numOf(foot[0][d]) !== Number(e?.pres ?? 0) || numOf(foot[1][d]) !== Number(e?.ab ?? 0)) {
    footOk = false;
    console.log(`   footer day ${d}: page ${foot[0][d]}/${foot[1][d]}, sql ${e?.pres ?? 0}/${e?.ab ?? 0}`);
  }
}
check(footOk, "daily present/absent footer equals SQL for every day of the month");

const colours = await page.locator("tbody td").evaluateAll((tds) => {
  const s = new Set();
  tds.forEach((td) => td.className.split(/\s+/).forEach((c) => /^bg-/.test(c) && s.add(c)));
  return [...s];
});
check(colours.includes("bg-success/20"), `present cells coloured (${colours.join(" ")})`);

const latest = [...employeesAll].sort((a, b) => (a.join_date < b.join_date ? 1 : -1))[0];
const joinMonth = latest.join_date.slice(0, 7);
if (Number(latest.join_date.slice(8)) > 1) {
  await open(`/hr/reports?report=register&month=${joinMonth}`, "table tbody tr");
  const row = page.locator("tbody tr", { hasText: latest.name }).first();
  const before = row.locator("td").nth(1);
  const joinDay = Number(latest.join_date.slice(8));
  const joinCell = row.locator("td").nth(joinDay);
  check(((await before.getAttribute("title")) ?? "").includes("not employed"), `days before ${latest.name} joined (${latest.join_date}) are "not employed"`);
  check(!(((await joinCell.getAttribute("title")) ?? "").includes("not employed")), "the join date itself is an employed day");
  check((await before.evaluate((e) => e.className)).includes("bg-muted/40"), "not-employed cells are greyed");
} else {
  const prev = new Date(Number(joinMonth.slice(0, 4)), Number(joinMonth.slice(5)) - 2, 1);
  const prevMonth = `${prev.getFullYear()}-${pad(prev.getMonth() + 1)}`;
  await open(`/hr/reports?report=register&month=${prevMonth}`, "table tbody tr");
  const row = page.locator("tbody tr", { hasText: latest.name }).first();
  const titles = await row.locator("td").evaluateAll((tds) => tds.slice(1, -10).map((t) => t.getAttribute("title") ?? ""));
  check(titles.length > 0 && titles.every((t) => t.includes("not employed")), `every day of ${prevMonth} (before ${latest.name} joined ${latest.join_date}) is "not employed"`);
  const cls = await row.locator("td").nth(1).evaluate((e) => e.className);
  check(cls.includes("bg-muted/40"), "not-employed cells are greyed");
}

await open(`/hr/reports?report=register&month=${lastMonth}`, "table tbody tr");
await page.emulateMedia({ media: "print" });
const printInfo = await page.evaluate(() => ({
  nav: getComputedStyle(document.querySelector('nav[aria-label="Reports"]')).display,
  pageName: getComputedStyle(document.querySelector(".hr-register")).getPropertyValue("page"),
}));
check(printInfo.nav === "none", "report picker is hidden when printing");
check(printInfo.pageName === "register", `register uses the named A4-landscape page (${printInfo.pageName})`);
await page.emulateMedia({ media: "screen" });

// ---------- S2: salary register ----------
const salMonth = (await q("select work_month m from salary_payments group by 1 order by count(*) desc, work_month desc limit 1"))[0].m;
console.log(`\n== Salary register ${salMonth}`);
await open(`/hr/reports?report=salary&month=${salMonth}`, "table tbody tr");
const sal = await rowsOf("tbody");
check(sal.length === employeesAll.length, `one salary row per employee (${sal.length})`);
if (salMonth === lastMonth) {
  const agree = sal.every((r) => numOf(r[1]) === (regUnpaid.get(r[0]) ?? numOf(r[1])));
  check(agree, "salary register unpaid days match the attendance register (same month)");
}
const sf = (await rowsOf("tfoot"))[0];
const sqlSal = (await q("select coalesce(sum(net_salary),0) n, coalesce(sum(amount_paid),0) p, coalesce(sum(balance),0) b, count(*) c from salary_payments where work_month=$1", [salMonth]))[0];
console.log(`   totals row: ${JSON.stringify(sf)}`);
check(sf.some((c) => Math.abs(numOf(c) - Number(sqlSal.n)) < 1.5), `recorded net total ≈ SQL ${sqlSal.n}`);
check(sf.some((c) => Math.abs(numOf(c) - Number(sqlSal.p)) < 1.5), `paid total ≈ SQL ${sqlSal.p}`);
check(sf.some((c) => Math.abs(numOf(c) - Number(sqlSal.b)) < 1.5), `balance total ≈ SQL ${sqlSal.b}`);
const t1 = await tiles();
console.log(`   tiles: ${JSON.stringify(t1)}`);
const unrecorded = sal.filter((r) => r.includes("Not recorded")).length;
check(unrecorded === employeesAll.length - Number(sqlSal.c), `"Not recorded" shown on ${unrecorded} rows (SQL says ${employeesAll.length - Number(sqlSal.c)})`);
console.log(`   drift flags shown: ${await page.locator('[data-testid="salary-drift"]').count()}`);

// ---------- S3: leave summary ----------
console.log(`\n== Leave summary ${thisYear}`);
const over = employeesAll[0];
await q(
  "insert into leaves (employee_id, start_date, end_date, leave_type, days, notes, status, created_by) values ($1,$2,$3,'SL',13,'r3 verify over-quota','approved',$4)",
  [over.id, `${thisYear}-02-01`, `${thisYear}-02-13`, verifyUser]
);
await open(`/hr/reports?report=leaves&year=${thisYear}`, "table tbody tr");
const lhead = (await rowsOf("thead"))[0];
console.log(`   header: ${JSON.stringify(lhead)}`);
const lv = await rowsOf("tbody");
const lsql = await q(
  "select employee_id, leave_type, sum(days)::float d from leaves where status='approved' and start_date <= $1 and end_date >= $2 group by 1,2",
  [`${thisYear}-12-31`, `${thisYear}-01-01`]
);
const nameById = new Map(employeesAll.map((e) => [e.id, e.name]));
const lvExp = new Map();
for (const r of lsql) lvExp.set(`${nameById.get(r.employee_id)}|${r.leave_type}`, r.d);
let lvOk = true;
for (const r of lv) {
  lhead.forEach((h, i) => {
    if (i === 0 || i === lhead.length - 1) return;
    const code = h.match(/^(SL|ML|PL|LWP|AL|PUJ|BRV|HD)/)?.[1];
    const want = lvExp.get(`${r[0]}|${code}`) ?? 0;
    if (Math.abs(numOf(r[i].split("/")[0]) - want) > 0.001) {
      lvOk = false;
      console.log(`   ${r[0]} ${code}: page "${r[i]}" sql ${want}`);
    }
  });
}
check(lvOk, "every employee × leave-type cell equals the SQL sum of approved leave");
const grand = numOf((await rowsOf("tfoot"))[0].at(-1));
check(Math.abs(grand - lsql.reduce((s, r) => s + r.d, 0)) < 0.001, `grand total ${grand} equals SQL`);
const overCells = page.locator('td[data-over="true"]');
check((await overCells.count()) >= 1, "over-quota cell is highlighted");
check(/\/\s*12$/.test(((await overCells.first().textContent()) ?? "").trim()), `over-quota cell shows used/quota ("${(await overCells.first().textContent())?.trim()}")`);
const slBefore = lvExp.get(`${over.name}|SL`) ?? 0;
await q("update leaves set status='pending' where notes='r3 verify over-quota'");
await open(`/hr/reports?report=leaves&year=${thisYear}`, "table tbody tr");
const slCol = lhead.findIndex((h) => h.startsWith("SL"));
const row2 = (await rowsOf("tbody")).find((r) => r[0] === over.name);
check(Math.abs(numOf(row2[slCol].split("/")[0]) - (slBefore - 13)) < 0.001, "a pending leave is not counted (SL dropped by 13 when set to pending)");

// ---------- S4: employee attendance ----------
const pick = (await q(
  "select e.id, e.name, e.join_date from employees e where e.join_date <= $1 || '-01' and exists (select 1 from attendance a where a.employee_id=e.id and a.date like $1 || '-%') order by e.id limit 1",
  [lastMonth]
))[0];
console.log(`\n== Employee attendance ${pick.id} ${pick.name} ${lastMonth}`);
const from = `${lastMonth}-01`;
const to = `${lastMonth}-${pad(N)}`;
await open(`/hr/reports?report=employee&employee=${pick.id}&from=${from}&to=${to}`, "table tbody tr");
check((await rowsOf("tbody")).length === N, `one row per day (${N})`);
const et = await tiles();
console.log(`   tiles: ${JSON.stringify(et)}`);
const eSql = (await q(
  `select count(*) filter (where status='present' and coalesce(shift,'full')='full') p,
          count(*) filter (where status='half_day' or (status='present' and coalesce(shift,'full')<>'full')) h,
          count(*) filter (where status='absent') ab
   from attendance where employee_id=$1 and date between $2 and $3`,
  [pick.id, from, to]
))[0];
check(numOf(et["Present"]) === Number(eSql.p), `Present ${et["Present"]} = SQL ${eSql.p}`);
check(numOf(et["Half days"]) === Number(eSql.h), `Half days ${et["Half days"]} = SQL ${eSql.h}`);
check(numOf(et["Absent"]) === Number(eSql.ab), `Absent ${et["Absent"]} = SQL ${eSql.ab}`);
const regRow = reg.find((r) => r[0] === pick.name);
check(numOf(et["Unpaid days"]) === numOf(regRow[1 + N + 8]), `unpaid days ${et["Unpaid days"]} match the register (${regRow[1 + N + 8]})`);
const xFrom = `${lastMonth}-${pad(N - 4)}`;
const xTo = `${today.slice(0, 7)}-05`;
await open(`/hr/reports?report=employee&employee=${pick.id}&from=${xFrom}&to=${xTo}`, "table tbody tr");
check((await rowsOf("tbody")).length === 10, "cross-month range lists 10 days");
await open(`/hr/reports?report=employee`, "#report-employee");
const current = await page.inputValue("#report-employee");
const other = employeesAll.find((e) => e.id !== current);
await page.selectOption("#report-employee", other.id);
await page.waitForURL((u) => u.searchParams.get("employee") === other.id, { timeout: 60000 });
check(true, "employee select writes ?employee= to the URL");

// ---------- S5: dues & payments ----------
console.log("\n== Dues & payments");
await open(`/hr/reports?report=dues&from=2000-01-01&to=${today}`, "table");
const dt = await tiles();
console.log(`   tiles: ${JSON.stringify(dt)}`);
const dsql = (await q(
  `select count(*) c,
     count(*) filter (where due_date is null or due_date >= $1) c0,
     coalesce(sum(balance) filter (where due_date is null or due_date >= $1),0) a0,
     count(*) filter (where due_date < $1 and ($1::date - due_date::date) between 1 and 7) c1,
     coalesce(sum(balance) filter (where due_date < $1 and ($1::date - due_date::date) between 1 and 7),0) a1,
     count(*) filter (where due_date < $1 and ($1::date - due_date::date) between 8 and 30) c2,
     coalesce(sum(balance) filter (where due_date < $1 and ($1::date - due_date::date) between 8 and 30),0) a2,
     count(*) filter (where due_date < $1 and ($1::date - due_date::date) > 30) c3,
     coalesce(sum(balance) filter (where due_date < $1 and ($1::date - due_date::date) > 30),0) a3
   from salary_payments where balance > 0.004`,
  [today]
))[0];
const sums = [dsql.a0, dsql.a1, dsql.a2, dsql.a3].map(Number);
const tileVals = Object.values(dt).map(numOf);
for (const [i, a] of sums.entries()) {
  check(a === 0 || tileVals.some((v) => Math.abs(v - a) < 1.5), `age bucket ${i} amount ${a} shown on a tile`);
}
const dueRows = await rowsOf("tbody");
check(dueRows.length >= Number(dsql.c), `outstanding table lists ${Number(dsql.c)} balances (rows ${dueRows.length})`);
const modeSql = (await q(
  "select coalesce(sum(amount),0) a, count(*) c from salary_payment_instalments where voided_at is null and paid_date between '2000-01-01' and $1",
  [today]
))[0];
const payFoot = (await rowsOf("tfoot")).at(-1);
console.log(`   payments footer: ${JSON.stringify(payFoot)}`);
check(payFoot.some((c) => numOf(c) === Number(modeSql.c)) && payFoot.some((c) => Math.abs(numOf(c) - Number(modeSql.a)) < 1.5), `payments made ${modeSql.c} / ${modeSql.a} match SQL`);
const narrow = `${today.slice(0, 7)}-01`;
await open(`/hr/reports?report=dues&from=${narrow}&to=${today}`, "table");
const m2 = (await q("select coalesce(sum(amount),0) a from salary_payment_instalments where voided_at is null and paid_date between $1 and $2", [narrow, today]))[0];
const f2 = (await rowsOf("tfoot")).at(-1);
check(f2.some((c) => Math.abs(numOf(c) - Number(m2.a)) < 1.5), `date-range filter total matches SQL ${m2.a}`);

// ---------- S6: picker ----------
console.log("\n== Picker");
await open(`/hr/reports`, "table tbody tr");
check((await page.locator('nav[aria-label="Reports"] a').count()) === 5, "five reports in the picker");
check(((await page.locator('nav[aria-label="Reports"] a[aria-current="page"]').textContent()) ?? "").includes("Attendance register"), "bare /hr/reports defaults to the attendance register");
await page.locator('nav[aria-label="Reports"] a', { hasText: "Salary register" }).click();
await page.waitForURL(/report=salary/, { timeout: 60000 });
await page.locator("table").first().waitFor({ timeout: 60000 });
check(true, "picker switches to the salary register");
await page.locator('nav[aria-label="Reports"] a', { hasText: "Attendance register" }).click();
await page.waitForURL(/report=register/, { timeout: 60000 });
await page.waitForSelector("#report-month");
await page.fill("#report-month", "2026-03");
await page.waitForURL((u) => u.searchParams.get("month") === "2026-03", { timeout: 60000 });
check(page.url().includes("report=register"), "month picker writes ?month= and the report param survives");

// ---------- S7: .xlsx exports ----------
console.log("\n== Exports");
async function xlsxOf(path) {
  const res = await ctx.request.get(`${BASE}${path}`);
  const ok = res.status() === 200 && (res.headers()["content-type"] ?? "").includes("spreadsheetml");
  if (!ok) return { ok, status: res.status(), wb: null, cd: "" };
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(await res.body());
  return { ok, status: 200, wb, cd: res.headers()["content-disposition"] ?? "" };
}
const legacy = await xlsxOf(`/api/hr/export?month=${lastMonth}`);
check(legacy.ok && legacy.wb.worksheets.length === 2, "legacy ?month= export still returns the two-sheet workbook");
const att = legacy.wb?.worksheets[0];
const attHeader = (att?.getRow(1).values ?? []).slice(1).map(String);
check(attHeader.some((h) => h.startsWith("Unpaid")) && attHeader.some((h) => h.startsWith("Att")), `attendance sheet gained the total columns (${attHeader.slice(-4).join(" | ")})`);
let legend = false;
att?.eachRow((r) => r.eachCell((c) => { if (String(c.value).startsWith("Legend")) legend = true; }));
check(legend, "attendance sheet carries a legend");

const rep = await xlsxOf(`/api/hr/export?report=register&month=${lastMonth}`);
check(rep.ok && rep.wb.worksheets.length === 1 && rep.cd.includes(`hr-attendance-register-${lastMonth}`), "report=register downloads a register workbook");
const sx = await xlsxOf(`/api/hr/export?report=salary&month=${salMonth}`);
check(sx.ok && sx.cd.includes(`hr-salary-register-${salMonth}`), "report=salary downloads");
const lx = await xlsxOf(`/api/hr/export?report=leaves&year=${thisYear}`);
check(lx.ok && lx.cd.includes(`hr-leave-summary-${thisYear}`), "report=leaves downloads");
const ex = await xlsxOf(`/api/hr/export?report=employee&employee=${pick.id}&from=${from}&to=${to}`);
check(ex.ok && ex.wb.worksheets[0].rowCount >= N + 1, `report=employee lists ${N} days (rows ${ex.wb?.worksheets[0].rowCount})`);
const dx = await xlsxOf(`/api/hr/export?report=dues&from=2000-01-01&to=${today}`);
check(dx.ok && dx.wb.worksheets.length >= 2, `report=dues has ${dx.wb?.worksheets.map((w) => w.name).join(" + ")}`);
const bad = await ctx.request.get(`${BASE}/api/hr/export?report=nope`);
check(bad.status() === 400, `unknown report → ${bad.status()}`);
const noMonth = await ctx.request.get(`${BASE}/api/hr/export`);
check(noMonth.status() === 400, `no report and no month → ${noMonth.status()}`);
const anonCtx = await browser.newContext();
const anon = await anonCtx.request.get(`${BASE}/api/hr/export?report=register`, { maxRedirects: 0 });
check(anon.status() !== 200, `anonymous export refused (${anon.status()})`);

// ---------- hygiene ----------
const nonExportBad = badResponses.filter((b) => !/\/api\/hr\/export/.test(b));
check(nonExportBad.length === 0, `no 4xx/5xx sub-resources while browsing${nonExportBad.length ? ": " + nonExportBad.slice(0, 3).join(" | ") : ""}`);
check(consoleBad.length === 0, `no console errors / Base UI warnings${consoleBad.length ? ": " + consoleBad[0].slice(0, 120) : ""}`);

await q("delete from leaves where notes='r3 verify over-quota'");
await browser.close();
await db.end();
console.log(fails.length ? `\n${fails.length} FAILURE(S):\n - ${fails.join("\n - ")}` : "\nALL PASS");
process.exit(fails.length ? 1 : 0);
