import { redirect } from "next/navigation";
import { getSessionUser } from "@/lib/session";
import { can } from "@/lib/permissions";
import { AppShell } from "@/components/app-shell";
import { CallProvider } from "@/components/calling/call-provider";
import { ActiveCallBar } from "@/components/calling/active-call-bar";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const user = await getSessionUser();
  if (!user) redirect("/login");

  // Only mount the Plivo browser SDK (logs this browser in as a SIP
  // endpoint, creating one on first use) for users who can actually place
  // calls — "sales" is admin-only, see lib/permissions.ts.
  const canCall = can(user.role, "sales");
  const body = <AppShell user={user}>{children}</AppShell>;

  return canCall ? (
    <CallProvider>
      {body}
      <ActiveCallBar />
    </CallProvider>
  ) : (
    body
  );
}
