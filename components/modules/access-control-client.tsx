"use client";

import { ShowMore } from "@/components/ui/show-more";
import { FormEvent, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { granularPermissions } from "@/lib/auth/permissions";
import { ReviewDialog } from "@/components/ui/review-dialog";
import { manageStaffAccessAction } from "@/lib/actions/fs-foundation";
import { InvitationActions } from "@/components/modules/settings/access-lifecycle";
import { StaffDevices } from "@/components/modules/settings/staff-devices";
import { CreateStaffLoginCard, ResetStaffPassword } from "@/components/modules/settings/staff-login-forms";
import { canResetPasswordFor } from "@/lib/auth/staff-logins";
import Link from "next/link";

type Props = {
  users: Record<string, any>[];
  roles: Record<string, any>[];
  invites: Record<string, any>[];
  dealers: Record<string, any>[];
  actorId: string;
  actorRole: string;
};

export function AccessControlClient({ users, roles, invites, dealers, actorId, actorRole }: Props) {
  const [active, setActive] = useState<"users" | "roles" | "invites">("users");
  return (
    <div className="space-y-6">
      <nav aria-label="Access administration" className="flex flex-wrap gap-2">
        <a href="#add-staff" className="inline-flex rounded-xl bg-neutral-950 px-4 py-3 font-bold text-white">Add staff</a>
        {actorRole === "owner" ? <Link href="/settings/access/review" className="inline-flex rounded-xl border bg-white px-4 py-3 font-bold">Quarterly access review</Link> : null}
        <Link href="/settings/security" className="inline-flex rounded-xl border bg-white px-4 py-3 font-bold">Security Center</Link>
        <Link href="/audit-logs?module=access" className="inline-flex rounded-xl border bg-white px-4 py-3 font-bold">Access audit</Link>
      </nav>
      <div className="grid gap-3 md:grid-cols-4">
        <Metric label="Active users" value={String(users.filter((user) => user.is_active).length)} />
        <Metric label="Roles" value={String(roles.length)} />
        <Metric label="Pending invites" value={String(invites.filter((invite) => invite.status === "pending").length)} />
        <Metric label="Dealers" value={String(dealers.length)} />
      </div>
      <Card>
        <CardHeader>
          <div className="flex flex-wrap gap-2">
            {(["users", "roles", "invites"] as const).map((tab) => (
              <button key={tab} type="button" onClick={() => setActive(tab)} className={`rounded-xl px-3 py-2 text-xs font-black uppercase tracking-[0.12em] transition ${active === tab ? "bg-neutral-950 text-white" : "border border-neutral-200 bg-white text-neutral-600 hover:border-neutral-300"}`}>{tab}</button>
            ))}
          </div>
        </CardHeader>
        <CardContent>
          {active === "users" ? <UsersTable rows={users} actorId={actorId} actorRole={actorRole} roles={roles} /> : null}
          {active === "roles" ? <RolesTable rows={roles} /> : null}
          {active === "invites" ? <InvitesTable rows={invites} actorRole={actorRole} /> : null}
        </CardContent>
      </Card>
      <div id="add-staff" className="scroll-mt-28 space-y-6">
      {["owner", "admin"].includes(actorRole) ? <CreateStaffLoginCard roles={roles as any} dealers={dealers as any} actorRole={actorRole} /> : null}
      {actorRole === "admin" ? <p className="rounded-xl border bg-white p-4 text-sm">Email invitations are managed by an owner. Admins can create logins, reset passwords and manage ordinary staff access; owner and admin roles require an owner.</p> : <InviteUserCard roles={roles} dealers={dealers} />}
      </div>
      <Card>
        <CardHeader>
          <div>
            <h2 className="text-lg font-bold text-neutral-950">Permission Matrix</h2>
            <p className="mt-1 text-sm font-medium text-neutral-500">Each permission is checked on the server and in the database, not only by hiding buttons.</p>
          </div>
        </CardHeader>
        <CardContent>
          <div className="grid gap-2 md:grid-cols-3 lg:grid-cols-4">
            {granularPermissions.map((permission) => <div key={permission} className="rounded-2xl border border-neutral-200 bg-neutral-50 px-3 py-2 text-xs font-bold text-neutral-700">{permission.charAt(0).toUpperCase() + permission.slice(1).replaceAll("_", " ")}</div>)}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

function InviteUserCard({ roles, dealers }: { roles: Record<string, any>[]; dealers: Record<string, any>[] }) {
  const router = useRouter();
  const [loading, setLoading] = useState(false);
  const activeRoles = roles.filter((role) => role.is_active !== false);
  const assignableRoles = activeRoles.filter((role) => role.is_system === true);
  const activeDealers = dealers.filter((dealer) => dealer.is_active !== false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    const dealerId = String(form.get("dealer_id") || "");
    setLoading(true);
    const response = await fetch("/api/access/invites", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        full_name: String(form.get("full_name") || ""),
        email: String(form.get("email") || ""),
        phone: String(form.get("phone") || "") || undefined,
        role_id: String(form.get("role_id") || ""),
        dealer_id: dealerId || null,
        sales_region: String(form.get("sales_region") || "") || null,
        department: String(form.get("department") || "") || null,
        expires_in_days: 7
      })
    });
    const payload = await response.json();
    setLoading(false);
    if (!response.ok) return toast.error(payload.error ?? "Could not send invite");
    if (payload.email?.success === false) {
      toast.warning(`Invite created, but email was not sent: ${payload.email.error}`);
    } else {
      toast.success("Invite sent");
    }
    formElement.reset();
    router.refresh();
  }

  return (
    <Card>
      <CardHeader>
        <div>
          <h2 className="text-lg font-bold text-neutral-950">Invite User</h2>
          <p className="mt-1 text-sm font-medium text-neutral-500">Send an employee or dealer user a secure 7-day invite link. Access uses the supported default roles. Historical custom roles cannot be assigned.</p>
        </div>
      </CardHeader>
      <CardContent>
        <form onSubmit={submit} className="grid gap-4 lg:grid-cols-6">
          <label className="block space-y-1.5 lg:col-span-2"><span className="form-label">Name</span><input className="form-input" name="full_name" required placeholder="Team member name" /></label>
          <label className="block space-y-1.5 lg:col-span-2"><span className="form-label">Email</span><input className="form-input" name="email" type="email" required placeholder="name@company.com" /></label>
          <label className="block space-y-1.5 lg:col-span-2"><span className="form-label">Phone optional</span><input className="form-input" name="phone" /></label>
          <label className="block space-y-1.5 lg:col-span-2"><span className="form-label">Role</span><select className="form-input" name="role_id" required><option value="">Select role</option>{activeRoles.map((role) => <option key={role.id} value={role.id} disabled={!role.is_system}>{role.name}{role.is_system ? "" : " (custom, not inviteable)"}</option>)}</select></label>
          <label className="block space-y-1.5 lg:col-span-2"><span className="form-label">Dealer optional</span><select className="form-input" name="dealer_id"><option value="">Factory / company user</option>{activeDealers.map((dealer) => <option key={dealer.id} value={dealer.id}>{dealer.dealer_name}</option>)}</select></label>
          <label className="block space-y-1.5"><span className="form-label">Region</span><input className="form-input" name="sales_region" placeholder="West" /></label>
          <label className="block space-y-1.5"><span className="form-label">Department</span><input className="form-input" name="department" placeholder="Sales" /></label>
          <div className="flex items-end lg:col-span-6"><Button disabled={loading || !assignableRoles.length} type="submit">{loading ? "Sending..." : "Send invite"}</Button></div>
        </form>
      </CardContent>
    </Card>
  );
}

