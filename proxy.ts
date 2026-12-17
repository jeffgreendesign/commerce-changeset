import { auth0 } from "./lib/auth0";
import { NextResponse } from "next/server";

/**
 * Whether Auth0 is configured for this deployment.
 *
 * Since @auth0/nextjs-auth0 4.35, a client with no domain runs in "resolver
 * mode" and `auth0.middleware()` throws DomainResolutionError on every
 * request. Through 4.16 it passed non-auth requests through. Without this
 * guard, a deployment with no Auth0 env (local setup from .env.example, or a
 * demo-only deployment) returns 500 for every proxied route, including the
 * demo's API calls. Skipping the middleware restores the earlier behavior.
 * Protected routes still call `auth0.getSession()` themselves, so they fail
 * closed when Auth0 is unconfigured.
 */
const AUTH0_CONFIGURED = Boolean(process.env.AUTH0_DOMAIN);

export async function proxy(request: Request) {
  // Skip Auth0 middleware for /demo and /judges routes — both use cookie-based mock auth
  const url = new URL(request.url);
  if (
    url.pathname === "/demo" ||
    url.pathname.startsWith("/demo/") ||
    url.pathname === "/judges" ||
    url.pathname.startsWith("/judges/") ||
    url.pathname.startsWith("/api/judges/") ||
    !AUTH0_CONFIGURED
  ) {
    return NextResponse.next();
  }

  return await auth0.middleware(request);
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|sitemap.xml|robots.txt).*)",
  ],
};
