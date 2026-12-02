"use client";

import { useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Activity, ClipboardList, FileUp, MessageSquare, Ruler } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { openAssistedSupplierReviewAction } from "@/lib/actions/purchase-lifecycle";
import { canUseFactoryRequest, factoryDraftKinds, factoryImageBytes, type FactoryAnswer, type FactoryMode, type FactoryProposal, type FactoryRequest } from "@/lib/ai/factory-assistant";
import { formatFixedDecimal } from "@/lib/utils/fixed-decimal";

const tabs = {
  ask: { label: "Ask the factory", icon: MessageSquare },
  intake: { label: "Document intake", icon: FileUp },
  signals: { label: "Anomalies", icon: Activity },
  draft: { label: "Draft notes", icon: ClipboardList },
  drawing: { label: "Drawing assist", icon: Ruler },
};
const draftLabels = { follow_up: "Order follow-up", ncr: "NCR summary from an inspection", handover: "Shift handover note" };
const documentLabels = { customer_po: "Customer purchase order", supplier_bill: "Supplier bill" };
const sampleId = "00000000-0000-4000-8000-000000000001";
const examples = ["Which orders are late and why?", "What was recovery on die DIE-214 this quarter?"];
const linkStyle = "font-semibold text-blue-800 underline underline-offset-2";

function SourceAnswer({ title, description, evidence }: FactoryAnswer) {
  return <section className="space-y-3">
    <h3 className="text-base font-bold text-slate-950">{title}</h3>
    <p className="text-sm leading-relaxed text-slate-700">{description}</p>
    {evidence.length > 0 ? <ul className="divide-y rounded-xl border border-slate-200">
      {evidence.map((item) => <li key={item.href} className="px-3 py-2.5">
        <Link className={linkStyle} href={item.href}>{item.label}</Link>
        <p className="mt-0.5 text-sm text-slate-600">{item.detail}</p>
      </li>)}
    </ul> : null}
  </section>;
}

function encodeImage(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
    reader.onerror = () => reject(new Error("The selected photo could not be read."));
    reader.readAsDataURL(file);
  });
}

