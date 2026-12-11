import { cookies } from "next/headers";
import { createHmac, timingSafeEqual } from "crypto";
import { db } from "@/db";
import { users } from "@/db/schema";
import { eq } from "drizzle-orm";
import { can, type Capability, type Role } from "@/lib/permissions";

const SESSION_COOKIE = "urvar_session";
if (!process.env.SESSION_SECRET) {
  throw new Error("SESSION_SECRET must be set — no hardcoded fallback is used");
}
const SECRET = process.env.SESSION_SECRET;
const MAX_AGE_SECONDS = 60 * 60 * 24 * 30; // 30 days

export type SessionUser = {
  id: number;
  name: string;
  username: string;
  role: Role;
  // Unification roadmap Phase 3a — set once this ERP login is mapped to a
  // crm."User" row (scripts/phase3a-migrate-users.mjs); null until then.
  crmUserId: string | null;
};

function sign(payload: string): string {
  return createHmac("sha256", SECRET).update(payload).digest("hex");
}

export async function createSession(userId: number) {
  const payload = JSON.stringify({ uid: userId, exp: Date.now() + MAX_AGE_SECONDS * 1000 });
  const encoded = Buffer.from(payload).toString("base64url");
  const token = `${encoded}.${sign(encoded)}`;
  const cookieStore = await cookies();
  cookieStore.set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    maxAge: MAX_AGE_SECONDS,
    path: "/",
  });
}

export async function destroySession() {
  const cookieStore = await cookies();
  cookieStore.delete(SESSION_COOKIE);
}

export async function getSessionUser(): Promise<SessionUser | null> {
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE)?.value;
  if (!token) return null;

  const [encoded, sig] = token.split(".");
  if (!encoded || !sig) return null;
  const expected = sign(encoded);
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length || !timingSafeEqual(sigBuf, expBuf)) return null;

  let payload: { uid: number; exp: number };
  try {
    payload = JSON.parse(Buffer.from(encoded, "base64url").toString());
  } catch {
    return null;
  }
  if (payload.exp < Date.now()) return null;

  const user = (await db.select().from(users).where(eq(users.id, payload.uid)))[0];
  if (!user || !user.active) return null;
  return { id: user.id, name: user.name, username: user.username, role: user.role, crmUserId: user.crmUserId };
}

export async function requireUser(): Promise<SessionUser> {
  const user = await getSessionUser();
  if (!user) throw new Error("Not authenticated");
  return user;
}

// Server-side enforcement of the role → capability map in lib/permissions.ts.
// Call first thing in every action that isn't admin-only.
export async function requireCapability(capability: Capability): Promise<SessionUser> {
  const user = await requireUser();
  if (!can(user.role, capability)) throw new Error("Your role doesn't allow this action");
  return user;
}

export async function requireAdmin(): Promise<SessionUser> {
  const user = await requireUser();
  if (user.role !== "admin") throw new Error("Admin access required");
  return user;
}
