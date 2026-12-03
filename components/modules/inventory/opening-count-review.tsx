import { z } from "zod";
import { formatDate } from "@/lib/utils/format";
import { formatFixedDecimal } from "@/lib/utils/fixed-decimal";

const amount = z.object({ kg: z.coerce.number().nullable(), pieces: z.coerce.number().int(),
  available_kg: z.coerce.number().nullable().optional(), length_m: z.coerce.number().nullable().optional() });

export const openingCountReviews = z.array(z.object({ record_id: z.string().uuid(), signed_on: z.string().date(),
  source_document: z.string(), signer_name: z.string().nullable(), state: z.enum(["reconciled", "discrepancy"]),
  measured: amount, compared: amount.extend({ historical_kg: z.number().nullable().optional(),
    historical_available_kg: z.number().nullable().optional(), ledger_gaps: z.number().optional(), measured_pieces: z.number().optional() }) }));

function renderAmount(value: z.infer<typeof amount>) {
  return `${value.kg === null ? "Unweighed" : `${formatFixedDecimal(value.kg, 3)} kg`}, ${value.pieces} pieces` +
    (value.length_m != null ? `, ${formatFixedDecimal(value.length_m, 3)} m` : "") +
    (value.available_kg != null ? `, ${formatFixedDecimal(value.available_kg, 3)} kg available` : "");
}

export function OpeningCountReview({ review }: { review: z.infer<typeof openingCountReviews>[number] }) {
  return <details className="rounded-xl border bg-slate-50 p-3 text-sm" open={review.state === "discrepancy" || undefined}>
    <summary className={`cursor-pointer font-semibold ${review.state === "discrepancy" ? "text-amber-900" : "text-green-800"}`}>
      {review.state === "discrepancy" ? "Signed count discrepancy" : "Signed count reconciled"}
    </summary>
    <dl className="mt-2 space-y-1 break-words">
      <div><dt className="inline font-semibold">Signed</dt> <dd className="inline">{formatDate(review.signed_on)}{review.signer_name ? ` by ${review.signer_name}` : ""}</dd></div>
      <div><dt className="inline font-semibold">Source document</dt> <dd className="inline">{review.source_document}</dd></div>
      <div><dt className="inline font-semibold">Signed quantities</dt> <dd className="inline">{renderAmount(review.measured)}</dd></div>
      <div><dt className="inline font-semibold">Compared quantities</dt> <dd className="inline">{renderAmount(review.compared)}</dd></div>
      {review.compared.historical_kg != null && review.compared.historical_available_kg != null ? <div>
        <dt className="inline font-semibold">Historical lot</dt> <dd className="inline">{formatFixedDecimal(review.compared.historical_kg, 3)} kg total, {formatFixedDecimal(review.compared.historical_available_kg, 3)} kg available</dd>
      </div> : null}
      {review.compared.ledger_gaps ? <div><dt className="inline font-semibold">Billets with ledger differences</dt> <dd className="inline">{review.compared.ledger_gaps}</dd></div> : null}
    </dl>
  </details>;
}
