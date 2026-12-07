import { getLocalDevelopmentSupabaseOrigin } from "./local-development-csp";

export function contentSecurityPolicy(nonce: string, environment: string | undefined, supabaseUrl?: string): string {
  const development = environment === "development";
  const localOrigin = getLocalDevelopmentSupabaseOrigin(environment, supabaseUrl);
  const localImages = localOrigin ? ` ${localOrigin}` : "";
  const localConnections = localOrigin ? ` ${localOrigin} ${localOrigin.replace(/^http/, "ws")}` : "";
  return [
    "default-src 'self'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    "object-src 'none'",
    `script-src 'self' 'nonce-${nonce}'${development ? " 'unsafe-eval'" : " 'strict-dynamic'"}`,
    "script-src-attr 'none'",
    "style-src 'self' 'unsafe-inline'",
    "font-src 'self' data:",
    `img-src 'self' data: blob: https://*.supabase.co${localImages}`,
    `connect-src 'self' https://*.supabase.co wss://*.supabase.co${localConnections}`,
    "worker-src 'self' blob:",
    `media-src 'self' blob: https://*.supabase.co${localImages}`,
    "manifest-src 'self'",
    ...(!development ? ["upgrade-insecure-requests"] : []),
  ].join("; ");
}
