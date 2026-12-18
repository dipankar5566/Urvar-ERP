// HR redesign Release 1: instalment payments, Pay balance, void, record
// salary, the new /hr sub-pages. Runs against a SCRATCH clone of the DB
// (urvar_erp_verify, migration 0013 + scripts/hr-backfill-instalments.mjs
// applied, admin verifybot / verify123) served by `next dev` on VERIFY_PORT
// with NEXT_DIST_DIR=.next-verify — never production. Fresh clone per run.
//   node hr-release1-verify.mjs
import { chromium } from "playwright";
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
const isoDate = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const payment = async (id) => (await q("select * from salary_payments where id=$1", [id]))[0];
const liveInstalments = async (id) => q("select * from salary_payment_instalments where payment_id=$1 and voided_at is null order by id", [id]);

// ---- Fixtures (from the clone's real data) ----
// A real partial payment that the old UI could never settle.
const target = (
  await q(
    "select sp.id, e.name, sp.employee_id, sp.work_month, sp.balance, sp.amount_paid from salary_payments sp join employees e on e.id=sp.employee_id where sp.balance > 0 order by sp.id limit 1 offset 1"
  )
)[0];
// An employee-month with no salary record yet (completed month, already joined).
const lastMonth = (() => {
  const d = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
})();
const unrecorded = (
  await q(
    "select e.id, e.name from employees e where e.join_date <= $1 || '-28' and not exists (select 1 from salary_payments sp where sp.employee_id=e.id and sp.work_month=$1) and exists (select 1 from attendance a where a.employee_id=e.id and a.date like $1 || '%') order by e.id limit 1",
    [lastMonth]
  )
)[0];
console.log(`target payment #${target.id} ${target.name} ${target.work_month} balance ${target.balance}; unrecorded ${unrecorded?.name} ${lastMonth}`);

const browser = await chromium.launch({ channel: "chrome", headless: true });
const badResponses = [];
const consoleBad = [];
const ctx = await browser.newContext();
const page = await ctx.newPage();
page.on("response", (r) => {
  if (r.status() >= 400 && !r.url().includes("favicon")) badResponses.push(`${r.status()} ${r.url()}`);
});
page.on("console", (m) => {
  // PlivoSDK logs token errors in headless Chrome on every page (app-shell calling bar) — unrelated noise.
  if (m.text().includes("Base UI") || (m.type() === "error" && !m.text().includes("PlivoSDK"))) consoleBad.push(m.text());
});
await page.goto(`${BASE}/login`);
await page.fill("#username", "verifybot");
await page.fill("#password", "verify123");
await page.click("button[type=submit]");
await page.waitForURL((u) => !u.pathname.startsWith("/login"));

const dialog = () => page.locator("[data-slot=dialog-content]");
async function waitDialogGone() {
  await dialog().first().waitFor({ state: "detached", timeout: 15000 });
}

// ---- S1: overview + legacy redirect ----
await page.goto(`${BASE}/hr`);
const dues = (await q("select coalesce(sum(balance),0)::float s from salary_payments where balance > 0"))[0].s;
check(await page.getByText("Salary owed").isVisible(), "overview renders Salary owed KPI");
check((await page.locator("body").innerText()).includes(dues.toLocaleString("en-IN")), `overview shows dues ${dues}`);
await page.goto(`${BASE}/hr?tab=payroll`);
check(new URL(page.url()).pathname === "/hr/payments", "legacy /hr?tab=payroll redirects to /hr/payments");

// ---- S2: partial Pay balance from Outstanding ----
const firstPart = Math.floor(target.balance / 2);
await page.goto(`${BASE}/hr/payments`);
const outRow = page.locator("tr", { hasText: target.name }).filter({ hasText: target.work_month }).first();
await outRow.locator("button", { hasText: "Pay balance" }).click();
await dialog().waitFor();
await page.waitForFunction((v) => document.querySelector("#pb-amount")?.value === String(v), target.balance);
check(true, "Pay balance dialog prefilled with full balance");
await page.fill("#pb-amount", String(firstPart));
await page.selectOption("#pb-mode", "upi");
await page.fill("#pb-ref", "UTR-VERIFY-1");
await dialog().getByRole("button", { name: "Save payment" }).click();
await waitDialogGone();
let p = await payment(target.id);
let inst = await liveInstalments(target.id);
check(inst.length === 2 && inst[1].amount === firstPart && inst[1].mode === "upi" && inst[1].reference === "UTR-VERIFY-1", `instalment of ${firstPart} (upi, ref) recorded`);
check(Math.abs(p.amount_paid - (target.amount_paid + firstPart)) < 0.01 && Math.abs(p.balance - (target.balance - firstPart)) < 0.01, `totals refreshed: paid ${p.amount_paid}, balance ${p.balance}`);
check(p.payment_type === "partial" && !!p.due_date, "still partial with a due date");
check((await q("select count(*)::int n from audit_log where action='hr.pay_salary_balance'"))[0].n === 1, "audit hr.pay_salary_balance written");

