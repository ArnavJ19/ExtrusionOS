begin;
set local lock_timeout = '5s';

-- Core stock quantities already come from physical pieces. Remaining history
-- readers address the archived relation directly so the old public name has no in-app dependency.
do $patch$
declare target regprocedure;
begin
  for target in select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname in ('private','public') and p.prokind='f' and p.prosrc like '%public.billet_batches%'
  loop
    execute replace(pg_get_functiondef(target),'public.billet_batches','private.billet_batches');
  end loop;
end;
$patch$;

-- Publish only label fields and the resolved identity. The explicit company and
-- staff checks keep the reconciliation notes private while allowing floor scans.
create view public.billet_label_sources with (security_barrier=true) as
with sources as (
  select h.id,h.company_id,coalesce(f.batch_number,s.batch_number,h.batch_number) batch_number,
    coalesce(f.alloy,s.alloy,h.alloy) alloy,coalesce(f.temper,s.temper,h.temper) temper,
    coalesce(f.status,s.status,h.status) status,
    case when f.id is not null then 'foundry_batch' when s.id is not null then 'outsourced_billet_batch' else 'legacy_history' end source_type,
    coalesce(f.id,s.id,h.id) source_id,1 priority
  from private.billet_batches h
  left join public.billet_lot_identity_links l on (l.company_id,l.legacy_billet_batch_id)=(h.company_id,h.id)
  left join public.foundry_batches f on (f.company_id,f.id)=(l.company_id,l.foundry_batch_id)
  left join public.outsourced_billet_batches s on (s.company_id,s.id)=(l.company_id,l.outsourced_batch_id)
  union all
  select id,company_id,batch_number,alloy,temper,status,'foundry_batch',id,2 from public.foundry_batches
  union all
  select id,company_id,batch_number,alloy,temper,status,'outsourced_billet_batch',id,3 from public.outsourced_billet_batches
)
select distinct on (company_id,id) id,company_id,batch_number,alloy,temper,status,source_type,source_id
from sources where auth.uid() is not null and company_id=(select private.get_current_user_company_id())
  and (select private.get_current_user_dealer_id()) is null
  and (select private.get_current_user_role()) in ('owner','admin','factory_manager','production_manager','production',
    'inventory_manager','quality','dispatch_manager','dispatch','viewer','accounts')
order by company_id,id,priority;
revoke all on public.billet_label_sources from public,anon,authenticated,service_role;
grant select on public.billet_label_sources to authenticated;
comment on view public.billet_batches is 'Deprecated compatibility name for aggregate billet history. Use billet_label_sources for labels and physical pieces for stock.';

create table public.billet_history_verifications (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null,
  legacy_lot_id uuid not null,
  staff_id uuid not null,
  verified_at timestamptz not null default clock_timestamp(),
  physical_count integer not null check(physical_count>0),
  measured_total_kg numeric(18,3) not null,
  measured_available_kg numeric(18,3) not null,
  reconciliation_evidence text not null check(length(reconciliation_evidence) between 10 and 2000),
  unique(company_id,legacy_lot_id),
  foreign key(company_id,legacy_lot_id) references public.billet_lot_identity_links(company_id,legacy_billet_batch_id),
  foreign key(company_id,staff_id) references public.app_users(company_id,id)
);
alter table public.billet_history_verifications enable row level security;
revoke all on public.billet_history_verifications from public,anon,authenticated,service_role;
create trigger fs_billet_history_verification_immutable before update or delete on public.billet_history_verifications
  for each row execute function private.fs_immutable_ledger();

create function public.verify_billet_history_lot(p_legacy uuid,p_evidence text) returns uuid
language plpgsql security definer set search_path=pg_catalog as $$
declare c uuid:=private.get_current_user_company_id(); l public.billet_lot_identity_links; prior public.billet_history_verifications;
  n integer; n_measured integer; v_total numeric; v_available numeric; v_bad bigint; v_evidence text:=btrim(p_evidence);
begin
  if c is null or auth.uid() is null or private.get_current_user_dealer_id() is not null
    or coalesce(private.get_current_user_role(),'') not in ('owner','admin','inventory_manager') then
    raise exception 'Historical lot verification is restricted to stores management' using errcode='42501';
  end if;
  if v_evidence is null or length(v_evidence) not between 10 and 2000 then
    raise exception 'Record the count sheet or source document used to verify the physical lot' using errcode='22023';
  end if;
  select * into l from public.billet_lot_identity_links where company_id=c and legacy_billet_batch_id=p_legacy for update;
  if not found then raise exception 'Reconcile the historical lot to a keyed physical lot first' using errcode='23514'; end if;
  select * into prior from public.billet_history_verifications where company_id=c and legacy_lot_id=p_legacy;
  if found then
    if prior.reconciliation_evidence=v_evidence and prior.staff_id=auth.uid() then return prior.id; end if;
    raise exception 'This historical lot already has signed verification' using errcode='23505';
  end if;
  perform 1 from public.foundry_billets where company_id=c and (foundry_batch_id=l.foundry_batch_id or outsourced_batch_id=l.outsourced_batch_id)
    and status<>'cancelled' order by id for update;
  select count(*),count(b.measured_weight_kg),sum(b.measured_weight_kg),
    coalesce(sum(b.measured_weight_kg) filter(where b.status in ('cast','allocated')),0),
    count(*) filter(where a.id is null or (private.fs_stock_custody_balance(a)).kg is distinct from private.fs_billet_on_hand(b))
  into n,n_measured,v_total,v_available,v_bad
  from public.foundry_billets b left join public.stock_ledger_accounts a on (a.company_id,a.foundry_billet_id)=(b.company_id,b.id)
  where b.company_id=c and (b.foundry_batch_id=l.foundry_batch_id or b.outsourced_batch_id=l.outsourced_batch_id) and b.status<>'cancelled';
  if n=0 or n<>n_measured or v_bad<>0 or v_total is distinct from (l.source_snapshot->>'legacy_total_kg')::numeric
    or v_available is distinct from (l.source_snapshot->>'legacy_available_kg')::numeric then
    raise exception 'Measured physical pieces and their current ledger must match the historical reconciliation before signing' using errcode='23514';
  end if;
  insert into public.billet_history_verifications(company_id,legacy_lot_id,staff_id,physical_count,measured_total_kg,measured_available_kg,reconciliation_evidence)
  values(c,p_legacy,auth.uid(),n,v_total,v_available,v_evidence) returning * into prior;
  return prior.id;
end;
$$;
revoke all on function public.verify_billet_history_lot(uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.verify_billet_history_lot(uuid,text) to authenticated;

create function public.get_billet_history_verifications(p_lots uuid[]) returns table(legacy_lot_id uuid,verified_at timestamptz)
language plpgsql stable security definer set search_path=pg_catalog as $$
declare c uuid:=private.get_current_user_company_id();
begin
  if c is null or private.get_current_user_dealer_id() is not null or coalesce(private.get_current_user_role(),'')
    not in ('owner','admin','inventory_manager','factory_manager','production_manager','quality') then
    raise exception 'Billet history is restricted to operations and quality' using errcode='42501';
  end if;
  if cardinality(p_lots)>10 or p_lots is null then raise exception 'Choose up to ten historical lots' using errcode='22023'; end if;
  return query select v.legacy_lot_id,v.verified_at from public.billet_history_verifications v where v.company_id=c and v.legacy_lot_id=any(p_lots);
end;
$$;
revoke all on function public.get_billet_history_verifications(uuid[]) from public,anon,authenticated,service_role;
grant execute on function public.get_billet_history_verifications(uuid[]) to authenticated;

commit;
