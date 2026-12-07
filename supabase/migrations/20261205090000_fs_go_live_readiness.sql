begin;

create function private.go_live_roles() returns text[]
language sql immutable set search_path = '' as $$
  select array['owner','admin','sales','accounts','production_manager','production','quality',
    'inventory_manager','dispatch','dealer_admin','dealer_staff','viewer','portal_customer']
$$;

create table private.go_live_evidence (
  company_id uuid not null references public.companies(id) on delete restrict,
  id uuid not null,
  check_key text not null check (
    check_key in ('staging','gst_sandbox','tally_export','weighbridge','parallel_run','backup_restore')
    or (left(check_key, 5) = 'role:' and substr(check_key, 6) = any(private.go_live_roles()))
  ),
  passed boolean not null,
  checked_on date not null check (isfinite(checked_on)),
  reference text not null check (length(btrim(reference)) between 5 and 500 and reference !~ '[[:cntrl:]]'),
  recorded_by uuid not null,
  recorded_at timestamptz not null default clock_timestamp(),
  primary key (company_id, id),
  foreign key (company_id, recorded_by) references public.app_users(company_id, id) on delete restrict
);
create index go_live_evidence_latest on private.go_live_evidence(company_id, check_key, recorded_at desc, id desc);
alter table private.go_live_evidence enable row level security;
revoke all on private.go_live_evidence from public, anon, authenticated, service_role;
create trigger go_live_evidence_immutable before update or delete on private.go_live_evidence
  for each row execute function private.fs_immutable_ledger();

create function public.record_go_live_evidence(
  p_id uuid, p_previous_id uuid, p_check_key text, p_passed boolean, p_checked_on date, p_reference text
) returns uuid language plpgsql security definer set search_path = '' as $$
declare
  company uuid := private.get_current_user_company_id();
  actor uuid := auth.uid();
  prior private.go_live_evidence;
  latest_id uuid;
begin
  if company is null or not coalesce(private.get_current_user_role() in ('owner','admin'), false)
    or private.get_current_user_dealer_id() is not null then
    raise exception 'Only an active owner or administrator can record go-live evidence' using errcode = '42501';
  end if;

  p_reference := btrim(p_reference);
  if p_id is null or p_passed is null or p_checked_on is null or not isfinite(p_checked_on)
    or p_checked_on > private.business_today() or p_reference is null
    or length(p_reference) not between 5 and 500 or p_reference ~ '[[:cntrl:]]'
    or not coalesce(p_check_key in ('staging','gst_sandbox','tally_export','weighbridge','parallel_run','backup_restore')
      or (left(p_check_key, 5) = 'role:' and substr(p_check_key, 6) = any(private.go_live_roles())), false) then
    raise exception 'Enter a valid check, date and evidence reference' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('go-live-evidence:' || company::text, 0));
  select * into prior from private.go_live_evidence e where e.company_id = company and e.id = p_id;
  if found then
    if (prior.check_key, prior.passed, prior.checked_on, prior.reference, prior.recorded_by)
      is distinct from (p_check_key, p_passed, p_checked_on, p_reference, actor) then
      raise exception 'This request already recorded a different result' using errcode = '22023';
    end if;
    return prior.id;
  end if;

  select e.id into latest_id from private.go_live_evidence e
    where e.company_id = company and e.check_key = p_check_key order by e.recorded_at desc, e.id desc limit 1;
  if latest_id is distinct from p_previous_id then
    raise exception 'This check has changed. Reload Go-live readiness before recording another result.' using errcode = '40001';
  end if;

  insert into private.go_live_evidence(company_id,id,check_key,passed,checked_on,reference,recorded_by)
    values (company,p_id,p_check_key,p_passed,p_checked_on,p_reference,actor);
  return p_id;
end
$$;

