import Link from "next/link";
import { canUseFactoryRequest, type FactoryRequest } from "@/lib/ai/factory-assistant";
import { factoryAssistantEnabled } from "@/lib/ai/factory-assistant-server";
import { getSessionContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";

type DraftKind = Extract<FactoryRequest, { mode: "draft" }>["kind"];

export async function FactoryAssistantDraftLink({ kind, id, children }: { kind: DraftKind; id: string; children: string }) {
  const actor = await getSessionContext();
  if (actor.dealerId || !canUseFactoryRequest(actor.role, { mode: "draft", kind, id })
    || !await factoryAssistantEnabled(await createClient(), actor)) return null;
  return <Link className="inline-flex rounded-xl border bg-white px-4 py-2 text-sm font-semibold"
    href={`/ai/factory-assistant?${new URLSearchParams({ kind, record: id })}`}>{children}</Link>;
}
