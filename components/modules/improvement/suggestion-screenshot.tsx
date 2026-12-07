"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { createClient } from "@/lib/supabase/browser";

const bucket = "improvement-screenshots";
const imageTypes = ["image/png", "image/jpeg", "image/webp"];
const maxSize = 5 * 1024 * 1024;

export function SuggestionScreenshot({ companyId, suggestionId, canUpload }: { companyId: string; suggestionId: string; canUpload: boolean }) {
  const path = `${companyId}/${suggestionId}/screenshot`;
  const [state, setState] = useState<"checking" | "missing" | "available" | "unavailable">("checking");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    async function check() {
      try {
        const result = await createClient().storage.from(bucket).exists(path);
        if (active) setState(result.data ? "available" : "missing");
      } catch {
        if (active) setState("unavailable");
      }
    }
    void check();
    return () => { active = false; };
  }, [path]);

  async function upload(file: File | null) {
    if (!file || busy) return;
    if (!imageTypes.includes(file.type) || !file.size || file.size > maxSize) {
      setMessage("Choose a PNG, JPEG or WebP image up to 5 MB.");
      return;
    }
    setBusy(true);
    setMessage("");
    try {
      const storage = createClient().storage.from(bucket);
      const result = await storage.upload(path, file, { contentType: file.type, upsert: false });
      if (result.error) {
        const existing = await storage.exists(path);
        if (!existing.data) throw result.error;
      }
      setState("available");
      setMessage("Screenshot attached.");
    } catch {
      setMessage("The screenshot could not be attached. Check your connection and try the same file again.");
    } finally {
      setBusy(false);
    }
  }

  async function download() {
    if (busy) return;
    setBusy(true);
    setMessage("");
    try {
      const { data, error } = await createClient().storage.from(bucket).download(path);
      if (error || !data) throw new Error("Screenshot unavailable");
      const url = URL.createObjectURL(data);
      const link = document.createElement("a");
      link.href = url;
      const extension = imageTypes.includes(data.type) ? data.type.split("/")[1] : "image";
      link.download = `feedback-screenshot.${extension}`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      setMessage("The screenshot could not be downloaded. Check that you still have access and try again.");
    } finally {
      setBusy(false);
    }
  }

  return <div className="space-y-2 border-t border-slate-200 pt-3">
    <h3 className="text-sm font-bold text-slate-900">Screenshot</h3>
    {state === "available" ? <Button type="button" variant="secondary" disabled={busy} onClick={() => void download()}>Download screenshot</Button> : null}
    {["missing", "unavailable"].includes(state) && canUpload ? <form className="space-y-2" onSubmit={event => {
      event.preventDefault();
      const file = new FormData(event.currentTarget).get("screenshot");
      void upload(file instanceof File ? file : null);
    }}>
      <label className="block text-sm font-semibold">Choose a screenshot
        <input className="mt-1 block max-w-full text-sm" name="screenshot" type="file" accept={imageTypes.join(",")} required disabled={busy} />
      </label>
      <p className="text-xs text-slate-600">Crop out customer details, prices and passwords before attaching the image.</p>
      <Button type="submit" variant="secondary" disabled={busy}>{busy ? "Attaching image" : "Attach screenshot"}</Button>
    </form> : null}
    {state === "checking" ? <p className="text-sm text-slate-600">Checking for a screenshot.</p> : null}
    {state === "missing" && !canUpload ? <p className="text-sm text-slate-600">No screenshot attached.</p> : null}
    {state === "unavailable" ? <p className="text-sm text-slate-600">Screenshot access could not be checked.</p> : null}
    {message ? <p role="status" className="text-sm font-semibold text-slate-700">{message}</p> : null}
  </div>;
}
