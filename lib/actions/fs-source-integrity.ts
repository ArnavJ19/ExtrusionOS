"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { getSessionContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { getErrorMessage } from "@/lib/utils/errors";

const id=z.string().uuid();
const reason=z.string().trim().min(10).max(2000);
const kind=z.enum(["in_house","outsourced"]);
export async function searchPhysicalBilletLotsAction(input:unknown) {
  try {
    const context=await getSessionContext();
    if(!["owner","admin","inventory_manager"].includes(context.role))return {success:false as const,error:"Only stores management can reconcile billet identity"};
    const parsed=z.object({kind,search:z.string().trim().max(80)}).safeParse(input);
    if(!parsed.success)return {success:false as const,error:parsed.error.issues[0].message};
    const db=await createClient();
    const result=await db.from(parsed.data.kind==="in_house"?"foundry_batches":"outsourced_billet_batches")
      .select("id, batch_number, alloy, temper, billet_diameter_mm, billet_length_mm")
      .eq("company_id",context.companyId).ilike("batch_number",`%${parsed.data.search}%`).order("batch_number").range(0,9);
    if(result.error)throw result.error;
    const rows=z.array(z.object({id,batch_number:z.string(),alloy:z.string(),temper:z.string(),billet_diameter_mm:z.union([z.number(),z.string()]),billet_length_mm:z.union([z.number(),z.string()])})).safeParse(result.data);
    if(!rows.success)throw Error("Physical lot details are incomplete. Review the source record.");
    return {success:true as const,rows:rows.data};
  }catch(error){return {success:false as const,error:getErrorMessage(error,"Could not search physical billet lots")};}
}

export async function reconcileBilletIdentityAction(input:unknown) {
  try {
    const context=await getSessionContext();
    if(!["owner","admin","inventory_manager"].includes(context.role))return {success:false as const,error:"Only stores management can reconcile billet identity"};
    const parsed=z.object({legacy_id:id,kind,source_id:id,reason,receiptEvidence:z.object({
      lengthMm:z.string().trim().regex(/^\d{1,8}(\.\d{1,2})?$/).refine(value=>Number(value)>0,"Enter the verified length in mm."),
      certificateRef:z.string().trim().min(2).max(80)
    }).optional()}).safeParse(input);
    if(!parsed.success)return {success:false as const,error:parsed.error.issues[0].message};
    const db=await createClient();
    const {legacy_id,source_id,kind:sourceKind,reason:note,receiptEvidence}=parsed.data;
    if(receiptEvidence&&sourceKind!=="outsourced")return {success:false as const,error:"Receipt certificate evidence applies to purchased billet lots."};
    const result=receiptEvidence
      ?await db.rpc("reconcile_receipt_billet_identity",{p_legacy:legacy_id,p_outsourced:source_id,p_length_mm:receiptEvidence.lengthMm,
        p_certificate_ref:receiptEvidence.certificateRef,p_reason:note})
      :await db.rpc("reconcile_billet_lot_identity",{p_legacy:legacy_id,p_foundry:sourceKind==="in_house"?source_id:null,
        p_outsourced:sourceKind==="outsourced"?source_id:null,p_reason:note});
    if(result.error)throw result.error;
    if(!id.safeParse(result.data).success)throw Error("The identity link could not be confirmed. Reload before retrying.");
    revalidatePath("/inventory/billet-reconciliation");
    return {success:true as const};
  }catch(error){return {success:false as const,error:getErrorMessage(error,"Could not reconcile billet identity")};}
}

export async function approveManualWeighingAction(input:unknown) {
  try {
    const context=await getSessionContext();
    if(!["owner","admin","dispatch_manager","inventory_manager","factory_manager"].includes(context.role))return {success:false as const,error:"A responsible manager must approve manual readings"};
    const parsed=z.object({session_id:id,hash:z.string().regex(/^[0-9a-f]{32}$/),reason}).safeParse(input);
    if(!parsed.success)return {success:false as const,error:parsed.error.issues[0].message};
    const db=await createClient();const result=await db.rpc("approve_manual_weighing",{p_session:parsed.data.session_id,p_expected_hash:parsed.data.hash,p_reason:parsed.data.reason});
    if(result.error)throw result.error;
    if(!id.safeParse(result.data).success)throw Error("Weighing approval could not be confirmed. Reload before retrying.");
    revalidatePath("/dispatches");revalidatePath("/inventory");revalidatePath("/tasks/specialist/weighing");
    return {success:true as const};
  }catch(error){return {success:false as const,error:getErrorMessage(error,"Could not approve manual weighing")};}
}