// ---- S3: over-payment refused server-side ----
await page.goto(`${BASE}/hr/employees/${target.employee_id}?tab=payments`);
const empRow = page.locator("tr", { hasText: target.work_month }).first();
await empRow.locator("button", { hasText: "Pay balance" }).click();
await dialog().waitFor();
await page.waitForFunction((v) => document.querySelector("#pb-amount")?.value === String(v), p.balance);
await page.evaluate(() => document.querySelector("#pb-amount").removeAttribute("max"));
await page.fill("#pb-amount", String(p.balance + 500));
await dialog().getByRole("button", { name: "Save payment" }).click();
await page.getByText("more than the balance owed").first().waitFor({ timeout: 10000 });
check((await liveInstalments(target.id)).length === 2, "over-payment rejected, no instalment written");

// ---- S4: settle the rest from the employee page ----
await page.fill("#pb-amount", String(p.balance));
await dialog().getByRole("button", { name: "Save payment" }).click();
await waitDialogGone();
p = await payment(target.id);
check(p.balance === 0 && p.payment_type === "full" && p.due_date === null, "balance cleared: full, due date cleared");
await page.reload();
check(await page.locator("tr", { hasText: target.work_month }).first().getByText("Paid", { exact: true }).isVisible(), "employee page shows Paid after reload");

// ---- S5: void the last instalment from the payment history ----
inst = await liveInstalments(target.id);
const last = inst[inst.length - 1];
await page.goto(`${BASE}/hr/payments?emp=${target.employee_id}`);
await page.locator(`button[aria-label^="Void payment of ${last.amount} "]`).first().click();
await dialog().waitFor();
await page.fill(`#void-reason-${last.id}`, "Entered twice by mistake");
await dialog().getByRole("button", { name: "Void payment" }).click();
await waitDialogGone();
p = await payment(target.id);
const voided = (await q("select * from salary_payment_instalments where id=$1", [last.id]))[0];
check(!!voided.voided_at && voided.void_reason === "Entered twice by mistake", "instalment voided with reason (row kept)");
check(Math.abs(p.balance - last.amount) < 0.01 && p.payment_type === "partial" && !!p.due_date, `balance back to ${last.amount}, partial again with due date`);
await page.reload();
check((await page.locator("td.line-through", { hasText: last.paid_date }).count()) > 0, "voided row shows struck through");

// ---- S6: record last month's salary with nothing paid, then pay it ----
if (unrecorded) {
  await page.goto(`${BASE}/hr/payments?month=${lastMonth}`);
  const row = () => page.locator("tr", { hasText: unrecorded.name }).first();
  await row().locator("button", { hasText: /^Record$/ }).click();
  await dialog().waitFor();
  const shownNet = await page.inputValue("#rs-amount");
  await page.fill("#rs-phone", "150");
  await page.waitForFunction((v) => document.querySelector("#rs-amount")?.value === String(Number(v) + 150), shownNet, { timeout: 10000 });
  check(true, "phone recharge re-previews net (+150)");
  await page.fill("#rs-amount", "0");
  await dialog().getByRole("button", { name: "Record salary" }).click();
  await waitDialogGone();
  const rec = (await q("select * from salary_payments where employee_id=$1 and work_month=$2", [unrecorded.id, lastMonth]))[0];
  check(!!rec && rec.amount_paid === 0 && rec.balance === rec.net_salary && rec.net_salary === Number(shownNet) + 150, `salary recorded server-side: net ${rec?.net_salary}, nothing paid`);
  const due = isoDate(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 3));
  check(rec?.due_date === due, `due date = today + 3 (${rec?.due_date})`);
  check((await liveInstalments(rec.id)).length === 0, "no instalment for an amount of 0");

  await page.reload();
  check((await row().locator("button", { hasText: /^Record$/ }).count()) === 0, "Record button gone once the month is recorded");

  await row().locator("button", { hasText: "Pay balance" }).click();
  await dialog().waitFor();
  await page.waitForFunction((v) => document.querySelector("#pb-amount")?.value === String(v), rec.balance);
  await dialog().getByRole("button", { name: "Save payment" }).click();
  await waitDialogGone();
  const rec2 = await payment(rec.id);
  check(rec2.payment_type === "full" && rec2.balance === 0 && rec2.amount_paid === rec.net_salary, "new month paid in full via Pay balance");

  await page.goto(`${BASE}/hr/payments/${rec.id}/payslip`);
  const slip = await page.locator("body").innerText();
  check(slip.includes(unrecorded.id) && slip.includes("Total paid") && slip.includes("Paid in full"), "payslip shows employee ID, instalments, Paid in full");
} else {
  check(false, `no unrecorded employee-month found for ${lastMonth}`);
}

