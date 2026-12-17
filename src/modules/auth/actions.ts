"use server";

import { redirect } from "next/navigation";
import { headers } from "next/headers";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { users } from "@/db/schema";
import { z } from "zod";
import { hashPassword, verifyPassword } from "@/lib/password";
import { hostLandingPage } from "@/lib/host-landing";
import { createSession, destroySession, requireUser } from "@/lib/session";
import { writeAudit } from "@/lib/ledger";
import type { ActionResult } from "@/modules/masters/actions";

export async function login(_prev: { error?: string } | undefined, formData: FormData) {
  const username = String(formData.get("username") ?? "").trim();
  const password = String(formData.get("password") ?? "");

  if (!username || !password) {
    return { error: "Enter username and password" };
  }

  const user = (await db.select().from(users).where(eq(users.username, username)))[0];
  if (!user || !user.active || !(await verifyPassword(password, user.passwordHash))) {
    return { error: "Invalid username or password" };
  }

  await createSession(user.id);
  const host = (await headers()).get("host") ?? "";
  redirect(hostLandingPage(host));
}

export async function logout() {
  await destroySession();
  redirect("/login");
}

// ---------- Change own password ----------

const changePasswordSchema = z
  .object({
    currentPassword: z.string().min(1, "Enter your current password"),
    newPassword: z.string().min(6, "New password must be at least 6 characters"),
    confirmPassword: z.string(),
  })
  .refine((d) => d.newPassword === d.confirmPassword, { message: "New passwords don't match" });

// Any signed-in user, for their own account only; the current password is
// required so an unattended session can't be used to take the account over.
export async function changeOwnPassword(formData: FormData): Promise<ActionResult> {
  try {
    const me = await requireUser();
    const data = changePasswordSchema.parse(Object.fromEntries(formData));
    const user = (await db.select().from(users).where(eq(users.id, me.id)))[0];
    if (!user || !(await verifyPassword(data.currentPassword, user.passwordHash))) {
      return { ok: false, error: "Current password is incorrect" };
    }
    await db.update(users).set({ passwordHash: await hashPassword(data.newPassword) }).where(eq(users.id, me.id));
    await writeAudit(db, { actorId: me.id, action: "user.change_own_password", entity: "users", entityId: me.id });
    return { ok: true };
  } catch (e) {
    if (e instanceof z.ZodError) return { ok: false, error: e.issues[0]?.message ?? "Invalid input" };
    return { ok: false, error: e instanceof Error ? e.message : "Something went wrong" };
  }
}
