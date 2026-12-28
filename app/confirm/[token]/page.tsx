import { formatMoney } from "@/lib/utils/format";
import type { Metadata } from "next";
import { confirmCustomerAction, requestCustomerCodeAction } from "@/lib/actions/customer-confirmation";
import { CustomerConfirmationForm } from "@/components/modules/dispatches/customer-confirmation-form";
import { confirmationTokenHash, confirmationSnapshotSchema, confirmationTokenSchema, customerTokenSecret } from "@/lib/communications/customer-confirmation";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Customer confirmation", robots: { index: false, follow: false }, referrer: "no-referrer" };

const money = { format: (value: number) => formatMoney(value) };

export default async function CustomerConfirmationPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  let view: { state?: string; snapshot?: unknown } | null = null;
  if (customerTokenSecret() && confirmationTokenSchema.safeParse(token).success) {
    try {
      const result = await createAdminClient().rpc("fs_customer_confirmation", {
        p_command: "view", p_token_hash: confirmationTokenHash(token),
      });
      view = result.data;
    } catch { view = null; }
  }
  const snapshot = confirmationSnapshotSchema.safeParse(view?.snapshot);
  if (!snapshot.success || !["open", "confirmed"].includes(view?.state ?? "")) {
    return <main className="mx-auto max-w-lg p-6"><h1 className="text-2xl font-black">Customer confirmation</h1>
      <p className="mt-3">This link is unavailable. Ask the sender for the current confirmation link.</p></main>;
  }

  const record = snapshot.data;
  return <main className="mx-auto max-w-2xl space-y-5 p-4 sm:p-8">
    <header>
      <p className="text-sm font-bold text-slate-600">{record.issuer}</p>
      <h1 className="mt-1 text-2xl font-black">{record.kind === "quote" ? "Quotation" : "Delivery"} {record.number}</h1>
      <p className="text-sm">{record.customer}</p>
    </header>
    {record.kind === "quote" ? <section className="space-y-3 rounded-2xl border bg-white p-4">
      <h2 className="font-bold">Revision {record.revision}</h2>
      {record.valid_until ? <p className="text-sm">Valid until {record.valid_until}</p> : null}
      <ul className="divide-y">
        {record.lines.map((line, index) => <li key={index} className="flex flex-wrap justify-between gap-x-3 py-2 text-sm">
          <span><strong>{line.description}</strong> {[line.finish?.replace(/_/g, " "), line.pieces === null ? null : `${line.pieces} pcs`, line.kg === null ? null : `${line.kg} kg`, line.length_m === null ? null : `${line.length_m} m`].filter(Boolean).join(" · ")}</span>
          {line.taxable !== null ? <span>{money.format(line.taxable)}</span> : null}
        </li>)}
      </ul>
      <p className="font-black">Total including GST {money.format(record.total)}</p>
      {[["Payment", record.payment_terms], ["Delivery", record.delivery_terms], ["Terms", record.terms]].map(([label, value]) => value
        ? <p className="whitespace-pre-line text-sm" key={label}><strong>{label}</strong> {value}</p> : null)}
    </section> : <section className="space-y-2 rounded-2xl border bg-white p-4 text-sm">
      <h2 className="font-bold">Order {record.order}</h2><p>{record.vehicle ? `${record.vehicle} · ` : ""}{record.bundles} {record.bundles === 1 ? "bundle" : "bundles"} · {record.kg} kg of aluminium</p>
      <p>For a short or damaged delivery, contact the sender to record the exception.</p>
    </section>}
    {view?.state === "confirmed" ? <p role="status" className="rounded-xl bg-emerald-50 p-4 font-semibold text-emerald-900">Your confirmation was recorded.</p>
      : <CustomerConfirmationForm requestAction={requestCustomerCodeAction.bind(null, token)}
        confirmAction={confirmCustomerAction.bind(null, token)} delivery={record.kind === "delivery"} />}
  </main>;
}
