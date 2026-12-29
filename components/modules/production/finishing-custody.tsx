import { z } from "zod";
import Link from "next/link";
import { formatDate, formatWeight } from "@/lib/utils/format";

const schema = z.object({ basis: z.enum(["awaiting_movement", "observed_projection", "created_with_ledger", "missing_account"]),
  sent_kg: z.coerce.number().finite().optional(), vendor_kg: z.coerce.number().finite().optional(),
  accepted_kg: z.coerce.number().finite().optional(), rejected_in_custody_kg: z.coerce.number().finite().optional(),
  returned_unprocessed_kg: z.coerce.number().finite().optional(), documented_process_loss_kg: z.coerce.number().finite().optional(),
  claimed_loss_kg: z.coerce.number().finite().optional(), legacy_unposted_adjustment_kg: z.coerce.number().finite().optional(),
  signoff_at: z.string().nullable().optional(), signoff_name: z.string().nullable().optional()
});

export function FinishingCustody({ result, mayReview = false }: { result: { data: unknown; error: unknown }; mayReview?: boolean }) {
  const parsed = schema.safeParse(result.data);
  const data = !result.error && parsed.success ? parsed.data : null;
  const quantities = data && [
    ["Sent to vendor", data.sent_kg], ["Still in vendor custody", data.vendor_kg],
    ["Returned accepted", data.accepted_kg], ["Rejected still in custody", data.rejected_in_custody_kg],
    ["Unprocessed return held for inspection", data.returned_unprocessed_kg], ["Documented process loss", data.documented_process_loss_kg],
    ["Disputed vendor loss", data.claimed_loss_kg]
  ] as const;
  return <section aria-label="Finishing custody ledger" className="space-y-3 rounded-2xl border bg-white p-4">
    <h2 className="font-bold">Finishing Custody Ledger</h2>
    {!data ? <p role="alert" className="text-sm text-amber-900">Finishing custody could not be loaded.</p> : data.basis === "awaiting_movement" ?
      <p className="text-sm">Awaiting the first finishing movement.</p> : data.basis === "missing_account" ?
      <p role="alert" className="text-sm text-amber-900">Recorded finishing movements have no custody account. Reconcile the opening issue and receipt with Inventory before settling this batch.</p> : <>
        <dl className="grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-4">{quantities?.map(([name, kg]) =>
          <div key={name}><dt>{name}</dt><dd className="mt-1 font-semibold">{kg === undefined ? "Unrecorded" : formatWeight(kg)}</dd></div>
        )}</dl>
        {data.basis === "observed_projection" ? <p className="text-sm text-amber-900">Opening custody comes from historical receipt records and awaits reconciliation.</p> : null}
        {(data.legacy_unposted_adjustment_kg ?? 0) > 0 ? <p role="alert" className="text-sm text-amber-900">{formatWeight(data.legacy_unposted_adjustment_kg ?? 0)} from historical explanations has no physical movement. Review the original issue and receipt with Inventory, then use an independently reviewed reversal and accurate new entry where evidence permits.</p> : null}
        {(data.claimed_loss_kg ?? 0) > 0 ? <p className="text-sm text-amber-900">Disputed loss remains unresolved until verified by the responsible department.</p> : null}
        {mayReview ? <Link href="/production/workflows/finishing-custody" className="text-sm font-semibold underline">Review vendor custody differences</Link> : null}
        {data.signoff_at ? <p className="text-sm">Signed off {formatDate(data.signoff_at)}{data.signoff_name ? ` by ${data.signoff_name}` : ""}.</p> : null}
      </>}
  </section>;
}
