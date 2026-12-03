import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
import { getLocalDevelopmentSupabaseOrigin } from "../lib/security/local-development-csp.ts";
import { isSameOriginRequest } from "../lib/security/origin.ts";

const source = readFileSync(new URL("../lib/security/content-security-policy.ts", import.meta.url), "utf8");
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
const exports = {};
new Function("require", "exports", compiled)(() => ({ getLocalDevelopmentSupabaseOrigin }), exports);

test("production scripts require the request nonce and development keeps React diagnostics", () => {
  const policy = exports.contentSecurityPolicy("example-nonce", "production", "http://localhost:55431");
  const script = policy.split("; ").find(directive => directive.startsWith("script-src "));
  assert.equal(script, "script-src 'self' 'nonce-example-nonce' 'strict-dynamic'");
  assert.match(policy, /script-src-attr 'none'/);
  assert.doesNotMatch(policy, /localhost|unsafe-eval/);
  const development = exports.contentSecurityPolicy("different-nonce", "development", "http://localhost:55431");
  assert.match(development, /script-src 'self' 'nonce-different-nonce' 'unsafe-eval'/);
  assert.match(development, /http:\/\/localhost:55431 ws:\/\/localhost:55431/);
  assert.doesNotMatch(development, /upgrade-insecure-requests/);
});

test("mutations reject cross-origin requests and preserve authenticated server integrations", () => {
  const base = "https://extrusion.example";
  assert.equal(isSameOriginRequest("POST", new Headers({ origin: base }), base), true);
  assert.equal(isSameOriginRequest("POST", new Headers(), base), true);
  assert.equal(isSameOriginRequest("DELETE", new Headers({ "sec-fetch-site": "cross-site" }), base), false);
  assert.equal(isSameOriginRequest("PUT", new Headers({ origin: "http://extrusion.example" }), base), false);
  assert.equal(isSameOriginRequest("PATCH", new Headers({ origin: "null" }), base), false);
  assert.equal(isSameOriginRequest("GET", new Headers({ "sec-fetch-site": "cross-site" }), base), true);
});
