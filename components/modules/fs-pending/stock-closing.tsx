"use client";

import Link from "next/link";
import { useState } from "react";
import { LOT_OUTCOMES, STOCK_KINDS, type LotOutcome, type StockKindState } from "@/lib/fs-pending/commands";
import { formatWeight } from "@/lib/utils/format";
import { Empty, Failure, Field, Loading, Message, Pager, Pill, Section, buttonClass, formValues, inputClass, secondaryClass, usePendingRead, usePendingWrite, when } from "./client";

function blockers(row: StockKindState) {
  const list = [];
  if (row.differences) list.push(`${row.differences} balance(s) differ from the ledger`);
  if (row.unsigned && row.kind !== "legacy_billet") list.push(`${row.unsigned} opening balance(s) have no signed count`);
  if (row.waiting) list.push(`${row.waiting} old lot(s) have no match`);
  return list;
}

/** FS-08: which kinds of stock have finished moving to the ledger, and what still stops the others. */
export function StockClosing() {
  const { data, error, loading, reload } = usePendingRead("stock_authority_command", "overview", {});
  const { note, busy, save } = usePendingWrite(reload);
  const [open, setOpen] = useState<string | null>(null);
  return <Section title="Changeover to the stock ledger" description="After a kind is closed, its stock can only change through a posted receipt, issue or signed count.">
    <Message value={note} />
    {loading && !data ? <Loading what="stock kinds" /> : null}
    {error ? <Failure text={error} /> : null}
    {data ? <ul className="divide-y rounded-xl border">{data.kinds.map(row => {
      const kind = row.kind as keyof typeof STOCK_KINDS, waiting = blockers(row);
      return <li key={kind} className="space-y-2 p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0"><p className="font-bold">{STOCK_KINDS[kind]} <Pill value={row.closed ? "approved" : "open"} label={row.closed ? "Closed" : "Open"} /></p>
            <p className="text-sm text-neutral-600">{row.records.toLocaleString("en-IN")} record(s) with stock.{" "}
              {row.closed ? `Closed ${when(row.closed.at)}${row.closed.by ? ` by ${row.closed.by}` : ""}. ${row.closed.reason}` : waiting.length ? `${waiting.join("; ")}.` : "Ready to close."}</p></div>
          {data.can_close && (row.closed || !waiting.length) ? <button type="button" className={secondaryClass} aria-expanded={open === kind} onClick={() => setOpen(open === kind ? null : kind)}>{row.closed ? "Reopen" : "Close"}</button> : null}
          {!row.closed && row.unsigned && kind === "finished_stock" ? <Link className="text-sm font-bold underline" href="/inventory/stock-balances">Sign opening counts</Link> : null}
          {!row.closed && row.waiting ? <Link className="text-sm font-bold underline" href="/inventory/billet-reconciliation">Resolve old lots</Link> : null}
        </div>
        {open === kind ? <form className="flex flex-wrap items-end gap-3" onSubmit={event => {
          const values = formValues(event);
          save("stock_authority_command", row.closed ? "reopen_kind" : "close_kind", { kind, reason: values.reason }, row.closed ? `${STOCK_KINDS[kind]} reopened.` : `${STOCK_KINDS[kind]} closed.`);
          setOpen(null);
        }}>
          <div className="min-w-64 flex-1"><Field label={row.closed ? "Why reopen it?" : "What was checked?"}><input className={inputClass} name="reason" required minLength={10} maxLength={500} /></Field></div>
          <button className={buttonClass} disabled={busy}>{row.closed ? "Reopen changeover" : "Close changeover"}</button>
        </form> : null}
      </li>;
    })}</ul> : null}
  </Section>;
}

