// Ported from D:\urvar-crm\tests\helpers\db.ts, adapted to Drizzle.
import { randomUUID } from "crypto";
import { eq } from "drizzle-orm";
import { db, type Tx } from "@/db";
import { crmUsers, crmLedgerAccounts, crmFinancialPeriods, crmTaxRates } from "@/db/crm-schema";

/**
 * Run a test body inside a transaction that is ALWAYS rolled back.
 *
 * Tests run against a scratch clone (tests/setup.ts loads .env.test and
 * refuses the live urvar_erp_dev). The rollback still matters: the clone
 * may be reused across test files and across local runs.
 *
 * Integration tests run against the real schema and the already-live chart
 * of accounts, but every write is discarded: the body runs inside an
 * interactive transaction that is unwound by throwing a sentinel. The throw
 * is unconditional — there is no path on which this transaction commits.
 *
 * Document numbers allocated inside the body are released by the rollback,
 * so tests do not burn invoice serials either.
 */
class Rollback extends Error {
  constructor() {
    super("intentional test rollback");
    this.name = "Rollback";
  }
}

export async function withRollback<T>(body: (tx: Tx) => Promise<T>): Promise<T> {
  let captured!: T;
  try {
    await db.transaction(async (tx) => {
      captured = await body(tx);
      // Unconditional: the only way out of this transaction is a rollback.
      throw new Rollback();
    });
  } catch (err) {
    if (!(err instanceof Rollback)) throw err;
  }
  return captured;
}

/** The oldest active crm."User", used as the posting actor in tests. */
export async function testUserId(tx: Tx): Promise<string> {
  const user = (await tx.select({ id: crmUsers.id }).from(crmUsers).limit(1))[0];
  if (!user) throw new Error("No crm.User exists to post as.");
  return user.id;
}

/** Resolve a seeded ledger account id by its chart-of-accounts code. */
export async function accountId(tx: Tx, code: string): Promise<string> {
  const account = (await tx.select({ id: crmLedgerAccounts.id }).from(crmLedgerAccounts).where(eq(crmLedgerAccounts.code, code)))[0];
  if (!account) throw new Error(`Ledger account ${code} is not seeded.`);
  return account.id;
}

/**
 * A date guaranteed to sit inside an OPEN period, for posting tests.
 *
 * `period.startDate` comes back as Postgres's own text rendering of a
 * `timestamp without time zone` column — "2026-03-31 18:30:00", with a
 * space, no "T", no "Z". `new Date(...)` on that exact shape is parsed by
 * V8 as LOCAL time (non-ISO, implementation-defined), not UTC — on this
 * machine (IST) that silently shifted the computed date backwards by 5.5
 * hours, landing it *before* the period's own start and failing every
 * posting test with "no financial period covers" this literal date. Fixed
 * by parsing the string as UTC explicitly (append "Z") so the round-trip
 * through `.toISOString()` reproduces the exact same literal digits
 * Postgres's own string comparison in findCoveringPeriod() uses, then
 * nudging a full day forward to sit in the period's interior, clear of any
 * boundary.
 */
export async function openPeriodDate(tx: Tx): Promise<Date> {
  const period = (await tx.select({ startDate: crmFinancialPeriods.startDate }).from(crmFinancialPeriods).where(eq(crmFinancialPeriods.status, "OPEN")).orderBy(crmFinancialPeriods.startDate).limit(1))[0];
  if (!period) throw new Error("No OPEN financial period.");
  const start = new Date(`${period.startDate.replace(" ", "T")}Z`);
  return new Date(start.getTime() + 24 * 3_600_000);
}

/** A verified TaxRate row so priceLine/resolveTaxRate has something to find. */
export async function ensureVerifiedTaxRate(tx: Tx, hsnCode: string, ratePercent: string | number = 5): Promise<void> {
  const existing = (await tx.select({ id: crmTaxRates.id }).from(crmTaxRates).where(eq(crmTaxRates.hsnCode, hsnCode)))[0];
  if (existing) return;
  const now = new Date().toISOString();
  await tx.insert(crmTaxRates).values({
    id: randomUUID(),
    hsnCode,
    description: null,
    treatment: "TAXABLE",
    ratePercent: String(ratePercent),
    cessPercent: "0",
    effectiveFrom: new Date(2000, 0, 1).toISOString(),
    effectiveTo: null,
    isVerified: true,
    verifiedNote: "Test fixture.",
    createdAt: now,
    updatedAt: now,
  });
}
