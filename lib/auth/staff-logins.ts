import { z } from "zod";

/**
 * Owner/admin-created staff logins. Supabase Auth signs in by email, so a
 * username-only login gets an internal address on a domain that never
 * receives mail. Staff type only the username.
 */
export const DEFAULT_STAFF_LOGIN_DOMAIN = "staff.omalco.internal";

export function staffLoginDomain(env: Record<string, string | undefined> = process.env) {
  const configured = env.STAFF_LOGIN_EMAIL_DOMAIN?.trim().toLowerCase();
  return configured && /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(configured) ? configured : DEFAULT_STAFF_LOGIN_DOMAIN;
}

export const USERNAME_PATTERN = /^[a-z0-9][a-z0-9._-]{2,31}$/;

export function normalizeUsername(value: string) {
  return value.trim().toLowerCase();
}

export function internalStaffEmail(username: string, domain = staffLoginDomain()) {
  return `${normalizeUsername(username)}@${domain}`;
}

export function isInternalStaffEmail(email: string | null | undefined, domain = staffLoginDomain()) {
  return typeof email === "string" && email.trim().toLowerCase().endsWith(`@${domain}`);
}

/** The login box accepts a username or an email address. */
export function parseLoginIdentifier(value: string): { kind: "email"; email: string } | { kind: "username"; username: string } | null {
  const trimmed = value.trim().toLowerCase();
  if (!trimmed || trimmed.length > 254) return null;
  if (trimmed.includes("@")) return { kind: "email", email: trimmed };
  return USERNAME_PATTERN.test(trimmed) ? { kind: "username", username: trimmed } : null;
}

export const staffPasswordSchema = z.string()
  .min(8, "Password must be at least 8 characters")
  .max(72, "Password must be at most 72 characters")
  .regex(/[A-Z]/, "Password must contain at least one uppercase letter")
  .regex(/[a-z]/, "Password must contain at least one lowercase letter")
  .regex(/[0-9]/, "Password must contain at least one number");

const optionalText = z.string().trim().max(180).optional().transform(value => value || null);

export const createStaffLoginSchema = z.object({
  full_name: z.string().trim().min(2, "Enter the staff member's name").max(180),
  username: z.string().transform(normalizeUsername)
    .pipe(z.string().regex(USERNAME_PATTERN, "Username must be 3-32 characters: lowercase letters, numbers, dot, dash or underscore, starting with a letter or number")),
  email: z.string().trim().toLowerCase().max(254).optional().transform(value => value || null)
    .pipe(z.string().email("Enter a valid email or leave it blank").nullable()),
  password: staffPasswordSchema,
  role_id: z.string().guid("Select a role"),
  dealer_id: z.string().guid().nullish().transform(value => value ?? null),
  phone: optionalText,
  department: optionalText,
}).strict();

export type CreateStaffLoginInput = z.infer<typeof createStaffLoginSchema>;

export const resetStaffPasswordSchema = z.object({ password: staffPasswordSchema }).strict();

/** Roles each actor may assign through "Create login". The database enforces the same rule. */
export function canCreateLoginForRole(actorRole: string, roleKey: string) {
  if (actorRole === "owner") return true;
  if (actorRole === "admin") return !["owner", "admin"].includes(roleKey);
  return false;
}

export function canResetPasswordFor(actorRole: string, actorId: string, target: { id: string; role: string }) {
  if (target.id === actorId) return false;
  return canCreateLoginForRole(actorRole, target.role);
}
