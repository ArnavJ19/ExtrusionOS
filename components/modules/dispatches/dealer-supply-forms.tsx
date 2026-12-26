"use client";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { dealerSupplyAction } from "@/lib/actions/dealer-supply";

const control = "min-h-11 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm";
function useSend() {
  const router = useRouter(), [busy, start] = useTransition(), [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const send = (command: string, payload: Record<string, string>) => start(async () => {
    const r = await dealerSupplyAction({ command, payload }).catch(() => ({ success: false as const, error: "The result is not confirmed. Refresh the page before trying again." }));
    setMessage({ ok: r.success, text: r.success ? r.message : r.error }); if (r.success) router.refresh();
  });
  return { send, busy, note: <div aria-live="polite">{message ? <p role={message.ok ? "status" : "alert"} className={`mt-2 font-semibold ${message.ok ? "text-emerald-800" : "text-rose-800"}`}>{message.text}</p> : null}</div> };
}
export function DealerStoreForm({ orderId, sites, current }: { orderId: string; sites: { id: string; name: string }[]; current: string }) {
  const { send, busy, note } = useSend(), [site, setSite] = useState(current);
  return <form className="mt-3" onSubmit={e => { e.preventDefault(); send("destination", { order_id: orderId, site_id: site }); }}><div className="flex flex-wrap items-end gap-2"><label className="min-w-48 flex-1 font-semibold sm:max-w-xs"><span className="mb-1 block">Store it goes to</span><select className={control} required value={site} onChange={e => setSite(e.target.value)}><option value="">Choose a store</option>{sites.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label><Button type="submit" variant="secondary" className="min-h-11" disabled={busy || !site || site === current}>{busy ? "Saving…" : "Save the store"}</Button></div>{note}</form>;
}
export function DealerReviewForm({ receiptId }: { receiptId: string }) {
  const { send, busy, note } = useSend(), [text, setText] = useState("");
  return <form className="mt-3" onSubmit={e => { e.preventDefault(); send("review", { receipt_id: receiptId, note: text }); }}><label className="block font-semibold"><span className="mb-1 block">What you found and agreed with the dealer</span><textarea className={control} rows={2} required minLength={5} maxLength={500} value={text} onChange={e => setText(e.target.value)} /></label><p className="mt-1 text-xs text-slate-700">The dealer sees this note. The dispatch then closes as delivered, with the difference on record.</p><Button type="submit" className="mt-2 min-h-11" disabled={busy || text.trim().length < 5}>{busy ? "Saving…" : "Checked, close the delivery"}</Button>{note}</form>;
}
