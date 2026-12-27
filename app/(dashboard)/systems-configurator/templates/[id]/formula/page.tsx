import { redirect } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { Card, CardContent } from "@/components/ui/card";
import { SystemFormulaEditor } from "@/components/modules/systems-configurator/template-manager";
import { FormulaSignoff } from "@/components/modules/systems-configurator/formula-signoff";
import { createClient } from "@/lib/supabase/server";
import { canManageSystemTemplates, getSystemsConfiguratorContext } from "@/lib/systems-configurator/access";

export default async function SystemFormulaEditorPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const context = await getSystemsConfiguratorContext("update");
  if (!canManageSystemTemplates(context.role)) redirect(`/systems-configurator/templates/${id}`);

  const supabase = await createClient();
  const { data: template, error } = await supabase.from("system_templates_authorized").select("id, company_id, template_code, template_name, system_type, series_id, formula_version, formula_json, validation_rules_json, preview_config_json, is_default, is_active, created_at, updated_at, created_by").eq("id", id).eq("company_id", context.companyId).single();

  if (error || !template) {
    return (
      <div className="space-y-6">
        <PageHeader title="Template Not Found" description="The requested template does not exist or is outside your company workspace." />
        <Card><CardContent>Return to the template list and select an active template.</CardContent></Card>
      </div>
    );
  }
  const signoff = await supabase.rpc("configurator_engineering_command", { p_command: "signoff", p_payload: { template_id: id } });

  return (
    <div className="space-y-6">
      <PageHeader title={`Formula Editor: ${template.template_name}`} description="Edit safe JSON formula definitions. Arbitrary JavaScript is never executed from database formulas." />
      <SystemFormulaEditor template={template} />
      {signoff.data ? <FormulaSignoff key={signoff.data.fingerprint} templateId={id} initial={signoff.data} /> : signoff.error ? <p role="alert" className="text-sm text-red-800">{signoff.error.message}</p> : null}
    </div>
  );
}
