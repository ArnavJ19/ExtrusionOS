import type { Metadata } from "next";
import { cookies } from "next/headers";
import { PinPad } from "@/components/modules/trade/pin-pad";
import { pinDevice } from "@/lib/trade/device-server";
import { LANGUAGE_COOKIE } from "@/lib/trade/server";

export const metadata: Metadata = { title: "Sign in with a PIN", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";
/** The lock screen of a shared counter computer. Names show only on a computer the dealer registered. */
export default async function Page() {
  const d = await pinDevice(), lang = (await cookies()).get(LANGUAGE_COOKIE)?.value === "hi" ? "hi" : "en";
  return <PinPad device={d.device ? { name: d.device.name, dealer: d.device.dealer } : null} people={d.people} lang={lang} />;
}
