// HR redesign Release 2: salary advances — give, void, recover through Record
// salary, over-advance refusal, edit keeps the deduction, delete releases it,
// payslip line. Runs against a SCRATCH clone of the DB (urvar_erp_verify,
// migration 0014 applied, admin verifybot / verify123) served by `next dev` on
// VERIFY_PORT with NEXT_DIST_DIR=.next-verify — never production. Fresh clone per run.
//   node hr-release2-verify.mjs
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
const near = (a, b) => Math.abs(Number(a) - Number(b)) < 0.01;
const pad = (n) => String(n).padStart(2, "0");
const now = new Date();
const today = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
const lastMonth = (() => {
  const d = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
})();
const monthDate = `${lastMonth}-28`;

// An employee-month with no salary record yet (completed month, already joined, has attendance).
const E = (
  await q(
    "select e.id, e.name from employees e where e.join_date <= $1 || '-28' and not exists (select 1 from salary_payments sp where sp.employee_id=e.id and sp.work_month=$1) and exists (select 1 from attendance a where a.employee_id=e.id and a.date like $1 || '%') order by e.id limit 1",
    [lastMonth]
  )
)[0];
if (!E) throw new Error(`no unrecorded employee-month for ${lastMonth}`);
console.log(`employee ${E.id} ${E.name}, month ${lastMonth}`);
const advances = async () => q("select * from salary_advances where employee_id=$1 order by id", [E.id]);
const record = async () => (await q("select * from salary_payments where employee_id=$1 and work_month=$2", [E.id, lastMonth]))[0];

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
await page.goto(`${BASE}/login`);
await page.fill("#username", "verifybot");
await page.fill("#password", "verify123");
await page.click("button[type=submit]");
await page.waitForURL((u) => !u.pathname.startsWith("/login"));

const dialog = () => page.locator("[data-slot=dialog-content]");
async function waitDialogGone() {
  await dialog().first().waitFor({ state: "detached", timeout: 15000 });
}
const rsAmount = () =>
  page
    .waitForFunction(() => document.querySelector("#rs-amount")?.value !== "" && document.querySelector("#rs-amount")?.value != null)
    .then(() => page.inputValue("#rs-amount"));
const sheetRow = () => page.locator("[data-slot=card]", { hasText: "Payroll sheet" }).last().locator("tr", { hasText: E.name }).first();

// ---- S0: the month's plain net (no advances yet) ----
await page.goto(`${BASE}/hr/payments?month=${lastMonth}`);
await sheetRow().locator("button", { hasText: /^Record$/ }).click();
await dialog().waitFor();
const N = Number(await rsAmount());
check(N > 1000, `plain net for ${lastMonth} is ${N}`);
check((await dialog().getByText("Open advances").count()) === 0, "Record dialog has no advances fieldset when none are open");
await page.keyboard.press("Escape");
await waitDialogGone();
const A1 = 100;
const A2 = 50;
const A3 = Math.round(N) + 5000;

// ---- S1: give an advance from /hr/payments ----
await page.goto(`${BASE}/hr/payments?month=${lastMonth}`);
await page.locator("button", { hasText: "Give advance" }).first().click();
await dialog().waitFor();
await page.selectOption("#adv-emp", E.id);
await page.fill("#adv-amount", String(A1));
await page.fill("#adv-date", monthDate);
await page.fill("#adv-ref", "ADV-VERIFY-1");
await dialog().getByRole("button", { name: "Give advance" }).click();
await waitDialogGone();
let adv = await advances();
check(adv.length === 1 && near(adv[0].amount, A1) && adv[0].given_date === monthDate && adv[0].recovered_payment_id === null && adv[0].voided_at === null, `advance #1 of ${A1} recorded, open`);
check(adv[0]?.reference === "ADV-VERIFY-1" && adv[0]?.mode === "cash", "reference and default mode stored");
check((await q("select count(*)::int n from audit_log where action='hr.record_advance'"))[0].n === 1, "audit hr.record_advance written");

// ---- S2: give an advance from the employee page (employee locked) ----
await page.goto(`${BASE}/hr/employees/${E.id}?tab=payments`);
await page.locator("button", { hasText: "Give advance" }).first().click();
await dialog().waitFor();
check((await dialog().getByText(E.name).count()) > 0 && (await page.locator("#adv-emp").count()) === 0, "employee page dialog is locked to the employee (no picker)");
await page.fill("#adv-amount", String(A2));
await page.fill("#adv-date", today);
await dialog().getByRole("button", { name: "Give advance" }).click();
await waitDialogGone();
adv = await advances();
check(adv.length === 2 && near(adv[1].amount, A2) && adv[1].given_date === today, `advance #2 of ${A2} recorded dated today`);
await page.reload();
check((await page.locator("body").innerText()).includes("open"), "employee page lists open advances");

