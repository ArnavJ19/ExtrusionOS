import { PageHeader } from "@/components/layout/page-header";
import { QueryErrorNotice } from "@/components/ui/query-error-notice";
import { createClient } from "@/lib/supabase/server";
import { getSessionContext } from "@/lib/auth";
import { getErrorMessage } from "@/lib/utils/errors";
import { SecurityCenterClient } from "@/components/modules/security-center-client";
import { LoginHistory } from "@/components/modules/fs-batch4/login-history";
import { StaffDevices } from "@/components/modules/settings/staff-devices";
import Link from "next/link";
import { redirect } from "next/navigation";

export default async function SecurityPage() {
  const context = await getSessionContext();
  if (!["owner", "admin"].includes(context.role)) redirect("/dashboard");

  const supabase = await createClient();

  const [loginEventsResult, sensitiveActionsResult, auditLogsResult, roleChangesResult, userSessionsResult, userDirectoryResult] = await Promise.all([
    supabase
      .from("login_events")
      .select("id, company_id, user_id, event_type, ip_address, user_agent, created_at")
      .eq("company_id", context.companyId)
      .order("created_at", { ascending: false })
      .limit(50),
    supabase
      .from("sensitive_action_logs")
      .select("id, company_id, user_id, action_type, entity_type, entity_id, description, ip_address, created_at")
      .eq("company_id", context.companyId)
      .order("created_at", { ascending: false })
      .limit(50),
    supabase
      .from("audit_logs")
      .select("id, company_id, actor_id, action, entity_type, entity_id, ip_address, user_agent, created_at")
      .eq("company_id", context.companyId)
      .in("action", ["role_change", "settings_change", "user_deactivated", "user_activated", "data_export", "role_escalation"])
      .order("created_at", { ascending: false })
      .limit(50),
    supabase
      .from("audit_logs")
      .select("id, company_id, actor_id, action, entity_type, entity_id, ip_address, user_agent, created_at")
      .eq("company_id", context.companyId)
      .eq("action", "role_change")
      .order("created_at", { ascending: false })
      .limit(30),
    supabase
      .from("app_users")
      .select("id, full_name, email, role, is_active, created_at, updated_at")
      .eq("company_id", context.companyId)
      .order("updated_at", { ascending: false })
      .limit(50),
    supabase
      .from("app_users")
      .select("id, full_name, email")
      .eq("company_id", context.companyId)
      .limit(500)
  ]);

  const userDirectory = (userDirectoryResult.data ?? []).reduce<Record<string, { full_name: string | null; email: string | null }>>((acc, user) => {
    acc[user.id] = { full_name: user.full_name, email: user.email };
    return acc;
  }, {});

  const loginEvents = (loginEventsResult.data ?? []).map((row) => ({
    ...row,
    app_user: row.user_id ? userDirectory[row.user_id] ?? null : null,
  }));

  const sensitiveActions = (sensitiveActionsResult.data ?? []).map((row) => ({
    ...row,
    app_user: row.user_id ? userDirectory[row.user_id] ?? null : null,
  }));

  const roleChanges = (roleChangesResult.data ?? []).map((row) => ({
    ...row,
    app_user: row.actor_id ? userDirectory[row.actor_id] ?? null : null,
  }));

  const queryErrors = [loginEventsResult, sensitiveActionsResult, auditLogsResult, roleChangesResult, userSessionsResult, userDirectoryResult]
    .map((r) => (r.error ? getErrorMessage(r.error) : ""))
    .filter(Boolean);

  return (
    <div>
      <PageHeader
        title="Security Center"
        description="Login history, role changes, sensitive action logs, and data access audit for your company."
        actions={<div className="flex flex-wrap items-center gap-3">
          <StaffDevices id={context.userId} name={context.fullName || "your account"} canManage={false} />
          <Link className="text-sm font-semibold underline" href="/settings/access">Users &amp; Roles</Link>
          <Link className="text-sm font-semibold underline" href="/audit-logs?module=access">Access audit</Link>
          <Link className="text-sm font-semibold underline" href="/settings/security/verification">Security verification</Link>
          <Link className="text-sm font-semibold underline" href="/settings/security/audit-coverage">Audit coverage</Link>
          {context.role === "owner" ? <Link className="text-sm font-semibold underline" href="/settings/privacy">Privacy &amp; retention</Link> : null}
        </div>}
      />
      <QueryErrorNotice messages={queryErrors} />
      <div className="mb-6"><LoginHistory /></div>
      <SecurityCenterClient
        loginEvents={loginEvents}
        sensitiveActions={sensitiveActions}
        auditLogs={auditLogsResult.data ?? []}
        roleChanges={roleChanges}
        userSessions={userSessionsResult.data ?? []}
      />
    </div>
  );
}
