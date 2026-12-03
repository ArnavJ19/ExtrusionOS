begin;
set local lock_timeout = '5s';

insert into public.entity_types values
  ('finishing_job','finishing_jobs','Finishing receipt','/production/finishing/{id}'),
  ('packaging_job','packaging_jobs','Packaging job','/packaging/{id}'),
  ('stock_transfer','stock_transfers','Warehouse transfer','/tasks/specialist/transfers/{id}'),
  ('cycle_count','cycle_counts','Cycle count','/tasks/assurance/counts/{id}'),
  ('bundle_transformation','bundle_transformations','Bundle transformation','/tasks/lifecycle/bundles/{id}'),
  ('cutting_run','cutting_actual_runs','Cutting run','/production/cutting/rules'),
  ('material_disposition','material_dispositions','Material disposition','/quality'),
  ('connected_return_receipt','connected_return_receipts','Return receipt','/dispatches'),
  ('foundry_external_source','foundry_external_aluminium_sources','Foundry external source','/foundry/external-sources/{id}'),
  ('foundry_scrap','foundry_aluminium_scrap','Foundry scrap','/foundry/scrap/{id}'),
  ('foundry_billet','foundry_billets','Physical billet','/foundry/billets/{id}');

create or replace view private.fs_record_source_links as
select 'tasks'::text source_table,id,company_id,related_entity_type entity_type,related_entity_id entity_id,created_at
  from public.tasks where related_entity_type is not null or related_entity_id is not null
union all select 'notifications',id,company_id,related_entity_type,related_entity_id,created_at
  from public.notifications where related_entity_type is not null or related_entity_id is not null
union all select 'documents',id,company_id,related_entity_type,related_entity_id,created_at from public.documents
union all select 'technical_documents',id,company_id,linked_entity_type,linked_entity_id,created_at from public.technical_documents
union all select 'outbound_messages',id,company_id,related_entity_type,related_entity_id,created_at
  from public.outbound_messages where related_entity_id is not null or nullif(related_entity_type,'') is not null
union all select 'technical_drawings',id,company_id,related_entity_type,related_entity_id,created_at
  from public.technical_drawings where related_entity_id is not null
union all select 'stock_custody_events',id,company_id,source_type,source_id,recorded_at from public.stock_custody_events
union all select 'inventory_movements',id,company_id,reference_type,reference_id,created_at
  from public.inventory_movements where reference_type is not null or reference_id is not null;

create function private.fs_validate_movement_source() returns trigger
language plpgsql security definer set search_path=pg_catalog as $$
begin
  if tg_table_name='inventory_movements' then
    perform private.fs_check_entity_reference(new.company_id,new.reference_type,new.reference_id,false);
  else
    perform private.fs_check_entity_reference(new.company_id,new.source_type,new.source_id,true);
  end if;
  return null;
end;
$$;
revoke all on function private.fs_validate_movement_source() from public,anon,authenticated,service_role;
create constraint trigger fs_custody_source after insert on public.stock_custody_events
  deferrable initially deferred for each row execute function private.fs_validate_movement_source();
create constraint trigger fs_inventory_movement_source after insert or update of company_id,reference_type,reference_id on public.inventory_movements
  deferrable initially deferred for each row execute function private.fs_validate_movement_source();

do $patch$
declare d text:=pg_get_functiondef('public.connected_return_command(text,jsonb)'::regprocedure);
begin
  if strpos(d,'        insert into public.profile_stock_batches')=0 then raise exception 'Return receipt stock anchor is missing'; end if;
  execute replace(d,'        insert into public.profile_stock_batches',
    $new$        perform private.fs_stock_posting('return_receipt','connected_return_receipt',r.id);
        insert into public.profile_stock_batches$new$);
end;
$patch$;
do $$ begin
  perform private.fs_scope_stock_posting('public.connected_return_command(text,jsonb)'::regprocedure);
end $$;
drop function private.fs_scope_stock_posting(regprocedure);

create table public.stock_opening_verifications (
  company_id uuid not null,
  account_id uuid not null,
  request_id uuid not null,
  actor_staff_id uuid not null,
  actor_name text,
  latest_event_id uuid,
  custody text not null,
  weight_kg numeric(18,3) not null,
  pieces bigint not null,
  length_m numeric(18,3) not null,
  evidence text not null check(length(evidence) between 10 and 2000),
  verified_at timestamptz not null default clock_timestamp(),
  primary key(company_id,account_id),
  unique(company_id,request_id),
  foreign key(company_id,account_id) references public.stock_ledger_accounts(company_id,id),
  foreign key(company_id,account_id,latest_event_id) references public.stock_custody_events(company_id,account_id,id),
  foreign key(company_id,actor_staff_id) references public.app_users(company_id,id)
);
alter table public.stock_opening_verifications enable row level security;
revoke all on public.stock_opening_verifications from public,anon,authenticated,service_role;
create trigger fs_stock_opening_verification_immutable before update or delete on public.stock_opening_verifications
  for each row execute function private.fs_immutable_ledger();
create index fs_custody_event_account_history on public.stock_custody_events(company_id,account_id,recorded_at desc,id desc);

create function public.get_finished_stock_ledger(p_batch uuid,p_page integer default 1) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog as $$
declare c uuid:=private.commercial_actor(array['owner','admin','inventory_manager','factory_manager','production_manager','accounts']);
  b public.profile_stock_batches; a public.stock_ledger_accounts; v public.stock_opening_verifications; q private.fs_stock_amount;
  v_position text; v_latest uuid; v_moves jsonb; v_total bigint;
