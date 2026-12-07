"use client";

// FS-87: a camera button and a microphone button for any floor record (help call, incident, permit, checklist,
// breakdown, NCR). Photos are compressed on the phone; voice notes are recorded in the browser (at most 60 s) and
// kept as audio — transcription can come later (FS-50). The database links a file only after checking it was stored
// in this company's folder for this record.
import { useCallback, useEffect, useRef, useState } from "react";
import { Camera, Mic, Square } from "lucide-react";
import { roundHalfUp } from "@/lib/calculations/pcda/rounding";
import { VOICE_MAX_SECONDS, type MediaParent } from "@/lib/floor/shop-floor";
import { compressPhoto, floorMediaUrl, uploadFloorMedia } from "@/lib/floor/media-upload";
import { floorPair, type FloorPair } from "@/lib/i18n/floor";
import { Bi, Flash, floorCall, signal } from "./floor-kit";

export type MediaRow = { id: string; kind: "photo" | "voice"; storage_path: string; mime_type: string; size_bytes: number; duration_seconds: number | null; uploaded_by: string; created_at: string };

function pickAudioType(): string {
  const options = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus", "audio/ogg"];
  try { return options.find(o => typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(o)) ?? "audio/webm"; } catch { return "audio/webm"; }
}

export function MediaCapture({ companyId, parentKind, parentId, t, initial = [], canAdd = true }: { companyId: string; parentKind: MediaParent; parentId: string; t: FloorPair; initial?: MediaRow[]; canAdd?: boolean }) {
  const [media, setMedia] = useState<MediaRow[]>(initial);
  const [busy, setBusy] = useState(false); const [message, setMessage] = useState<{ tone: "ok" | "fail"; text: string } | null>(null);
  const [recording, setRecording] = useState(false); const [seconds, setSeconds] = useState(0);
  const recorder = useRef<MediaRecorder | null>(null); const chunks = useRef<Blob[]>([]); const started = useRef(0); const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  const photoInput = useRef<HTMLInputElement>(null);

  const link = useCallback(async (blob: Blob, mime: string, kind: "photo" | "voice", duration?: number) => {
    setBusy(true); setMessage(null);
    try {
      const path = await uploadFloorMedia(companyId, parentKind, parentId, blob, mime);
      const r = await floorCall<{ media: MediaRow[] }>("add_media", { parent_kind: parentKind, parent_id: parentId, kind, storage_path: path, mime_type: mime.split(";")[0], size_bytes: blob.size,
        ...(kind === "voice" ? { duration_seconds: Math.max(1, Math.min(120, roundHalfUp(duration ?? 1))) } : {}) });
      if (!r.success) throw new Error(r.error);
      setMedia(r.data.media); signal("ok"); setMessage({ tone: "ok", text: t("sf.mediaSaved").main });
    } catch (e) { signal("fail"); setMessage({ tone: "fail", text: e instanceof Error && e.message ? e.message : t("sf.mediaFailed").main }); }
    finally { setBusy(false); }
  }, [companyId, parentKind, parentId, t]);

  async function takePhoto(file: File | undefined) {
    if (!file) return;
    try { await link(await compressPhoto(file), "image/jpeg", "photo"); } catch (e) { signal("fail"); setMessage({ tone: "fail", text: e instanceof Error ? e.message : t("sf.mediaFailed").main }); }
  }
  function stop() { try { recorder.current?.stop(); } catch { /* already stopped */ } }
  async function record() {
    if (recording) { stop(); return; }
    let stream: MediaStream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); } catch { signal("fail"); setMessage({ tone: "fail", text: t("sf.micBlocked").main }); return; }
    const type = pickAudioType();
    const r = new MediaRecorder(stream, { mimeType: type });
    chunks.current = []; started.current = Date.now(); setSeconds(0); setRecording(true); recorder.current = r;
    r.ondataavailable = e => { if (e.data.size) chunks.current.push(e.data); };
    r.onstop = () => {
      if (timer.current) clearInterval(timer.current);
      stream.getTracks().forEach(track => track.stop()); setRecording(false);
      const duration = (Date.now() - started.current) / 1000;
      const blob = new Blob(chunks.current, { type: r.mimeType || type });
      if (blob.size) void link(blob, (r.mimeType || type), "voice", duration);
    };
    r.start(1000);
    timer.current = setInterval(() => { const s = Math.floor((Date.now() - started.current) / 1000); setSeconds(s); if (s >= VOICE_MAX_SECONDS) stop(); }, 250);
  }
  useEffect(() => () => { if (timer.current) clearInterval(timer.current); try { recorder.current?.stop(); } catch { /* gone */ } }, []);

  return <section aria-label={t("sf.evidence").main} className="space-y-3 rounded-2xl border-2 border-slate-200 bg-white p-4">
    <p className="font-black">{t("sf.evidence").main}</p>
    {canAdd ? <div className="grid grid-cols-2 gap-3">
      <button type="button" disabled={busy || recording} onClick={() => photoInput.current?.click()} className="floor-btn flex min-h-16 items-center justify-center gap-2 rounded-2xl bg-slate-950 px-3 text-lg font-black text-white disabled:opacity-50">
        <Camera className="h-6 w-6" aria-hidden="true" /><Bi {...t("sf.photo")} /></button>
      <input ref={photoInput} type="file" accept="image/*" capture="environment" className="hidden" onChange={e => { const f = e.target.files?.[0]; e.target.value = ""; void takePhoto(f); }} />
      <button type="button" disabled={busy} onClick={() => void record()} aria-pressed={recording}
        className={`floor-btn flex min-h-16 items-center justify-center gap-2 rounded-2xl px-3 text-lg font-black disabled:opacity-50 ${recording ? "bg-rose-600 text-white" : "bg-slate-950 text-white"}`}>
        {recording ? <><Square className="h-6 w-6" aria-hidden="true" />{t("sf.stop", { s: VOICE_MAX_SECONDS - seconds }).main}</> : <><Mic className="h-6 w-6" aria-hidden="true" /><Bi {...t("sf.record")} /></>}</button>
    </div> : null}
    {busy ? <p role="status" className="font-semibold">{t("sf.uploading").main}</p> : null}
    {message ? <Flash tone={message.tone}>{message.text}</Flash> : null}
    {media.length ? <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3">{media.map(m => <li key={m.id}><MediaItem row={m} /></li>)}</ul> : <p className="text-sm text-slate-500">{t("sf.noEvidence").main}</p>}
  </section>;
}

