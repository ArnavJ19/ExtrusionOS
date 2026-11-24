"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { approveManualWeighingAction } from "@/lib/actions/fs-source-integrity";

export function ManualWeighingApproval({sessionId,hash}:{sessionId:string;hash:string}) {
  const router=useRouter();const [reason,setReason]=useState("");const [busy,setBusy]=useState(false);const [error,setError]=useState<string|null>(null);
  return <form className="space-y-3 rounded-xl border p-4" onSubmit={async event=>{
    event.preventDefault();if(busy)return;setBusy(true);setError(null);
    try{const result=await approveManualWeighingAction({session_id:sessionId,hash,reason});if(!result.success){setError(result.error);return;}router.refresh();}
    catch{setError("The approval could not be confirmed. Refresh before retrying.");}finally{setBusy(false);}
  }}>
    <p className="text-sm">A manager who neither opened the session nor recorded a selected reading must review the manual evidence. Approval applies only to these exact readings and their reconciliation.</p>
    <label className="block space-y-1"><span className="form-label">Manual weighing evidence and reason</span><textarea className="form-input" required minLength={10} maxLength={2000} value={reason} onChange={e=>setReason(e.target.value)}/></label>
    {error?<p role="alert" className="text-sm text-red-700">{error}</p>:null}<Button type="submit" disabled={busy||reason.trim().length<10}>{busy?"Approving...":"Approve current manual evidence"}</Button>
  </form>;
}
