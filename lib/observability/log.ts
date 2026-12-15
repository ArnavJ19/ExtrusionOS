// Phase 16 (§51): one structured log line per server event, readable in Vercel runtime logs and by any log drain.
// Values are never logged under a key that looks sensitive, and messages are cut short, so a log line cannot carry
// a credential, a customer's details or a whole payload.
export type LogLevel = "debug" | "info" | "warn" | "error";
type Field = string | number | boolean | null | undefined;

const SENSITIVE = /(pass(word)?|secret|token|key|authori[sz]ation|cookie|session|phone|email|gst|pan|account|card|otp)/i;
const deployment = () => ({
  env: process.env.VERCEL_ENV ?? process.env.NODE_ENV ?? "unknown",
  commit: (process.env.VERCEL_GIT_COMMIT_SHA ?? "").slice(0, 12) || undefined,
  region: process.env.VERCEL_REGION || undefined,
});

export function logRecord(level: LogLevel, event: string, fields: Record<string, Field> = {}) {
  const safe: Record<string, Field> = {};
  for (const [name, value] of Object.entries(fields)) {
    if (value === undefined) continue;
    safe[name] = SENSITIVE.test(name) ? "[redacted]" : typeof value === "string" ? value.slice(0, 300) : value;
  }
  return { ts: new Date().toISOString(), level, event: event.slice(0, 80), ...deployment(), ...safe };
}

export function logEvent(level: LogLevel, event: string, fields: Record<string, Field> = {}) {
  const line = JSON.stringify(logRecord(level, event, fields));
  if (level === "error") console.error(line); else if (level === "warn") console.warn(line); else console.log(line);
}