function UsersTable({ rows, actorId, actorRole, roles }: { rows: Record<string, any>[]; actorId: string; actorRole: string; roles: Record<string, any>[] }) {
  return <Table columns={["User", "Login", "Role", "Dealer", "Status", "Access"]} rows={rows} render={(row) => {
    const name = row.full_name || row.username || row.email || "User";
    const canManage = row.id !== actorId && (actorRole === "owner" || (actorRole === "admin" && !["owner", "admin"].includes(row.role)));
    const canReset = canResetPasswordFor(actorRole, actorId, { id: String(row.id), role: String(row.role) });
    return [name, row.username ?? row.email ?? "-", <Badge key="role" value={row.role ?? "viewer"} />, row.dealers?.dealer_name ?? "Factory",
      <Badge key="status" value={row.is_active ? "active" : "deactivated"} />,
      <div key="access" className="flex gap-2 whitespace-nowrap">
        {canManage ? <ManageStaffAccess user={row} actorId={actorId} roles={roles.filter(role => actorRole === "owner" || !["owner", "admin"].includes(role.role_key))} /> : null}
        {canReset ? <ResetStaffPassword user={row as any} /> : null}
        {canManage || row.id === actorId ? <StaffDevices id={row.id} name={name} canManage={canManage} /> : null}
      </div>];
  }} />;
}

