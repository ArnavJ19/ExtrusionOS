"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { chargeAdviceAction, foundryIntelAction } from "@/lib/actions/foundry-intel";
import type { Advice, Plan } from "@/lib/foundry/charge-advisor";
import { CONVERSION_KEYS, CONVERSION_LABEL, MATERIAL_KIND_LABEL, costPreviewSchema, parseComposition,
  type CostList, type FoundryIntelCommand, type HeatCostSheet, type SetupList } from "@/lib/workflow/foundry-intel";

const inr = (v: number | null | undefined) => v === null || v === undefined ? "—" : `₹${v.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
const kg = (v: number | null | undefined) => v === null || v === undefined ? "—" : `${v.toLocaleString("en-IN", { maximumFractionDigits: 3 })} kg`;
const signed = (v: number | null | undefined) => v === null || v === undefined ? "—" : `${v > 0 ? "+" : ""}${inr(v)}`;

function useSend() {
  const router = useRouter(); const [busy, start] = useTransition(); const [message, setMessage] = useState("");
  const send = (payload: FoundryIntelCommand, done = "Saved.", after?: (data: unknown) => void) => start(async () => {
    const r = await foundryIntelAction(payload); setMessage(r.success ? done : r.error);
    if (r.success) { after?.(r.data); router.refresh(); }
  });
  return { busy, message, send, setMessage };
}

/** One heat's cost sheet: what was charged, what it cost, the credits and the result per accepted kg. */
export function HeatCostSheetView({ sheet }: { sheet: HeatCostSheet }) {
  return (
    <div className="space-y-4 text-sm">
      {sheet.missing.length ? <div role="alert" className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-amber-900"><b>Still needed</b>
        <ul className="list-disc pl-5">{sheet.missing.map((m) => <li key={m}>{m}</li>)}</ul></div> : null}
      {sheet.warnings.length ? <ul className="list-disc rounded-xl border border-slate-200 p-3 pl-8 text-slate-700">{sheet.warnings.map((w) => <li key={w}>{w}</li>)}</ul> : null}
      <div className="overflow-x-auto"><table className="w-full text-left"><thead><tr className="text-xs uppercase text-slate-500"><th>Charged metal</th><th>kg</th><th>Value per kg</th><th>Basis</th></tr></thead>
        <tbody>{sheet.lines.map((l) => <tr key={l.lot_id} className="border-t"><td>{l.label}</td><td>{kg(l.kg)}</td><td>{inr(l.value_per_kg)}</td><td>{l.basis.replaceAll("_", " ")}</td></tr>)}
          {sheet.additions.map((a) => <tr key={a.material_id} className="border-t"><td>{a.name} (addition)</td><td>{kg(a.kg)}</td><td>{inr(a.cost_per_kg)}</td><td>material price</td></tr>)}</tbody></table></div>
      <dl className="grid gap-x-6 gap-y-1 sm:grid-cols-2">
        <dt>Metal</dt><dd>{inr(sheet.metal_cost)}</dd><dt>Master alloy additions</dt><dd>{inr(sheet.additions_cost)}</dd>
        <dt>Conversion</dt><dd>{inr(sheet.conversion_cost)}</dd>
        <dt>Reject credit ({kg(sheet.reject_kg)} at the melt value {inr(sheet.melt_value_per_kg)}/kg)</dt><dd>{sheet.reject_credit === null ? "—" : `−${inr(sheet.reject_credit)}`}</dd>
        <dt>Dross credit ({kg(sheet.dross_kg)})</dt><dd>{sheet.dross_credit === null ? "—" : `−${inr(sheet.dross_credit)}`}</dd>
        <dt>Irrecoverable melt loss</dt><dd>{kg(sheet.irrecoverable_kg)}{sheet.irrecoverable_value !== null ? ` (${inr(sheet.irrecoverable_value)} absorbed)` : ""}</dd>
        <dt className="font-bold">Net heat cost</dt><dd className="font-bold">{inr(sheet.net_cost)}</dd>
        <dt className="font-bold">Accepted billet</dt><dd className="font-bold">{kg(sheet.accepted_kg)}</dd>
        <dt className="font-bold">Actual cost per kg</dt><dd className="font-bold">{inr(sheet.actual_per_kg)}</dd>
        <dt>Standard per kg</dt><dd>{sheet.standard ? `${inr(sheet.standard.total_per_kg)} (from ${sheet.standard.effective_from})` : "No approved standard for this alloy and date"}</dd>
        {sheet.variance ? <><dt>Variance per kg (actual − standard)</dt><dd>{signed(sheet.variance.total_per_kg)} · metal {signed(sheet.variance.metal_per_kg)} · additions {signed(sheet.variance.additions_per_kg)} · conversion {signed(sheet.variance.conversion_per_kg)} · credits {signed(sheet.variance.credits_per_kg)}</dd>
          <dt>Variance on this heat</dt><dd>{signed(sheet.variance.total)}</dd></> : null}
      </dl>
    </div>
  );
}

/** Accounts enter conversion costs, additions and the dross credit; the database computes and fixes the cost. */
export function HeatCostForm({ heatId, initial, materials }: { heatId: string; initial: HeatCostSheet; materials: SetupList["materials"] }) {
  const s = useSend(); const [sheet, setSheet] = useState(initial);
  const read = (form: HTMLFormElement) => {
    const d = new FormData(form);
    const conversion = Object.fromEntries(CONVERSION_KEYS.flatMap((k) => {
      const amount = String(d.get(`${k}_amount`) ?? "").trim();
      return amount === "" ? [] : [[k, { amount: Number(amount), reference: String(d.get(`${k}_reference`) ?? "").trim() }]];
    }));
    const dross = String(d.get("dross") ?? "").trim();
    const additions = materials.flatMap((m) => { const v = String(d.get(`add_${m.id}`) ?? "").trim(); return v === "" || Number(v) === 0 ? [] : [{ material_id: m.id, kg: Number(v) }]; });
    return { heat_id: heatId, conversion, additions, ...(dross === "" ? {} : { dross_credit_per_kg: Number(dross) }) };
  };
  return (
    <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); s.send({ command: "cost.finalize", ...read(e.currentTarget) }, "Heat cost fixed. Credited lots now carry their value."); }}>
      <fieldset className="grid gap-2 sm:grid-cols-3"><legend className="mb-1 text-sm font-bold">Conversion costs for this heat (enter 0 where none)</legend>
        {CONVERSION_KEYS.map((k) => <div key={k} className="contents">
          <label className="text-sm">{CONVERSION_LABEL[k]} ₹<input name={`${k}_amount`} type="number" min={0} step="0.01" className="form-input" /></label>
          <label className="text-sm sm:col-span-2">Reference<input name={`${k}_reference`} minLength={2} maxLength={160} className="form-input" placeholder="Meter reading, issue slip, roster" /></label>
        </div>)}
      </fieldset>
      {materials.length ? <fieldset className="grid gap-2 sm:grid-cols-3"><legend className="mb-1 text-sm font-bold">Master alloy and metal additions (weighed kg)</legend>
        {materials.filter((m) => m.active).map((m) => <label key={m.id} className="text-sm">{m.name}<input name={`add_${m.id}`} type="number" min={0} step="0.001" className="form-input" /></label>)}
      </fieldset> : <p className="text-sm text-slate-600">No charge materials are set up; additions cannot be costed until they are.</p>}
      <label className="block max-w-xs text-sm">Dross credit ₹ per kg (0 if dross has no recovery value)<input name="dross" type="number" min={0} step="0.01" className="form-input" /></label>
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="secondary" disabled={s.busy} onClick={(e) => { const form = e.currentTarget.form; if (!form) return;
          s.send({ command: "cost.preview", ...read(form) }, "Preview updated.", (data) => { const parsed = costPreviewSchema.safeParse(data); if (parsed.success) setSheet(parsed.data.sheet); }); }}>Preview</Button>
        <Button disabled={s.busy || !sheet.finalizable}>Fix the heat cost</Button>
      </div>
      {!sheet.finalizable ? <p className="text-xs text-slate-600">Fixing is enabled once the preview has nothing left in Still needed.</p> : null}
      {s.message ? <p role="status" className="text-sm">{s.message}</p> : null}
      <HeatCostSheetView sheet={sheet} />
    </form>
  );
}

/** Standards are proposed by one person and approved by another; only approved standards give a variance. */
export function CostStandards({ standards }: { standards: CostList["standards"] }) {
  const s = useSend();
  return (
    <div className="space-y-3 text-sm">
      <ul className="space-y-2">{standards.map((st) => <li key={st.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 p-3">
        <span><b>{st.alloy}</b> from {st.effective_from} · metal {inr(st.metal_per_kg)} + additions {inr(st.additions_per_kg)} + conversion {inr(st.conversion_per_kg)} − credits {inr(st.credits_per_kg)} = <b>{inr(st.metal_per_kg + st.additions_per_kg + st.conversion_per_kg - st.credits_per_kg)}/kg</b> · {st.basis} · <i>{st.status}</i></span>
        {st.status === "proposed" ? st.proposed_by_me ? <span className="text-xs text-slate-600">Awaiting another approver</span>
          : <span className="flex gap-2"><Button disabled={s.busy} onClick={() => s.send({ command: "standard.approve", id: st.id }, "Standard approved.")}>Approve</Button>
            <Button variant="secondary" disabled={s.busy} onClick={() => s.send({ command: "standard.reject", id: st.id }, "Standard rejected.")}>Reject</Button></span> : null}
      </li>)}</ul>
      {!standards.length ? <p className="text-slate-600">No cost standard is recorded. Heats are costed without a variance until one is approved.</p> : null}
      <form className="grid gap-2 sm:grid-cols-4" onSubmit={(e) => { e.preventDefault(); const d = new FormData(e.currentTarget); const v = (k: string) => Number(d.get(k));
        s.send({ command: "standard.propose", alloy: String(d.get("alloy")), effective_from: String(d.get("from")), metal_per_kg: v("metal"), additions_per_kg: v("additions"),
          conversion_per_kg: v("conversion"), credits_per_kg: v("credits"), basis: String(d.get("basis")) }, "Standard proposed for approval."); }}>
        <label>Alloy<input name="alloy" required minLength={2} maxLength={40} className="form-input" /></label>
        <label>Effective from<input name="from" type="date" required className="form-input" /></label>
        <label>Metal ₹/kg<input name="metal" type="number" min={0} step="0.01" required className="form-input" /></label>
        <label>Additions ₹/kg<input name="additions" type="number" min={0} step="0.01" required className="form-input" /></label>
        <label>Conversion ₹/kg<input name="conversion" type="number" min={0} step="0.01" required className="form-input" /></label>
        <label>Credits ₹/kg<input name="credits" type="number" min={0} step="0.01" required className="form-input" /></label>
        <label className="sm:col-span-2">Basis<input name="basis" required minLength={5} maxLength={500} className="form-input" placeholder="Budget, trial heats, quotation" /></label>
        <Button disabled={s.busy} className="sm:col-span-4">Propose standard</Button>
      </form>
      {s.message ? <p role="status">{s.message}</p> : null}
    </div>
  );
}

/** Accounts record the metal value of an in-house lot once; credited reject and dross lots already carry theirs. */
export function LotValueForm() {
  const s = useSend();
  return (
    <form className="grid gap-2 text-sm sm:grid-cols-4" onSubmit={(e) => { e.preventDefault(); const d = new FormData(e.currentTarget);
      s.send({ command: "lot.value", lot_id: String(d.get("lot")).trim(), value_per_kg: Number(d.get("value")), reference: String(d.get("reference")) }, "Lot value recorded."); }}>
      <label className="sm:col-span-2">In-house scrap lot id<input name="lot" required className="form-input" placeholder="From the scrap lot page" /></label>
      <label>Value ₹/kg<input name="value" type="number" min={0} step="0.01" required className="form-input" /></label>
      <label>Reference<input name="reference" required minLength={2} maxLength={160} className="form-input" /></label>
      <Button disabled={s.busy} className="sm:col-span-4">Record value once</Button>
      {s.message ? <p role="status" className="sm:col-span-4">{s.message}</p> : null}
    </form>
  );
}

function PlanView({ plan, canSeeCost }: { plan: Plan; canSeeCost: boolean }) {
  return (
    <section className="space-y-2 rounded-2xl border border-slate-200 p-4 text-sm">
      <h3 className="font-bold">{plan.objective === "lowest_cost" ? "Lowest-cost charge" : "Most-scrap charge"}</h3>
      {!plan.feasible ? <p role="alert" className="text-amber-900">{plan.reason}</p> : <>
        <div className="overflow-x-auto"><table className="w-full text-left"><thead><tr className="text-xs uppercase text-slate-500"><th>Charge</th><th>kg</th></tr></thead>
          <tbody>{plan.lines.map((l) => <tr key={l.key} className="border-t"><td>{l.label}{l.kind === "material" ? " (material)" : ""}</td><td>{kg(l.kg)}</td></tr>)}</tbody></table></div>
        <p>Scrap {kg(plan.scrap_kg)} · purchased metal {kg(plan.purchased_kg)}{canSeeCost ? ` · cost ${inr(plan.total_cost)} (${inr(plan.cost_per_kg)}/kg charged)` : ""}</p>
        <div className="overflow-x-auto"><table className="w-full text-left"><thead><tr className="text-xs uppercase text-slate-500"><th>Element</th><th>Predicted %</th><th>Specification %</th><th>Aimed within %</th></tr></thead>
          <tbody>{plan.predicted.map((e) => <tr key={e.element} className="border-t"><td>{e.element}</td><td>{e.predicted}</td><td>{e.min} – {e.max}</td><td>{e.target_min} – {e.target_max}</td></tr>)}</tbody></table></div>
      </>}
    </section>
  );
}

/** The advisor proposes a charge inside the narrowed limits. The furnace team still weighs, charges, tests and releases. */
export function ChargeAdvisorForm({ alloys }: { alloys: string[] }) {
  const [busy, start] = useTransition(); const [error, setError] = useState(""); const [advice, setAdvice] = useState<Advice | null>(null);
  return (
    <div className="space-y-4">
      <form className="grid gap-2 text-sm sm:grid-cols-4" onSubmit={(e) => { e.preventDefault(); const d = new FormData(e.currentTarget);
        const opt = (k: string) => { const v = String(d.get(k) ?? "").trim(); return v === "" ? undefined : Number(v); };
        start(async () => { const r = await chargeAdviceAction({ alloy: String(d.get("alloy")), charge_kg: Number(d.get("charge")), melt_loss_percent: opt("loss"),
          max_scrap_share_percent: opt("share"), excluded: [] }); if (r.success) { setAdvice(r.data); setError(""); } else { setAdvice(null); setError(r.error); } }); }}>
        <label>Alloy{alloys.length ? <select name="alloy" required className="form-input">{alloys.map((a) => <option key={a}>{a}</option>)}</select>
          : <input name="alloy" required minLength={2} maxLength={40} className="form-input" />}</label>
        <label>Furnace charge kg<input name="charge" type="number" min={1} max={200000} step="0.001" required className="form-input" /></label>
        <label>Expected melt loss % (blank uses history)<input name="loss" type="number" min={0} max={20} step="0.01" className="form-input" /></label>
        <label>Most scrap allowed % (optional)<input name="share" type="number" min={0} max={100} step="1" className="form-input" /></label>
        <Button disabled={busy} className="sm:col-span-4">Recommend a charge</Button>
      </form>
      {error ? <p role="alert" className="text-sm text-amber-900">{error}</p> : null}
      {advice ? <div className="space-y-3">
        <ul className="list-disc space-y-1 rounded-xl border border-slate-200 bg-slate-50 p-3 pl-8 text-sm">{advice.notices.map((n) => <li key={n}>{n}</li>)}
          {advice.ready ? <li>Melt loss used: {advice.melt_loss_percent}% ({advice.melt_loss_basis}).</li> : null}</ul>
        {advice.plans.map((p) => <PlanView key={p.objective} plan={p} canSeeCost={advice.can_see_cost} />)}
        {advice.excluded.length ? <details className="text-sm"><summary className="cursor-pointer font-bold">Not considered ({advice.excluded.length})</summary>
          <ul className="list-disc pl-5">{advice.excluded.map((x) => <li key={x.label}>{x.label}: {x.reason}</li>)}</ul></details> : null}
      </div> : null}
    </div>
  );
}

/** Metallurgy records charge materials and element recoveries; accounts add material prices. */
export function ChargeSetup({ setup }: { setup: SetupList }) {
  const s = useSend();
  return (
    <div className="space-y-4 text-sm">
      <div className="overflow-x-auto"><table className="w-full text-left"><thead><tr className="text-xs uppercase text-slate-500"><th>Material</th><th>Kind</th><th>Composition %</th><th>Certificate</th>{setup.can_see_cost ? <th>Price ₹/kg today</th> : null}</tr></thead>
        <tbody>{setup.materials.map((m) => <tr key={m.id} className="border-t"><td>{m.name}{m.active ? "" : " (inactive)"}</td><td>{MATERIAL_KIND_LABEL[m.kind]}</td>
          <td>{Object.entries(m.composition).map(([e, v]) => `${e} ${v}`).join(", ")}</td><td>{m.certificate_reference}</td>{setup.can_see_cost ? <td>{inr(m.cost_per_kg)}</td> : null}</tr>)}</tbody></table></div>
      {!setup.materials.length ? <p className="text-slate-600">No charge materials yet. Add primary aluminium and the master alloys the furnace uses.</p> : null}
      {setup.can_manage_metallurgy ? <form className="grid gap-2 sm:grid-cols-4" onSubmit={(e) => { e.preventDefault(); const d = new FormData(e.currentTarget);
        const composition = parseComposition(String(d.get("composition") ?? ""));
        if (!composition) { s.setMessage("Write the composition as element and percent, for example: Mg 0, Si 0.08, Fe 0.15"); return; }
        s.send({ command: "material.save", name: String(d.get("name")), kind: String(d.get("kind")) as "primary_aluminium", composition, certificate_reference: String(d.get("certificate")) }, "Material saved."); }}>
        <label>Name<input name="name" required minLength={2} maxLength={80} className="form-input" /></label>
        <label>Kind<select name="kind" className="form-input">{Object.entries(MATERIAL_KIND_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
        <label className="sm:col-span-2">Composition % (every specified element; 0 where absent)<input name="composition" required className="form-input" placeholder="Mg 0, Si 0.08, Fe 0.15" /></label>
        <label className="sm:col-span-3">Certificate reference<input name="certificate" required minLength={2} maxLength={120} className="form-input" /></label>
        <Button disabled={s.busy}>Add material</Button>
      </form> : null}
      {setup.can_see_cost && setup.materials.length ? <form className="grid gap-2 sm:grid-cols-4" onSubmit={(e) => { e.preventDefault(); const d = new FormData(e.currentTarget);
        s.send({ command: "material.price", material_id: String(d.get("material")), cost_per_kg: Number(d.get("price")), effective_from: String(d.get("from")), reference: String(d.get("reference")) }, "Price recorded."); }}>
        <label>Material<select name="material" className="form-input">{setup.materials.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</select></label>
        <label>Landed ₹/kg excluding GST<input name="price" type="number" min={0.01} step="0.0001" required className="form-input" /></label>
        <label>Effective from<input name="from" type="date" required className="form-input" /></label>
        <label>Bill or PO reference<input name="reference" required minLength={2} maxLength={120} className="form-input" /></label>
        <Button disabled={s.busy} className="sm:col-span-4">Record price</Button>
      </form> : null}
      <h3 className="pt-2 font-bold">Element recovery and assay uncertainty</h3>
      <div className="overflow-x-auto"><table className="w-full text-left"><thead><tr className="text-xs uppercase text-slate-500"><th>Element</th><th>Recovery %</th><th>Assay uncertainty ±%</th><th>Source</th></tr></thead>
        <tbody>{setup.recoveries.map((r) => <tr key={r.element} className="border-t"><td>{r.element}</td><td>{r.recovery_percent}</td><td>{r.assay_uncertainty_percent}</td><td>{r.source_reference}</td></tr>)}</tbody></table></div>
      {!setup.recoveries.length ? <p className="text-slate-600">No recoveries recorded. The advisor assumes full recovery and does not narrow limits until these are entered from trial heats.</p> : null}
      {setup.can_manage_metallurgy ? <form className="grid gap-2 sm:grid-cols-4" onSubmit={(e) => { e.preventDefault(); const d = new FormData(e.currentTarget);
        s.send({ command: "recovery.set", element: String(d.get("element")).trim(), recovery_percent: Number(d.get("recovery")), assay_uncertainty_percent: Number(d.get("uncertainty")), source_reference: String(d.get("source")) }, "Recovery saved."); }}>
        <label>Element<input name="element" required pattern="[A-Z][a-z]?" className="form-input" placeholder="Mg" /></label>
        <label>Recovery %<input name="recovery" type="number" min={0.01} max={100} step="0.01" required className="form-input" /></label>
        <label>Assay uncertainty ±%<input name="uncertainty" type="number" min={0} max={5} step="0.0001" required className="form-input" /></label>
        <label>Source<input name="source" required minLength={2} maxLength={160} className="form-input" placeholder="Trial heats, spectro calibration" /></label>
        <Button disabled={s.busy} className="sm:col-span-4">Save recovery</Button>
      </form> : null}
      {s.message ? <p role="status">{s.message}</p> : null}
    </div>
  );
}
