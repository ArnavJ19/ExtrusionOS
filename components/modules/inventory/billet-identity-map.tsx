"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { ReviewDialog } from "@/components/ui/review-dialog";
import { reconcileBilletIdentityAction, searchPhysicalBilletLotsAction } from "@/lib/actions/fs-source-integrity";

type Choice={id:string;batch_number:string;alloy:string;temper:string;billet_diameter_mm:number|string;billet_length_mm:number|string};
export function BilletIdentityMap({legacyId}:{legacyId:string}) {
  const router=useRouter();const [open,setOpen]=useState(false);const [kind,setKind]=useState<"in_house"|"outsourced">("outsourced");
  const [search,setSearch]=useState("");const [choices,setChoices]=useState<Choice[]>([]);const [source,setSource]=useState("");
  const [reason,setReason]=useState("");const [busy,setBusy]=useState(false);const [error,setError]=useState<string|null>(null);
  const [useReceipt,setUseReceipt]=useState(false);
  const [lengthMm,setLengthMm]=useState("");
  const [certificateRef,setCertificateRef]=useState("");
  const needsReceiptEvidence=kind==="outsourced"&&useReceipt;
  return <><Button variant="secondary" onClick={()=>setOpen(true)}>Reconcile identity</Button>{open?<ReviewDialog title="Link the counted physical billet lot" busy={busy} onClose={()=>setOpen(false)}>
    <form className="space-y-4" onSubmit={async event=>{
      event.preventDefault();if(busy)return;setBusy(true);setError(null);
      try{const result=await reconcileBilletIdentityAction({legacy_id:legacyId,kind,source_id:source,reason,
        receiptEvidence:needsReceiptEvidence?{lengthMm,certificateRef}:undefined});if(!result.success){setError(result.error);return;}setOpen(false);router.refresh();}
      catch{setError("The link could not be confirmed. Reload before retrying.");}finally{setBusy(false);}
    }}>
      <p className="text-sm">This creates an immutable identity link. It does not create billets, move stock or release quality holds. Recorded total and available kilograms, geometry, alloy and temper must match exactly. Purchased lots also require the supplier and heat certificate.</p>
      <label className="block space-y-1"><span className="form-label">Physical source</span><select className="form-input" value={kind} onChange={e=>{setKind(e.target.value as typeof kind);setChoices([]);setSource("");}}><option value="outsourced">Purchased billet lot</option><option value="in_house">Foundry heat</option></select></label>
      <label className="block space-y-1"><span className="form-label">Find the recorded batch number</span><input className="form-input" value={search} maxLength={80} onChange={e=>setSearch(e.target.value)}/></label>
      <Button type="button" variant="secondary" disabled={busy} onClick={async()=>{
        setBusy(true);setError(null);try{const result=await searchPhysicalBilletLotsAction({kind,search});if(!result.success){setError(result.error);return;}setChoices(result.rows);setSource("");if(!result.rows.length)setError("No physical lot matches. Record its counted billets through the existing foundry/purchased-lot workflow first.");}catch{setError("Physical lots could not be loaded. Retry the search.");}finally{setBusy(false);}
      }}>Find physical lots</Button>
      <label className="block space-y-1"><span className="form-label">Select a match, at most ten results</span><select className="form-input" required value={source} onChange={e=>setSource(e.target.value)}><option value="">Select the exact physical lot</option>{choices.map(row=><option key={row.id} value={row.id}>{row.batch_number}: {row.alloy} {row.temper}, {row.billet_diameter_mm} x {row.billet_length_mm} mm</option>)}</select></label>
      {kind==="outsourced"?<label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={useReceipt} onChange={e=>setUseReceipt(e.target.checked)}/> Use the certificate from the accepted incoming receipt</label>:null}
      {needsReceiptEvidence?<div className="grid gap-3 sm:grid-cols-2">
        <label className="block space-y-1"><span className="form-label">Verified billet length (mm)</span><input className="form-input" inputMode="decimal" maxLength={11} required value={lengthMm} onChange={e=>setLengthMm(e.target.value)}/></label>
        <label className="block space-y-1"><span className="form-label">Recorded certificate reference</span><input className="form-input" maxLength={80} required value={certificateRef} onChange={e=>setCertificateRef(e.target.value)}/></label>
      </div>:null}
      <label className="block space-y-1"><span className="form-label">Reconciliation evidence</span><textarea className="form-input" required minLength={10} maxLength={2000} value={reason} onChange={e=>setReason(e.target.value)}/></label>
      {error?<p role="alert" className="text-sm text-red-700">{error}</p>:null}<Button type="submit" disabled={busy||!source||reason.trim().length<10}>{busy?"Checking...":"Verify and link this identity"}</Button>
    </form>
  </ReviewDialog>:null}</>;
}
