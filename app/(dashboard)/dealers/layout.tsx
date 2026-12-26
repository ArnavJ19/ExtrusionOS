import type { ReactNode } from "react";
import { redirect } from "next/navigation";
import { TradeProvider } from "@/components/modules/trade/kit";
import { getSessionContext } from "@/lib/auth";
export default async function DealersLayout({ children }: { children: ReactNode }) {
  const session = await getSessionContext(); if (!["owner", "admin"].includes(session.role)) redirect("/dashboard");
  return <TradeProvider value={{ super: true, caps: ["*"], sites: [], all_sites: [], sops: {}, today: "", user_id: session.userId, lang: "en", scan_rule: false, unit: "" }}>{children}</TradeProvider>;
}
