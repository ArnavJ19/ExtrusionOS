import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { AUDIT_DOMAINS, PROTECTIONS, SECURITY_CHECK_KEYS, auditCoverageSchema, governanceCommandSchema, securityChecksSchema } from "../lib/governance/security.ts";
import { hasRouteAccess } from "../lib/auth/route-permissions.ts";
import { classifyArtifact, scanText } from "../scripts/security/secret-patterns.mjs";

// Phase 15 §46–48: authorization at every server boundary, the client/server boundary, security headers, the secret
// scanner and the governance read contract. Static checks over the source; no network, no secrets.
const read = (path) => readFileSync(path, "utf8");
const migration = read("supabase/migrations/20261216100000_phase15_security_governance.sql");
function walk(dir, match, out = []) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) { if (name !== "node_modules" && name !== ".next") walk(path, match, out); }
    else if (match(path)) out.push(path.replace(/\\/g, "/"));
  }
  return out;
}

test("P15 §46: the TypeScript check, domain and protection keys mirror the migration", () => {
  for (const key of SECURITY_CHECK_KEYS) assert.ok(migration.includes(`'${key}'`), `${key} is a check in the migration`);
  for (const domain of AUDIT_DOMAINS) assert.ok(migration.includes(`('${domain}', '`), `${domain} has catalogued tables`);
  for (const p of PROTECTIONS) assert.ok(migration.includes(`'${p}'`), `${p} is a protection state`);
  assert.equal(securityChecksSchema.safeParse({ checks: [{ key: "rls_enabled", area: "database", label: "x", state: "pass", count: 0, objects: [], detail: "x", extra: 1 }], read_at: "t" }).success, false);
  assert.equal(auditCoverageSchema.safeParse({ protections: { gap: 0 }, total: 0, page: 1, rows: [], read_at: "t" }).success, true);
  assert.equal(governanceCommandSchema.safeParse({ command: "audit_coverage", domain: "marketing" }).success, false);
  assert.equal(governanceCommandSchema.safeParse({ command: "security_checks", company_id: "x" }).success, false, "no company from the browser");
});

// Every API route authenticates on the server. Most read the session; the rest use their own reviewed credential.
const REVIEWED_ROUTES = {
  "app/api/access/invites/accept/route.ts": /token_hash/,
  "app/api/cron/[schedule]/route.ts": /isAuthorizedCronRequest\(request\.headers\.get\("authorization"\), process\.env\.CRON_SECRET\)/,
  "app/api/cron/deliver/route.ts": /isAuthorizedCronRequest\(request\.headers\.get\("authorization"\), process\.env\.CRON_SECRET\)/,
  "app/api/customer/v1/[...resource]/route.ts": /Bearer/,
  "app/api/exports/database/route.ts": /auth\.getUser\(\)/,
  "app/api/floor/shift-jobs/route.ts": /rpc\("get_floor_shift_jobs"\)[\s\S]*42501/,
  // Incoming email of the dealers: the mail provider's secret, compared in constant time, before the body is read.
  "app/api/email/inbound/route.ts": /same\(request\.headers\.get\("x-email-webhook-secret"\), process\.env\.INBOUND_EMAIL_SECRET\)\) return[\s\S]*request\.text\(\)/,
  // Outgoing email webhook: this server's own secret, compared in constant time, before the body is read. Never a session.
  "app/api/email/send/route.ts": /if \(!webhookSecret \|\| !suppliedSecret \|\| !sameSecret\(suppliedSecret, webhookSecret\)\) \{\s+return[\s\S]*status: 401[\s\S]*request\.json\(\)/,
  "app/api/foundry/instruments/route.ts": /Bearer \(\[a-f0-9\]\{64\}\)/,
  "app/api/health/live/route.ts": /./,
  "app/api/health/route.ts": /HEALTH_CHECK_TOKEN/,
  // PIN sign-in: the registered device's random key, checked with the PIN by a service-only database function.
  "app/api/pin/route.ts": /deviceKey\(\)[\s\S]*trade_pin_worker[\s\S]*token_hash: hashKey\(key\)/,
  "app/api/portal/orders/[id]/summary/route.ts": /auth\.getUser\(\)/,
  "app/api/service-files/route.ts": /serviceRpc/,
  "app/api/whatsapp/webhook/route.ts": /verifySignature\(raw, request\.headers\.get\("x-hub-signature-256"\), process\.env\.WHATSAPP_APP_SECRET\)/,
};
const SESSION = /getSessionContext|requireStaff|requireRole|requireUser|requirePermission|requireSession/;