function ManageStaffAccess({ user, actorId, roles }: { user: Record<string, any>; actorId: string; roles: Record<string, any>[] }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [action, setAction] = useState<"deactivate" | "reactivate" | "change_role">(user.is_active ? "deactivate" : "reactivate");
  const [role, setRole] = useState(String(user.role));
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return <><Button variant="secondary" disabled={user.id === actorId} onClick={() => setOpen(true)}>Manage access</Button>
    {open ? <ReviewDialog title={`Access for ${user.full_name || user.email}`} busy={busy} onClose={() => setOpen(false)}>
      <form className="space-y-4" onSubmit={async event => {
        event.preventDefault(); if (busy) return; setBusy(true); setError(null);
        try {
          const result = await manageStaffAccessAction({ user_id: user.id, action, role: action === "change_role" ? role : null, reason });
          if (!result.success) { setError(result.error); return; }
          setOpen(false); router.refresh(); toast.success("Staff access updated and audited");
        } catch { setError("The access change could not be confirmed. Reload before retrying."); }
        finally { setBusy(false); }
      }}>
        <label className="block space-y-1"><span className="form-label">Action</span><select className="form-input" value={action} onChange={event => setAction(event.target.value as typeof action)}>
          <option value={user.is_active ? "deactivate" : "reactivate"}>{user.is_active ? "Deactivate" : "Reactivate"}</option><option value="change_role">Change default role</option>
        </select></label>
        {action === "change_role" ? <label className="block space-y-1"><span className="form-label">New role</span><select className="form-input" value={role} onChange={event => setRole(event.target.value)}>{roles.filter(item => item.is_system && item.is_active).map(item => <option key={item.id} value={item.role_key}>{item.name}</option>)}</select></label> : null}
        <p className="rounded-xl border bg-neutral-50 p-3 text-sm">{action === "deactivate" ? "This staff member will lose access to company data immediately. Existing business records remain attributed to them." : action === "reactivate" ? "This staff member will regain access under their assigned role." : `Permissions will follow the ${role} role. Dealer and factory membership cannot be interchanged here.`}</p>
        <label className="block space-y-1"><span className="form-label">Reason, at least 10 characters</span><textarea className="form-input" required minLength={10} maxLength={2000} value={reason} onChange={event => setReason(event.target.value)} /></label>
        {error ? <p role="alert" className="text-sm text-red-700">{error}</p> : null}
        <Button type="submit" disabled={busy || reason.trim().length < 10}>{busy ? "Applying..." : "Apply reviewed access change"}</Button>
      </form>
    </ReviewDialog> : null}</>;
}

function RolesTable({ rows }: { rows: Record<string, any>[] }) {
  return <Table columns={["Role", "Key", "Type", "Status"]} rows={rows} render={(row) => [row.name, row.role_key, row.is_system ? "Default" : "Custom", <Badge key="status" value={row.is_active ? "active" : "inactive"} />]} />;
}

function InvitesTable({ rows, actorRole }: { rows: Record<string, any>[]; actorRole: string }) {
  return <Table columns={["Invitee", "Email", "Dealer", "Status", "Actions"]} rows={rows} render={(row) => [row.full_name, row.email, row.dealers?.dealer_name ?? "Factory", <Badge key="status" value={row.status ?? "pending"} />, actorRole === "owner" ? <InvitationActions key="actions" id={row.id} status={row.status} /> : "Owner only"]} />;
}

function Table({ columns, rows, render }: { columns: string[]; rows: Record<string, any>[]; render: (row: Record<string, any>) => React.ReactNode[] }) {
  return <div className="overflow-x-auto"><table className="industrial-table min-w-[760px]"><thead><tr>{columns.map((column) => <th key={column}>{column}</th>)}</tr></thead><tbody><ShowMore as="tr" columns={columns.length} noun="rows" initial={10}>{rows.map((row, index) => <tr key={row.id ?? index}>{render(row).map((cell, cellIndex) => <td key={cellIndex}>{cell}</td>)}</tr>)}</ShowMore>{!rows.length ? <tr><td colSpan={columns.length} className="px-4 py-12 text-center font-semibold text-neutral-500">No records found.</td></tr> : null}</tbody></table></div>;
}

function Metric({ label, value }: { label: string; value: string }) {
  return <Card className="stat-tile"><CardContent><p className="text-xs font-black uppercase tracking-[0.14em] text-neutral-500">{label}</p><p className="mt-2 text-2xl font-black text-neutral-950">{value}</p></CardContent></Card>;
}
