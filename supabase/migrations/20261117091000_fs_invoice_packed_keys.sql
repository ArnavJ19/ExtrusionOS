-- FS-114: source_line_id already means the exact packed row for goods. A stored
-- generated key preserves that contract without firing historical invoice edits.
begin;
set local lock_timeout='5s';
create unique index if not exists fs_packing_company_dispatch_key on public.packing_list_items(company_id,dispatch_id,id);
create unique index if not exists fs_invoice_company_dispatch_key on public.invoices(company_id,id,dispatch_id);
alter table public.invoice_items
  add column packing_list_item_id uuid generated always as (case when line_kind='goods' then source_line_id end) stored,
  add column packing_dispatch_id uuid generated always as (case when line_kind='goods' then source_record_id end) stored;
alter table public.invoice_items
  add constraint fs_invoice_packed_line_required check(line_kind<>'goods' or (packing_list_item_id is not null and packing_dispatch_id is not null)) not valid,
  add constraint fs_invoice_packed_line_fk foreign key(company_id,packing_dispatch_id,packing_list_item_id)
    references public.packing_list_items(company_id,dispatch_id,id) on delete restrict not valid,
  add constraint fs_invoice_dispatch_line_fk foreign key(company_id,invoice_id,packing_dispatch_id)
    references public.invoices(company_id,id,dispatch_id) on delete restrict not valid;
create index fs_invoice_packed_line_idx on public.invoice_items(company_id,packing_list_item_id) where packing_list_item_id is not null;
do $$ begin
  if not exists(select 1 from public.invoice_items ii where ii.line_kind='goods' and (
    ii.packing_list_item_id is null or ii.packing_dispatch_id is null
    or not exists(select 1 from public.packing_list_items p where (p.company_id,p.dispatch_id,p.id)=(ii.company_id,ii.packing_dispatch_id,ii.packing_list_item_id))
    or not exists(select 1 from public.invoices i where (i.company_id,i.id,i.dispatch_id)=(ii.company_id,ii.invoice_id,ii.packing_dispatch_id)))) then
    alter table public.invoice_items validate constraint fs_invoice_packed_line_required;
    alter table public.invoice_items validate constraint fs_invoice_packed_line_fk;
    alter table public.invoice_items validate constraint fs_invoice_dispatch_line_fk;
  else raise notice 'FS-114: unresolved historical invoice sources preserved; review get_fs_invoice_link_health before validating'; end if;
end $$;

create function public.get_fs_invoice_link_health(p_page integer default 1,p_search text default '') returns jsonb
language plpgsql stable security definer set search_path=public,private as $$
declare c uuid:=private.get_current_user_company_id(); rows jsonb; total bigint;
begin
  if c is null or coalesce(private.get_current_user_role(),'') not in ('owner','admin','accounts') then
    raise exception 'Only accounts can review invoice source links' using errcode='42501'; end if;
  if p_page is null or p_page<1 or p_page>100000 or p_search is null or length(p_search)>100 then raise exception 'Invalid page or search'; end if;
  select count(*) into total from public.invoice_items ii join public.invoices i on (i.company_id,i.id)=(ii.company_id,ii.invoice_id)
    where ii.company_id=c and ii.line_kind='goods' and i.invoice_number ilike '%'||p_search||'%' and (
      ii.packing_list_item_id is null or ii.packing_dispatch_id is null or ii.packing_dispatch_id is distinct from i.dispatch_id
      or not exists(select 1 from public.packing_list_items p where (p.company_id,p.dispatch_id,p.id)=(ii.company_id,ii.packing_dispatch_id,ii.packing_list_item_id)));
  select coalesce(jsonb_agg(x),'[]') into rows from (
    select ii.id,ii.invoice_id,i.invoice_number,ii.source_line_id,ii.quantity,'Unresolved packed-line provenance' as problem
    from public.invoice_items ii join public.invoices i on (i.company_id,i.id)=(ii.company_id,ii.invoice_id)
    where ii.company_id=c and ii.line_kind='goods' and i.invoice_number ilike '%'||p_search||'%' and (
      ii.packing_list_item_id is null or ii.packing_dispatch_id is null or ii.packing_dispatch_id is distinct from i.dispatch_id
      or not exists(select 1 from public.packing_list_items p where (p.company_id,p.dispatch_id,p.id)=(ii.company_id,ii.packing_dispatch_id,ii.packing_list_item_id)))
    order by i.invoice_number,ii.id limit 10 offset (p_page-1)*10
  ) x;
  return jsonb_build_object('rows',rows,'total',total,'page',p_page,'page_size',10);
end $$;
revoke all on function public.get_fs_invoice_link_health(integer,text) from public,anon;
grant execute on function public.get_fs_invoice_link_health(integer,text) to authenticated;
commit;
