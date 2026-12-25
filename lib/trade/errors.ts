/** Database refusals written for people are shown as they are; anything else becomes a plain sentence. */
export function tradeError(e: { code?: string | null; message?: string | null; hint?: string | null }): { error: string; code?: string; hint?: string } {
  const code = e.code ?? "", message = e.message ?? "";
  if (["PGRST202", "42883", "42P01"].includes(code)) return { error: "The dealer system needs its database upgrade (20261224300000 onwards) to be applied first.", code };
  if (["23514", "22023", "42501", "P0002"].includes(code) && message && !/violates|permission denied|relation "/.test(message)) return { error: message, code, hint: e.hint ?? undefined };
  if (code === "42501") return { error: "Your role at this dealer does not allow this.", code };
  if (code === "23505") return { error: /^[A-Z].*[a-z]\b/.test(message) && !/duplicate key/.test(message) ? message : "This was already recorded.", code };
  if (code === "23514") return { error: "The entry breaks a stock or money rule. Check the quantities and amounts.", code };
  if (code === "40P01" || code === "40001" || code === "55P03") return { error: "Someone else is working on the same stock. Try again.", code };
  if (/^AP: /.test(message)) return { error: message.slice(4), code };
  return { error: "The request could not be completed. Refresh and retry.", code: code || undefined };
}
