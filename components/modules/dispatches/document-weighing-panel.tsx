import Link from "next/link";
import { z } from "zod";
import { getSessionContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { Card,CardContent,CardHeader } from "@/components/ui/card";
import { ManualWeighingApproval } from "./manual-weighing-approval";
import { formatWeight } from "@/lib/utils/format";
import { entityLink } from "@/lib/entities/registry";
import { canReadSpecialist, canUseSpecialistAction } from "@/lib/workflow/specialist";

const quantity=z.union([z.number().finite(),z.string().regex(/^-?\d+(\.\d+)?$/)]).nullable();
const schema=z.discriminatedUnion("state",[
  z.object({state:z.literal("missing"),scope:z.string()}),
  z.object({state:z.enum(["open","paired","finalized"]),session_id:z.string().guid(),session_number:z.string(),net_kg:quantity,expected_kg:quantity,metal_kg:quantity,difference_kg:quantity,has_manual_reading:z.boolean(),manual_approved:z.boolean(),source_hash:z.string(),scope:z.string()})
]);
export async function DocumentWeighingPanel({kind,id}:{kind:"dispatch"|"purchase_receipt";id:string}) {
  const context=await getSessionContext();
  if(context.dealerId||!["owner","admin","dispatch_manager","dispatch","inventory_manager","factory_manager","accounts"].includes(context.role))return null;
  const db=await createClient();const result=await db.rpc("get_document_weighing_evidence",{p_kind:kind,p_id:id});const parsed=schema.safeParse(result.data);
  const sessionLink=parsed.success&&parsed.data.state!=="missing"&&canReadSpecialist(context.role,"weighing")
    ?entityLink("weighing_session",parsed.data.session_id):null;
  const startHref=`/tasks/specialist/new?${new URLSearchParams({action:"weigh.open",movement_kind:kind,[`${kind}_id`]:id})}`;
  return <Card><CardHeader><h2 className="section-title">Linked weighbridge evidence</h2></CardHeader><CardContent className="space-y-4">
    {result.error||!parsed.success?<p role="alert">Document weighing evidence is unavailable. Retry before relying on the gate weight.</p>:<>
      <p className="text-sm text-slate-600">{parsed.data.scope}</p>
      {parsed.data.state!=="missing"?<>
        <p className="font-bold">{parsed.data.session_number}: {parsed.data.state}</p>
        <dl className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4"><div><dt className="text-sm">Vehicle-load net</dt><dd>{parsed.data.net_kg==null?"Not paired":`${formatWeight(parsed.data.net_kg)} kg`}</dd></div><div><dt className="text-sm">Expected load at weighing</dt><dd>{parsed.data.expected_kg==null?"Unavailable":`${formatWeight(parsed.data.expected_kg)} kg`}</dd></div><div><dt className="text-sm">Document metal</dt><dd>{parsed.data.metal_kg==null?"Unavailable":`${formatWeight(parsed.data.metal_kg)} kg`}</dd></div><div><dt className="text-sm">Difference at weighing</dt><dd>{parsed.data.difference_kg==null?"Unavailable":`${formatWeight(parsed.data.difference_kg)} kg`}</dd></div></dl>
        {parsed.data.has_manual_reading?<p className="text-sm">Manual reading: {parsed.data.manual_approved?"independently approved":"independent approval required"}.</p>:null}
        {parsed.data.state==="paired"&&parsed.data.has_manual_reading&&!parsed.data.manual_approved&&["owner","admin","dispatch_manager","inventory_manager","factory_manager"].includes(context.role)?<ManualWeighingApproval sessionId={parsed.data.session_id} hash={parsed.data.source_hash}/>:null}
        {sessionLink?<Link className="font-bold underline" href={sessionLink.href}>Open readings and finalization</Link>:null}
      </>:canUseSpecialistAction(context.role,"weigh.open")?<Link className="font-bold underline" href={startHref}>Start weighing for this document</Link>:null}
    </>}
  </CardContent></Card>;
}
