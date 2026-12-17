import { NextResponse, type NextRequest } from "next/server";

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
    // hr.urvarindia.com used to be the standalone urvar-hr app (Phase 1 cutover); the tunnel
    // now points it at this app, so its root goes to /hr instead of the normal /dashboard.
    // crm.urvarindia.com used to be the standalone urvar-crm app (Phase 6 cutover), now
    // retired the same way — its root goes to /sales, CRM's closest equivalent home page.
    const host = request.headers.get("host") ?? "";
    const target = host.startsWith("hr.") ? "/hr" : host.startsWith("crm.") ? "/sales" : "/dashboard";
    return NextResponse.redirect(new URL(target, request.url));
  }

  return NextResponse.next();
}

export const config = {
  matcher: ["/((?!api|_next/static|_next/image|favicon.ico).*)"],
};