create function public.get_go_live_readiness() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  company uuid := private.get_current_user_company_id();
begin
  if company is null or not coalesce(private.get_current_user_role() in ('owner','admin'), false)
    or private.get_current_user_dealer_id() is not null then
    raise exception 'Only an active owner or administrator can view go-live readiness' using errcode = '42501';
  end if;

  return (
    with active_accounts as (
      select u.role as role_key from public.app_users u where u.company_id = company and u.is_active
        and (u.dealer_id is not null) = (u.role in ('dealer_admin','dealer_staff'))
      union all
      select 'portal_customer' from public.portal_users u
      join public.customers c on (c.company_id, c.id) = (u.company_id, u.customer_id)
      where u.company_id = company and u.is_active and c.is_active and c.deleted_at is null
    ), pending_invitations as (
      select r.role_key from public.invitations i
      join public.roles r on (r.company_id,r.id) = (i.company_id,i.role_id)
      where i.company_id = company and i.status = 'pending' and i.expires_at > now()
        and (i.dealer_id is not null) = (r.role_key in ('dealer_admin','dealer_staff'))
    ), role_totals as (
      select role_key, count(*) filter (where active) as active, count(*) filter (where not active) as invited
      from (select role_key, true as active from active_accounts
        union all select role_key, false from pending_invitations) a group by role_key
    ), active_profiles as (
      select p.id, p.section_weight_kg_per_m, p.drawing_url, p.drawing_document_id, p.alloy, p.allowed_alloys, a.value as catalog_alloy
      from public.aluminium_profiles p left join public.pcda_master_alloys a on (a.company_id,a.id) = (p.company_id,p.alloy_id)
      where p.company_id = company and p.is_active and p.deleted_at is null
    ), configured_alloys as (
      select distinct private.normalize_alloy(raw.alloy) as alloy from (
        select a.value as alloy from public.pcda_master_alloys a where a.company_id = company and a.is_active
        union all select coalesce(nullif(btrim(p.alloy),''),p.catalog_alloy) from active_profiles p
        union all select unnest(p.allowed_alloys) from active_profiles p
      ) raw where nullif(btrim(raw.alloy),'') is not null
    ), masters as (
      select 'profiles' as key, count(*) as total, count(*) filter (where p.section_weight_kg_per_m > 0 and (
        nullif(btrim(p.drawing_url),'') is not null or exists (
          select 1 from public.technical_documents d where (d.company_id,d.id) = (company,p.drawing_document_id)
            and (nullif(btrim(d.file_url),'') is not null or nullif(btrim(d.storage_path),'') is not null)
        )
        or exists (select 1 from public.drawing_revisions d where d.company_id = company and d.profile_id = p.id)
      )) as complete from active_profiles p
      union all select 'dies', count(*), count(*) filter (where p.id is not null) from public.dies d
        left join active_profiles p on p.id = d.profile_id
        where d.company_id = company and d.deleted_at is null and d.die_status not in ('inactive','dead')
      union all select 'alloys', count(*), count(*) filter (where exists (
        select 1 from public.alloy_specifications s where s.company_id = company and s.alloy = a.alloy
          and s.status = 'approved' and s.approved_by is not null and private.fs_valid_alloy_limits(s.limits)
      )) from configured_alloys a
      union all select 'customers', count(*), count(*) filter (where (
        (c.gst_registration = 'unregistered' and nullif(btrim(c.gst_number),'') is null)
        or private.ap_gstin_valid(private.fs_master_gst(c.gst_number))
      ) and (coalesce(nullif(btrim(c.credit_terms),''),nullif(btrim(c.payment_terms),'')) is not null or exists (
        select 1 from public.customer_credit_limits l where (l.company_id,l.customer_id,l.status) = (company,c.id,'active')
      )))
        from public.customers c where c.company_id = company and c.is_active and c.deleted_at is null
      union all select 'presses', count(*), count(*) filter (where exists (
        select 1 from public.factory_shift_capacities s where s.company_id = company and s.machine_id = m.id and s.capacity_kg > 0
      )) from public.machines m where m.company_id = company and m.machine_type = 'extrusion_press' and m.is_active
    ), latest_evidence as (
      select distinct on (e.check_key) e.id, e.check_key, e.passed, e.checked_on, e.reference, e.recorded_at, u.full_name as recorded_by
      from private.go_live_evidence e join public.app_users u on (u.company_id,u.id) = (e.company_id,e.recorded_by)
      where e.company_id = company order by e.check_key, e.recorded_at desc, e.id desc
    )
    select jsonb_build_object(
      'business_day', private.business_today(),
      'roles', coalesce((select jsonb_object_agg(r.role_key,jsonb_build_object('active',r.active,'invited',r.invited))
        from role_totals r where r.role_key = any(private.go_live_roles())), '{}'::jsonb),
      'masters', (select jsonb_object_agg(m.key,jsonb_build_object('total',m.total,'complete',m.complete)) from masters m),
      'opening', (select jsonb_build_object('status',p.status,'cutover_date',p.cutover_date,
        'signed', p.status = 'signed_off' and p.signed_off_at is not null and p.signed_off_by is not null and p.lock_id is not null)
        from public.cutover_plans p where p.company_id = company),
      'evidence', coalesce((select jsonb_agg(to_jsonb(e) order by e.check_key) from latest_evidence e), '[]'::jsonb)
    )
  );
end
$$;

revoke all on function private.go_live_roles() from public, anon, authenticated, service_role;
revoke all on function public.get_go_live_readiness(), public.record_go_live_evidence(uuid,uuid,text,boolean,date,text)
  from public, anon, authenticated, service_role;
grant execute on function public.get_go_live_readiness(), public.record_go_live_evidence(uuid,uuid,text,boolean,date,text)
  to authenticated;

commit;
