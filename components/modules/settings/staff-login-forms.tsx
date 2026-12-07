"use client";

import { FormEvent, useId, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { ReviewDialog } from "@/components/ui/review-dialog";
import { canCreateLoginForRole } from "@/lib/auth/staff-logins";

type Role = { id: string; role_key: string; name: string; is_system?: boolean; is_active?: boolean };
type Dealer = { id: string; dealer_name: string; is_active?: boolean };

const PASSWORD_HINT = "At least 8 characters with an uppercase letter, a lowercase letter and a number.";

async function postJson(url: string, body: unknown) {
  const response = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const payload = await response.json().catch(() => ({}));
  return { ok: response.ok, error: typeof payload.error === "string" ? payload.error : null };
}

export function CreateStaffLoginCard({ roles, dealers, actorRole }: { roles: Role[]; dealers: Dealer[]; actorRole: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [roleId, setRoleId] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [created, setCreated] = useState<{ name: string; username: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fieldId = useId();
  const assignable = roles.filter(role => role.is_system && role.is_active !== false && canCreateLoginForRole(actorRole, role.role_key));
  const selectedRole = assignable.find(role => role.id === roleId);
  const needsDealer = selectedRole ? ["dealer_admin", "dealer_staff"].includes(selectedRole.role_key) : false;
  const activeDealers = dealers.filter(dealer => dealer.is_active !== false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    const username = String(form.get("username") || "").trim().toLowerCase();
    const name = String(form.get("full_name") || "").trim();
    setBusy(true); setError(null); setCreated(null);
    try {
      const result = await postJson("/api/access/logins", {
        full_name: name,
        username,
        email: String(form.get("email") || "") || undefined,
        password: String(form.get("password") || ""),
        role_id: roleId,
        dealer_id: needsDealer ? String(form.get("dealer_id") || "") || null : null,
        phone: String(form.get("phone") || "") || undefined,
        department: String(form.get("department") || "") || undefined,
      });
      if (!result.ok) { setError(result.error ?? "Could not create the login."); return; }
      setCreated({ name, username });
      toast.success(`Login created for ${name}`);
      formElement.reset(); setRoleId(""); setShowPassword(false);
      router.refresh();
    } catch {
      setError("The login could not be confirmed. Reload the user list before retrying.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <div>
          <h2 className="text-lg font-bold text-neutral-950">Create Login</h2>
          <p className="mt-1 text-sm font-medium text-neutral-500">
            Set a username and password and hand them to the staff member. They sign in with the username (or the email, if you add one).
            {actorRole === "admin" ? " Only an owner can create owner or admin logins." : ""}
          </p>
        </div>
      </CardHeader>
      <CardContent>
        <form onSubmit={submit} className="grid gap-4 lg:grid-cols-6" aria-label="Create staff login">
          <label className="block space-y-1.5 lg:col-span-2"><span className="form-label">Full name</span><input className="form-input" name="full_name" required minLength={2} maxLength={180} /></label>
          <label className="block space-y-1.5 lg:col-span-2"><span className="form-label">Username</span><input className="form-input" name="username" required minLength={3} maxLength={32} pattern="[A-Za-z0-9][A-Za-z0-9._\-]{2,31}" autoCapitalize="none" autoCorrect="off" spellCheck={false} autoComplete="off" placeholder="ramesh.press" title="3-32 characters: letters, numbers, dot, dash or underscore" /></label>
          <div className="space-y-1.5 lg:col-span-2">
            <label htmlFor={`${fieldId}-password`} className="form-label block">Password</label>
            <div className="flex gap-2">
              <input id={`${fieldId}-password`} className="form-input" name="password" type={showPassword ? "text" : "password"} required minLength={8} maxLength={72} autoComplete="new-password" aria-describedby={`${fieldId}-hint`} />
              <Button type="button" variant="secondary" aria-pressed={showPassword} onClick={() => setShowPassword(value => !value)}>{showPassword ? "Hide" : "Show"}</Button>
            </div>
            <p id={`${fieldId}-hint`} className="text-xs text-neutral-500">{PASSWORD_HINT}</p>
          </div>
          <label className="block space-y-1.5 lg:col-span-2"><span className="form-label">Role</span>
            <select className="form-input" name="role_id" required value={roleId} onChange={event => setRoleId(event.target.value)}>
              <option value="">Select role</option>
              {assignable.map(role => <option key={role.id} value={role.id}>{role.name}</option>)}
            </select>
          </label>
          {needsDealer ? <label className="block space-y-1.5 lg:col-span-2"><span className="form-label">Dealership</span>
            <select className="form-input" name="dealer_id" required><option value="">Select dealership</option>{activeDealers.map(dealer => <option key={dealer.id} value={dealer.id}>{dealer.dealer_name}</option>)}</select>
          </label> : null}
          <label className="block space-y-1.5 lg:col-span-2"><span className="form-label">Email (optional)</span><input className="form-input" name="email" type="email" maxLength={254} autoComplete="off" /></label>
          <label className="block space-y-1.5"><span className="form-label">Phone (optional)</span><input className="form-input" name="phone" maxLength={180} /></label>
          <label className="block space-y-1.5"><span className="form-label">Department (optional)</span><input className="form-input" name="department" maxLength={180} placeholder="Press" /></label>
          <div className="space-y-2 lg:col-span-6">
            {!assignable.length ? <p className="text-sm text-amber-700">No roles are set up yet. Ask the owner to open this page once so the default roles are created.</p> : null}
            {error ? <p role="alert" className="text-sm text-red-700">{error}</p> : null}
            {created ? <p role="status" className="rounded-xl border bg-emerald-50 p-3 text-sm text-emerald-900">Login ready for {created.name}. Username: <strong>{created.username}</strong>. Give them the password you set.</p> : null}
            <Button disabled={busy || !assignable.length} type="submit">{busy ? "Creating..." : "Create login"}</Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}

export function ResetStaffPassword({ user }: { user: { id: string; full_name?: string | null; username?: string | null; email?: string | null } }) {
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fieldId = useId();
  const label = user.full_name || user.username || user.email || "staff member";

  return <>
    <Button variant="secondary" onClick={() => { setOpen(true); setPassword(""); setError(null); }}>Reset password</Button>
    {open ? <ReviewDialog title={`New password for ${label}`} busy={busy} onClose={() => setOpen(false)}>
      <form className="space-y-4" onSubmit={async event => {
        event.preventDefault(); if (busy) return; setBusy(true); setError(null);
        try {
          const result = await postJson(`/api/access/logins/${user.id}/password`, { password });
          if (!result.ok) { setError(result.error ?? "Could not reset the password."); return; }
          setOpen(false); toast.success(`Password changed for ${label}`);
        } catch {
          setError("The password change could not be confirmed. Try signing in with the new password before retrying.");
        } finally { setBusy(false); }
      }}>
        <div className="space-y-1">
          <label htmlFor={`${fieldId}-new-password`} className="form-label block">New password</label>
          <div className="flex gap-2">
            <input id={`${fieldId}-new-password`} className="form-input" type={showPassword ? "text" : "password"} required minLength={8} maxLength={72} autoComplete="new-password" aria-describedby={`${fieldId}-reset-hint`} value={password} onChange={event => setPassword(event.target.value)} />
            <Button type="button" variant="secondary" aria-pressed={showPassword} onClick={() => setShowPassword(value => !value)}>{showPassword ? "Hide" : "Show"}</Button>
          </div>
          <p id={`${fieldId}-reset-hint`} className="text-xs text-neutral-500">{PASSWORD_HINT}</p>
        </div>
        <p className="rounded-xl border bg-neutral-50 p-3 text-sm">The old password stops working. The change is recorded in the access audit.</p>
        {error ? <p role="alert" className="text-sm text-red-700">{error}</p> : null}
        <Button type="submit" disabled={busy || password.length < 8}>{busy ? "Saving..." : "Set new password"}</Button>
      </form>
    </ReviewDialog> : null}
  </>;
}
