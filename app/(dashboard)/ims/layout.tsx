import type { ReactNode } from "react";
import { cookies } from "next/headers";
import { TradeProvider } from "@/components/modules/trade/kit";
import { OfflineProvider } from "@/components/modules/trade/offline";
import { SwitchPerson } from "@/components/modules/trade/service-forms";
import { DEVICE_COOKIE, LOCK_COOKIE } from "@/lib/trade/device-server";
import { DealerSwitch, TradeNav } from "@/components/modules/trade/nav";
import { navFor } from "@/lib/trade/model";
import { tr } from "@/lib/trade/text";
import { tradeContext, tradeLanguage } from "@/lib/trade/server";

export default async function OmUdyogLayout({ children }: { children: ReactNode }) {
  const [ctx, lang] = await Promise.all([tradeContext(), tradeLanguage()]);
  // Omalco staff without a role at a dealer still answer requests and disputes: they get the pages without the menu.
  if (!ctx.ok || !ctx.data.unit) return <TradeProvider value={{ super: false, caps: [], sites: [], all_sites: [], sops: {}, today: "", user_id: "", lang, unit: "", scan_rule: false }}>{children}</TradeProvider>;
  const { super: owner, caps, sites, all_sites, sops, today, user_id, pending, unit, units, hq } = ctx.data;
  const jar = await cookies(), minutes = jar.get(DEVICE_COOKIE) && ctx.data.dealer_login ? Math.min(60, Math.max(1, Number(jar.get(LOCK_COOKIE)?.value) || 5)) : 0;
  return <OfflineProvider unit={unit!.id} user={user_id} lang={lang}><TradeProvider value={{ super: owner, caps, sites, all_sites, sops, today, user_id, lang, unit: unit!.id, scan_rule: unit!.settings?.scan_every_bundle === true }}>
    <div className="mb-3 flex flex-wrap items-center gap-3 print:hidden"><p className="min-w-0 text-sm font-bold">{unit!.name}</p>{units.length > 1 || hq ? <DealerSwitch current={unit!.id} units={units} hq={hq} /> : null}<a className="text-sm font-bold underline" lang={lang === "hi" ? "en" : "hi"} href={`/api/ims/open?lang=${lang === "hi" ? "en" : "hi"}`}>{lang === "hi" ? "English" : "हिंदी"}</a>{minutes ? <SwitchPerson minutes={minutes} /> : null}</div>
    {unit!.is_active ? null : <p role="status" className="mb-4 rounded-2xl border border-amber-300 bg-amber-50 p-4 text-sm font-semibold text-amber-950">{tr(lang, "This dealer is closed. You can read its records; nothing can be entered.")}</p>}
    {ctx.data.dealer_login && !unit!.onboarded ? null : <TradeNav sections={navFor(ctx.data)} pending={pending} lang={lang} />}
    {children}
  </TradeProvider></OfflineProvider>;
}
