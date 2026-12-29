import { homeForHubNew, purchaseReceiptWeighingPrefill } from "@/lib/navigation/home-work";
import Link from "next/link";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { SpecialistMutationForm } from "@/components/modules/specialist/mutation-form";
import { getSessionContext } from "@/lib/auth";
import { SPECIALIST_CREATES, canUseSpecialistAction, type SpecialistAction } from "@/lib/workflow/specialist";
import { createClient } from "@/lib/supabase/server";
import { factoryAssistantEnabled, readFactoryIntake } from "@/lib/ai/factory-assistant-server";

const standalone: SpecialistAction[] = Object.values(SPECIALIST_CREATES).flat();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function NewSpecialistAction({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const context = await getSessionContext(); const params = await searchParams;
  const action = standalone.find(value => value === params.action);
  if (!action || !canUseSpecialistAction(context.role, action)) redirect("/tasks/specialist");
  // AP-041: work that belongs to a record or module now starts there; only configuration stays in this hub.
  const assistedIntake = action === "intake.submit" && typeof params.assistant === "string" && UUID.test(params.assistant);
  const home = assistedIntake ? null : homeForHubNew("specialist", action, params as Record<string, string | undefined>, context.role);
  if (home) redirect(home);
  // Only identities and known template names are carried from the originating screen; they pre-select, they do not decide.
  const initial: Record<string, string> = {};
  let intakeUnavailable = false;
  if (assistedIntake) {
    const source = !context.dealerId && await factoryAssistantEnabled(await createClient(), context)
      ? await readFactoryIntake(context, params.assistant!, "customer_po").catch(() => null)
      : null;
    if (source) {
      initial.source_text = source.text;
      if (source.reference) initial.customer_po_ref = source.reference;
      if (source.documentDate) initial.po_date = source.documentDate;
    } else intakeUnavailable = true;
  }
  for (const key of ["customer_id", "die_id", "dispatch_id", "order_item_id", "recipe_id"]) if (params[key] && UUID.test(params[key] as string)) initial[key] = params[key] as string;
  if (action === "weigh.open") Object.assign(initial, purchaseReceiptWeighingPrefill(params));
  if (action === "lab.request") {
    const foundry = params.canonical_foundry_batch_id;
    const purchased = params.canonical_outsourced_batch_id;
    if (foundry && !purchased && UUID.test(foundry)) {
      Object.assign(initial, { material_kind: "cast_billet_lot", canonical_foundry_batch_id: foundry });
    } else if (purchased && !foundry && UUID.test(purchased)) {
      Object.assign(initial, { material_kind: "purchased_billet_lot", canonical_outsourced_batch_id: purchased });
    }
  }
  const title = assistedIntake ? "Submit a customer purchase order" : action.split(".").map((part) => part.replaceAll("_", " ")).reverse().join(" ");
  return <div className="mx-auto max-w-3xl space-y-5"><PageHeader density="compact" title={title} description="Enter the facts, then review the server-generated consequence before confirming."
    actions={<Link href="/tasks/specialist" className="rounded-xl border bg-white px-4 py-3 text-sm font-bold">Back to specialist workflows</Link>} />
    {intakeUnavailable ? <p role="alert" className="text-sm font-semibold text-amber-900">The assisted source could not be loaded. Enter the purchase order details from the original document.</p> : null}
    <div className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-6"><SpecialistMutationForm key={action} action={action} role={context.role} initial={initial} /></div></div>;
}
