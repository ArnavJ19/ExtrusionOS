"use client";

import { useRef, useState } from "react";
import { toast } from "sonner";
import { Building2, ClipboardList, Database, Flag, History, ShieldCheck, Users } from "lucide-react";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/layout/page-header";
import { QueryErrorNotice } from "@/components/ui/query-error-notice";
import { branchSchema, dataExchangeJobSchema, featureFlagSchema } from "@/lib/validations/schemas";
import { manualNotificationSchema, manualTaskSchema } from "@/lib/validations/enterprise-work";
import { branchTypes, dataExchangeJobTypes, enterpriseModules, enterpriseTaskPriorities, enterpriseTaskStatuses, labelize, notificationSeverities, type SessionContext } from "@/types/app";
import { formatDate, formatCurrency } from "@/lib/utils/format";
import { createCatalogRecordAction } from "@/lib/actions/catalog-records";
import { setModuleAccessAction } from "@/lib/actions/fs-module-access";
import { saveEnterpriseWorkAction } from "@/lib/actions/enterprise-work";

const exchangeModules = ["customers", "aluminium_profiles", "vendors", "inventory_items", "branches"];
const emptyTask = { title: "", description: "", priority: "normal", status: "open", assigned_to: "", due_date: "" };
const emptyNotification = { recipient_user_id: "", severity: "info", title: "", body: "" };

type Props = {
  context: SessionContext;
  initialFlags: Record<string, any>[];
  initialBranches: Record<string, any>[];
  plans: Record<string, any>[];
  subscriptions: Record<string, any>[];
  initialNotifications: Record<string, any>[];
  initialTasks: Record<string, any>[];
  auditLogs: Record<string, any>[];
  exchangeJobs: Record<string, any>[];
  users: Record<string, any>[];
  queryErrors: string[];
};

