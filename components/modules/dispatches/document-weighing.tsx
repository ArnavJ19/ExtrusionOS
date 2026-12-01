"use client";

import { useActionState } from "react";
import Link from "next/link";
import type { DocumentWeighing } from "@/lib/dispatches/weighing";
import { Section, buttonClass, inputClass, secondaryClass } from "@/components/modules/order-to-cash/ui";

export function DocumentWeighingPanel({ value, openHref, error, approveAction }: {
  value: DocumentWeighing | null;
  openHref?: string;
  error?: boolean;
  approveAction?: (previous: string, data: FormData) => Promise<string>;
}) {
  const [message, approve, pending] = useActionState(approveAction ?? (async () => ""), "");
  return <div id="document-weighing">
    <Section title="Weighbridge evidence">
      {error ? <p role="alert" className="text-sm text-rose-800">Weighing evidence could not be loaded. Refresh to try again.</p>
        : value && value.state !== "missing" ? <div className="space-y-3">
          <p className="text-sm"><Link className="font-bold underline" href={`/tasks/specialist/weighing/${value.session_id}`}>{value.session_number}</Link> · {value.vehicle} · {value.state}</p>
          <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
            {([["Truck load", value.net_kg], ["Document gross", value.expected_kg], ["Difference", value.difference_kg], ["Tolerance", value.tolerance_kg]] as const)
              .map(([label, kg]) => <div key={label}><dt className="text-slate-600">{label}</dt><dd className="font-bold">{kg === null ? "Pending" : `${kg.toLocaleString("en-IN")} kg`}</dd></div>)}
          </dl>
          {value.manual ? <p className="text-sm font-semibold">{value.approved ? "Independent manual weighing approval recorded." : "Manual readings require independent manager approval."}</p> : null}
          {approveAction && value.state !== "open" && value.manual && !value.approved ? <form action={approve} className="flex flex-wrap items-end gap-3">
            <label className="flex-1 text-sm font-semibold">Manual weighing approval reason<input name="reason" className={inputClass} minLength={10} maxLength={500} required /></label>
            <button className={buttonClass} disabled={pending}>{pending ? "Approving..." : "Approve readings"}</button>
          </form> : null}
        </div> : <p className="text-sm">A current weighbridge session has not been linked.</p>}
      {openHref && value?.state === "missing" ? <Link href={openHref} className={`${secondaryClass} mt-3 inline-flex items-center`}>Open a weighing session</Link> : null}
      {message ? <p role="status" className="mt-2 text-sm font-semibold">{message}</p> : null}
    </Section>
  </div>;
}