function MediaItem({ row }: { row: MediaRow }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => { let live = true; void floorMediaUrl(row.storage_path).then(u => { if (live) setUrl(u); }).catch(() => undefined); return () => { live = false; }; }, [row.storage_path]);
  const when = new Date(row.created_at).toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit" });
  return <figure className="space-y-1 rounded-xl border bg-slate-50 p-2">
    {/* eslint-disable-next-line @next/next/no-img-element -- short-lived signed Storage URL; next/image would proxy and cache a private photo. */}
    {row.kind === "photo" ? (url ? <a href={url} target="_blank" rel="noreferrer"><img src={url} alt={`Photo by ${row.uploaded_by}`} className="aspect-square w-full rounded-lg object-cover" /></a> : <div className="aspect-square w-full animate-pulse rounded-lg bg-slate-200" />)
      : (url ? <audio controls preload="none" src={url} className="w-full" /> : <div className="h-10 animate-pulse rounded bg-slate-200" />)}
    <figcaption className="text-xs text-slate-600">{row.kind === "voice" ? `${row.duration_seconds ?? "?"} s · ` : ""}{row.uploaded_by} · {when}</figcaption>
  </figure>;
}

/** Photo and voice notes for an existing record whose screen does not carry the company (breakdowns, NCRs). */
export function RecordMedia({ parentKind, parentId, canAdd = true }: { parentKind: MediaParent; parentId: string; canAdd?: boolean }) {
  const [state, setState] = useState<{ companyId: string; media: MediaRow[] } | null>(null); const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true; setState(null);
    void floorCall<{ media: MediaRow[]; company_id: string }>("media", { parent_kind: parentKind, parent_id: parentId }).then(r => {
      if (!live) return; if (r.success) setState({ companyId: r.data.company_id, media: r.data.media }); else setError(r.error);
    });
    return () => { live = false; };
  }, [parentKind, parentId]);
  if (error) return <p className="text-xs text-slate-500">Photos and voice notes: {error}</p>;
  if (!state) return null;
  return <MediaCapture key={parentId} companyId={state.companyId} parentKind={parentKind} parentId={parentId} t={floorPair("en", false)} initial={state.media} canAdd={canAdd} />;
}
