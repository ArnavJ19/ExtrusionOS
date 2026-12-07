import Link from "next/link";
import { z } from "zod";
import { formatWeight } from "@/lib/utils/format";

const schema = z.object({
  current_inspection_id: z.string().guid().nullable(), inspection_status: z.string().nullable(), finishing_job_id: z.string().guid().nullable(),
  checked_kg: z.coerce.number().finite().nullable(), hold_reason: z.string().nullable(), observation_count: z.number().int().nonnegative()
});

const holdLabel: Record<string, string> = {
  stock_hold: "Current stock inspection holds this lot.",
  sample_due: "A required in-process sample is due.",
  sample_failed: "An in-process sample requires a passing retest.",
  laboratory_hold: "Laboratory evidence places the production source on hold.",
  finishing_inspection_hold: "The latest inspection holds this finishing receipt.",
  finishing_custody_mismatch: "The accepted receipt and custody ledger differ.",
  finishing_receipt_open: "A final accepted receipt is required."
};

export function LotReleaseEvidence({ result, showFinishingLink, mayOpenQuality }: {
  result: { data: unknown; error: unknown }; showFinishingLink?: boolean; mayOpenQuality: boolean;
}) {
  const parsed = schema.safeParse(result.data);
  const data = !result.error && parsed.success ? parsed.data : null;
  return <section aria-label="Current lot release evidence" className="space-y-2 rounded-2xl border bg-white p-4 text-sm">
    <h2 className="font-bold">Current Lot Release Evidence</h2>
    {!data ? <p role="alert" className="text-amber-900">Current release evidence could not be loaded.</p> : <>
      <p className={data.hold_reason ? "font-semibold text-amber-900" : "text-slate-700"}>
        {data.hold_reason ? holdLabel[data.hold_reason] ?? "Quality evidence holds this lot." : "No current hold recorded."}
      </p>
      {data.current_inspection_id ? <p>{mayOpenQuality ? <Link className="underline" href={`/quality/${data.current_inspection_id}`}>Current inspection</Link> : "Current inspection"}
        {` / ${data.inspection_status} / ${formatWeight(data.checked_kg ?? 0)} checked / ${data.observation_count} plan observations`}</p> :
        <p>No inspection is keyed to this record.</p>}
      {showFinishingLink && data.finishing_job_id ? <Link className="underline" href={`/production/finishing/${data.finishing_job_id}`}>Open source finishing receipt</Link> : null}
    </>}
  </section>;
}