// ---- S3: payroll sheet previews the recovery ----
await page.goto(`${BASE}/hr/payments?month=${lastMonth}`);
const rowText = await sheetRow().innerText();
check(rowText.includes("to recover") && rowText.includes("100"), "payroll sheet row shows advance 'to recover'");

// ---- S4: advances exceeding salary — UI blocks, server refuses ----
await page.goto(`${BASE}/hr/employees/${E.id}?tab=payments`);
await page.locator("button", { hasText: "Give advance" }).first().click();
await dialog().waitFor();
await page.fill("#adv-amount", String(A3));
await page.fill("#adv-date", monthDate);
await dialog().getByRole("button", { name: "Give advance" }).click();
await waitDialogGone();
adv = await advances();
const a3 = adv[2];
check(adv.length === 3 && near(a3.amount, A3), `oversized advance #3 of ${A3} recorded`);
await page.goto(`${BASE}/hr/payments?month=${lastMonth}`);
await sheetRow().locator("button", { hasText: /^Record$/ }).click();
await dialog().waitFor();
await rsAmount();
check(await dialog().getByText("exceed this month").isVisible(), "dialog warns that selected advances exceed the salary");
const submit = dialog().getByRole("button", { name: "Record salary" });
check(await submit.isDisabled(), "Record salary disabled while advances exceed salary");
await page.evaluate(() => document.querySelector("#rs-amount").closest("form").querySelector("button[type=submit]").removeAttribute("disabled"));
await page.fill("#rs-amount", "0");
await submit.click();
await page.getByText("exceed this month").first().waitFor({ timeout: 10000 });
await page.waitForTimeout(800);
check(!(await record()), "server refused: no salary record written");
check((await advances()).every((a) => a.recovered_payment_id === null), "server refused: no advance marked recovered");
await page.keyboard.press("Escape");
await waitDialogGone();

// ---- S5: void an open advance ----
await page.goto(`${BASE}/hr/payments`);
await page.locator(`button[aria-label="Void advance of ${a3.amount} to ${E.name} on ${monthDate}"]`).first().click();
await dialog().waitFor();
await page.fill(`#void-adv-reason-${a3.id}`, "Entered by mistake");
await dialog().getByRole("button", { name: "Void advance" }).click();
await waitDialogGone();
const v3 = (await q("select * from salary_advances where id=$1", [a3.id]))[0];
check(!!v3.voided_at && v3.void_reason === "Entered by mistake", "open advance voided with a reason (row kept)");
check((await q("select count(*)::int n from audit_log where action='hr.void_advance'"))[0].n === 1, "audit hr.void_advance written");
await page.reload();
check((await page.locator("td.line-through", { hasText: monthDate }).count()) > 0, "voided advance shows struck through");

// ---- S6: Record salary recovers the pre-ticked advance only ----
await page.goto(`${BASE}/hr/payments?month=${lastMonth}`);
await sheetRow().locator("button", { hasText: /^Record$/ }).click();
await dialog().waitFor();
await rsAmount();
const box1 = dialog().locator(`input[aria-label="Recover advance of ${A1} given ${monthDate}"]`);
const box2 = dialog().locator(`input[aria-label="Recover advance of ${A2} given ${today}"]`);
check((await dialog().locator("input[type=checkbox][aria-label^='Recover advance']").count()) === 2, "voided advance is not offered");
check((await box1.isChecked()) && !(await box2.isChecked()), "advance within the month pre-ticked; later one is not");
check(near(await page.inputValue("#rs-amount"), N - A1), `amount defaults to net after advance (${N - A1})`);
await box2.check();
check(near(await page.inputValue("#rs-amount"), N - A1 - A2), "ticking the second advance lowers the amount");
await box2.uncheck();
check(near(await page.inputValue("#rs-amount"), N - A1), "unticking restores it");
await page.fill("#rs-amount", "0");
await dialog().getByRole("button", { name: "Record salary" }).click();
await waitDialogGone();
let rec = await record();
check(!!rec && near(rec.advance_recovered, A1) && near(rec.net_salary, N - A1) && near(rec.balance, N - A1) && near(rec.amount_paid, 0), `record: advance ${rec?.advance_recovered}, net ${rec?.net_salary} (= ${N} - ${A1}), nothing paid`);
const after1 = await advances();
check(after1[0].recovered_payment_id === rec.id && after1[1].recovered_payment_id === null, "only advance #1 linked to the record; #2 still open");
const audRec = (await q("select after::text a from audit_log where action='hr.record_salary' order by id desc limit 1"))[0]?.a ?? "";
check(audRec.includes("advancesRecovered"), "audit hr.record_salary carries advancesRecovered");