function referenceId(value: string) {
  const match = /([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})(?:[/?#].*|$)/i.exec(value.trim());
  return match?.[1] ?? "";
}

type DraftKind = typeof factoryDraftKinds[number];
type IntakeKind = keyof typeof documentLabels;

export function FactoryAssistant({ role, modes, vision, initialDraft }: {
  role: string; modes: FactoryMode[]; vision: boolean; initialDraft?: { kind: DraftKind; record: string };
}) {
  const draftKinds = factoryDraftKinds.filter((kind) => canUseFactoryRequest(role, { mode: "draft", kind, id: sampleId }));
  const documentKinds = (Object.keys(documentLabels) as IntakeKind[]).filter((kind) => canUseFactoryRequest(role, { mode: "intake", kind, text: "" }));
  const draftPrefill = initialDraft && draftKinds.includes(initialDraft.kind) ? initialDraft : null;
  const [mode, setMode] = useState<FactoryMode>(draftPrefill ? "draft" : modes[0]);
  const [draftKind, setDraftKind] = useState<DraftKind>(draftPrefill?.kind ?? draftKinds[0] ?? "follow_up");
  const [record, setRecord] = useState(draftPrefill?.record ?? "");
  const [intakeKind, setIntakeKind] = useState<IntakeKind>(documentKinds[0] ?? "customer_po");
  const [text, setText] = useState("");
  const [question, setQuestion] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [notice, setNotice] = useState("");
  const [output, setOutput] = useState<{ requestId: string; provider: string; proposal: FactoryProposal } | null>(null);
  const [draftText, setDraftText] = useState("");
  const pending = useRef(false);
  const router = useRouter();

  function changeTab(tab: FactoryMode) {
    setMode(tab);
    setOutput(null);
    setMessage("");
    setNotice("");
    setText("");
    setFile(null);
    setConsent(false);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setMessage("");
    setNotice("");
    setOutput(null);
    try {
      const withDocument = mode === "intake" || mode === "drawing";
      const image = withDocument && file && (file.type === "image/jpeg" || file.type === "image/png")
        ? { mime: file.type, consent, base64: await encodeImage(file) } : undefined;
      const documentText = withDocument && file && !image ? await file.text() : image ? "" : text;
      const command: FactoryRequest = mode === "ask" ? { mode, question }
        : mode === "signals" ? { mode }
        : mode === "drawing" ? { mode, text: documentText }
        : mode === "intake" ? { mode, kind: intakeKind, text: documentText }
        : { mode, kind: draftKind, id: referenceId(record) };
      if (command.mode === "draft" && !command.id) throw new Error("Paste the record link or its ID.");
      const requestId = crypto.randomUUID();
      const response = await fetch("/api/ai/factory-assistant", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ requestId, command, image, sourceName: withDocument ? file?.name : undefined }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "The assistant could not complete this request.");
      const proposal = result.proposal as FactoryProposal;
      setOutput({ requestId, proposal, provider: result.provider });
      if (proposal.mode === "draft") setDraftText(proposal.text);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "The assistant could not complete this request.");
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  async function openSupplierReview(requestId: string) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setMessage("");
    try {
      const result = await openAssistedSupplierReviewAction(requestId);
      if (!result.success) setMessage(result.error);
      else router.push(result.data.href);
    } catch {
      setMessage("Could not open the supplier review. Retry the same proposal.");
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  async function copy(value: string) {
    setMessage("");
    try {
      await navigator.clipboard.writeText(value);
      setNotice("Copied to clipboard.");
    } catch {
      setMessage("Clipboard access is unavailable. Select and copy the text.");
    }
  }

  const withDocument = mode === "intake" || mode === "drawing";
  const uploadIsImage = file?.type === "image/jpeg" || file?.type === "image/png";
  const response = output?.proposal;
  const drawingNote = response?.mode === "drawing" ? [
    response.weightKgPerM !== null ? `Section weight ${formatFixedDecimal(response.weightKgPerM, 3)} kg/m (${response.weightBasis})` : null,
    response.ccdMm !== null ? `Circumscribing circle diameter ${formatFixedDecimal(response.ccdMm, 2)} mm` : null,
  ].filter(Boolean).join("\n") : "";

  return <div className="space-y-4">
    <nav aria-label="Factory Assistant tools" className="flex flex-wrap gap-2">
      {modes.map((tab) => {
        const Icon = tabs[tab].icon;
        return <button key={tab} type="button" disabled={busy} aria-pressed={tab === mode}
          onClick={() => changeTab(tab)} className={`flex items-center gap-2 rounded-xl border px-3 py-2 text-sm font-semibold ${tab === mode ? "border-slate-950 bg-slate-950 text-white" : "border-slate-200 bg-white text-slate-700"}`}>
          <Icon aria-hidden="true" className="h-4 w-4" />{tabs[tab].label}
        </button>;
      })}
    </nav>
    <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.25fr)]">
      <Card className="min-w-0"><CardContent>
        <h2 className="mb-3 text-lg font-bold">{tabs[mode].label}</h2>
        <form onSubmit={submit} className="space-y-4">
          {mode === "ask" ? <>
            <label className="block text-sm font-semibold">Question
              <textarea className="form-input mt-1 min-h-24" required minLength={3} maxLength={300} value={question} onChange={(event) => setQuestion(event.target.value)} />
            </label>
            <div className="flex flex-wrap gap-2">{examples.map((example) => <button type="button" key={example}
              className="rounded-lg bg-slate-100 px-3 py-2 text-left text-xs font-semibold text-slate-700" onClick={() => setQuestion(example)}>{example}</button>)}</div>
          </> : null}
          {mode === "signals" ? <p className="text-sm text-slate-700">Check recent production, foundry, payment and die records available to your role.</p> : null}
          {mode === "draft" ? <>
            <label className="block text-sm font-semibold">Draft type<select className="form-input mt-1" value={draftKind} onChange={(event) => setDraftKind(event.target.value as DraftKind)}>
              {draftKinds.map((kind) => <option key={kind} value={kind}>{draftLabels[kind]}</option>)}
            </select></label>
            <label className="block text-sm font-semibold">Record link or ID<input className="form-input mt-1" required maxLength={500} value={record} onChange={(event) => setRecord(event.target.value)} />
            </label>
          </> : null}
          {withDocument ? <>
            {mode === "intake" ? <label className="block text-sm font-semibold">Document type<select className="form-input mt-1" value={intakeKind} onChange={(event) => setIntakeKind(event.target.value as IntakeKind)}>
              {documentKinds.map((kind) => <option key={kind} value={kind}>{documentLabels[kind]}</option>)}
            </select></label> : null}
            <label className="block text-sm font-semibold">{mode === "drawing" ? "Drawing labels and measurements" : "Document or forwarded email text"}
              <textarea className="form-input mt-1 min-h-32" disabled={Boolean(file)} required={!file} minLength={10} maxLength={20_000}
                value={text} onChange={(event) => setText(event.target.value)}
                placeholder={mode === "drawing" ? "Section area: 425 mm²\nCircumscribing circle diameter: 52 mm" : "Paste the source text and keep each item on its own line."} />
            </label>
            <label className="block text-sm font-semibold">Upload source
              <input key={mode} type="file" className="form-input mt-1" accept={vision ? ".txt,.csv,image/jpeg,image/png" : ".txt,.csv"}
                onChange={(event) => {
                  const choice = event.target.files?.[0] ?? null;
                  setFile(null); setConsent(false); setMessage("");
                  if (!choice) return;
                  const image = ["image/jpeg", "image/png"].includes(choice.type);
                  if (choice.size > (image ? factoryImageBytes : 80_000) || (image ? !vision : !/\.(txt|csv)$/i.test(choice.name))) {
                    event.target.value = "";
                    setMessage("Choose a text or CSV file under 80 KB, or a JPEG/PNG under 2 MB when photo transcription is enabled.");
                    return;
                  }
                  setFile(choice);
                }} />
            </label>
            {uploadIsImage ? <label className="flex items-start gap-2 text-sm text-slate-700"><input type="checkbox" checked={consent} onChange={(event) => setConsent(event.target.checked)} />
              Send this image to the configured NVIDIA service for transcription.</label> : null}
            {!vision ? <p className="text-xs text-slate-600">Photo transcription is unavailable. Paste text or upload a text or CSV file.</p> : null}
          </> : null}
          <Button disabled={busy || (uploadIsImage && !consent)} type="submit">
            {busy ? "Working..." : mode === "ask" ? "Ask" : mode === "signals" ? "Check for anomalies" : mode === "drawing" ? "Estimate from drawing" : "Prepare proposal"}
          </Button>
        </form>
        {message ? <p role="alert" className="mt-3 rounded-lg bg-rose-50 p-3 text-sm text-rose-900">{message}</p> : null}
      </CardContent></Card>
      {response ? <Card className="min-w-0"><CardContent className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-bold">{response.mode === "ask" ? "Answer and evidence" : response.mode === "signals" ? "Screening results" : "Proposal for review"}</h2>
          <span className="text-xs font-semibold text-slate-600">{output.provider === "nvidia" ? "NVIDIA transcription" : "Local analysis"}</span>
        </div>
        {response.mode === "ask" ? <SourceAnswer {...response.answer} /> : null}
        {response.mode === "signals" ? <div className="grid gap-4">{response.groups.map((group) => <div key={group.group} className="rounded-xl border p-3">
          <SourceAnswer {...group} />
          {!group.evidence.length && !group.description.startsWith("Source records") ? <p className="mt-2 text-sm text-slate-600">No flags in this sample.</p> : null}
        </div>)}</div> : null}
        {response.mode === "draft" ? <>
          <SourceAnswer {...response.answer} />
          <label className="block text-sm font-semibold">Editable draft<textarea className="form-input mt-1 min-h-36" value={draftText} onChange={(event) => setDraftText(event.target.value)} /></label>
          <Button type="button" variant="secondary" onClick={() => copy(draftText)}>Copy draft</Button>
        </> : null}
        {response.mode === "intake" ? <>
          <p className="text-sm text-slate-700">{response.sourceName} · {response.reference ?? "Reference needs review"}{response.documentDate ? ` · ${response.documentDate}` : ""}</p>
          <pre className="max-h-64 overflow-y-auto whitespace-pre-wrap break-words rounded-xl bg-slate-50 p-3 text-sm">{response.lines.join("\n")}</pre>
          <p className="text-sm text-slate-700">Compare the extracted text with the original before confirming any line.</p>
          {response.kind === "supplier_bill" ? <Button disabled={busy} type="button" onClick={() => openSupplierReview(output.requestId)}>Open supplier bill review</Button>
            : <Link className={linkStyle} href={`/tasks/specialist/new?action=intake.submit&assistant=${output.requestId}`}>Open customer PO review</Link>}
        </> : null}
        {response.mode === "drawing" ? <>
          <dl className="grid gap-3 sm:grid-cols-2">
            <div className="rounded-xl border p-3"><dt className="text-sm text-slate-600">Section weight</dt><dd className="text-lg font-bold">
              {response.weightKgPerM === null ? "Needs a verified value" : `${formatFixedDecimal(response.weightKgPerM, 3)} kg/m`}</dd>
              {response.weightBasis ? <p className="text-xs text-slate-600">{response.weightBasis}</p> : null}</div>
            <div className="rounded-xl border p-3"><dt className="text-sm text-slate-600">Circumscribing circle</dt><dd className="text-lg font-bold">
              {response.ccdMm === null ? "Needs a dimension" : `${formatFixedDecimal(response.ccdMm, 2)} mm`}</dd></div>
          </dl>
          {response.evidence.length ? <p className="text-sm text-slate-700">Drawing evidence · {response.evidence.join(" · ")}</p> : null}
          <p className="text-sm text-slate-700">Confirm the measurements with Engineering before quoting.</p>
          <div className="flex flex-wrap items-center gap-3">
            {drawingNote ? <Button type="button" variant="secondary" onClick={() => copy(drawingNote)}>Copy quote note</Button> : null}
            <Link className={linkStyle} href="/ai/quotation-assistant">Open quotation assistant</Link>
          </div>
        </> : null}
        {notice ? <p role="status" className="text-sm text-slate-700">{notice}</p> : null}
      </CardContent></Card> : null}
    </div>
  </div>;
}
