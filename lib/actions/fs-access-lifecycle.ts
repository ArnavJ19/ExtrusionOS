"use server";

import { createHash, randomBytes } from "node:crypto";
import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getSessionContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { sendInviteEmail } from "@/lib/communications/email";
import { getErrorMessage } from "@/lib/utils/errors";

const id=z.string().uuid();
const reason=z.string().trim().min(10).max(2000);
const invitationSchema=z.object({id,status:z.enum(["pending","revoked"]),email:z.string().email().optional(),full_name:z.string().optional(),expires_at:z.string().optional(),unchanged:z.boolean().optional()});
export async function manageStaffInvitationAction(input:unknown) {
  try {
    const context=await getSessionContext();
    if(context.role!=="owner") return {success:false as const,error:"Only an owner can manage invitations"};
    const parsed=z.object({id,action:z.enum(["revoke","resend"]),reason}).safeParse(input);
    if(!parsed.success)return {success:false as const,error:parsed.error.issues[0].message};
    const token=parsed.data.action==="resend"?randomBytes(32).toString("base64url"):null;
    let origin:string|null=null;
    if(token){
      const h=await headers();
      const raw=h.get("origin");
      if(!raw)throw Error("The application origin is unavailable. Reload from the app before resending.");
      const url=new URL(raw);
      if(url.host!==h.get("host") || (url.protocol!=="https:" && !["localhost","127.0.0.1"].includes(url.hostname)))throw Error("The invitation origin could not be verified");
      origin=url.origin;
    }
    const db=await createClient();
    const result=await db.rpc("manage_staff_invitation",{p_id:parsed.data.id,p_action:parsed.data.action,p_reason:parsed.data.reason,
      p_token_hash:token?createHash("sha256").update(token).digest("hex"):null,p_expires_at:token?new Date(Date.now()+7*86400000).toISOString():null});
    if(result.error)throw result.error;
    const output=invitationSchema.safeParse(result.data);
    if(!output.success)throw Error("The invitation change could not be confirmed. Reload before retrying.");
    revalidatePath("/settings/access");
    if(token && origin && output.data.email && output.data.full_name && output.data.expires_at){
      const email=await sendInviteEmail({to:output.data.email,fullName:output.data.full_name,companyName:context.companyName,
        inviteLink:`${origin}/accept-invite?token=${token}`,expiresAt:output.data.expires_at});
      return {success:true as const,emailSent:email.success,warning:email.success?null:"The old invite link is invalidated. The new email was not accepted by the provider; check mail configuration before retrying."};
    }
    return {success:true as const,emailSent:false,warning:null};
  } catch(error){return {success:false as const,error:getErrorMessage(error,"Could not update invitation")};}
}

export async function signStaffAccessReviewAction(input:unknown) {
  try {
    const context=await getSessionContext();
    if(context.role!=="owner")return {success:false as const,error:"Only an owner can sign an access review"};
    const parsed=z.object({request_id:id,hash:z.string().regex(/^[0-9a-f]{32}$/),note:reason}).safeParse(input);
    if(!parsed.success)return {success:false as const,error:parsed.error.issues[0].message};
    const db=await createClient();
    const result=await db.rpc("sign_staff_access_review",{p_request:parsed.data.request_id,p_expected_hash:parsed.data.hash,p_note:parsed.data.note});
    if(result.error)throw result.error;
    if(!id.safeParse(result.data).success)throw Error("Access review could not be confirmed. Reload before retrying.");
    revalidatePath("/settings/access");
    return {success:true as const};
  }catch(error){return {success:false as const,error:getErrorMessage(error,"Could not sign access review")};}
}
