"use client";

import { useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { ReviewDialog } from "@/components/ui/review-dialog";

type ActionResult = { success: true } | { success: false; error: string };

export function ConsequenceReview({ title, confirmLabel, variant, onClose, onConfirm, children }: {
  title: string;
  confirmLabel: string;
  variant?: "primary" | "danger";
  onClose: () => void;
  onConfirm: () => ActionResult | Promise<ActionResult>;
  children: ReactNode;
}) {
  const inFlight = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function confirm() {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      const result = await onConfirm();
      if (result.success) onClose();
      else setError(result.error);
    } catch {
      setError("The result could not be confirmed. Refresh the record and check its status before retrying.");
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return (
    <ReviewDialog title={title} busy={busy} onClose={onClose}>
      <div className="space-y-4 text-sm text-slate-700">
        {children}
        {busy ? <p role="status">Saving changes...</p> : null}
        {error ? <p role="alert" className="rounded-xl bg-red-50 p-3 text-red-800">{error}</p> : null}
        <Button type="button" className="min-h-11" variant={variant} disabled={busy} onClick={() => void confirm()}>
          {confirmLabel}
        </Button>
      </div>
    </ReviewDialog>
  );
}
