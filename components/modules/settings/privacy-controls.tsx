"use client";

import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { exportPrivacySubjectAction, savePrivacyRetentionAction } from "@/lib/actions/privacy";

export function PrivacyControls({ days, enabled }: { days: number; enabled: boolean }) {
  const [kind, setKind] = useState<"email" | "phone">("email");
  const [policyMessage, setPolicyMessage] = useState("");
  const [exportMessage, setExportMessage] = useState("");
  const [saving, save] = useTransition();
  const [exporting, runExport] = useTransition();
  return <div className="grid gap-4 lg:grid-cols-2">
    <Card>
      <CardHeader><h2 className="section-title">Operational contact retention</h2></CardHeader>
      <CardContent className="space-y-4">
        <p className="text-sm text-neutral-600">Remove expired driver details from completed dispatches, device details from old sign-ins, and phone numbers from revoked or expired invitations. The transactions and audit outcomes are retained.</p>
        <form className="space-y-3" onSubmit={event => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          setPolicyMessage("");
          save(async () => {
            const result = await savePrivacyRetentionAction({ days: Number(form.get("days")), enabled: form.get("enabled") === "on", reason: form.get("reason") });
            setPolicyMessage(result.error ?? "Retention policy saved and audited.");
          });
        }}>
          <label className="block space-y-1">
            <span className="form-label">Keep operational contact data for days</span>
            <input className="form-input" type="number" name="days" defaultValue={days} required min={30} max={365} />
          </label>
          <label className="flex items-center gap-2 text-sm font-semibold"><input type="checkbox" name="enabled" defaultChecked={enabled} /> Enable scheduled removal</label>
          <label className="block space-y-1"><span className="form-label">Policy decision reference</span><textarea className="form-input" name="reason" minLength={10} maxLength={300} required /></label>
          <Button type="submit" disabled={saving}>{saving ? "Saving..." : "Save retention policy"}</Button>
          {policyMessage ? <p role="status" className="text-sm">{policyMessage}</p> : null}
        </form>
      </CardContent>
    </Card>
    <Card>
      <CardHeader><h2 className="section-title">Personal data export</h2></CardHeader>
      <CardContent className="space-y-4">
        <p className="text-sm text-neutral-600">Download the staff, invitation, customer and driver contact records that match a verified email or phone. Review the export before providing it to the requester.</p>
        <form className="space-y-3" onSubmit={event => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          setExportMessage("");
          runExport(async () => {
            const result = await exportPrivacySubjectAction({ kind, value: form.get("value"), reason: form.get("reason") });
            if (result.error) return setExportMessage(result.error);
            if (!result.receipt) return;
            const download = URL.createObjectURL(new Blob([JSON.stringify(result.receipt, null, 2)], { type: "application/json" }));
            const anchor = document.createElement("a");
            anchor.href = download;
            anchor.download = "extrusionos-personal-data.json";
            anchor.click();
            window.setTimeout(() => URL.revokeObjectURL(download), 1000);
            setExportMessage("Export downloaded. The request was recorded in Audit Logs.");
          });
        }}>
          <label className="block space-y-1"><span className="form-label">Verified identifier</span>
            <select className="form-input" value={kind} onChange={event => setKind(event.target.value as "email" | "phone")}>
              <option value="email">Email</option><option value="phone">Phone</option>
            </select>
          </label>
          <label className="block space-y-1"><span className="form-label">{kind === "email" ? "Verified email" : "Verified phone"}</span>
            <input className="form-input" type={kind === "email" ? "email" : "tel"} name="value" required maxLength={254} autoComplete="off" />
          </label>
          <label className="block space-y-1"><span className="form-label">Request reference</span><textarea className="form-input" name="reason" minLength={10} maxLength={300} required /></label>
          <Button type="submit" disabled={exporting}>{exporting ? "Preparing..." : "Download contact records"}</Button>
          {exportMessage ? <p role="status" className="text-sm">{exportMessage}</p> : null}
        </form>
      </CardContent>
    </Card>
  </div>;
}
