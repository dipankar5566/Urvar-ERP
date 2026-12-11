import { config } from "dotenv";

/**
 * Ported from D:\urvar-crm\tests\setup.ts, adapted to ERP's own naming
 * reality: `urvar_erp_dev` (despite the name) is the LIVE production
 * database (AGENTS.md's deployment-reality section) — there is no separate
 * dev database, unlike CRM's own urvar_crm/urvar_crm_dev split. So the
 * refusal here guards `urvar_erp_dev` specifically, and tests must point
 * DATABASE_URL at a scratch clone (`urvar_erp_test`, see
 * .claude/skills/verify/SKILL.md for how to build one) via `.env.test`.
 *
 * dotenv never overrides a variable that is already set, so loading
 * `.env.test` first makes its DATABASE_URL win over the one in `.env`.
 */
config({ path: ".env.test" });
config();

const dbName = new URL(process.env.DATABASE_URL ?? "postgres://invalid/").pathname.slice(1);
if (dbName === "urvar_erp_dev" && process.env.ALLOW_PRODUCTION_TESTS !== "true") {
  throw new Error(
    "Refusing to run tests against the live database (urvar_erp_dev). Create .env.test pointing DATABASE_URL at a scratch clone (urvar_erp_test), or set ALLOW_PRODUCTION_TESTS=true to override."
  );
}
