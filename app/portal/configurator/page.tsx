import Link from "next/link";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { PageHeader } from "@/components/layout/page-header";
import { getSessionContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { formatCurrency, formatDate, todayIso } from "@/lib/utils/format";

type Project = {
  id: string; project_name: string; configuration_number: string; width_mm: number; height_mm: number; quantity: number;
  updated_at: string; template_id: string; status: string; quote_id: string | null; quote_status: string | null; quote_number: string | null;
  grand_total: number | null; valid_until: string | null; order_number: string | null; drawings_approved: boolean; total_count: number;
};
type Template = { id: string; label: string };
const dimensions = z.object({ name: z.string().trim().min(3).max(120), template_id: z.string().guid(),
  width_mm: z.coerce.number().min(100).max(10000), height_mm: z.coerce.number().min(100).max(10000),
  quantity: z.coerce.number().int().min(1).max(1000) });

async function saveProject(form: FormData) {
  "use server";
  const context = await getSessionContext();
  if (!context.dealerId || !["dealer_admin", "dealer_staff"].includes(context.role)) redirect("/portal/dashboard");
  const fields = dimensions.safeParse(Object.fromEntries(form));
  const id = String(form.get("id") ?? "");
  const expected = String(form.get("expected_updated_at") ?? "");
  if (!fields.success || (id && !z.string().guid().safeParse(id).success)) redirect("/portal/configurator?result=details");
  const result = await (await createClient()).rpc("dealer_configurator_command", { p_command: "save", p_payload: {
    ...fields.data, ...(id ? { id, expected_updated_at: expected } : {})
  } });
  if (result.error) redirect(`/portal/configurator?result=${encodeURIComponent(result.error.message.slice(0, 180))}`);
  revalidatePath("/portal/configurator");
  revalidatePath("/systems-configurator/projects");
  redirect("/portal/configurator?result=saved");
}

export default async function DealerConfiguratorPage({ searchParams }: { searchParams: Promise<{ page?: string; result?: string }> }) {
  const context = await getSessionContext();
  if (!context.dealerId || !["dealer_admin", "dealer_staff"].includes(context.role)) redirect("/dashboard");
  const params = await searchParams;
  const page = Math.min(10000, Math.max(1, Number.parseInt(params.page ?? "1", 10) || 1));
  const { data, error } = await (await createClient()).rpc("dealer_configurator_command", { p_command: "workspace", p_payload: { page } });
  const templates: Template[] = data?.templates ?? [];
  const projects: Project[] = data?.projects ?? [];
  const message = params.result === "saved" ? "Project saved for the factory to review and price."
    : params.result === "details" ? "Check the project name, template, dimensions and quantity."
      : typeof params.result === "string" ? params.result.slice(0, 180) : null;
  return <main className="mx-auto max-w-5xl space-y-5 p-5">
    <PageHeader title="Dealer system projects" description="Save the measurements for a window or door project and follow its quotation and order."
      actions={<Link href="/portal/dashboard" className="text-sm font-bold underline">Dealer dashboard</Link>} />
    {message ? <p role="status" className="rounded-xl border bg-white p-3 text-sm font-semibold">{message}</p> : null}
    {error ? <p role="alert" className="rounded-xl border bg-white p-4">{error.message}</p> : !data?.enabled
      ? <p className="rounded-xl border bg-white p-4">Ask the factory to enable system projects for your dealer account.</p>
      : <>
        {templates.length ? <details className="rounded-xl border bg-white p-4" open={!projects.length && page === 1}>
          <summary className="cursor-pointer font-bold">New project</summary><ProjectForm templates={templates} />
        </details> : <p className="rounded-xl border bg-white p-4">No engineering-signed templates are available for new projects.</p>}
        <ul className="space-y-3">{projects.map((project) => <li key={project.id} className="space-y-2 rounded-xl border bg-white p-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div><p className="font-black">{project.project_name}</p><p className="text-sm text-slate-600">{project.configuration_number} · {project.width_mm} × {project.height_mm} mm · {project.quantity} pcs</p></div>
            <span className="text-sm font-bold capitalize">{(project.quote_status || project.status).replaceAll("_", " ")}</span>
          </div>
          {project.quote_id ? <div className="flex flex-wrap gap-x-4 gap-y-2 text-sm">
            <span>{project.quote_number} · {formatCurrency(Number(project.grand_total))}{project.valid_until ? ` · Valid to ${formatDate(project.valid_until)}` : ""}</span>
            <Link className="font-bold underline" href={`/api/pdf/quote/${project.quote_id}`}>Quotation PDF</Link>
            {!project.order_number && project.quote_status === "customer_approved" && (!project.valid_until || project.valid_until >= todayIso())
              ? project.drawings_approved
                ? <Link className="font-bold underline" href={`/dealer-orders/new?quoteId=${project.quote_id}`}>Create order from quote</Link>
                : <span className="text-amber-800">Awaiting factory drawing approval</span>
              : null}
            {project.order_number ? <span className="font-bold">Order {project.order_number}</span> : null}
          </div> : null}
          {templates.length && !project.order_number ? <details>
            <summary className="cursor-pointer text-sm font-bold underline">{project.quote_id || !["draft", "calculated"].includes(project.status) ? "Start a revision" : "Edit project"}</summary>
            <ProjectForm templates={templates} project={project} />
          </details> : null}
        </li>)}</ul>
        {page > 1 || (projects[0]?.total_count ?? 0) > page * 10 ? <nav className="flex gap-4 text-sm font-bold" aria-label="Project pages">
          {page > 1 ? <Link className="underline" href={`?page=${page - 1}`}>Previous</Link> : null}
          {(projects[0]?.total_count ?? 0) > page * 10 ? <Link className="underline" href={`?page=${page + 1}`}>Next</Link> : null}
        </nav> : null}
      </>}
  </main>;
}

function ProjectForm({ templates, project }: { templates: Template[]; project?: Project }) {
  const amend = Boolean(project && !project.quote_id && ["draft", "calculated"].includes(project.status));
  return <form action={saveProject} className="mt-3 grid gap-3 sm:grid-cols-2">
    {amend && project ? <><input type="hidden" name="id" value={project.id} /><input type="hidden" name="expected_updated_at" value={project.updated_at} /></> : null}
    <label className="grid gap-1 text-sm font-semibold">Project name<input className="form-input" name="name" minLength={3} maxLength={120} required
      defaultValue={amend ? project?.project_name : project ? `${project.project_name} revised`.slice(0, 120) : ""} /></label>
    <label className="grid gap-1 text-sm font-semibold">System template<select className="form-input" name="template_id" required defaultValue={project?.template_id ?? ""}>
      <option value="">Choose a template</option>{templates.map((template) => <option key={template.id} value={template.id}>{template.label}</option>)}
    </select></label>
    <label className="grid gap-1 text-sm font-semibold">Width mm<input className="form-input" name="width_mm" type="number" step="0.01" min={100} max={10000} required defaultValue={project?.width_mm} /></label>
    <label className="grid gap-1 text-sm font-semibold">Height mm<input className="form-input" name="height_mm" type="number" step="0.01" min={100} max={10000} required defaultValue={project?.height_mm} /></label>
    <label className="grid gap-1 text-sm font-semibold">Quantity<input className="form-input" name="quantity" type="number" min={1} max={1000} required defaultValue={project?.quantity ?? 1} /></label>
    <button className="self-end rounded-xl bg-charcoal px-4 py-3 text-sm font-bold text-white">{amend ? "Save changes" : "Save project"}</button>
  </form>;
}
