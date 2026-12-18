// HR redesign Release 1 backfill (run AFTER migration 0013). Gives every
// existing salary_payments row with amount_paid > 0 one instalment carrying
// that amount on the row's own paid_date, so the new instalment-sum totals
// equal what was recorded before. Mode is unknown for history, so "cash" with
// reference "migrated". Re-runnable: skips any payment that already has an
// instalment. created_by reuses the payment's own created_by.
//
//   node scripts/hr-backfill-instalments.mjs            (DATABASE_URL from .env)
import "dotenv/config";
import pg from "pg";

const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
try {
  await client.query("BEGIN");
  const { rowCount } = await client.query(`
    INSERT INTO salary_payment_instalments (payment_id, paid_date, amount, mode, reference, notes, created_by, created_at)
    SELECT sp.id, sp.paid_date, sp.amount_paid, 'cash', 'migrated', '', sp.created_by, sp.created_at
    FROM salary_payments sp
    WHERE sp.amount_paid > 0
      AND NOT EXISTS (SELECT 1 FROM salary_payment_instalments i WHERE i.payment_id = sp.id)
  `);
  const { rows: mismatches } = await client.query(`
    SELECT sp.id, sp.amount_paid, coalesce(sum(i.amount) filter (where i.voided_at is null), 0) AS inst
    FROM salary_payments sp LEFT JOIN salary_payment_instalments i ON i.payment_id = sp.id
    GROUP BY sp.id, sp.amount_paid
    HAVING abs(sp.amount_paid - coalesce(sum(i.amount) filter (where i.voided_at is null), 0)) > 0.001
  `);
  if (mismatches.length) {
    throw new Error(`Instalment totals disagree with amount_paid for payments: ${JSON.stringify(mismatches)}`);
  }
  await client.query("COMMIT");
  console.log(`Backfilled ${rowCount} instalment(s); every payment's amount_paid matches its instalments.`);
} catch (e) {
  await client.query("ROLLBACK");
  console.error(e);
  process.exitCode = 1;
} finally {
  await client.end();
}
