import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionContext } from "@/lib/auth";
import { appUrl } from "@/lib/communications/delivery-server";
import { DEALER_COOKIE, LANGUAGE_COOKIE, tradeRead } from "@/lib/trade/server";

export const dynamic = "force-dynamic";
/** Switches the language, or opens one dealer's system for an Omalco user and goes on to the page asked for. Only pages of this module are followed. */
export async function GET(request: Request) {
  await getSessionContext();
  const q = new URL(request.url).searchParams, unit = z.string().guid().safeParse(q.get("unit")), to = q.get("to") ?? "/ims", next = /^\/ims(?:[/?][^\\]*)?$/.test(to) && !to.includes("//") ? to : "/ims", base = appUrl();
  const lang = q.get("lang");
  if (lang === "hi" || lang === "en") { const r = NextResponse.redirect(new URL(next, base), 303); r.cookies.set(LANGUAGE_COOKIE, lang, { sameSite: "lax", secure: base.startsWith("https"), path: "/", maxAge: 60 * 60 * 24 * 365 }); return r; }
  const allowed = unit.success ? await tradeRead("context", { unit_id: unit.data }) : null;
  const response = NextResponse.redirect(new URL(allowed?.ok ? next : "/ims", base), 303);
  if (allowed?.ok && unit.success) response.cookies.set(DEALER_COOKIE, unit.data, { httpOnly: true, sameSite: "lax", secure: base.startsWith("https"), path: "/", maxAge: 60 * 60 * 24 * 30 });
  return response;
}
