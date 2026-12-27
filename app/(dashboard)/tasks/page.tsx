import { canSuperviseCriteria } from "@/lib/workflow/completion-criteria";
import { canUseTriggers } from "@/lib/workflow/task-triggers";
import { PageHeader } from "@/components/layout/page-header";
import { TasksDashboardClient } from "@/components/modules/tasks-dashboard-client";
import { getSessionContext } from "@/lib/auth";
import { can } from "@/lib/auth/permissions";
import { createClient } from "@/lib/supabase/server";
import { redirect } from "next/navigation";
import Link from "next/link";
import { canUseOperatorCommand } from "@/lib/operations/operator-workflows";
import { canReadHandoffs } from "@/lib/workflow/department-handoffs";
import { canBulkTasks } from "@/lib/workflow/bulk-queue";
import { canUseApprovalInbox } from "@/lib/workflow/approval-inbox";
import { OperationalWorkLinks } from "@/components/modules/shared/operational-work-links";
import { taskListVisibility } from "@/lib/operations/task-list-scope";
import { getBusinessDateBoundaries } from "@/lib/utils/business-date";
import { QueryErrorNotice } from "@/components/ui/query-error-notice";

export default async function TasksPage() {
  const context = await getSessionContext();
  if (!can(context.role, "read", "tasks")) redirect("/dashboard");
  const supabase = await createClient();
  const taskQuery = supabase.from("tasks").select("id, company_id, title, description, priority, status, assigned_to, due_date, created_by, completed_at, created_at, updated_at, dealership_id, handoff_team, handoff_quantity_kg, handoff_source_type, handoff_source_id, dealers(dealer_name)").eq("company_id", context.companyId).order("due_date", { ascending: true }).order("created_at", { ascending: false }).limit(250);
  const userQuery = supabase.from("app_users").select("id, full_name, email, role, dealer_id").eq("company_id", context.companyId).eq("is_active", true).order("full_name").limit(1000);
  const dealerQuery = supabase.from("dealers").select("id, dealer_name, dealer_code").eq("company_id", context.companyId).order("dealer_name").limit(500);
  const visibility = taskListVisibility(context);
  if (visibility) taskQuery.or(visibility);
  const countTasks = () => {
    const query = supabase.from("tasks").select("id", { count: "exact", head: true }).eq("company_id", context.companyId);
    return visibility ? query.or(visibility) : query;
  };
  const { today } = getBusinessDateBoundaries();
  const priorities = ["urgent", "high", "normal", "low"] as const;
  if (context.dealerId) {
    userQuery.eq("dealer_id", context.dealerId);
    dealerQuery.eq("id", context.dealerId);
  }
  const [tasksResult, usersResult, dealersResult, dueToday, completedDueToday, open, dealerOpen, ...priorityTotals] = await Promise.all([
    taskQuery, userQuery, dealerQuery,
    countTasks().eq("due_date", today),
    countTasks().eq("due_date", today).eq("status", "completed"),
    countTasks().in("status", ["open", "in_progress"]),
    context.dealerId ? countTasks().eq("dealership_id", context.dealerId).in("status", ["open", "in_progress"]) : null,
    ...priorities.map(priority => countTasks().eq("priority", priority)),
  ]);
  if (tasksResult.error) throw new Error("Could not load the task board.");
  const count = (result: typeof open | null) => result?.error ? null : result?.count ?? null;
  const totals = { dueToday: count(dueToday), completedDueToday: count(completedDueToday), open: count(open), dealerOpen: count(dealerOpen),
    priorities: priorities.map((priority, index) => ({ priority, count: count(priorityTotals[index]) })) };
  const usersById = new Map((usersResult.data ?? []).map((user: any) => [user.id, user]));
  const tasks = (tasksResult.data ?? []).map((task: any) => ({ ...task, assignee: usersById.get(task.assigned_to) ?? null, creator: usersById.get(task.created_by) ?? null }));
  const links = [
    { href: "/tasks/procedures", label: "Process owners" },
    { href: "/tasks/routines", label: "Opening and closing routines" },
    { href: "/tasks/handoffs", label: "Department handoffs", enabled: canReadHandoffs(context.role) },
    { href: "/tasks/bulk", label: "Bulk updates", enabled: canBulkTasks(context.role) },
    { href: "/tasks/approvals", label: "Approval inbox", enabled: canUseApprovalInbox(context.role) },
    { href: "/tasks/turnaround", label: "Turnaround targets" },
    { href: "/tasks/delegations", label: "Delegation" },
    { href: "/tasks/competencies", label: "Competencies" },
    { href: "/tasks/triggers", label: "Task triggers", enabled: canUseTriggers(context.role) },
    { href: "/tasks/criteria", label: "Completion criteria", enabled: canSuperviseCriteria(context.role) },
    { href: "/tasks/verification", label: "Procedure verification" },
    { href: "/tasks/blueprints", label: "Task blueprints" },
  ];
  return <div className="space-y-6">
    <PageHeader title="Tasks" description="Daily assignments, team handoffs, and follow-ups."
      actions={<Link href="/tasks/database" className="inline-flex min-h-11 items-center rounded-xl border bg-white px-4 text-sm font-bold">Task database</Link>} />
    <OperationalWorkLinks area="tasks" role={context.role} dealer={!!context.dealerId} />
    {!context.dealerId && canUseOperatorCommand(context.role, "commitments.queue") ? <Link href="/tasks/commitments" className="inline-flex rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm font-semibold">Open customer commitment queue</Link> : null}
    {!context.dealerId ? <nav aria-label="Operating procedures" className="flex flex-wrap gap-3 text-sm font-semibold">
      {links.filter(link => link.enabled !== false).map(link => <Link key={link.href} href={link.href} className="rounded-xl border border-slate-200 bg-white px-4 py-3">{link.label}</Link>)}
    </nav> : null}
    {usersResult.error || dealersResult.error ? <QueryErrorNotice messages={["Some task assignment choices are unavailable. Refresh to retry."]} /> : null}
    <TasksDashboardClient context={context} tasks={tasks} users={usersResult.data ?? []} dealers={dealersResult.data ?? []} totals={totals} />
  </div>;
}