export function EnterpriseFoundationClient({ context, initialFlags, initialBranches, plans, subscriptions, initialNotifications, initialTasks, auditLogs, exchangeJobs, users, queryErrors }: Props) {
  const [flags, setFlags] = useState(initialFlags);
  const [branches, setBranches] = useState(initialBranches);
  const [notifications, setNotifications] = useState(initialNotifications);
  const [tasks, setTasks] = useState(initialTasks);
  const [exchangeJobRows, setExchangeJobRows] = useState(exchangeJobs);
  const userRows = users;
  const [saving, setSaving] = useState(false);
  const pendingBranch = useRef<{ requestId: string; signature: string } | null>(null);
  const pendingImport = useRef<{ requestId: string; signature: string } | null>(null);
  const [branchForm, setBranchForm] = useState({ branch_name: "", branch_type: "factory", address: "", city: "", state: "", pincode: "", phone: "", manager_name: "", is_active: true });
  const pendingWork = useRef<Partial<Record<"task" | "notification", { requestId: string; signature: string }>>>({});
  const workInFlight = useRef(false);
  const [taskForm, setTaskForm] = useState(emptyTask);
  const [notificationForm, setNotificationForm] = useState(emptyNotification);
  const [exchangeForm, setExchangeForm] = useState({ job_type: "export", module_name: "customers", status: "queued", file_url: "", error_message: "" });
  const [csvText, setCsvText] = useState("");

  const enabledModules = new Set(flags.filter((flag) => flag.is_enabled).map((flag) => flag.module_name));
  const activeSubscription = subscriptions[0];
  const input = "form-input";
  const userOptions = userRows.filter((user) => user.is_active).map((user) => ({ value: user.id, label: user.full_name || user.email || user.role }));
  const canManageUsers = ["owner", "admin"].includes(context.role);

  async function toggleModule(moduleName: string) {
    const existing = flags.find((flag) => flag.module_name === moduleName);
    const nextEnabled = !existing?.is_enabled;
    const parsed = featureFlagSchema.safeParse({ module_name: moduleName, is_enabled: nextEnabled, config_json: JSON.stringify(existing?.config_json ?? {}) });
    if (!parsed.success) return toast.error(parsed.error.issues[0]?.message ?? "Invalid module flag");

    setSaving(true);
    const result = await setModuleAccessAction({ module: parsed.data.module_name, enabled: nextEnabled, expected: Boolean(existing?.is_enabled) });
    setSaving(false);
    if (!result.success) return toast.error(result.error);
    const data = result.data;
    setFlags((current) => [...current.filter((flag) => flag.module_name !== moduleName), data].sort((a, b) => String(a.module_name).localeCompare(String(b.module_name))));
    toast.success(`${labelize(moduleName)} ${nextEnabled ? "enabled" : "disabled"}`);
  }

  async function saveBranch() {
    if (saving) return;
    const parsed = branchSchema.safeParse(branchForm);
    if (!parsed.success) return toast.error(parsed.error.issues[0]?.message ?? "Check branch details");
    setSaving(true);
    try {
      const signature = JSON.stringify(parsed.data);
      if (pendingBranch.current?.signature !== signature) {
        pendingBranch.current = { requestId: crypto.randomUUID(), signature };
      }
      const result = await createCatalogRecordAction({
        kind: "branch", requestId: pendingBranch.current.requestId, record: parsed.data,
      });
      if (!result.success) return toast.error(result.error);
      setBranches((current) => [result.data, ...current.filter((branch) => branch.id !== result.data.id)]);
      pendingBranch.current = null;
      setBranchForm({ branch_name: "", branch_type: "factory", address: "", city: "", state: "", pincode: "", phone: "", manager_name: "", is_active: true });
      toast.success("Branch saved");
    } catch {
      toast.error("Could not confirm the branch. Retry the same details.");
    } finally {
      setSaving(false);
    }
  }

  async function saveWork(kind: "task" | "notification") {
    if (saving || workInFlight.current) return;
    const parsed = kind === "task" ? manualTaskSchema.safeParse(taskForm) : manualNotificationSchema.safeParse(notificationForm);
    if (!parsed.success) return toast.error(parsed.error.issues[0]?.message ?? "Check the record details.");
    const signature = JSON.stringify(parsed.data);
    const pending = pendingWork.current[kind];
    const requestId = pending?.signature === signature ? pending.requestId : crypto.randomUUID();
    pendingWork.current[kind] = { requestId, signature };
    workInFlight.current = true;
    setSaving(true);
    try {
      const result = await saveEnterpriseWorkAction({ kind, requestId, record: parsed.data });
      if (!result.success) return toast.error(result.error);
      const { data } = result;
      delete pendingWork.current[kind];
      if ("assigned_to" in data) {
        const assignee = userRows.find((user) => user.id === data.assigned_to);
        setTasks((current) => [{ ...data, app_users: assignee }, ...current.filter((task) => task.id !== data.id)]);
        setTaskForm(emptyTask);
        toast.success("Task created");
      } else {
        setNotifications((current) => [data, ...current.filter((item) => item.id !== data.id)]);
        setNotificationForm(emptyNotification);
        toast.success("Notification published in the app");
      }
    } catch {
      toast.error("Could not confirm the save. Retry the same details.");
    } finally {
      workInFlight.current = false;
      setSaving(false);
    }
  }

  const saveTask = () => saveWork("task");
  const saveNotification = () => saveWork("notification");

  async function saveExchangeJob() {
    if (saving) return;
    const parsed = dataExchangeJobSchema.safeParse(exchangeForm);
    if (!parsed.success) return toast.error(parsed.error.issues[0]?.message ?? "Check import/export details");
    const catalogImport = parsed.data.job_type === "import" && ["aluminium_profiles", "branches"].includes(parsed.data.module_name);
    const signature = JSON.stringify([parsed.data.module_name, csvText.trim()]);
    if (catalogImport && pendingImport.current?.signature !== signature) {
      pendingImport.current = { requestId: crypto.randomUUID(), signature };
    }
    setSaving(true);
    try {
      const response = await fetch("/api/enterprise/data-exchange", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...parsed.data, csv: csvText, requestId: catalogImport ? pendingImport.current?.requestId : undefined })
      });
      const result = await response.json();
      if (result.job) setExchangeJobRows((current) => [result.job, ...current.filter((job) => job.id !== result.job.id)]);
      if (catalogImport && (response.ok || ["failed", "cancelled"].includes(result.job?.status))) pendingImport.current = null;
      if (!response.ok) return toast.error(result.error ?? "Data exchange failed");
      if (result.csv) {
        const blob = new Blob([result.csv], { type: "text/csv;charset=utf-8" });
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = result.filename ?? `${parsed.data.module_name}.csv`;
        link.click();
        URL.revokeObjectURL(url);
      }
      toast.success(result.message ?? "Data exchange completed");
    } catch {
      toast.error(catalogImport ? "Could not confirm the import. Retry the same CSV." : "Could not confirm the data exchange job.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-6">
      <PageHeader title="Enterprise Foundation" description="Control modules, plants, subscriptions, users, alerts, tasks, audit logs, and data exchange readiness." actions={<span className="inline-flex items-center rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-black uppercase tracking-[0.12em] text-emerald-700">Section-by-section saves</span>} />
      <QueryErrorNotice messages={queryErrors} />

      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
        <div className="metric-card"><ShieldCheck className="relative z-[1] h-5 w-5 text-orange" /><p className="relative z-[1] mt-3 text-xs font-black uppercase tracking-[0.14em] text-slate-500">Plan</p><p className="relative z-[1] mt-2 text-2xl font-black text-slate-950">{activeSubscription?.subscription_plans?.plan_name ?? "Not assigned"}</p></div>
        <div className="metric-card"><Flag className="relative z-[1] h-5 w-5 text-orange" /><p className="relative z-[1] mt-3 text-xs font-black uppercase tracking-[0.14em] text-slate-500">Enabled Modules</p><p className="relative z-[1] mt-2 text-2xl font-black text-slate-950">{enabledModules.size}/{enterpriseModules.length}</p></div>
        <div className="metric-card"><Building2 className="relative z-[1] h-5 w-5 text-orange" /><p className="relative z-[1] mt-3 text-xs font-black uppercase tracking-[0.14em] text-slate-500">Branches</p><p className="relative z-[1] mt-2 text-2xl font-black text-slate-950">{branches.length}</p></div>
        <div className="metric-card"><ClipboardList className="relative z-[1] h-5 w-5 text-orange" /><p className="relative z-[1] mt-3 text-xs font-black uppercase tracking-[0.14em] text-slate-500">Open Tasks</p><p className="relative z-[1] mt-2 text-2xl font-black text-slate-950">{tasks.filter((task) => task.status !== "completed").length}</p></div>
      </div>

      <Card>
        <CardHeader><h2 className="section-title">Enterprise module controls</h2><p className="mt-1 text-sm font-medium text-slate-500">Feature flags now gate sidebar visibility and protected module pages.</p></CardHeader>
        <CardContent><div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">{enterpriseModules.map((moduleName) => <button key={moduleName} type="button" disabled={saving} onClick={() => toggleModule(moduleName)} className="flex items-center justify-between gap-4 rounded-2xl border border-slate-200 bg-white p-4 text-left shadow-sm transition hover:border-orange/60 hover:bg-orange/5 disabled:opacity-60"><span><span className="block text-sm font-black text-slate-950">{labelize(moduleName)}</span><span className="mt-1 block text-xs font-medium text-slate-500">Enterprise module flag</span></span><Badge value={enabledModules.has(moduleName) ? "active" : "inactive"} /></button>)}</div></CardContent>
      </Card>

      <div className="grid gap-6 xl:grid-cols-2">
        <Card><CardHeader><h2 className="section-title flex items-center gap-2"><ShieldCheck className="h-5 w-5 text-orange" /> Subscription</h2></CardHeader><CardContent className="space-y-3"><div className="rounded-2xl border border-slate-200 bg-slate-50 p-4"><p className="text-xs font-black uppercase tracking-[0.16em] text-slate-500">Current plan</p><p className="mt-2 text-lg font-black text-slate-950">{activeSubscription?.subscription_plans?.plan_name ?? "No active plan"}</p><p className="mt-1 text-sm font-semibold text-slate-600">{activeSubscription ? labelize(activeSubscription.status ?? "active") : "Contact support to activate billing."}</p></div><p className="text-sm font-medium leading-6 text-slate-600">Plan and billing changes are managed through the billing service so workspace users cannot grant their own entitlements.</p><div className="grid gap-3 sm:grid-cols-2">{plans.map((plan) => <div key={plan.id} className="rounded-2xl border border-slate-200 bg-white p-4"><div className="flex items-center justify-between"><p className="font-black text-slate-950">{plan.plan_name}</p><Badge value={plan.plan_type} /></div><p className="mt-1 text-sm font-bold text-slate-600">{formatCurrency(plan.monthly_price ?? 0)}/month</p></div>)}</div></CardContent></Card>
        <Card><CardHeader><h2 className="section-title flex items-center gap-2"><Users className="h-5 w-5 text-orange" /> Workspace access</h2></CardHeader><CardContent className="space-y-4"><p className="text-sm font-medium leading-6 text-slate-600">User invitations, pending invite status, roles, and access controls are managed in one secure workflow.</p>{canManageUsers ? <Link href="/settings/access" className="inline-flex items-center justify-center rounded-xl bg-charcoal px-4 py-2.5 text-sm font-bold text-white transition hover:bg-charcoal/90">Open Access Management</Link> : <p className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-sm font-semibold text-slate-600">Company owner access is required to invite users or change roles.</p>}</CardContent></Card>
      </div>

      <Card><CardHeader><h2 className="section-title flex items-center gap-2"><Users className="h-5 w-5 text-orange" /> User directory</h2><p className="mt-1 text-sm font-medium text-slate-500">Review staff here. Access changes require a reason in the audited access workflow.</p></CardHeader><CardContent>{userRows.length ? <div className="overflow-x-auto"><table className="industrial-table min-w-[760px]"><thead><tr><th>User</th><th>Role</th><th>Status</th><th>Access</th></tr></thead><tbody>{userRows.map((user) => <tr key={user.id}><td><p className="font-black text-slate-950">{user.full_name || user.email || "User"}</p><p className="text-xs text-slate-500">{user.email}</p></td><td>{labelize(user.role)}</td><td><Badge value={user.is_active ? "active" : "inactive"} /></td><td>{canManageUsers ? <Link className="font-bold underline" href="/settings/access">Review access change</Link> : "Owner or admin only"}</td></tr>)}</tbody></table></div> : <EmptyState title="No users found" description="Users appear after they join this company workspace." />}</CardContent></Card>

      <div className="grid gap-6 xl:grid-cols-[420px_1fr]">
        <Card><CardHeader><h2 className="section-title">Branches, plants and warehouses</h2></CardHeader><CardContent className="space-y-3"><label className="block min-w-0 space-y-1"><span className="form-label">Branch name</span><input className={input} value={branchForm.branch_name} onChange={(event) => setBranchForm({ ...branchForm, branch_name: event.target.value })} /></label><label className="block min-w-0 space-y-1"><span className="form-label">Type</span><select className={input} value={branchForm.branch_type} onChange={(event) => setBranchForm({ ...branchForm, branch_type: event.target.value })}>{branchTypes.map((type) => <option key={type} value={type}>{labelize(type)}</option>)}</select></label><div className="grid gap-3 sm:grid-cols-2"><label className="block min-w-0 space-y-1"><span className="form-label">City</span><input className={input} value={branchForm.city} onChange={(event) => setBranchForm({ ...branchForm, city: event.target.value })} /></label><label className="block min-w-0 space-y-1"><span className="form-label">State</span><input className={input} value={branchForm.state} onChange={(event) => setBranchForm({ ...branchForm, state: event.target.value })} /></label></div><label className="block min-w-0 space-y-1"><span className="form-label">Phone</span><input className={input} value={branchForm.phone} onChange={(event) => setBranchForm({ ...branchForm, phone: event.target.value })} /></label><label className="block min-w-0 space-y-1"><span className="form-label">Manager name</span><input className={input} value={branchForm.manager_name} onChange={(event) => setBranchForm({ ...branchForm, manager_name: event.target.value })} /></label><label className="block min-w-0 space-y-1"><span className="form-label">Address</span><textarea className={`${input} min-h-20`} value={branchForm.address} onChange={(event) => setBranchForm({ ...branchForm, address: event.target.value })} /></label><Button disabled={saving} onClick={saveBranch}>Save branch</Button></CardContent></Card>
        <Card><CardContent>{branches.length ? <div className="overflow-x-auto"><table className="industrial-table min-w-[760px]"><thead><tr><th>Branch</th><th>Type</th><th>Location</th><th>Manager</th><th>Status</th></tr></thead><tbody>{branches.map((branch) => <tr key={branch.id}><td className="font-black text-slate-950">{branch.branch_name}</td><td><Badge value={branch.branch_type} /></td><td>{[branch.city, branch.state].filter(Boolean).join(", ") || "-"}</td><td>{branch.manager_name || "-"}</td><td><Badge value={branch.is_active ? "active" : "inactive"} /></td></tr>)}</tbody></table></div> : <EmptyState title="No branches yet" description="Add factory, warehouse, sales office, depot, or head office locations before enabling multi-plant workflows." />}</CardContent></Card>
      </div>

      <div className="grid gap-6 xl:grid-cols-2">
        <Card><CardHeader><h2 className="section-title">Notification center</h2></CardHeader><CardContent className="space-y-3"><label className="block min-w-0 space-y-1"><span className="form-label">Notification title</span><input className={input} value={notificationForm.title} onChange={(event) => setNotificationForm({ ...notificationForm, title: event.target.value })} /></label><div className="grid gap-3 sm:grid-cols-2"><label className="block min-w-0 space-y-1"><span className="form-label">Severity</span><select className={input} value={notificationForm.severity} onChange={(event) => setNotificationForm({ ...notificationForm, severity: event.target.value })}>{notificationSeverities.map((severity) => <option key={severity} value={severity}>{labelize(severity)}</option>)}</select></label><label className="block min-w-0 space-y-1"><span className="form-label">Send to</span><select className={input} value={notificationForm.recipient_user_id} onChange={(event) => setNotificationForm({ ...notificationForm, recipient_user_id: event.target.value })}><option value="">All users</option>{userOptions.map((user) => <option key={user.value} value={user.value}>{user.label}</option>)}</select></label></div><label className="block min-w-0 space-y-1"><span className="form-label">Message body</span><textarea className={`${input} min-h-20`} value={notificationForm.body} onChange={(event) => setNotificationForm({ ...notificationForm, body: event.target.value })} /></label><Button disabled={saving} onClick={saveNotification}>Create notification</Button><div className="space-y-2 pt-2">{notifications.length ? notifications.map((item) => <div key={item.id} className="rounded-2xl border border-slate-200 bg-white p-3"><div className="flex items-center justify-between gap-3"><p className="font-black text-slate-950">{item.title}</p><Badge value={item.severity} /></div><p className="mt-1 text-xs font-medium text-slate-500">{item.body || "No detail"}</p></div>) : <div className="empty-mini">No notifications yet.</div>}</div></CardContent></Card>
        <Card><CardHeader><h2 className="section-title">Task and reminder engine</h2></CardHeader><CardContent className="space-y-3"><label className="block min-w-0 space-y-1"><span className="form-label">Task title</span><input className={input} value={taskForm.title} onChange={(event) => setTaskForm({ ...taskForm, title: event.target.value })} /></label><div className="grid gap-3 sm:grid-cols-3"><label className="block min-w-0 space-y-1"><span className="form-label">Priority</span><select className={input} value={taskForm.priority} onChange={(event) => setTaskForm({ ...taskForm, priority: event.target.value })}>{enterpriseTaskPriorities.map((priority) => <option key={priority} value={priority}>{labelize(priority)}</option>)}</select></label><label className="block min-w-0 space-y-1"><span className="form-label">Status</span><select className={input} value={taskForm.status} onChange={(event) => setTaskForm({ ...taskForm, status: event.target.value })}>{enterpriseTaskStatuses.map((status) => <option key={status} value={status}>{labelize(status)}</option>)}</select></label><label className="block min-w-0 space-y-1"><span className="form-label">Assign to</span><select className={input} value={taskForm.assigned_to} onChange={(event) => setTaskForm({ ...taskForm, assigned_to: event.target.value })}><option value="">Unassigned</option>{userOptions.map((user) => <option key={user.value} value={user.value}>{user.label}</option>)}</select></label></div><label className="block min-w-0 space-y-1"><span className="form-label">Due date</span><input className={input} type="date" value={taskForm.due_date} onChange={(event) => setTaskForm({ ...taskForm, due_date: event.target.value })} /></label><label className="block min-w-0 space-y-1"><span className="form-label">Task description</span><textarea className={`${input} min-h-20`} value={taskForm.description} onChange={(event) => setTaskForm({ ...taskForm, description: event.target.value })} /></label><Button disabled={saving} onClick={saveTask}>Create task</Button><div className="space-y-2 pt-2">{tasks.length ? tasks.map((task) => <div key={task.id} className="rounded-2xl border border-slate-200 bg-white p-3"><div className="flex items-center justify-between gap-3"><p className="font-black text-slate-950">{task.title}</p><Badge value={task.priority} /></div><p className="mt-1 text-xs font-medium text-slate-500">Due {formatDate(task.due_date)} · {task.app_users?.full_name || "Unassigned"}</p></div>) : <div className="empty-mini">No tasks yet.</div>}</div></CardContent></Card>
      </div>

      <div className="grid gap-6 xl:grid-cols-2">
        <Card><CardHeader><h2 className="section-title flex items-center gap-2"><Database className="h-5 w-5 text-orange" /> Import/export center</h2></CardHeader><CardContent className="space-y-3"><div className="grid gap-3 sm:grid-cols-2"><label className="block min-w-0 space-y-1"><span className="form-label">Job</span><select className={input} value={exchangeForm.job_type} onChange={(event) => setExchangeForm({ ...exchangeForm, job_type: event.target.value })}>{dataExchangeJobTypes.map((type) => <option key={type} value={type}>{labelize(type)}</option>)}</select></label><label className="block min-w-0 space-y-1"><span className="form-label">Records</span><select className={input} value={exchangeForm.module_name} onChange={(event) => setExchangeForm({ ...exchangeForm, module_name: event.target.value })}>{exchangeModules.map((moduleName) => <option key={moduleName} value={moduleName}>{labelize(moduleName)}</option>)}</select></label></div>{exchangeForm.job_type === "import" ? <label className="block min-w-0 space-y-1"><span className="form-label">CSV text, header row required</span><textarea className={`${input} min-h-40 font-mono text-xs`} placeholder="Paste CSV text here. Header row is required." value={csvText} onChange={(event) => setCsvText(event.target.value)} /></label> : null}<Button disabled={saving} onClick={saveExchangeJob}>{exchangeForm.job_type === "export" ? "Export CSV" : "Import CSV"}</Button><div className="space-y-2 pt-2">{exchangeJobRows.length ? exchangeJobRows.map((job) => <div key={job.id} className="rounded-2xl border border-slate-200 bg-white p-3"><p className="font-black text-slate-950">{labelize(job.module_name)} {labelize(job.job_type)}</p><Badge value={job.status} /></div>) : <div className="empty-mini">No import/export jobs yet.</div>}</div></CardContent></Card>
        <Card><CardHeader><h2 className="section-title flex items-center gap-2"><History className="h-5 w-5 text-orange" /> Audit feed</h2></CardHeader><CardContent className="space-y-2">{auditLogs.length ? auditLogs.map((log) => <div key={log.id} className="rounded-2xl border border-slate-200 bg-white p-3"><p className="font-black text-slate-950">{labelize(log.action)}</p><p className="mt-1 text-xs font-medium text-slate-500">{log.entity_type} · {formatDate(log.created_at)}</p></div>) : <EmptyState title="No audit entries" description="Database audit triggers now record changes to core business tables." />}</CardContent></Card>
      </div>
    </div>
  );
}
