"use client";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { when } from "@/lib/trade/model";
import { Field, Message, input, useTradeContext } from "./kit";

type Item = { id: string; caption: string | null; mime: string; by: string; at: string };
/** Photos and papers of one record. A file cannot be changed or removed once saved; a better one is added beside it. */
export function Evidence({ kind, id, items }: { kind: "doc" | "lot" | "problem"; id: string; items: Item[] }) {
  const { t } = useTradeContext();
  const router = useRouter(), file = useRef<HTMLInputElement>(null), key = useRef(""), [caption, setCaption] = useState(""), [name, setName] = useState(""), [busy, setBusy] = useState(false), [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const send = async () => {
    const f = file.current?.files?.[0]; if (!f) return; if (f.size > 4 * 1024 * 1024) { setMessage({ ok: false, text: "Choose a file under 4 MB." }); return; }
    setBusy(true); key.current ||= crypto.randomUUID(); const body = new FormData(); for (const [k, v] of Object.entries({ kind, id, caption, request_id: key.current })) body.set(k, v); body.set("file", f);
    const r = await fetch("/api/ims/evidence", { method: "POST", body }).then(async x => ({ ok: x.ok, text: x.ok ? "Evidence saved" : (await x.json()).error as string }), () => ({ ok: false, text: "The upload is not confirmed. Reload the page before trying again." }));
    setBusy(false); setMessage(r); if (r.ok) { key.current = ""; setCaption(""); setName(""); if (file.current) file.current.value = ""; router.refresh(); }
  };
  return <section className="rounded-3xl border border-slate-200 bg-white p-4 sm:p-5"><h2 className="mb-3 font-bold">{t("Photos and papers")}</h2>{items.length ? <ul className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-3">{items.map(x => <li key={x.id} className="text-xs"><a className="block font-bold underline" href={`/api/ims/evidence?id=${x.id}`} target="_blank" rel="noreferrer">
    {/* eslint-disable-next-line @next/next/no-img-element -- private file behind the signed-in route */}
    {x.mime === "application/pdf" ? <span className="flex h-24 items-center justify-center rounded-xl border bg-slate-50">{t("PDF")}</span> : <img src={`/api/ims/evidence?id=${x.id}`} alt={x.caption ?? "Evidence photo"} loading="lazy" className="h-24 w-full rounded-xl border object-cover" />}{x.caption ?? t("Open")}</a>{x.by}, {when(x.at)}</li>)}</ul> : null}
    <div className="grid gap-3"><Field label="Photo or PDF"><input ref={file} className={input} type="file" accept="image/jpeg,image/png,application/pdf" onChange={e => { key.current = ""; setName(e.target.files?.[0]?.name ?? ""); setMessage(null); }} /></Field><Field label="What it shows"><input className={input} value={caption} maxLength={200} onChange={e => setCaption(e.target.value)} /></Field><Button type="button" variant="secondary" className="min-h-11 w-fit" disabled={busy || !name} onClick={send}>{busy ? t("Saving…") : t("Add")}</Button><Message value={message} /></div></section>;
}