// ---- S7: a recovered advance cannot be voided from the UI; sheet shows the figures ----
await page.goto(`${BASE}/hr/payments?month=${lastMonth}`);
check((await page.locator(`button[aria-label="Void advance of ${A1} to ${E.name} on ${monthDate}"]`).count()) === 0, "no Void button on a recovered advance");
check((await page.locator("body").innerText()).includes(`Recovered · ${lastMonth}`), "advance list shows Recovered · month");
const rt = await sheetRow().innerText();
check(rt.includes("100") && !rt.includes("to recover") && !rt.includes("now calculates"), "recorded row shows the advance without a false drift warning");

// ---- S8: editing the record keeps the advance deducted ----
await page.goto(`${BASE}/hr/employees/${E.id}?tab=payments`);
await page.locator(`button[aria-label="Edit salary for ${E.name} (${lastMonth})"]`).click();
await dialog().waitFor();
check((await dialog().getByText("stays deducted").count()) > 0, "edit dialog notes the recovered advance");
await page.fill(`#esr-phone-${rec.id}`, "100");
await dialog().locator("button[type=submit]").click();
await waitDialogGone();
const edited = await record();
check(near(edited.net_salary, N - A1 + 100) && near(edited.advance_recovered, A1), `edit: net ${edited.net_salary} (= ${N - A1} + 100 phone), advance kept at ${edited.advance_recovered}`);

// ---- S9: deleting the record releases the advance ----
await page.goto(`${BASE}/hr/employees/${E.id}?tab=payments`);
await page.locator(`button[aria-label="Delete salary for ${E.name} (${lastMonth})"]`).click();
await dialog().waitFor();
await dialog().getByRole("button", { name: "Delete", exact: true }).click();
await waitDialogGone();
check(!(await record()), "salary record deleted");
const after2 = await advances();
check(after2[0].recovered_payment_id === null && after2[0].voided_at === null, "advance #1 released back to open");
check((await q("select count(*)::int n from audit_log where before::text like '%releasedAdvanceIds%'"))[0].n === 1, "delete audit lists releasedAdvanceIds");

// ---- S10: re-record, pay in full, payslip shows the line ----
await page.goto(`${BASE}/hr/payments?month=${lastMonth}`);
await sheetRow().locator("button", { hasText: /^Record$/ }).click();
await dialog().waitFor();
await rsAmount();
await dialog().getByRole("button", { name: "Record salary" }).click();
await waitDialogGone();
rec = await record();
check(rec.payment_type === "full" && near(rec.balance, 0) && near(rec.amount_paid, N - A1) && near(rec.advance_recovered, A1), "re-recorded with default amount: paid in full, advance recovered");
const inst = await q("select * from salary_payment_instalments where payment_id=$1 and voided_at is null", [rec.id]);
check(inst.length === 1 && near(inst[0].amount, N - A1), "one instalment of the post-advance net");
await page.goto(`${BASE}/hr/payments/${rec.id}/payslip`);
const slip = await page.locator("body").innerText();
check(slip.includes("Advance Recovered") && slip.includes("Net Salary"), "payslip shows Advance Recovered line");

// ---- S11: pages render, nothing 4xx/5xx ----
for (const path of ["/hr", "/hr/payments", `/hr/payments?month=${lastMonth}`, `/hr/employees/${E.id}?tab=payments`, "/dashboard"]) {
  const res = await page.goto(`${BASE}${path}`);
  check(res.status() === 200 && !(await page.getByText("Application error").count()), `renders ${path}`);
}
const xlsx = await page.request.get(`${BASE}/api/hr/export?month=${lastMonth}`);
check(xlsx.status() === 200, "xlsx export still downloads");

check(badResponses.length === 0, `no 4xx/5xx responses${badResponses.length ? ": " + badResponses.join(", ") : ""}`);
check(consoleBad.length === 0, `no console errors / Base UI warnings${consoleBad.length ? ": " + consoleBad.slice(0, 3).join(" | ") : ""}`);

await browser.close();
await db.end();
console.log(fails.length ? `\n${fails.length} FAILED` : "\nALL PASS");
process.exit(fails.length ? 1 : 0);