/** FS-109: an old aggregate lot that matches no physical billets. */
export function ResolveLot({ lotId, lots }: { lotId: string; lots: { id: string; label: string }[] }) {
  const [open, setOpen] = useState(false);
  const [outcome, setOutcome] = useState<LotOutcome>("used_before_go_live");
  const { note, busy, save, requestId } = usePendingWrite(() => setOpen(false));
  return <div className="mt-2 space-y-2">
    <button type="button" className="text-sm font-bold underline" aria-expanded={open} onClick={() => setOpen(!open)}>No matching billets</button>
    <Message value={note} />
    {open ? <form className="space-y-2" onSubmit={event => {
      const values = formValues(event);
      save("stock_authority_command", "propose_lot", { request_id: requestId, lot_id: lotId, outcome, evidence: values.evidence, ...(outcome === "entered_twice" ? { duplicate_of_id: values.duplicate_of_id } : {}) }, "Sent to the owner to confirm.");
    }}>
      <Field label="What happened to it?"><select className={inputClass} value={outcome} onChange={event => setOutcome(event.target.value as LotOutcome)}>{Object.entries(LOT_OUTCOMES).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></Field>
      {outcome === "entered_twice" ? <Field label="Same as lot"><select className={inputClass} name="duplicate_of_id" required defaultValue=""><option value="" disabled>Choose a lot</option>{lots.filter(lot => lot.id !== lotId).map(lot => <option key={lot.id} value={lot.id}>{lot.label}</option>)}</select></Field> : null}
      <Field label="Evidence" hint="Press log page, challan or gate book entry"><textarea className={`${inputClass} py-2`} name="evidence" rows={2} required minLength={10} maxLength={500} /></Field>
      <button className={buttonClass} disabled={busy}>Propose</button>
    </form> : null}
  </div>;
}

export function LotResolutions() {
  const [page, setPage] = useState(1);
  const { data, error, loading, reload } = usePendingRead("stock_authority_command", "lots", { page });
  const { note, busy, save } = usePendingWrite(reload);
  const [refusing, setRefusing] = useState<string | null>(null);
  return <Section id="lot-resolutions" title="Old lots with no matching billets" description="One person proposes, another confirms. The lot's original record and weight stay readable.">
    <Message value={note} />
    {loading && !data ? <Loading what="old lots" /> : null}
    {error ? <Failure text={error} /> : null}
    {data && !data.rows.length ? <Empty>{data.waiting ? `${data.waiting} old lot(s) still have weight and no match.` : "Every old lot is matched or resolved."}</Empty> : null}
    {data?.rows.length ? <ul className="divide-y rounded-xl border">{data.rows.map(row => <li key={row.id} className="space-y-2 p-3 text-sm">
      <p className="font-bold">{row.lot} <span className="font-normal text-neutral-600">{[row.alloy, row.temper].filter(Boolean).join(" ")} · {formatWeight(row.kg)}</span> <Pill value={row.status === "confirmed" ? "approved" : row.status === "refused" ? "rejected" : "proposed"} label={row.status === "proposed" ? "Waiting" : row.status === "confirmed" ? "Confirmed" : "Refused"} /></p>
      <p>{LOT_OUTCOMES[row.outcome]}{row.duplicate_of ? `: same as ${row.duplicate_of}` : ""}. {row.evidence}</p>
      <p className="text-neutral-600">Proposed by {row.proposed_by ?? "staff"}, {when(row.proposed_at)}{row.decided_at ? `. Decided by ${row.decided_by ?? "staff"}, ${when(row.decided_at)}` : ""}{row.note ? `. ${row.note}` : ""}</p>
      {row.status === "proposed" && data.can_decide && !row.mine ? refusing === row.id
        ? <form className="flex flex-wrap items-end gap-2" onSubmit={event => { save("stock_authority_command", "decide_lot", { id: row.id, decision: "refused", note: formValues(event).note }, "Refused."); setRefusing(null); }}>
          <div className="min-w-56 flex-1"><Field label="Why is it refused?"><input className={inputClass} name="note" required minLength={3} maxLength={300} /></Field></div><button className={buttonClass} disabled={busy}>Refuse</button></form>
        : <div className="flex flex-wrap gap-2"><button type="button" className={buttonClass} disabled={busy} onClick={() => save("stock_authority_command", "decide_lot", { id: row.id, decision: "confirmed" }, `${row.lot} resolved.`)}>Confirm: take {formatWeight(row.kg)} off stock</button>
          <button type="button" className={secondaryClass} onClick={() => setRefusing(row.id)}>Refuse</button></div> : null}
    </li>)}</ul> : null}
    {data ? <Pager page={data.page} total={data.total} onPage={setPage} /> : null}
  </Section>;
}
