"use server";
import { z } from "zod";
import { getSessionContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { getDispatchSourcesAction } from "@/lib/actions/dispatches";
import { readDispatchManifest,readDispatchPreparationSources } from "@/lib/dispatches/preparation";
import { finishingPackingSourcesSchema,physicalBundleListRequest,physicalBundleListSchema,physicalBundleObservationSchema } from "@/lib/workflow/physical-bundles";
import { getErrorMessage } from "@/lib/utils/errors";
const permitted=(role:string)=>["owner","admin","factory_manager","dispatch_manager","dispatch","inventory_manager"].includes(role);
export async function loadFinishingPackingSourcesAction(orderId: string, sourceId: string) {
  try {
    const context=await getSessionContext();
    if(context.dealerId||!permitted(context.role))return {success:false as const,error:"Bundle recording is not permitted."};
    const [p_order,p_source]=z.tuple([z.uuid(),z.uuid()]).parse([orderId,sourceId]);
    const result=await (await createClient()).rpc("get_finishing_packing_sources",{p_order,p_source});
    if(result.error)throw result.error;
    return {success:true as const,receipts:finishingPackingSourcesSchema.parse(result.data)};
  }catch{return {success:false as const,error:"Finishing receipt choices could not be verified."};}
}
export async function listPhysicalBundlesAction(input:unknown){
  try {const context=await getSessionContext(),parsed=physicalBundleListRequest.safeParse(input);
    if(!parsed.success||context.dealerId||!permitted(context.role))return {success:false as const,error:"Bundle selection is not permitted."};
    const client=await createClient(),result=await client.rpc("physical_bundle_command",{p_command:"bundles.list",p_payload:parsed.data});
    if(result.error)throw result.error;return {success:true as const,data:physicalBundleListSchema.parse(result.data)};
  }catch{return {success:false as const,error:"Prepared bundles are unavailable. Retry the source check."};}
}
export async function recordPhysicalBundleAction(input:unknown){
  try {const context=await getSessionContext(),parsed=physicalBundleObservationSchema.safeParse(input);
    if(!parsed.success)return {success:false as const,error:parsed.error.issues[0]?.message??"Check physical observations."};
    if(context.dealerId||!permitted(context.role))return {success:false as const,error:"Bundle recording is not permitted."};
    const result=await getDispatchSourcesAction(parsed.data.order_id);
    if(!result.success)return result;
    const sources=readDispatchPreparationSources(result),source=sources.find(row=>row.id===parsed.data.source_line_id);
    if(!source)return {success:false as const,error:"This source is no longer eligible for dispatch."};
    if(source.needsFinishingReceipt&&!parsed.data.finishing_job_id)return {success:false as const,error:"Choose the exact finishing receipt for this bundle."};
    const {id:requestId,order_id,...observation}=parsed.data;
    readDispatchManifest(sources,context.companyId,order_id,[Object.fromEntries(Object.entries(observation).map(([key,value])=>[key,String(value)])) as Parameters<typeof readDispatchManifest>[3][number]]);
    const client=await createClient(),saved=await client.rpc("physical_bundle_command",{p_command:"bundle.record",p_payload:{...parsed.data,id:requestId,source_kind:source.sourceKind}});
    if(saved.error?.code==="23514")return {success:false as const,error:getErrorMessage(saved.error,"Review the current finishing receipt and bundle weight.")};
    if(saved.error)throw saved.error;return {success:true as const,data:z.object({id:z.string().uuid(),replayed:z.boolean()}).strict().parse(saved.data)};
  }catch{return {success:false as const,error:"Bundle recording could not be confirmed. Retry with the same identity; do not create a second tag."};}
}
