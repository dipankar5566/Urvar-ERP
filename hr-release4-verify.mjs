// HR redesign Release 4: attendance (highlight, bulk mark, note, clear), leaves (add/edit/
// approve/reject, auto days, quota hint, overlap guard), holidays (year filter, edit),
// employee exit (status + exit date: list badge/filter, attendance, payroll proration, headcount).
// Every outcome is cross-checked against Postgres. Runs against a SCRATCH clone
// (urvar_erp_verify, admin verifybot / verify123) served by `next dev` on VERIFY_PORT with
// NEXT_DIST_DIR=.next-verify — never production. The clone is mutated; use a fresh one per run.
//   node hr-release4-verify.mjs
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
const iso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const now = new Date();
const today = iso(now);
const tomorrow = iso(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1));
const thisYear = String(now.getFullYear());
const lastMonth = (() => {
  const d = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
})();
const lastMonthDays = new Date(Number(lastMonth.slice(0, 4)), Number(lastMonth.slice(5)), 0).getDate();
const lastMonthDay = (n) => `${lastMonth}-${pad(n)}`;

async function until(fn, ms = 20000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return true;
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}

// Deterministic start: nobody marked or on leave today, no leave in the window the test uses.
await db.query("delete from attendance where date = $1", [today]);
await db.query("delete from leaves where end_date >= $1", [`${thisYear}-12-01`]);
await db.query("delete from holidays where date like $1", [`${Number(thisYear) + 1}-%`]);

