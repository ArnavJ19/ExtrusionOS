"use client";
import type { PrintRow } from "@/lib/documents/views";
import { ActionButton, Feedback, quiet, solid, useDocument } from "./controls";

/** The browser cannot tell whether paper came out, so a person confirms it. */
export function PrintActions({ job }: { job: PrintRow }) {
  const { pending, error, run } = useDocument();
  return <div className="flex flex-wrap items-start gap-2">{["queued", "failed", "opened"].includes(job.state) ? <button type="button" disabled={pending} className={job.state === "opened" ? quiet : solid} onClick={() => { window.open(`/api/pdf/documents?id=${job.instance_id}&copies=${job.copies}`, "_blank", "noopener"); run("print_state", { id: job.id, state: "opened" }); }}>{job.state === "opened" ? "Open again" : "Open to print"}</button> : null}
    {job.state === "opened" ? <ActionButton command="print_state" payload={{ id: job.id, state: "confirmed" }} label="It printed" className={solid} /> : null}
    {["queued", "opened"].includes(job.state) ? <ActionButton command="print_state" payload={{ id: job.id, state: "failed" }} label="It failed" ask={[{ name: "note", label: "What went wrong?" }]} /> : null}
    {["queued", "opened", "failed"].includes(job.state) ? <ActionButton command="print_state" payload={{ id: job.id, state: "cancelled" }} label="Remove" /> : null}<Feedback error={error} /></div>;
}
