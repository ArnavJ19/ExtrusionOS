import { createHash } from "node:crypto";

// Phase 15 §47: credential shapes searched for in the tree and in Git history. A finding carries the kind, where it is
// and a short fingerprint of the value (a SHA-256 prefix, so the same value can be matched across commits); the value
// itself is never returned, printed or written.
export const SECRET_PATTERNS = [
  { kind: "private_key", severity: "critical", re: /-----BEGIN (?:RSA |EC |OPENSSH |DSA |PGP )?PRIVATE KEY-----/g },
  { kind: "aws_access_key", severity: "critical", re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { kind: "github_token", severity: "critical", re: /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{60,})\b/g },
  { kind: "slack_token", severity: "critical", re: /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g },
  { kind: "stripe_live_key", severity: "critical", re: /\b(?:sk|rk)_live_[A-Za-z0-9]{20,}\b/g },
  { kind: "openai_key", severity: "critical", re: /\bsk-(?:proj-)?[A-Za-z0-9_-]{32,}\b/g },
  { kind: "anthropic_key", severity: "critical", re: /\bsk-ant-[A-Za-z0-9_-]{32,}\b/g },
  { kind: "google_api_key", severity: "high", re: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  { kind: "sendgrid_key", severity: "critical", re: /\bSG\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}\b/g },
  { kind: "meta_access_token", severity: "high", re: /\bEAA[A-Za-z0-9]{80,}\b/g },
  { kind: "supabase_secret_key", severity: "critical", re: /\bsb_secret_[A-Za-z0-9_-]{20,}\b/g },
  { kind: "jwt", severity: "high", re: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{20,}\b/g },
  { kind: "database_url_with_password", severity: "critical", re: /\bpostgres(?:ql)?:\/\/[^\s:@/'"]+:([^\s@'"]{6,})@[^\s'"]+/g },
  { kind: "assigned_secret", severity: "medium", re: /\b(?:[A-Z][A-Z0-9_]*_)?(?:SECRET|PASSWORD|PASSWD|TOKEN|API_KEY|SERVICE_ROLE_KEY)\s*[:=]\s*["']?([^\s"'`,;]{16,})/g },
];

// Values that are placeholders, fixtures or documentation rather than credentials.
const PLACEHOLDER = /^(?:x+|\*+|\.\.\.|<[^>]*>|\$\{?[A-Za-z_][A-Za-z0-9_]*\}?|your[-_a-z]*|example[-_a-z]*|changeme|placeholder|redacted|dummy|test[-_a-z0-9]*|fixture[-_a-z0-9]*|sb_secret_fixture[A-Za-z0-9_-]*|process\.env\.[A-Za-z0-9_]+)$/i;
const PLACEHOLDER_PASSWORD = /^(?:password|postgres|pass|secret|\$\{?[A-Za-z_][A-Za-z0-9_]*\}?|<[^>]*>|\[[^\]]*\]|x+|\*+)$/i;

export const fingerprint = (value) => createHash("sha256").update(value).digest("hex").slice(0, 12);

function isPlaceholder(kind, value, whole) {
  // A throwaway database on the runner itself (CI service containers, local replays) is not a credential.
  if (kind === "database_url_with_password") return PLACEHOLDER_PASSWORD.test(value) || /@(?:localhost|127\.0\.0\.1|\[::1\]|postgres|db)(?::\d+)?\//.test(whole);
  if (kind === "supabase_secret_key") return /^sb_secret_fixture/i.test(value);
  if (kind === "assigned_secret") return PLACEHOLDER.test(value) || /^[a-f0-9]{64}$/.test(value) || /^[A-Za-z_]+\(/.test(value) || /^(?:true|false|null|undefined)$/i.test(value)
    || /^[a-z]+(?:-[a-z]+)+$/.test(value) // hyphenated words: replace-with-..., test-service-role-key
    || /^[A-Za-z_$][\w$]*(?:\.[\w$]+)+$/.test(value); // a code reference: connection.SERVICE_ROLE_KEY
  return false;
}

/** Scans text; returns findings with the line number, kind, severity and fingerprint, never the value. */
export function scanText(text) {
  const findings = [];
  const lines = text.split(/\r?\n/);
  lines.forEach((line, index) => {
    if (line.length > 4000) return; // minified or base64 blobs (images) are not source
    for (const { kind, severity, re } of SECRET_PATTERNS) {
      re.lastIndex = 0;
      for (const match of line.matchAll(re)) {
        const value = match[1] ?? match[0];
        if (isPlaceholder(kind, value, match[0])) continue;
        findings.push({ kind, severity, line: index + 1, fingerprint: fingerprint(value) });
      }
    }
  });
  return findings;
}

/** Files that should not be in a repository at all (environment files, dumps, keys, logs) or that need a retention decision. */
export function classifyArtifact(path, bytes = 0) {
  const p = path.replace(/\\/g, "/");
  if (/(^|\/)\.env(\.|$)/.test(p) && !/\.example$/.test(p)) return { kind: "environment_file", action: "remove_and_rotate" };
  if (/\.(pem|key|p12|pfx|jks)$/i.test(p)) return { kind: "key_material", action: "remove_and_rotate" };
  if (/\.(dump|backup|bak|sqlite|db)$/i.test(p) || /(^|\/)(dump|backup)[^/]*\.sql$/i.test(p)) return { kind: "database_dump", action: "remove" };
  if (/\.log$/i.test(p) || /(^|\/)logs?\//i.test(p)) return { kind: "log", action: "remove" };
  if (/^audit-output\//.test(p)) return { kind: "audit_output", action: "retention_decision" };
  if (/^docs\/evidence\//.test(p)) return { kind: "evidence_bundle", action: "retention_decision" };
  if (bytes > 5 * 1024 * 1024) return { kind: "large_file", action: "review" };
  return null;
}
