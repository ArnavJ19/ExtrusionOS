"use client";
import { useState } from "react";
import { useTradeContext } from "./kit";

/** Hands the PDF to the share sheet of the phone. Where a browser cannot share files, the PDF is saved and WhatsApp opens with the text. */
export function SharePdf({ href, name, text, className }: { href: string; name: string; text: string; className: string }) {
  const { t } = useTradeContext(), [busy, setBusy] = useState(false), [file, setFile] = useState<File | null>(null), [note, setNote] = useState<"" | "saved" | "ready" | "failed">("");
  const hand = async (f: File) => { try { await navigator.share({ files: [f], title: f.name, text }); setNote(""); } catch (e) { const why = e instanceof DOMException ? e.name : ""; if (why === "AbortError") setNote(""); else if (why === "NotAllowedError") setNote("ready"); else setNote("failed"); } };
  const share = async () => {
    setBusy(true); setNote("");
    try {
      let f = file; if (!f) { const r = await fetch(href); if (!r.ok) throw new Error("pdf"); f = new File([await r.blob()], name, { type: "application/pdf" }); setFile(f); }
      if (typeof navigator.canShare === "function" && navigator.canShare({ files: [f] })) await hand(f);
      else { const url = URL.createObjectURL(f), a = document.createElement("a"); a.href = url; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 10_000); setNote("saved"); }
    } catch { setNote("failed"); } finally { setBusy(false); }
  };
  return <><button type="button" className={className} disabled={busy} onClick={() => void share()}>{busy ? t("Working…") : t("Share the PDF")}</button><span role="status" className="text-sm font-semibold empty:hidden">{note === "saved" ? <>{t("The PDF is saved on this device.")} <a className="inline-flex min-h-11 items-center underline" target="_blank" rel="noreferrer" href={`https://wa.me/?text=${encodeURIComponent(text)}`}>{t("Open WhatsApp and attach it")}</a></> : note === "ready" ? t("The PDF is ready. Press the button once more.") : note === "failed" ? t("The PDF could not be shared. Try again.") : null}</span></>;
}
