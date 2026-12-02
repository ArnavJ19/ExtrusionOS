begin;
set local lock_timeout='5s';

create table public.stock_opening_count_reviews (
  company_id uuid not null,
  request_id uuid not null,
  profile_stock_batch_id uuid,
  legacy_billet_lot_id uuid,
  signed_on date not null,
  source_document text not null check(length(source_document) between 10 and 2000),
  signer_staff_id uuid not null,
  signer_name text,
  measured jsonb not null check(jsonb_typeof(measured)='object'),
  compared jsonb not null check(jsonb_typeof(compared)='object'),
  state text not null check(state in ('reconciled','discrepancy')),
  recorded_at timestamptz not null default clock_timestamp(),
  primary key(company_id,request_id),
  check(num_nonnulls(profile_stock_batch_id,legacy_billet_lot_id)=1),
  foreign key(company_id,profile_stock_batch_id) references public.profile_stock_batches(company_id,id),
  foreign key(company_id,legacy_billet_lot_id) references public.billet_lot_identity_links(company_id,legacy_billet_batch_id),
  foreign key(company_id,signer_staff_id) references public.app_users(company_id,id)
);
create index fs_finished_count_reviews_idx on public.stock_opening_count_reviews(company_id,profile_stock_batch_id,recorded_at desc,request_id);
create index fs_billet_count_reviews_idx on public.stock_opening_count_reviews(company_id,legacy_billet_lot_id,recorded_at desc,request_id);
create index fs_count_reviews_staff_idx on public.stock_opening_count_reviews(company_id,signer_staff_id);
alter table public.stock_opening_count_reviews enable row level security;
revoke all on public.stock_opening_count_reviews from public,anon,authenticated,service_role;
create trigger fs_opening_count_review_immutable before update or delete on public.stock_opening_count_reviews
  for each row execute function private.fs_immutable_ledger();

