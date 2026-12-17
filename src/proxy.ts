import { NextResponse, type NextRequest } from "next/server";
import { hostLandingPage } from "@/lib/host-landing";

const SESSION_COOKIE = "urvar_session";
const PUBLIC_PATHS = ["/login"];

export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;

  if (
    PUBLIC_PATHS.some((p) => pathname.startsWith(p)) ||
    pathname.startsWith("/_next") ||
    pathname.includes(".")
  ) {
    return NextResponse.next();
  }

  const hasSession = request.cookies.has(SESSION_COOKIE);
  if (!hasSession) {
    const loginUrl = new URL("/login", request.url);
    return NextResponse.redirect(loginUrl);
  }

  if (pathname === "/") {
    // hr.urvarindia.com and crm.urvarindia.com used to be the standalone urvar-hr/urvar-crm
    // apps (Phase 1 / Phase 6 cutovers); the tunnel now points both at this app, so their root
    // goes to that app's closest equivalent page instead of the normal /dashboard. Shared with
    // the post-login redirect in modules/auth/actions.ts — see hostLandingPage()'s own comment.
    const host = request.headers.get("host") ?? "";
    return NextResponse.redirect(new URL(hostLandingPage(host), request.url));
  }

  return NextResponse.next();
}

export const config = {
  matcher: ["/((?!api|_next/static|_next/image|favicon.ico).*)"],
};
