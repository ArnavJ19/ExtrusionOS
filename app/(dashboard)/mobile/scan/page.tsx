import { Bi } from "@/components/modules/floor/bilingual";
import Link from "next/link";
import { Camera, Keyboard, QrCode, ShieldCheck } from "lucide-react";
import { getSessionContext } from "@/lib/auth";
import { canAccessMobileDestination } from "@/lib/auth/role-experience";
import { redirect } from "next/navigation";
import { FloorLanguageToggle } from "@/components/modules/autopilot-batch9/floor-language";
import { floorPair, floorText } from "@/lib/i18n/floor";
import { getFloorPrefs } from "@/lib/i18n/floor-server";
export default async function MobileScanPage() {
  const context = await getSessionContext();
  if (!canAccessMobileDestination(context.role, "scan")) redirect("/dashboard?denied=1");
  const prefs = await getFloorPrefs(), lang = prefs.lang, t = floorText(lang), both = floorPair(lang, prefs.bilingual);
  return (
    <div className="mx-auto max-w-xl space-y-4">
      <div className="flex justify-end"><FloorLanguageToggle lang={lang} bilingual={prefs.bilingual} /></div>
      <div className="rounded-3xl bg-slate-950 p-6 text-white"><QrCode className="h-8 w-8 text-orange" aria-hidden="true" /><h1 className="mt-3 text-2xl font-black"><Bi start {...both("ms.title")} /></h1><p className="mt-1 text-sm font-medium text-slate-300">{t("ms.subtitle")}</p></div>
      <Link href="/scan" className="flex w-full flex-col items-center justify-center rounded-3xl bg-orange p-10 text-center text-white shadow-xl active:scale-[0.99]"><Camera className="h-16 w-16" aria-hidden="true" /><span className="mt-4 text-xl font-black"><Bi {...both("ms.open")} /></span><span className="mt-1 text-sm font-bold opacity-90">{t("ms.openHelp")}</span></Link>
      <div className="rounded-3xl border border-slate-200 bg-white p-5"><div className="flex items-center gap-3"><Keyboard className="h-6 w-6 text-orange" aria-hidden="true" /><p className="font-black text-slate-950"><Bi {...both("ms.manual")} /></p></div><p className="mt-2 text-sm font-medium leading-6 text-slate-600">{t("ms.manualHelp")}</p><Link href="/scan" className="mt-4 inline-flex min-h-14 w-full items-center justify-center rounded-2xl bg-slate-950 px-4 text-base font-black text-white"><Bi {...both("ms.manualOpen")} /></Link></div>
      <div className="rounded-3xl border border-emerald-200 bg-emerald-50 p-5"><div className="flex items-center gap-3"><ShieldCheck className="h-6 w-6 text-emerald-700" aria-hidden="true" /><p className="font-black text-emerald-950"><Bi {...both("ms.verified")} /></p></div><p className="mt-2 text-sm font-medium text-emerald-800">{t("ms.verifiedHelp")}</p></div>
    </div>
  );
}
