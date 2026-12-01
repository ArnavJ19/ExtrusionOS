"use client";

import Link from "next/link";
import { useActionState, type ReactNode } from "react";
import { qualityWorkstreamAction } from "@/lib/actions/quality-workstream";
import { qualityLink } from "@/lib/quality/workstream";

export function QualityMutationForm({ operation, label, ids, children }: {
  operation: string; label: string; ids?: Record<string, string>; children?: ReactNode;
}) {
  const [result, action, pending] = useActionState(qualityWorkstreamAction, {});
  return (
    <form action={action} className="space-y-3">
      <input type="hidden" name="operation" value={operation} />
      {Object.entries(ids ?? {}).map(([key, value]) => <input key={key} type="hidden" name={key} value={value} />)}
      <fieldset disabled={pending} className="grid gap-3 sm:grid-cols-2">
        {children}
      </fieldset>
      <button type="submit" disabled={pending} className="inline-flex min-h-10 items-center rounded-lg bg-charcoal px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">
        {pending ? "Saving..." : label}
      </button>
      {result.error && <p role="alert" className="text-sm font-semibold text-red-800">{result.error}</p>}
      {result.success && <p role="status" className="text-sm font-semibold text-emerald-800">{result.success} {result.href && <Link href={result.href} className={qualityLink}>Open the record</Link>}</p>}
    </form>
  );
}
