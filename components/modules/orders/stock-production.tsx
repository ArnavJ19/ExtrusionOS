"use client";
import {useEffect,useRef,useState} from "react";
import {Button} from "@/components/ui/button";
import {stockProductionAction} from "@/lib/actions/stock-production";
import type {StockProductionResult} from "@/lib/workflow/stock-production";
import { formatFixedDecimal } from "@/lib/utils/fixed-decimal";

type Plan=Extract<StockProductionResult,{kind:"plan"}>;
export function StockProduction({orderId}:{orderId:string}){
  const [lines,setLines]=useState<{id:string;label:string}[]>([]),[line,setLine]=useState(""),[linePage,setLinePage]=useState(1),[page,setPage]=useState(1);
  const [plan,setPlan]=useState<Plan|null>(null),[pieces,setPieces]=useState<Record<string,string>>({}),[message,setMessage]=useState(""),[pending,setPending]=useState(false),[retry,setRetry]=useState(0);
  const request=useRef<{payload:unknown;key:string}|null>(null),saving=useRef(false);
  const [uncertain,setUncertain]=useState(false);
  useEffect(()=>{let current=true;setLines([]);void stockProductionAction({command:"lines.list",order_id:orderId,page:linePage}).then(r=>{if(!current)return;if(r.success&&r.data.kind==="lines")setLines(r.data.items);else setMessage(r.success?"Order lines are unavailable.":r.error);}).catch(()=>{if(current)setMessage("Order lines are unavailable.");});return()=>{current=false;};},[orderId,linePage]);
  useEffect(()=>{let current=true;setPlan(null);if(!line)return;void stockProductionAction({command:"line.plan",order_item_id:line,page}).then(r=>{if(!current)return;if(r.success&&r.data.kind==="plan"){setPlan(r.data);setMessage("");}else setMessage(r.success?"Requirements unavailable.":r.error);}).catch(()=>{if(current)setMessage("Requirements are unavailable.");});return()=>{current=false;};},[line,page,retry]);
  async function allocate(batch:Plan["stock"][number]){if(!plan||saving.current)return;saving.current=true;setPending(true);setMessage("");
    const key=JSON.stringify([line,page,batch.id,pieces[batch.id],batch.fingerprint]);
    if(uncertain&&request.current?.key!==key){saving.current=false;setPending(false);setMessage("Retry the original allocation before changing the source or quantities.");return;}
    if(request.current?.key!==key)request.current={key,payload:{command:"stock.allocate",id:crypto.randomUUID(),order_item_id:line,batch_id:batch.id,pieces:Number(pieces[batch.id]),fingerprint:batch.fingerprint,page}};
    try{const r=await stockProductionAction(request.current.payload);if(r.success&&r.data.kind==="allocated"){setUncertain(false);request.current=null;setRetry(v=>v+1);setPieces({});setMessage("Stock allocation confirmed. Reloading the manufacturing requirement...");}else{if(!r.success&&'uncertain' in r&&r.uncertain)setUncertain(true);setMessage(r.success?"Allocation could not be confirmed.":r.error);}}catch{setUncertain(true);setMessage("Confirmation is unavailable. Retry the same allocation identity.");}finally{saving.current=false;setPending(false);}}
  return <section className="min-w-0 space-y-4 rounded-2xl border bg-white p-5"><h1 className="text-2xl font-black">Stock and manufacturing requirement</h1>
    <label className="block">Order line<select aria-label="Order line" className="form-input mt-1" disabled={pending||uncertain} value={line} onChange={e=>{setLine(e.target.value);setPage(1);setPlan(null);request.current=null;}}><option value="">Choose an order line</option>{lines.map(row=><option key={row.id} value={row.id}>{row.label}</option>)}</select></label>
    <div className="flex gap-3"><Button type="button" variant="ghost" disabled={linePage===1||pending||uncertain} onClick={()=>{setLine("");setLinePage(v=>v-1);}}>Previous lines</Button><span>Page {linePage}</span><Button type="button" variant="ghost" disabled={lines.length<10||pending||uncertain} onClick={()=>{setLine("");setLinePage(v=>v+1);}}>Next lines</Button></div>
    {plan?<><div className="grid gap-3 sm:grid-cols-3">{[["Demand on manufacturing basis",plan.quantities.demand_kg],["Covered by confirmed stock",plan.quantities.stock_covered_kg],["Total to manufacture",plan.manufacture_kg],["Already committed to production",plan.quantities.production_committed_kg],["Still to plan",plan.remaining_to_plan_kg],["Physical stock allocated",plan.quantities.stock_physical_kg]].map(([label,value])=><p key={String(label)} className="rounded-xl bg-slate-50 p-3 text-sm">{label}<strong className="mt-1 block text-xl">{value} kg</strong></p>)}</div>
      <p className="text-sm text-slate-600">Proposals do not reduce demand. Confirmed whole-piece allocations use the order weight basis; the physical stock weight is retained separately.</p>
      {plan.stock.map(batch=><article key={batch.id} className="min-w-0 space-y-2 rounded-xl border p-4"><h2 className="break-words font-bold">{batch.bundle_number||batch.id} / {batch.location||"Location not captured"}</h2><p>{batch.available.pieces} pcs / {batch.available.weight_kg} kg / {batch.available.length_m} m unreserved</p>
        {batch.reason?<p className="text-sm text-amber-800">{batch.reason}</p>:<><label className="block">Pieces to allocate<input aria-label={`Pieces from ${batch.bundle_number||batch.id}`} className="form-input mt-1" inputMode="numeric" value={pieces[batch.id]??""} disabled={pending||uncertain} onChange={e=>setPieces(v=>({...v,[batch.id]:e.target.value}))}/></label>
          <p className="text-sm">Proposed coverage: {formatFixedDecimal(((Number(pieces[batch.id])||0)*plan.demand_kg_per_piece), 3)} kg on the order basis. Current quantities are checked again on confirmation.</p><Button type="button" disabled={pending||!pieces[batch.id]?.trim()} onClick={()=>allocate(batch)}>Confirm stock allocation</Button></>}
      </article>)}<div className="flex gap-3"><Button type="button" variant="ghost" disabled={page===1||pending||uncertain} onClick={()=>setPage(v=>v-1)}>Previous stock</Button><span>Page {page}</span><Button type="button" variant="ghost" disabled={plan.stock.length<10||pending||uncertain} onClick={()=>setPage(v=>v+1)}>Next stock</Button></div></>:line&&!message?<p role="status">Loading current requirements...</p>:null}
    {message?<p role="status" className="break-words text-sm">{message}</p>:null}<Button type="button" variant="secondary" disabled={!line||pending||uncertain} onClick={()=>setRetry(v=>v+1)}>Recheck requirements</Button>
  </section>;
}
