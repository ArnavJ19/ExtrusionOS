import { createServerClient } from "@supabase/ssr";
import { isAuthSessionMissingError } from "@supabase/supabase-js";
import { NextResponse, type NextRequest } from "next/server";
import type { UserRole } from "@/types/app";
import { hasRouteAccess, isProtectedPath } from "@/lib/auth/route-permissions";
import { contentSecurityPolicy } from "@/lib/security/content-security-policy";
import { isSameOriginRequest } from "@/lib/security/origin";
import { getSupabasePublishableKey, getSupabaseUrl } from "@/lib/supabase/config";
import { checkRateLimit } from "@/lib/utils/rate-limit";

/** Rate-limited API path prefixes and their configurations */
const rateLimitedPaths: { prefix: string; limit: number; windowSeconds: number }[] = [
  { prefix: "/api/access/invites/accept", limit: 5, windowSeconds: 60 },
  { prefix: "/api/access/invites", limit: 10, windowSeconds: 60 },
  { prefix: "/api/ai/quotation-assistant", limit: 10, windowSeconds: 60 },
  { prefix: "/api/email/send", limit: 10, windowSeconds: 60 },
  { prefix: "/api/enterprise/data-exchange", limit: 5, windowSeconds: 60 },
  // FS-51: document generation and the health endpoint.
  { prefix: "/api/pdf", limit: 30, windowSeconds: 60 },
  { prefix: "/api/reports", limit: 20, windowSeconds: 60 },
  { prefix: "/api/health", limit: 30, windowSeconds: 60 },
  // PIN sign-in on a shared dealer computer; the database also locks a PIN after five wrong tries.
  { prefix: "/api/pin", limit: 20, windowSeconds: 60 },
  // AP-060: public order-status links (token guessing is already infeasible; this bounds scraping).
  { prefix: "/status/", limit: 30, windowSeconds: 60 },
  { prefix: "/pay/", limit: 30, windowSeconds: 60 },
];

function getClientIp(request: NextRequest): string {
  return request.headers.get("x-vercel-forwarded-for")?.split(",")[0]?.trim()
    || request.headers.get("x-real-ip")
    || request.headers.get("x-forwarded-for")?.split(",")[0]?.trim()
    || "unknown";
}

async function hashRateLimitIdentifier(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function proxy(request: NextRequest) {
  const pathname = request.nextUrl.pathname;
  const host = request.headers.get("host") ?? request.nextUrl.host;
  const protocol = process.env.VERCEL === "1" ? "https:" : request.nextUrl.protocol;
  if (!isSameOriginRequest(request.method, request.headers, `${protocol}//${host}`)) {
    return NextResponse.json({ error: "This request must originate from ExtrusionOS." }, { status: 403 });
  }

  const nonce = Buffer.from(crypto.getRandomValues(new Uint8Array(18))).toString("base64");
  const policy = contentSecurityPolicy(nonce, process.env.NODE_ENV, process.env.NEXT_PUBLIC_SUPABASE_URL);
  function next() {
    const requestHeaders = new Headers(request.headers);
    requestHeaders.set("content-security-policy", policy);
    const result = NextResponse.next({ request: { headers: requestHeaders } });
    result.headers.set("content-security-policy", policy);
    return result;
  }

  // The liveness probe must work without a session or a database-backed rate limiter.
  if (pathname === "/api/health/live" && (request.method === "GET" || request.method === "HEAD")) {
    return next();
  }

  // Rate limiting for sensitive API endpoints
  const matchedLimit = rateLimitedPaths.find((rule) => pathname.startsWith(rule.prefix));
  if (matchedLimit) {
    const ip = getClientIp(request);
    const identifier = await hashRateLimitIdentifier(`${ip}:${matchedLimit.prefix}`);
    const result = await checkRateLimit(identifier, { limit: matchedLimit.limit, windowSeconds: matchedLimit.windowSeconds });
    if (!result.allowed) {
      return NextResponse.json(
        { error: result.available ? "Too many requests. Please try again later." : "Request protection is temporarily unavailable." },
        {
          status: result.available ? 429 : 503,
          headers: {
            "Cache-Control": "no-store",
            "Retry-After": String(Math.ceil((result.resetAt - Date.now()) / 1000)),
            "X-RateLimit-Limit": String(matchedLimit.limit),
            "X-RateLimit-Remaining": "0",
          },
        }
      );
    }
  }

  // Redirect authenticated users away from guest-only routes
  let response = next();
  const supabase = createServerClient(
    getSupabaseUrl(),
    getSupabasePublishableKey(),
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet: { name: string; value: string; options?: any }[]) {
          cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
          response = next();
          cookiesToSet.forEach(({ name, value, options }) => response.cookies.set(name, value, options));
        }
      }
    }
  );

  const {
    data: { user },
    error: authError
  } = await supabase.auth.getUser();

  if (authError && !isAuthSessionMissingError(authError) && isProtectedPath(pathname)) {
    const url = request.nextUrl.clone();
    url.pathname = "/account-unavailable";
    url.search = "";
    return NextResponse.redirect(url);
  }

  // Redirect authenticated users from auth pages to dashboard
  if (user && (pathname === "/login" || pathname === "/signup")) {
    const url = request.nextUrl.clone();
    url.pathname = "/dashboard";
    return NextResponse.redirect(url);
  }

  if (!user && isProtectedPath(pathname)) {
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    return NextResponse.redirect(url);
  }

  if (user && (pathname === "/portal/self-service" || pathname.startsWith("/portal/self-service/"))) {
    const portalIdentity = await supabase.rpc("portal_self_service_command", { p_command: "identity.load", p_payload: {} });
    if (portalIdentity.error || portalIdentity.data?.kind !== "identity") {
      const url = request.nextUrl.clone();
      url.pathname = "/access-suspended";
      url.search = "";
      return NextResponse.redirect(url);
    }
    return response;
  }

  if (user && isProtectedPath(pathname)) {
    const { data: appUser, error: appUserError } = await supabase.rpc("get_staff_session_profile");
    if (appUserError || !appUser) {
      const url = request.nextUrl.clone();
      url.pathname = "/account-unavailable";
      url.search = "";
      return NextResponse.redirect(url);
    }

    if (!["active", "no_staff"].includes(appUser.status)) {
      const url = request.nextUrl.clone();
      url.pathname = appUser.status === "inactive" ? "/access-suspended" : "/verify-access";
      url.search = "";
      const redirect = NextResponse.redirect(url, ["GET", "HEAD"].includes(request.method) ? 307 : 303);
      response.cookies.getAll().forEach(cookie => redirect.cookies.set(cookie));
      return redirect;
    }

    if (!appUser?.company_id) {
      const url = request.nextUrl.clone();
      const portal = await supabase.rpc("portal_self_service_command", { p_command: "identity.load", p_payload: {} });
      url.pathname = portal.data?.kind === "identity" && !portal.error ? "/portal/self-service" : "/onboarding";
      url.search = "";
      return NextResponse.redirect(url);
    }

    if (!hasRouteAccess(pathname, appUser.role as UserRole)) {
      const url = request.nextUrl.clone();
      url.pathname = "/dashboard";
      url.searchParams.set("denied", "1");
      return NextResponse.redirect(url);
    }
  }

  return response;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)"]
};
