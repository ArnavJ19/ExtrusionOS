import { getSessionContext } from "@/lib/auth";
import { can } from "@/lib/auth/permissions";
import { redirect } from "next/navigation";
import Link from "next/link";
import { DataPageLayout } from "@/components/data/data-page-layout";
import { TaskRegister } from "@/components/modules/tasks/task-register";
import { createClient } from "@/lib/supabase/server";
import { taskListVisibility } from "@/lib/operations/task-list-scope";
import { enterpriseTaskStatuses, labelize } from "@/types/app";

type Query = { search?: string; status?: string; page?: string; sort?: string };

export default async function TasksDatabasePage({ searchParams }: { searchParams: Promise<Query> }) {
  const context = await getSessionContext();
  if (!can(context.role, "read", "tasks")) redirect("/dashboard");
  const filters = await searchParams;
  const page = Math.min(100000, Math.max(1, Number.parseInt(filters.page ?? "1", 10) || 1));
  const search = typeof filters.search === "string" ? filters.search.slice(0, 80).replace(/[%_*]/g, " ").trim() : "";
  const status = enterpriseTaskStatuses.find(value => value === filters.status) ?? "";
  const sort = filters.sort === "newest" ? "newest" : "due";
  const href = (next: number) => `/tasks/database?${new URLSearchParams({ page: String(next), search, status, sort })}`;
  const db = await createClient();
  const request = db.from("tasks").select("id,title,status,priority,due_date", { count: "exact" }).eq("company_id", context.companyId)
    .order(sort === "due" ? "due_date" : "created_at", { ascending: sort === "due", nullsFirst: false })
    .order("id").range((page - 1) * 10, page * 10 - 1);
  const visibility = taskListVisibility(context);
  if (visibility) request.or(visibility);
  if (search) request.ilike("title", `%${search}%`);
  if (status) request.eq("status", status);
  const { data, count, error } = await request;
  if (error) throw new Error("Could not load tasks.");
  const pages = Math.max(1, Math.ceil((count ?? 0) / 10));
  if (page > pages) redirect(href(pages));

  return <DataPageLayout title="Task Database" description="Find assigned work, team tasks, and completed follow-ups." backHref="/tasks" backLabel="Back to tasks">
    <form method="get" className="grid gap-3 border-b p-4 sm:grid-cols-[2fr_1fr_1fr_auto]">
      <label className="text-sm font-semibold">Search<input name="search" className="form-input mt-1" defaultValue={search} maxLength={80} /></label>
      <label className="text-sm font-semibold">Status<select name="status" className="form-input mt-1" defaultValue={status}><option value="">All statuses</option>{enterpriseTaskStatuses.map(state => <option key={state} value={state}>{labelize(state)}</option>)}</select></label>
      <label className="text-sm font-semibold">Sort by<select name="sort" className="form-input mt-1" defaultValue={sort}><option value="due">Due date</option><option value="newest">Newest</option></select></label>
      <button type="submit" className="min-h-11 self-end rounded-xl bg-neutral-950 px-4 text-sm font-bold text-white">Apply filters</button>
    </form>
    <TaskRegister rows={data ?? []} page={page} />
    <nav aria-label="Task database pages" className="flex flex-wrap items-center gap-4 border-t p-4 text-sm font-semibold">
      {page > 1 ? <Link href={href(page - 1)} className="py-3 underline">Previous</Link> : null}
      <span>Page {page} of {pages} · {count ?? 0} tasks</span>
      {page < pages ? <Link href={href(page + 1)} className="py-3 underline">Next</Link> : null}
    </nav>
  </DataPageLayout>;
}