const browser = await chromium.launch({ channel: "chrome", headless: true });
const badResponses = [];
const consoleBad = [];
const ctx = await browser.newContext();
const page = await ctx.newPage();
page.on("response", (r) => {
  if (r.status() >= 400 && !r.url().includes("favicon")) badResponses.push(`${r.status()} ${r.url()}`);
});
page.on("console", (m) => {
  if (m.text().includes("Base UI") || (m.type() === "error" && !m.text().includes("PlivoSDK"))) consoleBad.push(page.url().replace(BASE,"") + " :: " + m.text().slice(0,90));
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
const dialog = () => page.getByRole("dialog");
const rowFor = (id) => page.locator(`li[data-employee="${id}"]`);
const pressed = async (id, name) => (await rowFor(id).getByRole("button", { name, exact: true }).getAttribute("aria-pressed")) === "true";

// ---------- S1: attendance ----------
console.log(`\n== Attendance ${today}`);
await open("/hr/attendance", "li[data-employee]");
const eligible = await q("select id from employees where join_date <= $1 and (exit_date is null or exit_date >= $1) and (weekly_off is null or weekly_off <> $2) order by id", [
  today,
  now.toLocaleDateString("en-US", { weekday: "long" }),
]);
const listed = await page.locator("li[data-employee]").count();
check(listed === eligible.length, `attendance lists every non-exited employee (${listed} of ${eligible.length})`);
const bulkBtn = page.getByRole("button", { name: /Mark all unmarked as Present/ });
const bulkText = await bulkBtn.textContent();
const bulkN = Number(/\((\d+)\)/.exec(bulkText)?.[1]);
check(bulkN === eligible.length, `bulk button counts the unmarked (${bulkText})`);
await bulkBtn.click();
check(await until(async () => Number((await q("select count(*)::int c from attendance where date=$1", [today]))[0].c) === bulkN), "bulk mark inserted one row per unmarked employee");
const bulkRows = await q("select status, shift from attendance where date=$1", [today]);
check(bulkRows.every((r) => r.status === "present" && r.shift === "full"), "bulk rows are present / full day");
check((await q("select count(*)::int c from audit_log where action='hr.mark_attendance_bulk'"))[0].c === 1, "bulk mark wrote ONE audit row");
await page.reload();
await page.locator("li[data-employee]").first().waitFor();
check(await pressed("EMP002", "Full"), "Full is highlighted after the bulk mark");
check((await bulkBtn.count()) === 0, "bulk button disappears when everyone is marked");

await rowFor("EMP002").getByRole("button", { name: "Absent", exact: true }).click();
check(await until(async () => (await q("select status from attendance where employee_id='EMP002' and date=$1", [today]))[0]?.status === "absent"), "Absent saved");
check(await until(() => pressed("EMP002", "Absent")), "Absent highlighted");
check(!(await pressed("EMP002", "Full")), "Full no longer highlighted");
await rowFor("EMP002").getByLabel("Note for Poltu Dolui").fill("came late");
await rowFor("EMP002").getByRole("button", { name: "Morning", exact: true }).click();
check(
  await until(async () => {
    const r = (await q("select status, shift, notes from attendance where employee_id='EMP002' and date=$1", [today]))[0];
    return r?.status === "present" && r.shift === "morning" && r.notes === "came late";
  }),
  "Morning shift saved with the note"
);
check((await q("select count(*)::int c from attendance where employee_id='EMP002' and date=$1", [today]))[0].c === 1, "re-marking updates the one row (no duplicate)");
await rowFor("EMP002").getByRole("button", { name: "Clear mark" }).click();
check(await until(async () => (await q("select count(*)::int c from attendance where employee_id='EMP002' and date=$1", [today]))[0].c === 0), "Clear mark deleted the row");
check((await q("select count(*)::int c from audit_log where action='hr.clear_attendance'"))[0].c === 1, "clear wrote an audit row");
check(await until(async () => (await rowFor("EMP002").getByRole("button", { name: "Clear mark" }).count()) === 0), "Clear mark button gone once cleared");

await open(`/hr/attendance?date=${tomorrow}`, "#att-date");
check((await page.locator("#att-date").inputValue()) === today, "a future ?date= falls back to today");
const dayBeforeJoin = "2026-08-31";
await open(`/hr/attendance?date=${dayBeforeJoin}`, "li[data-employee]");
check(/Not yet joined/.test(await rowFor("EMP005").innerText()), "employee shows Not yet joined before their join date");
check((await rowFor("EMP005").getByRole("button", { name: "Full", exact: true }).count()) === 0, "no mark buttons before the join date");

// ---------- S2: leaves ----------
console.log("\n== Leaves");
async function openLeaveDialog(label) {
  await page.getByRole("button", { name: label }).first().click();
  await dialog().waitFor();
}
async function saveDialog() {
  await dialog().getByRole("button", { name: "Save", exact: true }).click();
}
await open("/hr/leaves", "text=Leaves");
await openLeaveDialog(/Add Leave/);
await page.selectOption("#l-employee", "EMP003");
await page.fill("#l-start", `${thisYear}-12-21`);
await page.fill("#l-end", `${thisYear}-12-23`);
await page.selectOption("#l-type", "SL");
check((await page.locator("#l-days").inputValue()) === "3", "days auto-fill to 3 for a 3-day range");
await page.locator("[data-testid=leave-balance]").waitFor();
const balText = await page.locator("[data-testid=leave-balance]").innerText();
const used = Number((await q("select coalesce(sum(days),0)::float s from leaves where employee_id='EMP003' and leave_type='SL' and status='approved' and start_date like $1", [`${thisYear}-%`]))[0].s);
check(new RegExp(`${used} of 12 used`).test(balText) && /left after this leave/.test(balText), `quota hint shows ${used} of 12 used (${balText})`);
await page.selectOption("#l-status", "pending");
await saveDialog();
check(await until(async () => (await q("select count(*)::int c from leaves where employee_id='EMP003' and start_date=$1", [`${thisYear}-12-21`]))[0].c === 1), "pending leave saved");
let lv = (await q("select id, days, status from leaves where employee_id='EMP003' and start_date=$1", [`${thisYear}-12-21`]))[0];
check(lv.status === "pending" && Number(lv.days) === 3, "stored as pending, 3 days");

// Half day: auto 0.5, overridable days
await page.reload();
await openLeaveDialog(/Add Leave/);
await page.selectOption("#l-employee", "EMP002");
await page.fill("#l-start", `${thisYear}-12-22`);
await page.fill("#l-end", `${thisYear}-12-22`);
await page.selectOption("#l-type", "HD");
check((await page.locator("#l-days").inputValue()) === "0.5", "Half Day auto-fills 0.5");
await page.selectOption("#l-status", "pending");
await saveDialog();
check(await until(async () => (await q("select count(*)::int c from leaves where employee_id='EMP002' and start_date=$1", [`${thisYear}-12-22`]))[0].c === 1), "half-day leave saved");

// Approve / reject
await page.reload();
await page.getByRole("button", { name: "Approve leave for KaliCharan Bagdi" }).click();
check(await until(async () => (await q("select status from leaves where id=$1", [lv.id]))[0].status === "approved"), "Approve flips pending → approved");
check((await q("select count(*)::int c from audit_log where action='hr.approve_leave'"))[0].c === 1, "approve audited");
await page.reload();
await page.getByRole("button", { name: "Reject leave for Poltu Dolui" }).click();
check(await until(async () => (await q("select status from leaves where employee_id='EMP002' and start_date=$1", [`${thisYear}-12-22`]))[0].status === "rejected"), "Reject flips pending → rejected");
check((await q("select count(*)::int c from audit_log where action='hr.reject_leave'"))[0].c === 1, "reject audited");

// Overlap guard: EMP003 already has Dec 21-23
await page.reload();
await openLeaveDialog(/Add Leave/);
await page.selectOption("#l-employee", "EMP003");
await page.fill("#l-start", `${thisYear}-12-22`);
await page.fill("#l-end", `${thisYear}-12-22`);
await page.selectOption("#l-type", "PL");
await page.locator("[data-testid=leave-overlap]").waitFor();
check(true, "overlap warning shown");
await saveDialog();
await page.waitForTimeout(1500);
check((await q("select count(*)::int c from leaves where employee_id='EMP003' and start_date=$1", [`${thisYear}-12-22`]))[0].c === 0, "overlapping leave refused without 'Save anyway'");
await dialog().getByLabel("Save anyway (keep both)").check();
await saveDialog();
check(await until(async () => (await q("select count(*)::int c from leaves where employee_id='EMP003' and start_date=$1", [`${thisYear}-12-22`]))[0].c === 1), "overlap saved after 'Save anyway'");

// Edit: override days on the first leave
await page.reload();
await page.locator("tr", { hasText: `${thisYear}-12-21 → ${thisYear}-12-23` }).locator('button[aria-label="Edit leave for KaliCharan Bagdi"]').click();
await dialog().waitFor();
check((await page.locator("#l-employee").inputValue()) === "EMP003" && (await page.locator("#l-days").inputValue()) === "3", "edit dialog is pre-filled");
await dialog().getByTestId("leave-overlap").waitFor();
check(true, "edit shows the overlap with the Dec 22 leave");
await dialog().getByLabel("Save anyway (keep both)").check();
await page.fill("#l-days", "2");
await page.fill("#l-notes", "two days actually");
await saveDialog();
check(await until(async () => Number((await q("select days from leaves where id=$1", [lv.id]))[0].days) === 2), "edit overrides days to 2");
lv = (await q("select status, notes from leaves where id=$1", [lv.id]))[0];
check(lv.status === "approved" && lv.notes === "two days actually", "edit keeps status, saves notes");
check((await q("select count(*)::int c from leaves where employee_id='EMP003' and start_date=$1", [`${thisYear}-12-21`]))[0].c === 1, "edit did not create a duplicate");

// ---------- S3: holidays ----------
console.log("\n== Holidays");
await open(`/hr/leaves?year=${thisYear}`, "#holiday-year");
const inYear = (await q("select count(*)::int c from holidays where date like $1", [`${thisYear}-%`]))[0].c;
const total = (await q("select count(*)::int c from holidays"))[0].c;
const holidayRows = () => page.locator("table").filter({ hasText: "Name" }).last().locator("tbody tr");
check((await holidayRows().count()) === inYear, `year filter shows ${inYear} holidays for ${thisYear}`);
await page.selectOption("#holiday-year", "all");
await page.waitForURL(/year=all/);
await page.waitForTimeout(800);
check((await holidayRows().count()) === total, `All years shows ${total} holidays`);
const nextYear = String(Number(thisYear) + 1);
await page.locator("button", { hasText: "Add Holiday" }).click();
await dialog().waitFor();
await dialog().locator('input[name="date"]').fill(`${nextYear}-01-26`);
await dialog().locator('input[name="name"]').fill("Republic Day");
await saveDialog();
check(await until(async () => (await q("select count(*)::int c from holidays where date=$1", [`${nextYear}-01-26`]))[0].c === 1), "holiday added");
await open(`/hr/leaves?year=${nextYear}`, "#holiday-year");
check((await holidayRows().count()) === 1, `${nextYear} filter shows only the new holiday`);
await page.locator('button[aria-label="Edit Republic Day"]').click();
await dialog().waitFor();
await dialog().locator('input[name="name"]').fill("Republic Day (edited)");
await saveDialog();
check(await until(async () => (await q("select name from holidays where date=$1", [`${nextYear}-01-26`]))[0]?.name === "Republic Day (edited)"), "holiday edit saved");
check((await q("select count(*)::int c from holidays where date=$1", [`${nextYear}-01-26`]))[0].c === 1, "edit did not duplicate the holiday");
check((await q("select count(*)::int c from audit_log where action='hr.update_holiday'"))[0].c === 1, "holiday edit audited");

// ---------- S4: employee exit ----------
console.log("\n== Employee exit");
const exitDay = lastMonthDay(10);
const headBefore = (await q("select count(*)::int c from employees where exit_date is null or exit_date >= $1", [today]))[0].c;
await open("/hr/employees/EMP005", "text=Edit");
async function editEmployee(status, exitDate) {
  await page.getByRole("button", { name: "Edit" }).first().click();
  await dialog().waitFor();
  await page.selectOption("#e-status", status);
  await page.fill("#e-exit", exitDate);
  await saveDialog();
}
await editEmployee("exited", "");
await page.waitForTimeout(1500);
check((await q("select status from employees where id='EMP005'"))[0].status === "active", "exited without an exit date is refused");
await page.keyboard.press("Escape");
await page.reload();
await editEmployee("exited", "2026-08-01");
await page.waitForTimeout(1500);
check((await q("select status from employees where id='EMP005'"))[0].status === "active", "exit date before the join date is refused");
await page.keyboard.press("Escape");
await page.reload();
await editEmployee("exited", exitDay);
check(await until(async () => (await q("select status, exit_date from employees where id='EMP005'"))[0].exit_date === exitDay), "exit saved");
check((await q("select status from employees where id='EMP005'"))[0].status === "exited", "status is exited");

await open("/hr/employees", "table tbody tr");
check(/Exited/.test(await page.locator("tr", { hasText: "Swadhin Bagdi" }).innerText()), "list shows the Exited badge");
await page.selectOption("#emp-status", "exited");
check((await page.locator("tbody tr").count()) === 1, "Exited filter shows 1 employee");
await page.selectOption("#emp-status", "active");
check((await page.locator("tbody tr").count()) === 4, "Active filter shows 4 employees");

await open("/hr/attendance", "li[data-employee]");
check((await rowFor("EMP005").count()) === 0, "exited employee is gone from today's attendance");
await open(`/hr/attendance?date=${lastMonthDay(5)}`, "li[data-employee]");
check((await rowFor("EMP005").count()) === 1, "…but still listed on a day before the exit date");

await open(`/hr/payments?month=${lastMonth}`, "text=Payroll sheet");
const sheetRow = page.locator("table").filter({ hasText: "Unpaid days" }).locator("tr", { hasText: "Swadhin Bagdi" });
const sheetText = await sheetRow.innerText();
console.log("   sheet row:", JSON.stringify(sheetText));
check(new RegExp(`Prorated · 10/${lastMonthDays} days`).test(sheetText), `exit month is prorated 10/${lastMonthDays} (${sheetText.replace(/\s+/g, " ").slice(0, 80)})`);
const rec = (await q("select 1 from salary_payments where employee_id='EMP005' and work_month=$1", [lastMonth]))[0];
if (!rec) check(sheetText.includes("₹2,000") || sheetText.includes("2,000"), "prorated gross is 6000 × 10/30 = 2,000");
await open(`/hr/payments?month=${thisYear}-${pad(now.getMonth() + 1)}`, "text=Payroll sheet");
check((await page.locator("table").filter({ hasText: "Unpaid days" }).locator("tr", { hasText: "Swadhin Bagdi" }).count()) === 0, "exited employee is not on the payroll sheet of a later month");

await open("/hr", "text=Headcount");
const body = await page.locator("body").innerText();
const headNow = Number(/Headcount\s*\n?\s*(\d+)/.exec(body)?.[1]);
check(headNow === headBefore - 1, `dashboard headcount dropped by the exit (${headBefore} → ${headNow})`);

check(badResponses.length === 0, `no 4xx/5xx sub-resources${badResponses.length ? ": " + badResponses.slice(0, 5).join(" | ") : ""}`);
check(consoleBad.length === 0, `no console errors${consoleBad.length ? ": " + consoleBad.slice(0, 3).join(" | ") : ""}`);

await browser.close();
await db.end();
console.log(fails.length ? `\n${fails.length} FAILED` : "\nALL PASSED");
process.exit(fails.length ? 1 : 0);
