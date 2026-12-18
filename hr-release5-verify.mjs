// HR redesign Release 5: salary instalments and advances post to Accounting
// (Dr 5410 Salaries & Wages / Cr 1110 Cash or 1121 Bank), voiding reverses the entry,
// a refused posting rolls the whole HR write back, pre-R5 rows still void cleanly.
// Every outcome is cross-checked against Postgres. Runs against a SCRATCH clone
// (urvar_erp_verify, migrations 0015+0016 applied, admin verifybot / verify123 linked to a
// crm user) served by `next dev` on VERIFY_PORT with NEXT_DIST_DIR=.next-verify — never
// production. The clone is mutated; use a fresh one per run.
//   node hr-release5-verify.mjs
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
const PICK = "select e.id, e.name from employees e where e.join_date <= $1 || '-28' and not exists (select 1 from salary_payments sp where sp.employee_id=e.id and sp.work_month=$1) and exists (select 1 from attendance a where a.employee_id=e.id and a.date like $1 || '%') order by e.id limit 1";
let lastMonth = null;
let E = null;
for (let back = 1; back <= 18 && !E; back++) {
  const d = new Date(now.getFullYear(), now.getMonth() - back, 1);
  const m = `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
  const row = (await q(PICK, [m]))[0];
  if (row) { lastMonth = m; E = row; }
}
if (!E) throw new Error("no unrecorded employee-month in the last 18 months");
const monthDate = `${lastMonth}-28`;
console.log(`employee ${E.id} ${E.name}, month ${lastMonth}`);

const entryFor = async (sourceType, sourceId) => {
  const e = (await q("select *, entry_date::text as entry_date_text from crm_journal_entries where source_type=$1 and source_id=$2", [sourceType, String(sourceId)]))[0];
  if (!e) return null;
  const lines = await q(
    "select a.code, l.debit::float d, l.credit::float c from crm_journal_lines l join crm_ledger_accounts a on a.id=l.account_id where l.entry_id=$1",
    [e.id]
  );
  return { ...e, lines };
};
const line = (e, code) => e?.lines.find((l) => l.code === code);
const salaryTotal = async () =>
  (
    await q(
      `select coalesce(sum(l.debit - l.credit),0)::float t from crm_journal_lines l
       join crm_ledger_accounts a on a.id=l.account_id and a.code='5410'
       join crm_journal_entries e on e.id=l.entry_id
       where e.source_type in ('SALARY_PAYMENT','SALARY_ADVANCE')
          or e.reverses_entry_id in (select id from crm_journal_entries where source_type in ('SALARY_PAYMENT','SALARY_ADVANCE'))`
    )
  )[0].t;
const advances = async () => q("select * from salary_advances where employee_id=$1 order by id", [E.id]);
const record = async () => (await q("select * from salary_payments where employee_id=$1 and work_month=$2", [E.id, lastMonth]))[0];
const liveInst = async (paymentId) => q("select * from salary_payment_instalments where payment_id=$1 and voided_at is null order by id", [paymentId]);

check((await q("select count(*)::int n from crm_journal_entries where source_type in ('SALARY_PAYMENT','SALARY_ADVANCE')"))[0].n === 0, "baseline: no payroll journal entries yet");
const periodOpen = (await q("select status from crm_financial_periods where start_date <= $1::timestamp and end_date >= $1::timestamp", [monthDate]))[0]?.status;
check(periodOpen === "OPEN", `financial period covering ${monthDate} is OPEN (${periodOpen})`);

const browser = await chromium.launch({ channel: "chrome", headless: true });
const badResponses = [];
const consoleBad = [];
const ctx = await browser.newContext();
const page = await ctx.newPage();
page.on("response", (r) => {
  if (r.status() >= 400 && !r.url().includes("favicon")) badResponses.push(`${r.status()} ${r.url()}`);
});
page.on("console", (m) => {
  if (m.text().includes("Base UI") || (m.type() === "error" && !m.text().includes("PlivoSDK"))) consoleBad.push(page.url().replace(BASE, "") + " :: " + m.text().slice(0, 90));
});
await page.goto(`${BASE}/login`, { timeout: 120000 });
await page.fill("#username", "verifybot");
await page.fill("#password", "verify123");
await page.click("button[type=submit]");
await page.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 120000 });

const dialog = () => page.locator("[data-slot=dialog-content]");
const waitDialogGone = () => dialog().first().waitFor({ state: "detached", timeout: 15000 });
const rsAmount = () =>
  page
    .waitForFunction(() => document.querySelector("#rs-amount")?.value !== "" && document.querySelector("#rs-amount")?.value != null)
    .then(() => page.inputValue("#rs-amount"));
const sheetRow = () => page.locator("[data-slot=card]", { hasText: "Payroll sheet" }).last().locator("tr", { hasText: E.name }).first();

async function giveAdvance({ amount, date, mode }) {
  await page.goto(`${BASE}/hr/payments?month=${lastMonth}`, { timeout: 120000 });
  await page.locator("button", { hasText: "Give advance" }).first().click();
  await dialog().waitFor();
  await page.selectOption("#adv-emp", E.id);
  await page.fill("#adv-amount", String(amount));
  await page.fill("#adv-date", date);
  if (mode) await page.selectOption("#adv-mode", mode);
  await dialog().getByRole("button", { name: "Give advance" }).click();
}

// ---- S1: cash advance posts Dr 5410 / Cr 1110 ----
console.log("\n== Advances");
const A1 = 100;
await giveAdvance({ amount: A1, date: monthDate });
await waitDialogGone();
let adv = await advances();
const a1 = adv[0];
const e1 = await entryFor("SALARY_ADVANCE", a1?.id);
check(!!a1 && a1.journal_entry_id === e1?.id, "advance #1 stores its journal entry id");
check(e1?.status === "POSTED" && near(line(e1, "5410")?.d, A1) && near(line(e1, "1110")?.c, A1), `cash advance posted Dr 5410 ${A1} / Cr 1110 ${A1}`);
check(String(e1?.entry_date_text).startsWith(monthDate), `entry dated on the advance date (${e1?.entry_date_text})`);
check((e1?.narration ?? "").includes(E.name), `narration names the employee (${e1?.narration})`);
check((await q("select count(*)::int n from audit_log where action='accounting.post' and after::text like $1", [`%${e1?.entry_number}%`]))[0].n === 1, "accounting.post audit row written");
check((await q("select after::text a from audit_log where action='hr.record_advance' order by id desc limit 1"))[0]?.a.includes(e1?.id), "hr.record_advance audit carries the journal entry id");

// ---- S2: bank advance credits the bank ----
const A2 = 60;
await giveAdvance({ amount: A2, date: today, mode: "bank" });
await waitDialogGone();
adv = await advances();
const a2 = adv[1];
const e2 = await entryFor("SALARY_ADVANCE", a2?.id);
check(near(line(e2, "5410")?.d, A2) && near(line(e2, "1121")?.c, A2), `bank advance posted Dr 5410 ${A2} / Cr 1121 ${A2}`);

// ---- S3: Record salary, first instalment (upi) posts; advance #1 recovery posts nothing ----
console.log("\n== Salary");
const entriesBeforeRecord = (await q("select count(*)::int n from crm_journal_entries"))[0].n;
await page.goto(`${BASE}/hr/payments?month=${lastMonth}`);
await sheetRow().locator("button", { hasText: /^Record$/ }).click();
await dialog().waitFor();
const netAfterA1 = Number(await rsAmount());
const P1 = Math.floor(netAfterA1 / 2);
await page.fill("#rs-amount", String(P1));
await page.selectOption("#rs-mode", "upi");
await dialog().getByRole("button", { name: "Record salary" }).click();
await waitDialogGone();
const rec = await record();
const inst1 = rec ? await liveInst(rec.id) : [];
check(!!rec && inst1.length === 1 && near(inst1[0].amount, P1) && near(rec.advance_recovered, A1), `salary recorded: first instalment ${P1} (upi), advance ${A1} recovered`);
const e3 = await entryFor("SALARY_PAYMENT", inst1[0]?.id);
check(inst1[0]?.journal_entry_id === e3?.id && near(line(e3, "5410")?.d, P1) && near(line(e3, "1121")?.c, P1), `instalment posted Dr 5410 ${P1} / Cr 1121 (upi → bank)`);
check((await q("select count(*)::int n from crm_journal_entries"))[0].n === entriesBeforeRecord + 1, "exactly one new entry — recovering the advance posted nothing");

// ---- S4: Pay balance posts a second entry ----
const P2 = Math.floor((netAfterA1 - P1) / 2);
await page.goto(`${BASE}/hr/payments`);
await page.locator("tr", { hasText: E.name }).filter({ has: page.getByRole("cell", { name: lastMonth, exact: true }) }).first().locator("button", { hasText: "Pay balance" }).click();
await dialog().waitFor();
await page.waitForFunction(() => document.querySelector("#pb-amount")?.value !== "");
await page.fill("#pb-amount", String(P2));
await dialog().getByRole("button", { name: "Save payment" }).click();
await waitDialogGone();
const inst2 = (await liveInst(rec.id)).find((i) => i.id !== inst1[0].id);
const e4 = await entryFor("SALARY_PAYMENT", inst2?.id);
check(!!inst2 && inst2.journal_entry_id === e4?.id && near(line(e4, "5410")?.d, P2) && near(line(e4, "1110")?.c, P2), `Pay balance posted Dr 5410 ${P2} / Cr 1110 (cash)`);
check(near(await salaryTotal(), A1 + A2 + P1 + P2), `books so far: ${A1}+${A2}+${P1}+${P2} on 5410`);

// ---- S5: a refused posting rolls the whole payment back ----
console.log("\n== Atomicity");
const instCountBefore = (await liveInst(rec.id)).length;
const entriesBeforeBad = (await q("select count(*)::int n from crm_journal_entries"))[0].n;
await page.goto(`${BASE}/hr/payments`);
await page.locator("tr", { hasText: E.name }).filter({ has: page.getByRole("cell", { name: lastMonth, exact: true }) }).first().locator("button", { hasText: "Pay balance" }).click();
await dialog().waitFor();
await page.waitForFunction(() => document.querySelector("#pb-amount")?.value !== "");
await page.fill("#pb-amount", "10");
await page.fill("#pb-date", "2020-01-15");
await dialog().getByRole("button", { name: "Save payment" }).click();
await page.getByText("Could not post to Accounting").first().waitFor({ timeout: 10000 });
check(true, "payment dated outside any financial period is refused with an Accounting message");
check((await liveInst(rec.id)).length === instCountBefore, "…and no instalment row was left behind");
check((await q("select count(*)::int n from crm_journal_entries"))[0].n === entriesBeforeBad, "…and no journal entry either");
await page.keyboard.press("Escape");
await waitDialogGone();

// ---- S6: no linked accounting identity -> refused before any write ----
const botCrm = (await q("select crm_user_id from users where username='verifybot'"))[0].crm_user_id;
await db.query("update users set crm_user_id = null where username='verifybot'");
const advCountBefore = (await advances()).length;
await giveAdvance({ amount: 5, date: today });
await page.getByText("not linked to an Accounting user").first().waitFor({ timeout: 10000 });
check((await advances()).length === advCountBefore, "no Accounting identity: advance refused, nothing written");
await page.keyboard.press("Escape");
await waitDialogGone();
await db.query("update users set crm_user_id = $1 where username='verifybot'", [botCrm]);

// ---- S7: voiding reverses ----
console.log("\n== Voids");
await page.goto(`${BASE}/hr/payments?emp=${E.id}`);
await page.locator(`button[aria-label="Void payment of ${P2} to ${E.name} on ${inst2.paid_date}"]`).first().click();
await dialog().waitFor();
await page.fill(`#void-reason-${inst2.id}`, "R5 verify void");
await dialog().getByRole("button", { name: "Void payment" }).click();
await waitDialogGone();
const origP2 = (await q("select *, entry_date::text as entry_date_text from crm_journal_entries where id=$1", [e4.id]))[0];
const revP2 = (await q("select *, entry_date::text as entry_date_text from crm_journal_entries where reverses_entry_id=$1", [e4.id]))[0];
check(origP2.status === "REVERSED" && !!revP2 && revP2.status === "POSTED", "voided instalment: original REVERSED, mirror entry POSTED");
check(revP2?.narration.includes("R5 verify void"), "reversal narration carries the reason");
check(revP2?.entry_date_text === origP2.entry_date_text, "reversal sits on the original date (period still open)");
check(near(await salaryTotal(), A1 + A2 + P1), `books after void: ${A1}+${A2}+${P1} on 5410`);
check((await q("select after::text a from audit_log where action='hr.void_salary_instalment' order by id desc limit 1"))[0].a.includes(revP2.id), "void audit carries reversalEntryId");

await page.goto(`${BASE}/hr/payments`);
await page.locator(`button[aria-label="Void advance of ${A2} to ${E.name} on ${today}"]`).first().click();
await dialog().waitFor();
await page.fill(`#void-adv-reason-${a2.id}`, "R5 verify advance void");
await dialog().getByRole("button", { name: "Void advance" }).click();
await waitDialogGone();
const origA2 = (await q("select *, entry_date::text as entry_date_text from crm_journal_entries where id=$1", [e2.id]))[0];
check(origA2.status === "REVERSED" && (await q("select 1 from crm_journal_entries where reverses_entry_id=$1", [e2.id])).length === 1, "voided advance: original REVERSED, one mirror entry");
check(near(await salaryTotal(), A1 + P1), `books after advance void: ${A1}+${P1} on 5410`);

// ---- S8: pre-R5 instalment (no journal id) still voids, without touching the books ----
const old = (
  await q(
    `select i.id, i.amount, i.paid_date, e.name from salary_payment_instalments i
     join salary_payments p on p.id=i.payment_id join employees e on e.id=p.employee_id
     where i.journal_entry_id is null and i.voided_at is null and p.employee_id <> $1 order by i.id limit 1`,
    [E.id]
  )
)[0];
if (old) {
  const entriesBeforeOld = (await q("select count(*)::int n from crm_journal_entries"))[0].n;
  await page.goto(`${BASE}/hr/payments`);
  const btn = page.locator(`button[aria-label="Void payment of ${old.amount} to ${old.name} on ${old.paid_date}"]`).first();
  await btn.waitFor({ timeout: 10000 }).catch(() => {});
  if (await btn.count()) {
    await btn.click();
    await dialog().waitFor();
    await page.fill(`#void-reason-${old.id}`, "R5 verify pre-R5 void");
    await dialog().getByRole("button", { name: "Void payment" }).click();
    await waitDialogGone();
    const oldAfter = (await q("select voided_at from salary_payment_instalments where id=$1", [old.id]))[0];
    check(!!oldAfter.voided_at, "pre-R5 instalment voided");
    check((await q("select count(*)::int n from crm_journal_entries"))[0].n === entriesBeforeOld, "…with no journal entry written (it was never booked)");
  } else {
    console.log("   (void button for pre-R5 instalment not on first page; skipped)");
  }
}

// ---- S9: Accounting shows the entries; pages render; nothing 4xx/5xx ----
console.log("\n== Pages");
for (const path of ["/hr", "/hr/payments", `/hr/payments?month=${lastMonth}`, `/hr/employees/${E.id}?tab=payments`, "/accounting/journal", "/dashboard"]) {
  const res = await page.goto(`${BASE}${path}`, { timeout: 120000 });
  check(res.status() === 200 && !(await page.getByText("Application error").count()), `renders ${path}`);
}
check((await page.goto(`${BASE}/accounting/journal`)).status() === 200 && (await page.locator("body").innerText()).includes(e1.entry_number), `journal lists ${e1.entry_number}`);

check(badResponses.length === 0, `no 4xx/5xx responses${badResponses.length ? ": " + badResponses.slice(0, 5).join(" | ") : ""}`);
check(consoleBad.length === 0, `no console errors / Base UI warnings${consoleBad.length ? ": " + consoleBad.slice(0, 3).join(" | ") : ""}`);

await browser.close();
await db.end();
console.log(fails.length ? `\n${fails.length} FAILED` : "\nALL PASS");
process.exit(fails.length ? 1 : 0);