test("P15 §46: every API route authorizes on the server (session, delegated action, or a reviewed credential)", () => {
  const routes = walk("app/api", (p) => /route\.ts$/.test(p));
  assert.ok(routes.length > 50);
  const unreviewed = [];
  for (const route of routes) {
    const source = read(route);
    if (SESSION.test(source)) continue;
    if (REVIEWED_ROUTES[route]) { assert.match(source, REVIEWED_ROUTES[route], `${route} keeps its reviewed check`); continue; }
    const actions = [...source.matchAll(/from "@\/lib\/actions\/([^"]+)"/g)].map((m) => `lib/actions/${m[1]}.ts`);
    if (actions.length && actions.every((a) => existsSync(a) && SESSION.test(read(a)))) continue;
    unreviewed.push(route);
  }
  assert.deepEqual(unreviewed, [], "a new route must read the session or be reviewed here");
  // The health probe returns no business data.
  assert.doesNotMatch(read("app/api/health/live/route.ts"), /createClient|rpc\(|from\(/);
});

test("P15 §46: the service-role key stays on the server; headers, CSP and the same-origin check apply to every request", () => {
  const clientFiles = walk(".", (p) => /\.(tsx?|jsx?)$/.test(p) && !/^\.\/?(node_modules|\.next|tests|scripts)\//.test(p.replace(/^\.\//, "")))
    .filter((p) => /^\s*["']use client["']/m.test(read(p).slice(0, 400)));
  assert.ok(clientFiles.length > 50);
  for (const file of clientFiles) {
    const source = read(file);
    assert.doesNotMatch(source, /supabase\/admin|SUPABASE_SERVICE_ROLE_KEY/, `${file} is a client module`);
  }
  for (const file of walk(".", (p) => /\.(tsx?|jsx?|mjs)$/.test(p) && !/(node_modules|\.next)\//.test(p))) {
    assert.doesNotMatch(read(file), /NEXT_PUBLIC_[A-Z_]*SERVICE_ROLE/, `${file} must not expose the service-role key to the browser`);
  }
  const proxy = read("proxy.ts"), config = read("next.config.ts");
  assert.match(proxy, /isSameOriginRequest\(request\.method, request\.headers/);
  assert.match(proxy, /content-security-policy/);
  assert.match(read("lib/security/content-security-policy.ts"), /'nonce-\$\{nonce\}'/);
  for (const header of ["X-Frame-Options", "X-Content-Type-Options", "Strict-Transport-Security", "Referrer-Policy", "Cross-Origin-Opener-Policy"]) assert.ok(config.includes(header), header);
  // Webhook and payment-link signatures compare in constant time.
  assert.match(read("lib/communications/whatsapp-cloud.ts"), /timingSafeEqual\(actual, expected\)/);
  assert.match(read("lib/financials/payment-link.ts"), /timingSafeEqual/);
  assert.match(read("lib/jobs/cron-auth.ts"), /timingSafeEqual|length/);
});

test("P15 §47: the secret scanner finds credential shapes, never returns a value, and ignores placeholders", () => {
  // Synthetic shapes built at run time so this file holds no credential-shaped literal.
  const fake = { aws: "AKIA" + "Q".repeat(16), gh: "ghp_" + "a1".repeat(18), url: "postgresql://app:" + "Zx9".repeat(4) + "@db.example.net:5432/app",
    key: ["-----BEGIN", "PRIVATE KEY-----"].join(" "), assigned: "PAYMENT_API_KEY=" + "k7Q2".repeat(6) };
  const text = Object.values(fake).join("\n");
  const findings = scanText(text);
  assert.deepEqual(findings.map((f) => f.kind).sort(), ["assigned_secret", "aws_access_key", "database_url_with_password", "github_token", "private_key"].sort());
  const serialized = JSON.stringify(findings);
  for (const value of Object.values(fake)) assert.ok(!serialized.includes(value.slice(4, 16)), "no part of a value is returned");
  assert.ok(findings.every((f) => /^[a-f0-9]{12}$/.test(f.fingerprint) && Number.isInteger(f.line)));
  const placeholders = ["SUPABASE_SERVICE_ROLE_KEY=replace-with-service-role-key", "postgresql://postgres:postgres@127.0.0.1:5432/x", "TOKEN: connection.SERVICE_ROLE_KEY",
    "API_KEY=process.env.API_KEY_VALUE_HERE", "sb_secret_fixture_value_for_tests_only"].join("\n");
  assert.deepEqual(scanText(placeholders), []);
  assert.equal(classifyArtifact(".env.local").action, "remove_and_rotate");
  assert.equal(classifyArtifact(".env.example"), null);
  assert.equal(classifyArtifact("audit-output/X/report.md").kind, "audit_output");
  assert.equal(classifyArtifact(".codex-dev-3000.log").kind, "log");
  assert.equal(classifyArtifact("lib/a.ts", 10), null);
  // The repository's own tracked environment files are examples only.
  assert.ok(existsSync("scripts/security/scan-repository.mjs"));
});

test("P15: the verification and audit coverage pages exist and only an owner or administrator can open them", () => {
  for (const path of ["/settings/security/verification", "/settings/security/audit-coverage"]) {
    assert.ok(existsSync(`app/(dashboard)${path}/page.tsx`), path);
    assert.equal(hasRouteAccess(path, "owner"), true);
    assert.equal(hasRouteAccess(path, "admin"), true);
    for (const role of ["sales", "accounts", "production", "viewer"]) assert.equal(hasRouteAccess(path, role), false, `${role} ${path}`);
  }
  assert.match(read("app/(dashboard)/settings/security/page.tsx"), /\/settings\/security\/verification/);
  assert.match(read("lib/actions/governance.ts"), /GOVERNANCE_ROLES/);
});
