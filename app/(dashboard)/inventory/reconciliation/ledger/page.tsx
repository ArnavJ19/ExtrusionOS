import Link from "next/link";
import { z } from "zod";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { getSessionContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";

const quantity=z.union([z.number().finite(),z.string().regex(/^-?\d+(\.\d+)?$/)]);
const schema=z.object({total:z.number(),scope:z.string(),rows:z.array(z.object({id:z.string(),item_code:z.string(),item_name:z.string(),unit:z.string(),current_stock:quantity,ledger_balance:quantity.nullable(),observed_opening_quantity:quantity.nullable(),state:z.string()}))});
export default async function StockLedgerPage({searchParams}:{searchParams:Promise<{page?:string;q?:string}>}) {
  const context=await getSessionContext();if(!["owner","admin","inventory_manager","factory_manager","production_manager","accounts"].includes(context.role))redirect("/inventory");
  const p=await searchParams;const page=Math.min(100000,Math.max(1,Number.parseInt(p.page??"1",10)||1));const q=(p.q??"").slice(0,100);
  const db=await createClient();const result=await db.rpc("get_stock_ledger_reconciliation",{p_page:page,p_search:q});const parsed=schema.safeParse(result.data);
  const href=(n:number)=>`?${new URLSearchParams({page:String(n),q})}`;
  return <div className="space-y-5"><PageHeader title="Stock movement reconciliation" description="Review append-only central inventory events against their existing balance projection."/>
    <Link href="/inventory/reconciliation" className="font-bold underline">Packaging projection checks</Link>
    <Link href="/inventory/reconciliation/billets" className="ml-4 font-bold underline">Physical billet ledger</Link>
    <form className="flex gap-3"><label><span className="form-label">Item code or name</span><input className="form-input" name="q" defaultValue={q} maxLength={100}/></label><button className="rounded-xl border px-4 font-bold">Search</button></form>
    {result.error||!parsed.success?<p role="alert">Stock ledger evidence could not be loaded. No balance is assumed.</p>:<>
      <p className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm">{parsed.data.scope}</p>
      <div className="overflow-x-auto rounded-2xl border bg-white"><table className="industrial-table"><thead><tr><th>Item</th><th>Projected</th><th>Ledger</th><th>Opening evidence</th><th>State</th></tr></thead><tbody>
        {parsed.data.rows.map(row=><tr key={row.id}><td><Link className="font-bold underline" href={`/inventory/reconciliation/ledger/${row.id}`}>{row.item_code}: {row.item_name}</Link></td><td>{row.current_stock} {row.unit}</td><td>{row.ledger_balance??"Not captured"}</td><td>{row.observed_opening_quantity==null?"No observation":`${row.observed_opening_quantity} ${row.unit}; unsigned observation`}</td><td>{row.state.replace(/_/g," ")}</td></tr>)}
        {!parsed.data.rows.length?<tr><td colSpan={5}>No items match this search.</td></tr>:null}
      </tbody></table></div><nav className="flex gap-4" aria-label="Stock ledger pages"><span>Page {page}</span>{page>1?<Link href={href(page-1)}>Previous</Link>:null}{page*10<parsed.data.total?<Link href={href(page+1)}>Next</Link>:null}</nav>
    </>}
  </div>;
}