create function public.review_signed_opening_count(p_kind text,p_record uuid,p_request uuid,p_signed_on date,p_document text,p_measured jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare c uuid:=private.commercial_actor(array['owner','admin','inventory_manager']);
  actor public.app_users; prior public.stock_opening_count_reviews; state text:='discrepancy';
  doc text:=btrim(p_document); kg numeric; pieces bigint; extra numeric; compared jsonb;
  b public.profile_stock_batches; a public.stock_ledger_accounts; l public.billet_lot_identity_links; e uuid;
  expected private.fs_stock_amount; known_count bigint; actual_count bigint; ledger_gaps bigint; v_total numeric; v_on_hand numeric;
  custody text; reviewed_event uuid;
begin
  if num_nulls(p_kind,p_record,p_request,p_signed_on,doc,p_measured)<>0 or p_kind not in ('finished','billet')
    or length(doc) not between 10 and 2000 or not isfinite(p_signed_on) or p_signed_on>private.business_today()
    or jsonb_typeof(p_measured)<>'object' or p_measured-array['kg','pieces','length_m','available_kg','custody','latest_event_id']<>'{}' then
    raise exception 'Enter the signed count date, a source document and the measured quantities' using errcode='22023';
  end if;
  if p_kind='finished' and (not (p_measured ?& array['kg','pieces','length_m','custody','latest_event_id']) or p_measured?'available_kg')
    or p_kind='billet' and (not (p_measured ?& array['kg','pieces','available_kg']) or p_measured?|array['length_m','custody','latest_event_id']) then
    raise exception 'Supply the count fields for this stock type' using errcode='22023';
  end if;
  kg:=(p_measured->>'kg')::numeric;
  extra:=(p_measured->>case when p_kind='finished' then 'length_m' else 'available_kg' end)::numeric;
  if num_nulls(kg,extra,p_measured->>'pieces')<>0 or (p_measured->>'pieces') !~ '^\d{1,10}$'
    or not (kg>=0 and kg<1000000000000 and extra>=0 and extra<1000000000000)
    or kg<>round(kg,3) or extra<>round(extra,3) or (p_kind='billet' and extra>kg) then
    raise exception 'Record finite, nonnegative kilograms and count measurements' using errcode='22023';
  end if;
  pieces:=(p_measured->>'pieces')::bigint;
  select * into actor from public.app_users where (company_id,id)=(c,auth.uid()) and is_active;
  if not found then raise exception 'The count must be signed by active staff' using errcode='42501'; end if;

  perform pg_advisory_xact_lock(hashtextextended(c||':opening-count:'||p_request,0));
  select * into prior from public.stock_opening_count_reviews where (company_id,request_id)=(c,p_request);
  if found then
    if (prior.profile_stock_batch_id,prior.legacy_billet_lot_id,prior.signed_on,prior.source_document,prior.signer_staff_id,prior.measured)
      is not distinct from (case when p_kind='finished' then p_record end,case when p_kind='billet' then p_record end,
        p_signed_on,doc,actor.id,p_measured) then return jsonb_build_object('id',p_request,'state',prior.state); end if;
    raise exception 'This count identity already has different signed evidence' using errcode='23505';
  end if;

  if p_kind='finished' then
    custody:=p_measured->>'custody'; reviewed_event:=(p_measured->>'latest_event_id')::uuid;
    select * into b from public.profile_stock_batches where (company_id,id)=(c,p_record) for update;
    if not found then raise exception 'Stock batch is unavailable' using errcode='P0002'; end if;
    select * into a from public.stock_ledger_accounts where (company_id,profile_stock_batch_id)=(c,p_record) for update;
    if not found or a.opening_snapshot->>'basis' is distinct from 'observed_projection' then
      raise exception 'Stock lot does not have an observed opening to reconcile' using errcode='23514';
    end if;
    select id into e from public.stock_custody_events where (company_id,account_id)=(c,a.id) order by recorded_at desc,id desc limit 1;
    if e is distinct from reviewed_event or custody is distinct from private.fs_finished_position(b) then
      raise exception 'Stock moved since review. Reload the current custody and recount.' using errcode='40001';
    end if;
    expected:=private.fs_stock_custody_balance(a,custody);
    compared:=jsonb_build_object('kg',expected.kg,'pieces',expected.pieces,'length_m',expected.metres,'custody',custody,
      'projected',to_jsonb(private.fs_finished_amount(b)),'opening_kg',a.observed_opening_quantity);
    if (kg,pieces,extra) is not distinct from (expected.kg,expected.pieces,expected.metres)
      and expected=private.fs_stock_custody_balance(a) and expected=private.fs_finished_amount(b)
      and custody not in ('unknown_location','unknown_transit') then
      state:='reconciled';
      if not exists(select 1 from public.stock_opening_verifications v where (v.company_id,v.account_id)=(c,a.id)) then
        perform public.verify_finished_stock_opening(p_record,p_request,e,custody,kg,pieces,extra,doc);
      end if;
    end if;
  else
    select * into l from public.billet_lot_identity_links where (company_id,legacy_billet_batch_id)=(c,p_record) for update;
    if not found then raise exception 'Map the historical lot to its physical billets before signing the count' using errcode='23514'; end if;
    perform 1 from public.foundry_billets f where f.company_id=c and (f.foundry_batch_id=l.foundry_batch_id or f.outsourced_batch_id=l.outsourced_batch_id)
      and f.status<>'cancelled' order by f.id for update;
    select count(*),count(f.measured_weight_kg),sum(f.measured_weight_kg),
      coalesce(sum(f.measured_weight_kg) filter(where f.status in ('cast','allocated')),0),
      count(*) filter(where a0.id is null or (private.fs_stock_custody_balance(a0)).kg is distinct from private.fs_billet_on_hand(f))
      into actual_count,known_count,v_total,v_on_hand,ledger_gaps
    from public.foundry_billets f left join public.stock_ledger_accounts a0 on (a0.company_id,a0.foundry_billet_id)=(f.company_id,f.id)
    where f.company_id=c and (f.foundry_batch_id=l.foundry_batch_id or f.outsourced_batch_id=l.outsourced_batch_id) and f.status<>'cancelled';
    compared:=jsonb_build_object('kg',v_total,'pieces',actual_count,'available_kg',v_on_hand,'measured_pieces',known_count,'ledger_gaps',ledger_gaps,
      'historical_kg',l.source_snapshot->'legacy_total_kg','historical_available_kg',l.source_snapshot->'legacy_available_kg');
    if (kg,pieces,extra) is not distinct from (v_total,actual_count,v_on_hand) and actual_count>0 and actual_count=known_count and ledger_gaps=0
      and v_total=(l.source_snapshot->>'legacy_total_kg')::numeric and v_on_hand=(l.source_snapshot->>'legacy_available_kg')::numeric then
      state:='reconciled';
      if not exists(select 1 from public.billet_history_verifications v where (v.company_id,v.legacy_lot_id)=(c,p_record)) then
        perform public.verify_billet_history_lot(p_record,doc);
      end if;
    end if;
  end if;

  insert into public.stock_opening_count_reviews(company_id,request_id,profile_stock_batch_id,legacy_billet_lot_id,
    signed_on,source_document,signer_staff_id,signer_name,measured,compared,state)
  values(c,p_request,case when p_kind='finished' then p_record end,case when p_kind='billet' then p_record end,
    p_signed_on,doc,actor.id,actor.full_name,p_measured,compared,state);
  return jsonb_build_object('id',p_request,'state',state);
end;
$$;

create function public.get_opening_count_reviews(p_kind text,p_ids uuid[]) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog as $$
declare c uuid:=private.commercial_actor(array['owner','admin','inventory_manager','factory_manager','production_manager','quality','accounts']);
begin
  if p_kind is null or p_kind not in ('finished','billet') or p_ids is null or cardinality(p_ids)>10 then
    raise exception 'Choose up to ten stock lots' using errcode='22023'; end if;
  return (select coalesce(jsonb_agg(to_jsonb(x) order by record_id),'[]') from (
    select distinct on (record_id) coalesce(r.profile_stock_batch_id,r.legacy_billet_lot_id) record_id,
      r.signed_on,r.source_document,r.signer_name,r.measured,r.compared,r.state,r.recorded_at
    from public.stock_opening_count_reviews r where r.company_id=c and
      ((p_kind='finished' and r.profile_stock_batch_id=any(p_ids)) or (p_kind='billet' and r.legacy_billet_lot_id=any(p_ids)))
    order by record_id,r.recorded_at desc,r.request_id desc
  ) x);
end;
$$;

do $patch$
declare f text:=pg_get_functiondef('public.get_finished_stock_ledger(uuid,integer)'::regprocedure);
  b text:=pg_get_functiondef('public.get_billet_identity_reconciliation(integer,text)'::regprocedure);
begin
  if strpos(f,$old$'projected',to_jsonb$old$)=0
    or strpos(b,$old$and batch_number ilike '%' || p_search || '%'$old$)=0
    or strpos(b,$old$and b.batch_number ilike '%' || p_search || '%'$old$)=0 then
    raise exception 'Opening count readers differ from the expected baseline';
  end if;
  execute replace(f,$old$'projected',to_jsonb$old$,$new$'opening_basis',a.opening_snapshot->>'basis','projected',to_jsonb$new$);
  execute replace(replace(b,$old$and batch_number ilike '%' || p_search || '%'$old$,
    $new$and (batch_number ilike '%' || p_search || '%' or id::text=lower(p_search))$new$),
    $old$and b.batch_number ilike '%' || p_search || '%'$old$,
    $new$and (b.batch_number ilike '%' || p_search || '%' or b.id::text=lower(p_search))$new$);
end;
$patch$;

alter function private.fs_connection_issues(uuid) rename to fs_connection_issues_before_count_reviews;
create function private.fs_connection_issues(p_company uuid) returns table(issue text,entity_type text,entity_id uuid)
language sql stable set search_path=pg_catalog as $$
  select * from private.fs_connection_issues_before_count_reviews(p_company)
  union all
  select 'signed_opening_count_discrepancy'::text,
    case when r.profile_stock_batch_id is not null then 'profile_stock_batch' else 'billet_history' end, r.record_id
  from (select distinct on (coalesce(profile_stock_batch_id,legacy_billet_lot_id))
    profile_stock_batch_id,coalesce(profile_stock_batch_id,legacy_billet_lot_id) record_id,state
    from public.stock_opening_count_reviews where company_id=p_company
    order by coalesce(profile_stock_batch_id,legacy_billet_lot_id),recorded_at desc,request_id desc) r where r.state='discrepancy';
$$;

revoke all on function public.review_signed_opening_count(text,uuid,uuid,date,text,jsonb),public.get_opening_count_reviews(text,uuid[]),
  private.fs_connection_issues(uuid) from public,anon,authenticated,service_role;
grant execute on function public.review_signed_opening_count(text,uuid,uuid,date,text,jsonb),public.get_opening_count_reviews(text,uuid[]) to authenticated;

commit;
