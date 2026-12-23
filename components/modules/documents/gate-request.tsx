"use client";
import { useState } from "react";
import { GATES } from "@/lib/documents/presentation";
import { RecordPicker } from "./generate-form";
import { Feedback, input, solid, useDocument } from "./controls";

export function GateRequest() {
  const { pending, error, done, run } = useDocument(), [gate, setGate] = useState(""), [chosen, setChosen] = useState<{ id: string; label: string }[]>([]), picked = GATES.find(g => g.key === gate);
  return <form className="max-w-2xl space-y-3" onSubmit={e => { e.preventDefault(); const form = e.currentTarget; run("override_request", { gate, anchor_id: chosen[0]?.id, reason: String(new FormData(form).get("reason")) }, () => { form.reset(); setGate(""); setChosen([]); return "Sent to the people who can decide."; }); }}>
    <label className="block text-sm font-semibold">Step<select required value={gate} onChange={e => { setGate(e.target.value); setChosen([]); }} className={`${input} mt-1`}><option value="">Choose</option>{GATES.map(g => <option key={g.key} value={g.key}>{g.label}</option>)}</select></label>
    {picked ? <RecordPicker key={picked.anchor} anchor={picked.anchor} label="Record" chosen={chosen} onChange={setChosen} /> : null}
    <label className="block text-sm font-semibold">Why must the work go on?<input name="reason" required minLength={10} maxLength={500} className={`${input} mt-1`} /></label><Feedback error={error} done={done} /><button disabled={pending || !chosen.length} className={solid}>{pending ? "Sending…" : "Send request"}</button></form>;
}
