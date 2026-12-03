import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import { DispatchLoadingPanel } from "@/components/modules/dispatches/loading-gate";
import { DocumentWeighingPanel } from "@/components/modules/dispatches/document-weighing-panel";
import { getSessionContext } from "@/lib/auth";
import { canLoadDispatch, loadingGateSchema } from "@/lib/dispatches/loading-gate";
import { createClient } from "@/lib/supabase/server";

export default async function DispatchLoadPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!z.string().uuid().safeParse(id).success) notFound();
  const context = await getSessionContext();
  if (!canLoadDispatch(context.role, context.dealerId)) redirect("/dispatches");
  const client = await createClient();
  const [record, gate] = await Promise.all([
    client.from("dispatches").select("dispatch_number,vehicle_number").eq("company_id", context.companyId).eq("id", id).maybeSingle(),
    client.rpc("get_dispatch_loading_gate", { p_dispatch: id, p_page: 1 }),
  ]);
  if (!record.error && !record.data) notFound();
  const parsed = loadingGateSchema.safeParse(gate.data);
  return <div className="mx-auto max-w-3xl space-y-5">
    <Link href={"/dispatches/" + id} className="text-sm font-semibold underline">Dispatch details</Link>
    <header>
      <h1 className="text-2xl font-bold">Load {record.data?.dispatch_number ?? "dispatch"}</h1>
      {record.data?.vehicle_number ? <p className="mt-1 text-sm text-slate-600">{record.data.vehicle_number}</p> : null}
    </header>
    {gate.error || !parsed.success ? <p role="alert">The loading manifest is unavailable. Reload before scanning.</p> :
      <DispatchLoadingPanel dispatchId={id} initialGate={parsed.data} />}
    <DocumentWeighingPanel kind="dispatch" id={id} />
  </div>;
}
