// Phase 6 (unification roadmap) step 4: copy crm."AuditLog" rows into ERP's
// own audit_log, then drop crm."AuditLog" itself — the last table standing
// in schema crm once migration 0011_phase6_crm_schema_rename.sql has moved
// everything else out, so this script's own drop is what finally lets 0011's
// closing `DROP SCHEMA crm` succeed (0011 does NOT touch AuditLog at all;
// earlier drafts of this comment and 0011's header wrongly implied the other
// one dropped it — a real gap a rehearsal run caught: `DROP SCHEMA crm`
// failed with "table crm.\"AuditLog\" depends on schema crm" when nothing
// had actually dropped the table). Run this script BEFORE 0011. Requires
// migration 0012_phase6_audit_log_crm_import.sql already applied.
//
// CRM's AuditLog.userId/entityId are CRM-only text cuids, not ERP's integer
// users.id/audit_log.entity_id — incompatible shapes, not just different
// names. actor_id is resolved via users.crm_user_id (every CRM user is
// already mapped there by scripts/phase3a-migrate-users.mjs); a row whose
// userId has no match gets actor_id = NULL rather than being guessed or
// skipped, and is reported so a human can decide. entityType/entityId are
// folded into the `entity` text column as "EntityType:cuid" since there is
// nowhere else to put a non-integer id; oldValue/newValue (already jsonb)
// become the existing before/after text columns via JSON.stringify.
//
// Idempotent: crm_audit_log_id is unique, so ON CONFLICT DO NOTHING makes a
// re-run a no-op for rows already copied; the DROP TABLE only runs once
// every source row has a matching audit_log row, so a partial failure never
// leaves AuditLog dropped with rows un-copied.
import "dotenv/config";
import { Client } from "pg";

const db = new Client({ connectionString: process.env.DATABASE_URL });
await db.connect();

try {
  const rows = (
    await db.query(
      `SELECT id, "userId", action, "entityType", "entityId", "oldValue", "newValue", "createdAt" FROM crm."AuditLog" ORDER BY "createdAt"`
    )
  ).rows;

  let copied = 0;
  let skippedExisting = 0;
  const unmappedUsers = new Set();

  for (const row of rows) {
    const actor = row.userId
      ? (await db.query(`SELECT id FROM users WHERE crm_user_id = $1`, [row.userId])).rows[0]
      : undefined;
    if (row.userId && !actor) unmappedUsers.add(row.userId);

    const { rowCount } = await db.query(
      `INSERT INTO audit_log (actor_id, action, entity, before, after, created_at, crm_audit_log_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (crm_audit_log_id) DO NOTHING`,
      [
        actor?.id ?? null,
        row.action,
        `${row.entityType}:${row.entityId}`,
        row.oldValue == null ? null : JSON.stringify(row.oldValue),
        row.newValue == null ? null : JSON.stringify(row.newValue),
        row.createdAt,
        row.id,
      ]
    );
    if (rowCount > 0) copied++;
    else skippedExisting++;
  }

  console.log(`Copied ${copied} row(s), ${skippedExisting} already present (idempotent re-run).`);
  if (unmappedUsers.size) {
    console.warn(
      `! ${unmappedUsers.size} distinct CRM user id(s) had no matching ERP user (actor_id left NULL): ${[...unmappedUsers].join(", ")}`
    );
  }

  const { rows: countRows } = await db.query(
    `SELECT count(*)::int AS n FROM audit_log WHERE crm_audit_log_id = ANY($1)`,
    [rows.map((r) => r.id)]
  );
  if (countRows[0].n !== rows.length) {
    throw new Error(`Refusing to drop crm."AuditLog": expected ${rows.length} copied rows, found ${countRows[0].n}.`);
  }
  await db.query(`DROP TABLE crm."AuditLog"`);
  console.log(`Verified all ${rows.length} row(s) copied — dropped crm."AuditLog".`);
} finally {
  await db.end();
}
