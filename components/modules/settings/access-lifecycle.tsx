"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { ReviewDialog } from "@/components/ui/review-dialog";
import { manageStaffInvitationAction, signStaffAccessReviewAction } from "@/lib/actions/fs-access-lifecycle";

export function InvitationActions({ id, status }: {id:string;status:string}) {
  const router=useRouter();
  const [action,setAction]=useState<"revoke"|"resend"|null>(null);
  const [reason,setReason]=useState("");
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState<string|null>(null);
  if(!["pending","expired"].includes(status))return <span className="text-sm">{status==="accepted"?"Manage the staff account":"Revoked"}</span>;
  return <><div className="flex gap-2"><Button variant="secondary" onClick={()=>setAction("resend")}>Resend</Button><Button variant="ghost" onClick={()=>setAction("revoke")}>Revoke</Button></div>
    {action?<ReviewDialog title={action==="resend"?"Resend invitation":"Revoke invitation"} busy={busy} onClose={()=>setAction(null)}>
      <form className="space-y-4" onSubmit={async event=>{
        event.preventDefault();if(busy)return;setBusy(true);setError(null);
        try{
          const result=await manageStaffInvitationAction({id,action,reason});
          if(!result.success){setError(result.error);return;}
          if(result.warning)toast.warning(result.warning);else toast.success(action==="resend"?"Invite email accepted by the provider":"Invitation revoked");
          setAction(null);setReason("");router.refresh();
        }catch{setError("The result could not be confirmed. Refresh before retrying.");}finally{setBusy(false);}
      }}>
        <p className="text-sm">{action==="resend"?"The existing link will stop working. A new seven-day invitation will be sent to the recorded email. Provider failure is reported explicitly.":"The existing link will stop working. An accepted staff account must be managed separately."}</p>
        <label className="block space-y-1"><span className="form-label">Reason</span><textarea className="form-input" minLength={10} maxLength={2000} required value={reason} onChange={e=>setReason(e.target.value)}/></label>
        {error?<p role="alert" className="text-sm text-red-700">{error}</p>:null}
        <Button type="submit" disabled={busy||reason.trim().length<10}>{busy?"Applying...":action==="resend"?"Rotate link and resend":"Revoke invitation"}</Button>
      </form>
    </ReviewDialog>:null}
  </>;
}

export function AccessReviewSignature({hash}:{hash:string}) {
  const router=useRouter();
  const [requestId]=useState(()=>crypto.randomUUID());
  const [signed,setSigned]=useState(false);
  const [checked,setChecked]=useState(false);
  const [note,setNote]=useState("");
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState<string|null>(null);
  if(signed)return <p role="status" className="rounded-2xl border border-emerald-200 bg-emerald-50 p-5 text-sm">Access review signed for this roster. A changed roster requires a new review.</p>;
  return <form className="space-y-4 rounded-2xl border bg-white p-5" onSubmit={async e=>{
    e.preventDefault();if(busy||!checked)return;setBusy(true);setError(null);
    try{
      const result=await signStaffAccessReviewAction({request_id:requestId,hash,note});
      if(!result.success){setError(result.error);return;}
      toast.success("Access review signed with the current roster snapshot");setSigned(true);setChecked(false);router.refresh();
    }catch{setError("The review could not be confirmed. Refresh before retrying.");}finally{setBusy(false);}
  }}>
    <label className="flex gap-3 text-sm"><input type="checkbox" required checked={checked} onChange={e=>setChecked(e.target.checked)}/><span>I reviewed every page of staff access and pending invitations, including inactive accounts and privileged roles.</span></label>
    <label className="block space-y-1"><span className="form-label">Review note</span><textarea className="form-input" minLength={10} maxLength={2000} required value={note} onChange={e=>setNote(e.target.value)}/></label>
    <p className="text-sm text-slate-500">Signing records this roster and this quarter. Any intervening access change requires a fresh review.</p>
    {error?<p role="alert" className="text-sm text-red-700">{error}</p>:null}
    <Button type="submit" disabled={busy||!checked||note.trim().length<10}>{busy?"Signing...":"Sign quarterly access review"}</Button>
  </form>;
}
