// One-time data migration: D:\urvar-hr's urvar_hr database -> this repo's
// employees/attendance/leaves/holidays/salary_payments/hr_settings tables
// (unification roadmap Phase 1). Re-runnable: inserts use ON CONFLICT DO
// NOTHING keyed on the source row's natural identity, so running twice
// against the same target is a no-op the second time.
//
// Target database is read from DATABASE_URL (.env) — point that at
// urvar_erp_verify for a dry run, or the live DB for the real cutover.
// Always pg_dump urvar_hr first regardless.
import "dotenv/config";
import { Client } from "pg";
import { createCipheriv, randomBytes } from "crypto";

const ALGORITHM = "aes-256-gcm";
const IV_LENGTH = 12;
function encryptKey() {
  const value = process.env.ENCRYPTION_KEY;
  if (!value) throw new Error("Missing ENCRYPTION_KEY");
  const buf = Buffer.from(value, "base64");
  if (buf.length !== 32) throw new Error("ENCRYPTION_KEY must decode to 32 bytes");
  return buf;
}
function encrypt(plaintext) {
  const iv = randomBytes(IV_LENGTH);
  const cipher = createCipheriv(ALGORITHM, encryptKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return Buffer.concat([iv, authTag, ciphertext]).toString("base64");
}
function encOrNull(v) {
  return v && v.trim() ? encrypt(v.trim()) : null;
}

// Local-timezone date string from a pg DATE column's JS Date object — never
// toISOString().slice(0,10), which rolls the date back a day in IST (the
// exact bug AGENTS.md warns about).
function localDateISO(d) {
  if (d === null || d === undefined) return null;
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

const MONTH_NAMES = [
  "january", "february", "march", "april", "may", "june",
  "july", "august", "september", "october", "november", "december",
];
function workMonthToISO(label) {
  const [monthName, year] = label.trim().split(/\s+/);
  const idx = MONTH_NAMES.indexOf(monthName.toLowerCase());
  if (idx === -1) throw new Error(`Unrecognised work_month label: ${label}`);
  return `${year}-${String(idx + 1).padStart(2, "0")}`;
}

const sourceUrl = new URL(process.env.DATABASE_URL);
sourceUrl.pathname = "/urvar_hr";
const source = new Client({ connectionString: sourceUrl.href });
const target = new Client({ connectionString: process.env.DATABASE_URL });

await source.connect();
await target.connect();

try {
  const adminRow = (await target.query(`select id from users where role = 'admin' order by id limit 1`)).rows[0];
  if (!adminRow) throw new Error("No admin user found in target database — create one first");
  const adminId = adminRow.id;
  console.log("Attributing migrated rows to admin user id", adminId);

  // ---------- Employees ----------
  // Ids are NOT reused from the source: ERP issues its own EMP00N ids from
  // employee_id_seq (the schema's column default), and a source id can
  // collide with an unrelated employee ERP already created by hand (e.g.
  // source EMP001 "Poltu Dolui" vs ERP's existing EMP001 "Dipankar Chanda").
  // idMap translates every source id to whatever id ERP actually assigned,
  // for use when migrating attendance/leaves/salary_payments below.
  const employees = (await source.query(`select * from employees order by id`)).rows;
  const idMap = {};
  for (const e of employees) {
    const existing = await target.query(`select id from employees where name = $1`, [e.name]);
    if (existing.rows[0]) {
      idMap[e.id] = existing.rows[0].id;
      continue;
    }
    const inserted = await target.query(
      `insert into employees (name, role, weekly_off, basic_salary, phone, join_date, address, aadhaar_enc, pan_enc, bank_account_enc, bank_ifsc_enc, created_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
       returning id`,
      [
        e.name, e.role ?? "", e.weekly_off, e.basic_salary, e.phone ?? "",
        localDateISO(e.join_date), e.address ?? "",
        encOrNull(e.aadhaar), encOrNull(e.pan), encOrNull(e.bank_account), encOrNull(e.bank_ifsc),
        e.created_at ?? new Date().toISOString(),
      ]
    );
    idMap[e.id] = inserted.rows[0].id;
  }
  console.log(`employees: ${employees.length} rows, id map:`, idMap);

  // ---------- Attendance ----------
  const attendanceRows = (await source.query(`select * from attendance order by id`)).rows;
  for (const a of attendanceRows) {
    await target.query(
      `insert into attendance (employee_id, date, status, shift, leave_type, notes, marked_at, marked_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8)
       on conflict (employee_id, date) do nothing`,
      [idMap[a.employee_id], localDateISO(a.date), a.status, a.shift, a.leave_type, a.notes ?? "", a.marked_at ?? new Date().toISOString(), adminId]
    );
  }
  console.log(`attendance: ${attendanceRows.length} rows`);

  // ---------- Leaves ----------
  // No unique constraint exists on (employee_id, start_date, end_date, leave_type) to hang an
  // ON CONFLICT off, so idempotency on re-run is an explicit existence check instead.
  const leaveRows = (await source.query(`select * from leaves order by id`)).rows;
  for (const l of leaveRows) {
    const targetEmployeeId = idMap[l.employee_id];
    const startDate = localDateISO(l.start_date);
    const endDate = localDateISO(l.end_date);
    const existing = await target.query(
      `select 1 from leaves where employee_id = $1 and start_date = $2 and end_date = $3 and leave_type = $4`,
      [targetEmployeeId, startDate, endDate, l.leave_type]
    );
    if (existing.rows[0]) continue;
    await target.query(
      `insert into leaves (employee_id, start_date, end_date, leave_type, days, notes, status, created_by, created_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [targetEmployeeId, startDate, endDate, l.leave_type, l.days, l.notes ?? "", l.status ?? "approved", adminId, l.created_at ?? new Date().toISOString()]
    );
  }
  console.log(`leaves: ${leaveRows.length} rows`);

  // ---------- Holidays ----------
  const holidayRows = (await source.query(`select * from holidays order by id`)).rows;
  for (const h of holidayRows) {
    await target.query(
      `insert into holidays (date, name) values ($1,$2) on conflict do nothing`,
      [localDateISO(h.date), h.name]
    );
  }
  console.log(`holidays: ${holidayRows.length} rows`);

  // ---------- Salary payments ----------
  const paymentRows = (await source.query(`select * from payments order by id`)).rows;
  for (const p of paymentRows) {
    await target.query(
      `insert into salary_payments (employee_id, work_month, paid_date, basic_salary, leave_days, deductions, phone_recharge, gross_salary, net_salary, amount_paid, balance, due_date, payment_type, notes, created_by, created_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
       on conflict (employee_id, work_month) do nothing`,
      [
        idMap[p.employee_id], workMonthToISO(p.work_month), localDateISO(p.paid_date),
        p.basic_salary, p.leave_days, p.deductions, p.phone_recharge, p.gross_salary, p.net_salary, p.amount_paid, p.balance,
        localDateISO(p.due_date), p.payment_type, p.notes ?? "", adminId, p.created_at ?? new Date().toISOString(),
      ]
    );
  }
  console.log(`salary_payments: ${paymentRows.length} rows`);

  // ---------- Settings ----------
  const settingsRow = (await source.query(`select company from settings`)).rows[0];
  if (settingsRow) {
    const c = settingsRow.company;
    await target.query(
      `update hr_settings set company_name = $1, company_address = $2, signatory_name = $3, signatory_title = $4, per_day_denominator = $5 where id = true`,
      [c.companyName ?? "Urvar Natural Pvt Ltd", c.companyAddress ?? "", c.signatoryName ?? "", c.signatoryTitle ?? "", c.perDayDenominator ?? 26]
    );
    console.log("hr_settings: updated from source company settings");
  }

  console.log("Migration complete.");
} finally {
  await source.end();
  await target.end();
}
