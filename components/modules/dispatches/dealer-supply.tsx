import { DealerReviewForm, DealerStoreForm } from "@/components/modules/dispatches/dealer-supply-forms";
import { createClient } from "@/lib/supabase/server";
import { qty, when, words } from "@/lib/trade/model";

type Issue = { bundle?: string; product?: string; what: string[]; sent_pieces?: number; received_pieces?: number; note?: string; condition?: string };
type Receipt = { receipt_id: string; dispatch_id: string; dispatch_number: string; receipt_no: string; state: "matched" | "open" | "reviewed"; issues: Issue[]; bundles_sent: number; bundles_received: number; sent_kg: number; received_kg: number; shortage_kg: number; damaged_kg: number; received_by: string | null; received_at: string; reviewed_by: string | null; reviewed_at: string | null; note: string | null };
type Info = { dealer: { name: string; code: string; is_active: boolean }; site: { id: string; name: string } | null; request: string | null; left: boolean; sites: { id: string; name: string }[]; can_set: boolean; can_review: boolean; receipts: Receipt[] };

/** On an order or dispatch that goes to a dealer: which dealer, which store, and what the dealer found on arrival. Other orders show nothing. */
export async function DealerSupplyPanel({ orderId, dispatchId }: { orderId: string; dispatchId?: string }) {
  const { data, error } = await (await createClient()).rpc("dealer_supply_info", { p_order: orderId });
  if (error) return ["PGRST202", "42501"].includes(error.code) ? null : <p role="alert" className="rounded-2xl border border-rose-200 bg-rose-50 p-4 text-sm font-semibold text-rose-900">The dealer details could not be read. Refresh the page.</p>;
  const info = data as unknown as Info | null; if (!info) return null;
  const receipts = info.receipts.filter(r => !dispatchId || r.dispatch_id === dispatchId);
  return <section id="dealer-supply" aria-label="Dealer supply" className="min-w-0 rounded-2xl border bg-white p-4 text-sm">
    <h2 className="font-bold">Dealer supply</h2>
    <dl className="mt-2 grid gap-3 sm:grid-cols-3"><div><dt className="text-xs text-slate-600">Dealer</dt><dd className="font-semibold">{info.dealer.name}</dd></div><div><dt className="text-xs text-slate-600">Goes to store</dt><dd className="font-semibold">{info.site?.name ?? "Not chosen yet"}</dd></div>{info.request ? <div><dt className="text-xs text-slate-600">Dealer&apos;s request</dt><dd className="font-semibold">{info.request}</dd></div> : null}</dl>
    {info.can_set && info.sites.length ? <DealerStoreForm key={info.site?.id ?? "none"} orderId={orderId} sites={info.sites} current={info.site?.id ?? ""} /> : null}
    {dispatchId && !receipts.length ? <p className="mt-3 text-slate-700">The dealer has not counted this dispatch yet. A full, undamaged count marks it delivered by itself.</p> : null}
    {receipts.map(r => <div key={r.receipt_id} className={`mt-3 rounded-xl border p-3 ${r.state === "open" ? "border-amber-300 bg-amber-50" : "border-slate-200"}`}>
      <h3 className="font-bold">{dispatchId ? "" : `${r.dispatch_number}: `}{r.state === "matched" ? "Received in full" : r.state === "open" ? "The dealer reported a problem" : "Problem checked by Omalco"}</h3>
      <p className="mt-1">{r.bundles_received} of {r.bundles_sent} bundles, {qty(r.received_kg, "kg")} of {qty(r.sent_kg, "kg")}. Counted by {r.received_by ?? "the dealer"}, {when(r.received_at)}, receipt {r.receipt_no}.</p>
      {r.issues.length ? <ul className="mt-2 list-disc space-y-1 pl-5">{r.issues.map((i, n) => <li key={n} className="[overflow-wrap:anywhere]">{i.what.includes("not_closed") ? <>Everything arrived, but the delivery could not be closed: {i.note}</> : <><b>{i.bundle}</b>{i.product ? ` (${i.product})` : ""}: {i.what.map(words).join(", ")}{i.sent_pieces !== undefined ? `. Sent ${qty(i.sent_pieces)} pieces, received ${qty(i.received_pieces)}` : ""}{i.note ? `. ${i.note}` : ""}</>}</li>)}</ul> : null}
      {r.state === "reviewed" ? <p className="mt-2 [overflow-wrap:anywhere]">Checked by {r.reviewed_by ?? "Omalco"}, {when(r.reviewed_at)}: {r.note}</p> : null}
      {r.state === "open" ? info.can_review ? <DealerReviewForm receiptId={r.receipt_id} /> : <p className="mt-2 font-semibold">The dispatch head, factory manager, admin or owner checks this before the dispatch can close.</p> : null}
    </div>)}
  </section>;
}
