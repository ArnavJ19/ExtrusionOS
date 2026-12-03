import { redirect } from "next/navigation";
import { z } from "zod";
import { FactoryAssistant } from "@/components/modules/factory-assistant";
import { PageHeader } from "@/components/layout/page-header";
import { ModuleDisabled } from "@/components/ui/module-disabled";
import { factoryDraftKinds, permittedFactoryModes } from "@/lib/ai/factory-assistant";
import { documentVisionModel, factoryAssistantEnabled } from "@/lib/ai/factory-assistant-server";
import { getSessionContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";

export default async function FactoryAssistantPage({ searchParams }: { searchParams: Promise<{ kind?: string; record?: string }> }) {
  const actor = await getSessionContext();
  const modes = permittedFactoryModes(actor.role);
  if (actor.dealerId || !modes.length) redirect("/dashboard");
  const [params, db] = await Promise.all([searchParams, createClient()]);
  if (!await factoryAssistantEnabled(db, actor)) return <ModuleDisabled moduleName="ai_assistant" title="Factory Assistant" />;
  const canReadDocuments = modes.includes("intake") || modes.includes("drawing");
  const vision = canReadDocuments && Boolean(await documentVisionModel(db, actor));
  const draft = z.object({ kind: z.enum(factoryDraftKinds), record: z.string().uuid() }).safeParse(params);
  return <div className="space-y-5">
    <PageHeader title="Factory Assistant" description="Ask about live orders and production, check unusual results, and prepare drafts for review." />
    <FactoryAssistant key={`${actor.companyId}:${actor.userId}:${actor.role}:${params.kind ?? ""}:${params.record ?? ""}`}
      role={actor.role} modes={modes} vision={vision} initialDraft={draft.success ? draft.data : undefined} />
  </div>;
}
