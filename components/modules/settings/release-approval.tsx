"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { recordSoftwareReleaseAction } from "@/lib/actions/fs-foundation";

export function ReleaseApproval({ commit, deployment, migration }: { commit: string; deployment: string; migration: string }) {
  const router = useRouter();
  const [note, setNote] = useState("");
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return <form className="space-y-4 rounded-2xl border bg-white p-5" onSubmit={async event => {
    event.preventDefault(); if (busy) return; setBusy(true); setError(null);
    try {
      const result = await recordSoftwareReleaseAction({ commit, deployment, migration, note });
      if (!result.success) setError(result.error); else { setNote(""); setChecked(false); router.refresh(); }
    } catch { setError("Approval could not be confirmed. Reload the release record before retrying."); }
    finally { setBusy(false); }
  }}>
    <h2 className="font-bold">Approve this release record</h2>
    <p className="break-all text-sm">Commit {commit}; deployment {deployment}; applied migration {migration}. Approval records this pairing and your identity. It does not publish or deploy anything.</p>
    <label className="block space-y-1"><span className="form-label">Acceptance evidence and approval note</span><textarea className="form-input" required minLength={10} maxLength={2000} value={note} onChange={event => setNote(event.target.value)} /></label>
    <label className="flex items-start gap-3 text-sm"><input type="checkbox" checked={checked} onChange={event => setChecked(event.target.checked)} /><span>I reviewed the build and database pairing above and the acceptance evidence for this environment.</span></label>
    {error ? <p role="alert" className="text-sm text-red-700">{error}</p> : null}
    <Button type="submit" disabled={busy || !checked || note.trim().length < 10}>{busy ? "Recording approval..." : "Record owner approval"}</Button>
  </form>;
}
