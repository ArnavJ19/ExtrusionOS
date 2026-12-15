import Link from "next/link";
import type { WorkspaceAttention } from "@/lib/workspaces/catalog";

const SECTIONS = [
  { key: "attention", title: "Needs attention", empty: "No recommendation for this area right now." },
  { key: "assigned", title: "Assigned to you", empty: "Nothing is assigned to you." },
  { key: "blocked", title: "Blocked", empty: "Nothing is blocked." },
  { key: "overdue", title: "Overdue", empty: "Nothing is overdue." },
  { key: "evidence", title: "Evidence missing", empty: "No required evidence is missing." },
  { key: "approvals", title: "Waiting for your decision", empty: "No decision is waiting for you." }
] as const;
const tone: Record<string, string> = { critical: "bg-rose-100 text-rose-900", high: "bg-amber-100 text-amber-900", urgent: "bg-rose-100 text-rose-900" };
const when = (v: string) => new Date(v).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: v.length > 10 ? "short" : undefined });

/** Phase 13 §40: the six questions every employee's home answers, with the next action first. Counts are read by the database under the reader's role. */
export function AttentionPanel({ data, compact = false }: { data: WorkspaceAttention; compact?: boolean }) {
  const next = data.next_action;
  return <section aria-labelledby="ws-attention" className="space-y-3">
    <h2 id="ws-attention" className="sr-only">What needs you</h2>
    {next ? <Link href={next.href} className="block min-w-0 rounded-3xl border-2 border-slate-900 bg-slate-900 p-4 text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2">
      <p className="text-xs font-bold uppercase tracking-wide text-slate-300">Next action</p>
      <p className="mt-1 text-lg font-black [overflow-wrap:anywhere]">{next.title}</p>
      {next.detail ? <p className="mt-1 text-sm text-slate-200 [overflow-wrap:anywhere]">{next.detail}</p> : null}
    </Link> : <p className="rounded-3xl border border-emerald-200 bg-emerald-50 p-4 text-sm font-semibold text-emerald-900">Nothing is waiting on you in this workspace.</p>}
    <ul className={`grid gap-3 ${compact ? "sm:grid-cols-3 xl:grid-cols-6" : "sm:grid-cols-2 xl:grid-cols-3"}`}>
      {SECTIONS.map((s) => {
        const sec = data[s.key];
        return <li key={s.key} className="min-w-0 rounded-2xl border border-slate-200 bg-white p-4">
          <Link href={sec.href} className="flex items-baseline justify-between gap-2 rounded focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2">
            <span className="font-bold">{s.title}</span>
            <span className="text-2xl font-black tabular-nums">{sec.state === "unavailable" || sec.count === null ? <span className="text-sm font-semibold text-amber-800">Unavailable</span> : sec.count}</span>
          </Link>
          {compact ? null : sec.state === "unavailable" ? <p className="mt-2 text-sm text-amber-800">Could not be read; the number is unknown, not zero.</p>
            : sec.items.length === 0 ? (sec.count ? null : <p className="mt-2 text-sm text-slate-500">{s.empty}</p>)
            : <ul className="mt-2 space-y-2 text-sm">{sec.items.map((it, n) => <li key={`${it.href}:${n}`} className="min-w-0">
              <Link href={it.href} className="font-semibold underline [overflow-wrap:anywhere]">{it.title}</Link>
              {it.severity && tone[it.severity] ? <span className={`ml-2 rounded-full px-2 text-xs font-bold ${tone[it.severity]}`}>{it.severity}</span> : null}
              {it.detail || it.due ? <p className="text-xs text-slate-600 [overflow-wrap:anywhere]">{it.detail}{it.detail && it.due ? " · " : ""}{it.due ? `due ${when(it.due)}` : ""}</p> : null}
            </li>)}</ul>}
        </li>;
      })}
    </ul>
    {data.restricted ? <p className="text-xs text-slate-500">Recommendations about money are shown to owner, admin and accounts.</p> : null}
  </section>;
}
