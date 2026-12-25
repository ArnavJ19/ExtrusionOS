import "server-only";
import { cache } from "react";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getSessionContext } from "@/lib/auth";
import { getFloorLanguage } from "@/lib/i18n/floor-server";
import { createClient } from "@/lib/supabase/server";
import { dbText } from "./db-text";
import { tr, type TradeLang } from "./text";
import { can, type TradeContext } from "./model";
import { tradeError } from "./errors";

export type TradeResult<T = any> = { ok: true; data: T } | { ok: false; error: string; code?: string; hint?: string };
/** Which dealer an Omalco user opened last. It is only a choice, never a right: the database checks every read and write. */
export const DEALER_COOKIE = "ims_dealer";
export const LANGUAGE_COOKIE = "ims_lang";
/** The language chosen in this system; without a choice, the one the person uses on the factory floor. */
export const tradeLanguage = cache(async (): Promise<TradeLang> => {
  const chosen = (await cookies()).get(LANGUAGE_COOKIE)?.value; if (chosen === "hi" || chosen === "en") return chosen;
  return (await getSessionContext()).dealerId ? "en" : getFloorLanguage();
});
/** Translates screen words for the person: `const t = await tradeText()`. Names, numbers and typed text are never passed through it. */
export const tradeText = async () => { const lang = await tradeLanguage(); return (text: string, vars?: Record<string, unknown>) => tr(lang, text, vars); };
/** Prints what the database wrote (alerts, approvals, refusals) in the person's language. `typed` marks a field a person may have written. */
export const tradeSay = async () => { const lang = await tradeLanguage(); return (text: string | null | undefined, typed = false) => dbText(lang, text, typed); };
export const openDealer = (unit: string, to: string) => `/api/ims/open?unit=${unit}&to=${encodeURIComponent(to)}`;

async function call<T>(view: string, params: Record<string, unknown>): Promise<TradeResult<T>> {
  try {
    const { data, error } = await (await createClient()).rpc("trade_read", { p_view: view, p_params: params as never });
    if (error) return { ok: false, ...tradeError(error) };
    return { ok: true, data: data as T };
  } catch { return { ok: false, error: "The information could not be read. Refresh and retry." }; }
}

export const tradeContext = cache(async (): Promise<TradeResult<TradeContext>> => {
  const session = await getSessionContext(), chosen = session.dealerId ? undefined : (await cookies()).get(DEALER_COOKIE)?.value;
  if (chosen && /^[0-9a-f-]{36}$/i.test(chosen)) { const r = await call<TradeContext>("context", { unit_id: chosen }); if (r.ok) return r; }   // a deleted dealer falls through
  return call<TradeContext>("context", {});
});

/** One read of the open dealer, as the signed-in person. The database limits it to their dealer, sites and rights. */
export async function tradeRead<T = any>(view: string, params: Record<string, unknown> = {}): Promise<TradeResult<T>> {
  if (params.unit_id || ["dealers", "omalco.requests"].includes(view)) return call<T>(view, params);
  const ctx = await tradeContext();
  return call<T>(view, ctx.ok && ctx.data.unit ? { ...params, unit_id: ctx.data.unit.id } : params);
}

/** A dealer's own people reach nothing but the onboarding until it is complete. The database refuses the work as well. */
export function onboardFirst(ctx: TradeContext) { if (ctx.dealer_login && ctx.unit && !ctx.unit.onboarded) redirect("/ims/onboarding"); }

/** For pages: the working context, or a redirect to the module home, which explains what is missing. */
export async function requireTrade(...caps: string[]): Promise<TradeContext & { unit: NonNullable<TradeContext["unit"]> }> {
  const ctx = await tradeContext();
  if (ctx.ok) onboardFirst(ctx.data);
  if (!ctx.ok || !ctx.data.unit || (caps.length && !can(ctx.data, ...caps))) redirect("/ims");
  return ctx.data as TradeContext & { unit: NonNullable<TradeContext["unit"]> };
}
