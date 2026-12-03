const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
type OriginRequest = { method: string; headers: Headers; host: string };

export function isSameOriginRequest(request: OriginRequest): boolean;
export function isSameOriginRequest(method: string, headers: Headers, requestOrigin: string): boolean;
export function isSameOriginRequest(requestOrMethod: OriginRequest | string, requestHeaders?: Headers, requestOrigin?: string): boolean {
  const method = typeof requestOrMethod === "string" ? requestOrMethod : requestOrMethod.method;
  const headers = typeof requestOrMethod === "string" ? requestHeaders : requestOrMethod.headers;
  if (!headers) return false;
  if (SAFE_METHODS.has(method.toUpperCase())) return true;
  if (headers.get("sec-fetch-site") === "cross-site") return false;
  const origin = headers.get("origin");
  if (!origin) return true;
  if (typeof requestOrMethod === "string") return origin === requestOrigin;
  try {
    const host = headers.get("x-forwarded-host")?.split(",")[0]?.trim() || headers.get("host") || requestOrMethod.host;
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}
