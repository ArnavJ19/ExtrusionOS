"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Message, SitePicker, useCommand, useDefaultSite, useTradeContext } from "./kit";
/** Opens the receipt of one Omalco delivery, with its bundles already listed. */
export function OpenOmalco({ kind, id, site, suggested }: { kind: "omalco_transfer" | "omalco_dispatch"; id: string; site?: string; suggested?: string | null }) {
  const { t } = useTradeContext();
  const router = useRouter(), { can, sites } = useTradeContext(), [fallback] = useDefaultSite(), [picked, setChosen] = useState(""), chosen = picked || (suggested && sites.some(x => x.id === suggested) ? suggested : fallback), { run, busy, message } = useCommand(d => router.push(`/ims/documents/${d.id}`)), at = site ?? chosen;
  if (!can("receive")) return null;
  return <div className="space-y-2">{site ? null : <SitePicker value={chosen} onChange={setChosen} label="Received at" />}<Button type="button" className="min-h-11" disabled={busy || !at} onClick={() => run("receipt.create", { site_id: at, source_kind: kind, source_id: id })}>{t("Receive")}</Button><Message value={message} /></div>;
}
