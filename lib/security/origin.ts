const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

export function isSameOriginRequest(method: string, headers: Headers, requestOrigin: string): boolean {
  if (SAFE_METHODS.has(method.toUpperCase())) return true;
  if (headers.get("sec-fetch-site") === "cross-site") return false;

  const origin = headers.get("origin");
  // Server integrations can omit Origin. Their route still authenticates the request.
  return origin === null || origin === requestOrigin;
}
