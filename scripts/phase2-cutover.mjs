// Phase 2 of the unification roadmap (see
// C:\Users\ADMIN\.claude\plans\we-want-to-merge-sparkling-flute.md): move CRM's
// database into ERP's, as a schema named `crm` living alongside ERP's own
// `public`. This script does the DATABASE side of that move only — it does
// NOT stop/restart any PM2 app or touch either app's .env; those steps stay
// manual (see AGENTS.md: PM2 is normally run elevated, that's the user's
// step), run once this script has finished successfully.
//
// Mirrors the rehearsal already done by hand (see the plan's Phase 2
// section): dump CRM, restore it into a disposable staging database, rename
// its `public` schema to `crm`, re-dump just that schema, and restore it into
// the target database so it lands in `crm` there without disturbing the
// target's own `public`. The staging database is always dropped afterward.
//
// Usage:
//   node scripts/phase2-cutover.mjs --target-db urvar_erp_verify_phase2
//   node scripts/phase2-cutover.mjs --target-db urvar_erp_dev --live
//
// Refuses to touch urvar_erp_dev or urvar_crm unless --live is also passed —
// every other --target-db name is treated as a disposable rehearsal target.
import { execFileSync } from "node:child_process";
import { Client } from "pg";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const PG_BIN = "C:\\Program Files\\PostgreSQL\\18\\bin";
const CRM_ENV_PATH = "D:\\urvar-crm\\.env";

function arg(name) {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? undefined : process.argv[i + 1];
}
const live = process.argv.includes("--live");
const targetDb = arg("target-db");
if (!targetDb) throw new Error("Pass --target-db <database name>");
if ((targetDb === "urvar_erp_dev" || targetDb === "urvar_crm") && !live) {
  throw new Error(`Refusing to touch ${targetDb} without --live`);
}
if (live && targetDb !== "urvar_erp_dev") {
  throw new Error("--live is only meaningful with --target-db urvar_erp_dev");
}

function readDatabaseUrl(envPath) {
  // Read the file directly rather than relying on process.env — the two
  // apps' .env files both define DATABASE_URL and would clobber each other
  // if both were dotenv-loaded into the same process.
  const line = readFileSync(envPath, "utf8")
    .split("\n")
    .find((l) => l.startsWith("DATABASE_URL="));
  if (!line) throw new Error(`No DATABASE_URL in ${envPath}`);
  return line.slice("DATABASE_URL=".length).trim().replace(/^"(.*)"$/, "$1");
}

const erpUrl = new URL(readDatabaseUrl(join(process.cwd(), ".env")));
const crmUrl = new URL(readDatabaseUrl(CRM_ENV_PATH));

function pgEnv(url) {
  return { ...process.env, PGPASSWORD: decodeURIComponent(url.password) };
}
function pg(bin, args, url) {
  console.log(`$ ${bin} ${args.join(" ")}`);
  execFileSync(join(PG_BIN, bin), args, { env: pgEnv(url), stdio: "inherit" });
}

const scratchDir = mkdtempSync(join(tmpdir(), "phase2-cutover-"));
const crmDump = join(scratchDir, "crm.dump");
const crmSchemaDump = join(scratchDir, "crm-schema-only.dump");
const stagingDb = `${targetDb}_crm_stage`;

const commonArgs = (url) => ["-h", url.hostname, "-p", url.port || "5432", "-U", url.username];

try {
  console.log(`\n== 1/6: pg_dump ${crmUrl.pathname.slice(1)} ==`);
  pg("pg_dump.exe", [...commonArgs(crmUrl), "-Fc", "-f", crmDump, crmUrl.pathname.slice(1)], crmUrl);

  console.log(`\n== 2/6: create staging database ${stagingDb} and restore CRM dump into it ==`);
  pg("createdb.exe", [...commonArgs(erpUrl), stagingDb], erpUrl);
  pg("pg_restore.exe", [...commonArgs(erpUrl), "-d", stagingDb, crmDump], erpUrl);

  console.log(`\n== 3/6: rename ${stagingDb}'s public schema to crm ==`);
  {
    const stagingUrl = new URL(erpUrl.href);
    stagingUrl.pathname = `/${stagingDb}`;
    const client = new Client({ connectionString: stagingUrl.href });
    await client.connect();
    await client.query("ALTER SCHEMA public RENAME TO crm");
    await client.end();
  }

  console.log(`\n== 4/6: pg_dump just the crm schema out of staging ==`);
  pg("pg_dump.exe", [...commonArgs(erpUrl), "-Fc", "--schema=crm", "-f", crmSchemaDump, stagingDb], erpUrl);

  console.log(`\n== 5/6: restore crm schema into ${targetDb} ==`);
  pg("pg_restore.exe", [...commonArgs(erpUrl), "-d", targetDb, crmSchemaDump], erpUrl);

  console.log(`\n== 6/6: grant urvar_app full rights on crm (and only crm) in ${targetDb} ==`);
  {
    const targetUrl = new URL(erpUrl.href);
    targetUrl.pathname = `/${targetDb}`;
    const client = new Client({ connectionString: targetUrl.href });
    await client.connect();
    await client.query("GRANT USAGE, CREATE ON SCHEMA crm TO urvar_app");
    await client.query("GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA crm TO urvar_app");
    await client.query("GRANT ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA crm TO urvar_app");
    await client.query("ALTER DEFAULT PRIVILEGES IN SCHEMA crm GRANT ALL ON TABLES TO urvar_app");

    console.log("\nVerification counts:");
    for (const [schemaTable, label] of [
      ['crm."Lead"', "Lead"],
      ['crm."Customer"', "Customer"],
      ['crm."SalesInvoice"', "SalesInvoice"],
      ['crm."Order"', "Order"],
    ]) {
      const { rows } = await client.query(`SELECT count(*) FROM ${schemaTable}`);
      console.log(`  ${label}: ${rows[0].count}`);
    }
    await client.end();
  }

  console.log(`\nDone. crm schema is live in ${targetDb}. Staging database ${stagingDb} will now be dropped.`);
} finally {
  try {
    pg("dropdb.exe", [...commonArgs(erpUrl), "--if-exists", stagingDb], erpUrl);
  } catch (e) {
    console.error(`Warning: could not drop staging database ${stagingDb}:`, e.message);
  }
  rmSync(scratchDir, { recursive: true, force: true });
}
