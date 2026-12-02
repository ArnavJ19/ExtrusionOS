import { z } from "zod";
import { formatDate, formatWeight } from "@/lib/utils/format";

const schema = z.object({ basis: z.enum(["awaiting_movement", "observed_projection", "created_with_ledger"]),
  sent_kg: z.coerce.number().finite().optional(), vendor_kg: z.coerce.number().finite().optional(),
  accepted_kg: z.coerce.number().finite().optional(), rejected_in_custody_kg: z.coerce.number().finite().optional(),
  signoff_at: z.string().nullable().optional(), signoff_name: z.string().nullable().optional()
});

export function FinishingCustody({ result }: { result: { data: unknown; error: unknown } }) {
  const parsed = schema.safeParse(result.data);
  const data = !result.error && parsed.success ? parsed.data : null;
  const quantities = data && [
    ["Sent to vendor", data.sent_kg], ["Still in vendor custody", data.vendor_kg],
    ["Returned accepted", data.accepted_kg], ["Rejected still in custody", data.rejected_in_custody_kg]
  ] as const;
  return <section aria-label="Finishing custody ledger" className="space-y-3 rounded-2xl border bg-white p-4">
    <h2 className="font-bold">Finishing Custody Ledger</h2>
    {!data ? <p role="alert" className="text-sm text-amber-900">Finishing custody could not be loaded.</p> : data.basis === "awaiting_movement" ?
      <p className="text-sm">Awaiting the first finishing movement.</p> : <>
        <dl className="grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-4">{quantities?.map(([name, kg]) =>
          <div key={name}><dt>{name}</dt><dd className="mt-1 font-semibold">{kg === undefined ? "Unrecorded" : formatWeight(kg)}</dd></div>
        )}</dl>
        {data.basis === "observed_projection" ? <p className="text-sm text-amber-900">Opening custody comes from historical receipt records and awaits reconciliation.</p> : null}
        {data.signoff_at ? <p className="text-sm">Signed off {formatDate(data.signoff_at)}{data.signoff_name ? ` by ${data.signoff_name}` : ""}.</p> : null}
      </>}
  </section>;
}