// ---- S7: future paid date refused ----
const t2 = (
  await q("select sp.id, sp.balance, e.name, sp.work_month from salary_payments sp join employees e on e.id=sp.employee_id where sp.balance > 0 order by sp.id limit 1")
)[0];
if (t2) {
  await page.goto(`${BASE}/hr/payments`);
  await page.locator("tr", { hasText: t2.name }).filter({ hasText: t2.work_month }).first().locator("button", { hasText: "Pay balance" }).click();
  await dialog().waitFor();
  await page.evaluate(() => document.querySelector("#pb-date").removeAttribute("max"));
  await page.fill("#pb-date", "2099-01-01");
  await dialog().getByRole("button", { name: "Save payment" }).click();
  await page.getByText("cannot be in the future").first().waitFor({ timeout: 10000 });
  check((await q("select count(*)::int n from salary_payment_instalments where paid_date='2099-01-01'"))[0].n === 0, "future paid date rejected");
  await page.keyboard.press("Escape");
}

// ---- S8: every sub-page renders; settings save ----
for (const path of [
  "/hr/employees",
  `/hr/employees/${target.employee_id}`,
  `/hr/employees/${target.employee_id}?tab=attendance&month=${lastMonth}`,
  `/hr/employees/${target.employee_id}?tab=leaves`,
  `/hr/attendance?date=${lastMonth}-10`,
  "/hr/leaves",
  `/hr/reports?month=${lastMonth}`,
  "/hr/settings",
  "/dashboard",
]) {
  const res = await page.goto(`${BASE}${path}`);
  check(res.status() === 200 && !(await page.getByText("Application error").count()), `renders ${path}`);
}
await page.goto(`${BASE}/hr/attendance?date=${lastMonth}-10`);
const marked = (await q("select count(*)::int n from attendance where date=$1", [`${lastMonth}-10`]))[0].n;
const shownMarked = await page.locator("tbody tr").filter({ hasNotText: "Not marked" }).filter({ hasNotText: "Not yet joined" }).count();
check(shownMarked >= marked, `attendance for ${lastMonth}-10 loads server-side (${marked} marked in DB, ${shownMarked} shown with a status)`);
await page.goto(`${BASE}/hr/settings`);
await page.fill("#s-due", "5");
await page.getByRole("button", { name: "Save", exact: true }).click();
await page.waitForTimeout(2000);
check((await q("select balance_due_days from hr_settings"))[0].balance_due_days === 5, "settings saved balance_due_days = 5");

const contract = await page.goto(`${BASE}/hr/${target.employee_id}/contract`);
check(contract.status() === 200, "contract route still works");

const xlsx = await page.request.get(`${BASE}/api/hr/export?month=${lastMonth}`);
check(xlsx.status() === 200 && (xlsx.headers()["content-type"] ?? "").includes("spreadsheetml"), "xlsx export downloads");

check(badResponses.length === 0, `no 4xx/5xx responses${badResponses.length ? ": " + badResponses.join(", ") : ""}`);
check(consoleBad.length === 0, `no console errors / Base UI warnings${consoleBad.length ? ": " + consoleBad.slice(0, 3).join(" | ") : ""}`);

await browser.close();
await db.end();
console.log(fails.length ? `\n${fails.length} FAILED` : "\nALL PASS");
process.exit(fails.length ? 1 : 0);
