// Ported from D:\urvar-crm\src\lib\plivo.ts, adapted to ERP's own `users`
// table (Drizzle, numeric id) instead of CRM's Prisma `User` — both stored
// the same column shape (plivo_endpoint_id/plivo_username/
// plivo_password_enc), migrated over in Phase 3a, so this is a storage-
// layer swap, not a logic change.
//
// Namespace import, not default — CRM's own comment (confirmed against an
// isolated repro there) says `import plivo from "plivo"` resolves to
// `undefined` when loaded through a tsx/CJS-interop bridge, even though a
// default import works fine under Next.js's own bundler. A namespace
// import is correct in both contexts since every usage below is a
// property access, never a direct call of `plivo` itself.
import * as plivo from "plivo";
import { createHash, randomBytes } from "crypto";
import type { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { users } from "@/db/schema";
import { encrypt, decrypt } from "@/lib/crypto";

function env(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required env var: ${name}`);
  return value;
}

// Lazy, not a top-level const: this module is imported transitively from
// instrumentation.ts (ai-backlog-cron.ts -> ai-call-dialer.ts), which always
// runs on server start regardless of whether Plivo is configured. A
// top-level `new plivo.Client(env(...))` would throw at import time and
// crash the entire app whenever PLIVO_* isn't set, even though every real
// caller only needs the client inside a function body that's already gated
// (AI_OUTBOUND_BACKLOG_ENABLED, a real inbound call, etc.).
let _plivoClient: plivo.Client | undefined;
function getPlivoClient(): plivo.Client {
  if (!_plivoClient) _plivoClient = new plivo.Client(env("PLIVO_AUTH_ID"), env("PLIVO_AUTH_TOKEN"));
  return _plivoClient;
}
export const plivoClient = new Proxy({} as plivo.Client, {
  get(_target, prop, receiver) {
    return Reflect.get(getPlivoClient(), prop, receiver);
  },
});

/**
 * Returns this ERP user's persistent Plivo SIP Endpoint credentials for the
 * Browser SDK, creating one lazily on first use. Unlike Twilio's ephemeral
 * AccessToken, a Plivo Endpoint is a long-lived credential — created once,
 * stored (password encrypted at rest), and reused across sessions. A user
 * migrated from CRM in Phase 3a already has one (phase3a-migrate-users.mjs
 * copied it over, verified decryptable through this same crypto.ts) — this
 * only calls Plivo's API for a genuinely new ERP-native admin.
 */
export async function getOrCreateEndpoint(userId: number): Promise<{ username: string; password: string }> {
  const user = (
    await db
      .select({ plivoEndpointId: users.plivoEndpointId, plivoUsername: users.plivoUsername, plivoPasswordEnc: users.plivoPasswordEnc })
      .from(users)
      .where(eq(users.id, userId))
  )[0];
  if (!user) throw new Error(`User #${userId} not found`);

  if (user.plivoEndpointId && user.plivoUsername && user.plivoPasswordEnc) {
    return { username: user.plivoUsername, password: decrypt(user.plivoPasswordEnc) };
  }

  // Plivo Endpoint usernames must be strictly alphanumeric, max 25 chars.
  const username = createHash("sha256").update(String(userId)).digest("hex").slice(0, 24);
  const password = randomBytes(18).toString("base64url");

  const created = await plivoClient.endpoints.create(username, password, `urvar_erp_${userId}`, env("PLIVO_APP_ID"));

  // Plivo's response `username` doesn't always match what was requested (it
  // can silently append a numeric suffix) — trust the response, never the
  // locally-generated value, or the stored credential won't match what
  // Plivo actually registered.
  const actualUsername = created.username || username;

  await db
    .update(users)
    .set({ plivoEndpointId: created.endpointId, plivoUsername: actualUsername, plivoPasswordEnc: encrypt(password) })
    .where(eq(users.id, userId));

  return { username: actualUsername, password };
}

/**
 * Reconstructs the exact URL Plivo used to sign the request, query string
 * included — `X-Plivo-Signature-V3` covers it, and the Browser SDK's
 * `X-PH-*` extraHeaders arrive appended as query params on this URL.
 * `req.url`'s scheme can read as `http` behind a TLS-terminating tunnel
 * (Cloudflare Tunnel in prod), which would otherwise break signature
 * validation.
 */
export function getPlivoRequestUrl(req: NextRequest): string {
  const proto = req.headers.get("x-forwarded-proto") ?? req.nextUrl.protocol.replace(":", "");
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host") ?? req.nextUrl.host;
  return `${proto}://${host}${req.nextUrl.pathname}${req.nextUrl.search}`;
}

/** Parses a Plivo `application/x-www-form-urlencoded` webhook body. */
export async function parsePlivoFormBody(req: NextRequest): Promise<Record<string, string>> {
  const raw = await req.text();
  const params: Record<string, string> = {};
  for (const [key, value] of new URLSearchParams(raw)) {
    params[key] = value;
  }
  return params;
}

/** Query-string params on the request — where Plivo delivers `X-PH-*` extraHeaders. */
export function getPlivoQueryParams(req: NextRequest): Record<string, string> {
  const params: Record<string, string> = {};
  for (const [key, value] of req.nextUrl.searchParams) {
    params[key] = value;
  }
  return params;
}

/**
 * Validates the `X-Plivo-Signature-V3` header on inbound voice webhooks.
 * `formParams` must be the parsed POST body only — `validateV3Signature`
 * merges the URL's own query string into the signed payload internally, so
 * passing query params here as well would double-count them.
 */
export function isValidPlivoSignature(req: NextRequest, url: string, formParams: Record<string, string>): boolean {
  const nonce = req.headers.get("X-Plivo-Signature-V3-Nonce");
  const signature = req.headers.get("X-Plivo-Signature-V3");
  if (!nonce || !signature) return false;
  return Boolean(plivo.validateV3Signature(req.method, url, nonce, env("PLIVO_AUTH_TOKEN"), signature, formParams));
}

export { plivo };
