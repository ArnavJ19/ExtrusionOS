import { labelize } from "@/types/app";
import Link from "next/link";
import { redirect } from "next/navigation";
import { z } from "zod";
import { getSessionContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { PageHeader } from "@/components/layout/page-header";
import { AccessReviewSignature } from "@/components/modules/settings/access-lifecycle";
import { formatDate } from "@/lib/utils/format";

const schema=z.object({hash:z.string().regex(/^[0-9a-f]{32}$/),quarter_start:z.string(),page:z.number(),user_count:z.number(),invitation_count:z.number(),
  users:z.array(z.object({id:z.string(),name:z.string().nullable(),email:z.string().nullable(),role:z.string(),is_active:z.boolean(),dealer_id:z.string().nullable()})),
  invitations:z.array(z.object({id:z.string(),full_name:z.string(),email:z.string(),role_id:z.string(),role_key:z.string(),expires_at:z.string(),redeemable:z.boolean()})),
  latest:z.object({reviewed_at:z.string(),quarter_start:z.string(),snapshot_hash:z.string()}).nullable()});
export default async function StaffAccessReviewPage({searchParams}:{searchParams:Promise<{page?:string}>}) {
  const context=await getSessionContext();if(context.role!=="owner")redirect("/settings/access");
  const params=await searchParams;const page=Math.min(100000,Math.max(1,Number.parseInt(params.page??"1",10)||1));
  const db=await createClient();const result=await db.rpc("get_staff_access_review_page",{p_page:page});
  const parsed=schema.safeParse(result.data);
  const lastPage=parsed.success?Math.max(1,Math.ceil(Math.max(parsed.data.user_count,parsed.data.invitation_count)/10)):1;
  if(parsed.success&&page>lastPage)redirect(`?page=${lastPage}`);
  const currentSignature=parsed.success&&parsed.data.latest?.quarter_start===parsed.data.quarter_start
    &&parsed.data.latest.snapshot_hash===parsed.data.hash;
  return <div className="space-y-5"><PageHeader title="Quarterly access review" description="Review the current staff roster and invitation grants, then sign the exact snapshot."/>
    <Link href="/settings/access" className="font-bold underline">Back to access management</Link>
    {result.error||!parsed.success?<p role="alert">Access review is unavailable. Reload after checking the migration and connection.</p>:<>
      <p className="text-sm">Quarter beginning {formatDate(parsed.data.quarter_start)}. {parsed.data.user_count} staff accounts and {parsed.data.invitation_count} pending invitation records.
        {parsed.data.latest?` Last signed ${formatDate(parsed.data.latest.reviewed_at)} for the quarter beginning ${formatDate(parsed.data.latest.quarter_start)}.`:" No signed review is recorded."}
        {currentSignature?" The current snapshot is signed.":" The current snapshot needs a signature."}</p>
      <div className="overflow-x-auto rounded-2xl border bg-white"><table className="industrial-table"><thead><tr><th>Staff</th><th>Role</th><th>Access</th><th>Scope</th></tr></thead><tbody>
        {parsed.data.users.map(u=><tr key={u.id}><td>{u.name||u.id}<p className="text-xs">{u.email}</p></td><td>{labelize(u.role)}</td><td>{u.is_active?"Active":"Inactive"}</td><td className="break-all">{u.dealer_id?`Dealer ${u.dealer_id}`:"Factory"}</td></tr>)}
        {!parsed.data.users.length?<tr><td colSpan={4}>No staff on this page.</td></tr>:null}
      </tbody></table></div>
      <div className="space-y-2 rounded-2xl border bg-white p-4"><h2 className="font-bold">Pending invitations on this page</h2>
        {parsed.data.invitations.map(inv=><p key={inv.id} className="break-all text-sm">{inv.full_name}, {inv.email}. Role {labelize(inv.role_key)}. {inv.redeemable?"Expires":"Expired"} {formatDate(inv.expires_at)}. <Link href="/settings/access" className="underline">Manage invitation</Link></p>)}
        {!parsed.data.invitations.length?<p className="text-sm">No pending invitations on this page.</p>:null}
      </div>
      <nav className="flex gap-4" aria-label="Access review pages"><span>Page {page}</span>{page>1?<Link href={`?page=${page-1}`}>Previous</Link>:null}{page*10<Math.max(parsed.data.user_count,parsed.data.invitation_count)?<Link href={`?page=${page+1}`}>Next</Link>:null}</nav>
      <AccessReviewSignature key={parsed.data.hash} hash={parsed.data.hash}/>
    </>}
  </div>;
}
