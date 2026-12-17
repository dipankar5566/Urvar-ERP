// Which page a host's bare "/" (or a successful login) lands on. Shared
// between proxy.ts (handles revisiting "/" with an existing session) and
// modules/auth/actions.ts's login() (handles the redirect right after
// signing in) — both must agree, or a retired standalone app's domain looks
// fixed when you revisit "/" but still drops you on /dashboard immediately
// after logging in.
export function hostLandingPage(host: string): string {
  if (host.startsWith("hr.")) return "/hr";
  if (host.startsWith("crm.")) return "/sales";
  return "/dashboard";
}