begin
  if p_page is null or p_page not between 1 and 100000 then raise exception 'Invalid ledger page' using errcode='22023'; end if;
  select * into b from public.profile_stock_batches where company_id=c and id=p_batch;
  if not found then raise exception 'Stock batch is unavailable' using errcode='P0002'; end if;
  select * into a from public.stock_ledger_accounts where company_id=c and profile_stock_batch_id=p_batch;
  if not found then return jsonb_build_object('state','missing_account','moves','[]'::jsonb,'total',0); end if;
  select * into v from public.stock_opening_verifications where company_id=c and account_id=a.id;
  select id into v_latest from public.stock_custody_events where company_id=c and account_id=a.id order by recorded_at desc,id desc limit 1;
  v_position:=private.fs_finished_position(b);
  q:=private.fs_stock_custody_balance(a);
  select count(*) into v_total from public.stock_movements where company_id=c and account_id=a.id;
  select coalesce(jsonb_agg(to_jsonb(m) order by m.recorded_at desc,m.id desc),'[]') into v_moves from (
    select m0.id,m0.recorded_at,m0.quantity kg,m0.quantity_pieces pieces,m0.length_m metres,m0.custody,
      e.event_kind,e.source_type,e.source_id,e.actor_name,
      case when m0.custody=e.after_state->>'custody' then e.after_state->>'label' else e.before_state->>'label' end location_label
    from public.stock_movements m0 join public.stock_custody_events e
      on (e.company_id,e.account_id,e.id)=(m0.company_id,m0.account_id,m0.source_custody_event_id)
    where m0.company_id=c and m0.account_id=a.id order by m0.recorded_at desc,m0.id desc limit 10 offset (p_page-1)*10
  ) m;
  return jsonb_build_object('state',case when q is distinct from private.fs_finished_amount(b)
      or q is distinct from private.fs_stock_custody_balance(a,v_position) then 'balance_mismatch'
    when v.request_id is not null then 'verified_opening'
    when a.opening_snapshot->>'basis'='created_with_ledger' then 'created_with_ledger' else 'observed_opening' end,
    'projected',to_jsonb(private.fs_finished_amount(b)),'ledger',to_jsonb(q),'custody',v_position,'location',b.location,
    'verified_at',v.verified_at,'verified_by',v.actor_name,'latest_event_id',v_latest,'moves',v_moves,'total',v_total);
end;
$$;

create function public.verify_finished_stock_opening(p_batch uuid,p_request uuid,p_latest_event uuid,p_custody text,
  p_weight_kg numeric,p_pieces bigint,p_length_m numeric,p_evidence text) returns uuid
language plpgsql security definer set search_path=pg_catalog as $$
declare c uuid:=private.commercial_actor(array['owner','admin','inventory_manager']); actor uuid:=auth.uid();
  b public.profile_stock_batches; a public.stock_ledger_accounts; v public.stock_opening_verifications; e uuid;
  q private.fs_stock_amount:=row(p_weight_kg,p_pieces,p_length_m); n text:=btrim(p_evidence);
begin
  if p_request is null or n is null or length(n) not between 10 and 2000 or p_custody is null
    or num_nulls(p_weight_kg,p_pieces,p_length_m)<>0 or least(p_weight_kg,p_pieces,p_length_m)<0
    or p_weight_kg::text='NaN' or p_length_m::text='NaN' then raise exception 'Enter the reviewed count, custody and count evidence' using errcode='22023'; end if;
  select * into b from public.profile_stock_batches where company_id=c and id=p_batch for update;
  if not found then raise exception 'Stock batch is unavailable' using errcode='P0002'; end if;
  select * into a from public.stock_ledger_accounts where company_id=c and profile_stock_batch_id=b.id for update;
  if not found or a.opening_snapshot->>'basis'<>'observed_projection' then
    raise exception 'This stock lot does not have an observed opening to verify' using errcode='23514';
  end if;
  select * into v from public.stock_opening_verifications where company_id=c and account_id=a.id;
  if found then
    if (v.request_id,v.actor_staff_id,v.latest_event_id,v.custody,v.weight_kg,v.pieces,v.length_m,v.evidence) is not distinct from
      (p_request,actor,p_latest_event,p_custody,p_weight_kg,p_pieces,p_length_m,n) then return p_request; end if;
    raise exception 'The opening already has signed evidence' using errcode='23505';
  end if;
  select id into e from public.stock_custody_events where company_id=c and account_id=a.id order by recorded_at desc,id desc limit 1;
  if e is distinct from p_latest_event or p_custody is distinct from private.fs_finished_position(b) then
    raise exception 'Stock moved since review. Reload the current custody and recount.' using errcode='40001';
  end if;
  if p_custody in ('unknown_location','unknown_transit') or q is distinct from private.fs_finished_amount(b)
    or q is distinct from private.fs_stock_custody_balance(a) or q is distinct from private.fs_stock_custody_balance(a,p_custody) then
    raise exception 'Measured stock, location and ledger must reconcile before signing' using errcode='23514';
  end if;
  insert into public.stock_opening_verifications(company_id,account_id,request_id,actor_staff_id,actor_name,latest_event_id,custody,weight_kg,pieces,length_m,evidence)
  select c,a.id,p_request,actor,u.full_name,e,p_custody,p_weight_kg,p_pieces,p_length_m,n
  from public.app_users u where u.company_id=c and u.id=actor and u.is_active;
  if not found then raise exception 'An active staff identity must sign the stock count' using errcode='42501'; end if;
  return p_request;
end;
$$;
revoke all on function public.get_finished_stock_ledger(uuid,integer),
  public.verify_finished_stock_opening(uuid,uuid,uuid,text,numeric,bigint,numeric,text) from public,anon,authenticated,service_role;
grant execute on function public.get_finished_stock_ledger(uuid,integer),
  public.verify_finished_stock_opening(uuid,uuid,uuid,text,numeric,bigint,numeric,text) to authenticated;

commit;
