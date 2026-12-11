// Phase 3a (unification roadmap) user identity mapping: map CRM's 5 users
// onto ERP `users`, merging anyone who already has an ERP account. Requires
// migration 0004_phase3a_user_identity.sql already applied to the target
// database, and the crm schema already present (run scripts/phase2-cutover.mjs
// first). Re-runnable: every write is keyed on crm_user_id, so running twice
// updates the same rows rather than duplicating them.
//
// Password hashes can't be reused (CRM's better-auth uses scrypt r=16 with
// NFKC normalisation; ERP's src/lib/password.ts uses r=8, see AGENTS.md) —
// a brand-new account gets a random throwaway password printed once; the
// admin must set a real one via "Change password" before that person uses it.
// A merged (already-existing) ERP account keeps its own password untouched.
//
// THE_MAP below is a deliberate, reviewed decision, not name-matching code —
// ERP's `users` table has no email column, so automatic fuzzy matching on
// name alone is exactly the kind of thing that quietly merges the wrong two
// people. Three of five matched an existing ERP user with high confidence
// (identical name, and for one, a matching session-known email); one
// (Koushik) matches only on first name against a differently-spelled surname
// ("Bhomick" in CRM vs "bhowmick" in ERP) and should be confirmed by a human
// before this is ever run for real — merging also upgrades that person's
// ERP role from supervisor to admin (expected per the roadmap's "CRM-origin
// features are admin-only" decision, but still a real permission change).
import "dotenv/config";
import { Client } from "pg";
import { randomBytes, scrypt as scryptCb } from "node:crypto";
import { promisify } from "node:util";

const scryptAsync = promisify(scryptCb);
async function hash(password) {
  const salt = randomBytes(16).toString("hex");
  const buf = await scryptAsync(password, salt, 64);
  return `${salt}:${buf.toString("hex")}`;
}

const THE_MAP = {
  // Dipankar Chanda — CRM email dchanda5566@gmail.com matches ERP user id 1 exactly.
  hEs0kLgSXDOSCInzuCHG9qT3tKuobLwe: { action: "merge", erpUserId: 1 },
  // Sagnik Sinha Roy — exact name match, ERP user id 2.
  dV3Gj6PFYM2TfcjtWtShmzLrX2cyPcec: { action: "merge", erpUserId: 2 },
  // Koushik Bhomick (CRM) vs "Koushik bhowmick" (ERP id 3) — NEEDS HUMAN
  // CONFIRMATION, see file header. Left as "create" (safe default: a new
  // account, not touching the existing supervisor one) until confirmed —
  // change to {action:"merge", erpUserId:3} once a human has checked these
  // are the same person.
  "7aH3rYUZRdjOPGCYPxE2l4PiGvml4X7L": { action: "create" },
  // Suman Chowdhury — no existing ERP account.
  ADshTRJgow3ODjNRjo091zGt7F6pcrEs: { action: "create" },
  // Tamal Bhowmick — no existing ERP account.
  spzL5Bc0uK17eQs05d20ySsCtNusNs0T: { action: "create" },
};

function randomPassword() {
  const chars = "ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789";
  return Array.from({ length: 16 }, () => chars[Math.floor(Math.random() * chars.length)]).join("");
}

function usernameFor(name) {
  return (
    "crm_" +
    name
      .toLowerCase()
      .replace(/[^a-z\s]/g, "")
      .trim()
      .split(/\s+/)[0]
  );
}

const db = new Client({ connectionString: process.env.DATABASE_URL });
await db.connect();

try {
  const crmUsers = (
    await db.query(
      `SELECT id, name, "plivoEndpointId", "plivoUsername", "plivoPasswordEncrypted" FROM crm."User" ORDER BY name`
    )
  ).rows;

  for (const u of crmUsers) {
    const mapping = THE_MAP[u.id];
    if (!mapping) {
      console.log(`SKIP (not in THE_MAP): ${u.name} (${u.id})`);
      continue;
    }

    if (mapping.action === "merge") {
      await db.query(
        `UPDATE users SET role = 'admin', crm_user_id = $1, plivo_endpoint_id = $2, plivo_username = $3, plivo_password_enc = $4 WHERE id = $5`,
        [u.id, u.plivoEndpointId, u.plivoUsername, u.plivoPasswordEncrypted, mapping.erpUserId]
      );
      console.log(`MERGED: ${u.name} -> ERP user id ${mapping.erpUserId} (role set to admin)`);
    } else {
      const existing = (await db.query(`SELECT id FROM users WHERE crm_user_id = $1`, [u.id])).rows[0];
      if (existing) {
        console.log(`ALREADY CREATED: ${u.name} -> ERP user id ${existing.id}`);
        continue;
      }
      const password = randomPassword();
      const passwordHash = await hash(password);
      const username = usernameFor(u.name);
      const { rows } = await db.query(
        `INSERT INTO users (name, username, password_hash, role, crm_user_id, plivo_endpoint_id, plivo_username, plivo_password_enc)
         VALUES ($1, $2, $3, 'admin', $4, $5, $6, $7)
         ON CONFLICT (username) DO NOTHING
         RETURNING id`,
        [u.name, username, passwordHash, u.id, u.plivoEndpointId, u.plivoUsername, u.plivoPasswordEncrypted]
      );
      if (rows[0]) {
        console.log(`CREATED: ${u.name} -> ERP user id ${rows[0].id}, username ${username}, one-time password ${password}`);
      } else {
        console.log(`CREATE FAILED (username ${username} already taken): ${u.name} — resolve manually`);
      }
    }
  }

  console.log("\nDone. CRM users not listed in THE_MAP (if any) were skipped and left untouched.");
} finally {
  await db.end();
}
