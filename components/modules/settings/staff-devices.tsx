"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { ReviewDialog } from "@/components/ui/review-dialog";
import { RecordHistory } from "@/components/modules/shared/record-history";
import { manageStaffAccountSecurityAction, readStaffDevicesAction } from "@/lib/actions/staff-security";

type Device = NonNullable<Awaited<ReturnType<typeof readStaffDevicesAction>>["devices"]>[number];
type SecurityAction = "sign_out_all" | "reset_mfa";

const timestamp = new Intl.DateTimeFormat("en-IN", {
  dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata",
});

export function StaffDevices({ id, name, canManage }: { id: string; name: string; canManage: boolean }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const [devices, setDevices] = useState<Device[] | null>(null);
  const [action, setAction] = useState<SecurityAction>("sign_out_all");
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [receipt, setReceipt] = useState("");

  function load() {
    setOpen(true);
    setError("");
    setReceipt("");
    setDevices(null);
    startTransition(async () => {
      const result = await readStaffDevicesAction(id);
      if (result.error) setError(result.error);
      else setDevices(result.devices ?? []);
    });
  }

  return <>
    <Button type="button" variant="secondary" onClick={load}>Devices</Button>
    {open ? <ReviewDialog title={`Devices for ${name}`} busy={pending} onClose={() => setOpen(false)}>
      <div className="space-y-4">
        {devices === null && pending ? <p role="status">Loading active devices...</p> : null}
        {devices?.length === 0 ? <p className="text-sm text-neutral-600">No active devices.</p> : null}
        {devices?.length ? <ul className="max-h-48 space-y-2 overflow-auto" aria-label="Active devices">
          {devices.map((device, index) => <li key={`${device.signed_in_at}-${index}`} className="rounded-xl border p-3 text-sm">
            <p className="font-semibold">{device.current_device ? "Current device" : "Signed-in device"}</p>
            <p className="break-words text-neutral-600">{device.user_agent || "Browser details unavailable"}</p>
            <p className="text-neutral-600">Signed in {timestamp.format(new Date(device.signed_in_at))}</p>
          </li>)}
        </ul> : null}
        <RecordHistory type="app_users" id={id} />
        {canManage ? <form className="space-y-3 border-t pt-4" onSubmit={event => {
          event.preventDefault();
          setError("");
          setReceipt("");
          startTransition(async () => {
            const result = await manageStaffAccountSecurityAction({ id, action, reason });
            if (result.error) return setError(result.error);
            if (!result.receipt) return;
            setDevices([]);
            setReason("");
            const message = action === "reset_mfa"
              ? `Authenticators removed (${result.receipt.factors}). Sessions signed out (${result.receipt.sessions}).`
              : `Sessions signed out (${result.receipt.sessions}).`;
            setReceipt(message);
            toast.success(message);
            router.refresh();
          });
        }}>
          <label className="block space-y-1">
            <span className="form-label">Account security action</span>
            <select className="form-input" value={action} onChange={event => setAction(event.target.value as SecurityAction)}>
              <option value="sign_out_all">Sign out all devices</option>
              <option value="reset_mfa">Reset two-factor authentication</option>
            </select>
          </label>
          <label className="block space-y-1">
            <span className="form-label">Reason</span>
            <textarea className="form-input" required minLength={10} maxLength={2000} value={reason} onChange={event => setReason(event.target.value)} />
          </label>
          <Button type="submit" disabled={pending || reason.trim().length < 10}>
            {action === "reset_mfa" ? "Reset authenticator and sign out" : "Sign out all devices"}
          </Button>
        </form> : null}
        {error ? <p role="alert" className="text-sm text-red-700">{error}</p> : null}
        {receipt ? <p role="status" className="text-sm font-semibold text-emerald-800">{receipt} Recorded in Audit Logs.</p> : null}
      </div>
    </ReviewDialog> : null}
  </>;
}
