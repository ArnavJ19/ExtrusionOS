begin;

create unique index if not exists system_templates_company_id_key on public.system_templates(company_id, id);
create table public.system_formula_signoffs (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  template_id uuid not null,
  formula_version integer not null check (formula_version > 0),
  formula_fingerprint text not null,
  drawing_reference text not null check (length(btrim(drawing_reference)) between 5 and 160),
  sample_reference text not null check (length(btrim(sample_reference)) between 5 and 160),
  note text not null check (length(btrim(note)) between 10 and 600),
  signed_by uuid not null references public.app_users(id),
  signed_at timestamptz not null default clock_timestamp(),
  unique(company_id, template_id, formula_version, formula_fingerprint),
  foreign key(company_id, template_id) references public.system_templates(company_id, id)
);
alter table public.system_formula_signoffs enable row level security;
revoke all on public.system_formula_signoffs from public, anon, authenticated;
create trigger keep_system_formula_signoffs before update or delete on public.system_formula_signoffs
  for each row execute function private.keep_commercial_history();

create function private.sales_formula_fingerprint(t public.system_templates) returns text
language sql immutable set search_path = pg_catalog as $$
  select md5(jsonb_build_array(t.system_type, t.series_id, t.formula_version, t.formula_json)::text)
$$;

create function private.require_sales_formula_signoff() returns trigger
language plpgsql security definer set search_path = public, private as $$
begin
  if new.decision = 'approved' and not exists (
    select 1 from public.system_configurations c
    join public.system_templates t on t.company_id = c.company_id and t.id = c.template_id and t.is_active
    join public.system_formula_signoffs s on s.company_id = t.company_id and s.template_id = t.id
      and s.formula_version = t.formula_version and s.formula_fingerprint = private.sales_formula_fingerprint(t)
    where c.company_id = new.company_id and c.id = new.configuration_id
  ) then
    raise exception 'Record engineering sign-off for the current template formula before approving fabrication output.';
  end if;
  return new;
end
$$;
create trigger sales_configuration_formula_review before insert on public.configuration_output_reviews
  for each row execute function private.require_sales_formula_signoff();

create function public.configurator_engineering_command(p_command text, p_payload jsonb) returns jsonb
language plpgsql security definer set search_path = public, private as $$
declare
  c record;
  t public.system_templates%rowtype;
  cfg public.system_configurations%rowtype;
  v_id uuid;
  v_finish text;
  v_fingerprint text;
  v_row jsonb;
begin
  select * into c from private.ap_ctx(array['owner','admin','sales_manager','sales','factory_manager','production_manager','production','inventory_manager','accounts','viewer']);
  if p_command = 'stock' then
    perform private.ap_keys(p_payload, array['configuration_id']);
    select * into cfg from public.system_configurations where company_id = c.company_id and id = private.ap_uuid(p_payload, 'configuration_id');
    if not found then raise exception 'Project is unavailable.'; end if;
    v_finish := cfg.finish_type;
    return (with profiles as (
        select distinct p.id, p.profile_code, nullif(private.ap9_code_key(p.alloy), '') alloy, nullif(private.ap9_code_key(p.temper), '') temper
        from public.system_profile_cuts k join public.aluminium_profiles p on p.id = k.profile_id and p.company_id = k.company_id
        where k.company_id = c.company_id and k.configuration_id = cfg.id
      ), sources as (
        select r.id, p.profile_code, r.length_mm, r.pieces - coalesce(a.reserved, 0) pieces,
          r.lot_number reference, r.location, 'offcut'::text kind
        from profiles p join public.remnant_lots r on r.company_id = c.company_id and r.profile_id = p.id
        left join lateral (select sum(x.pieces) reserved from public.remnant_allocations x
          where x.company_id = r.company_id and x.lot_id = r.id and x.status = 'reserved') a on true
        where r.condition = 'good' and r.status = 'available' and r.finish = v_finish
          and p.alloy = private.ap9_code_key(r.alloy) and p.temper = private.ap9_code_key(r.temper)
        union all
        select b.id, p.profile_code, b.piece_length_m * 1000, floor((s.balance #>> '{available,pieces}')::numeric),
          b.bundle_number, b.location, 'stock'
        from profiles p join public.profile_stock_batches b on b.company_id = c.company_id and b.profile_id = p.id
        cross join lateral (select private.profile_stock_balance(c.company_id, b.id) balance) s
        where b.dealer_id is null and b.status in ('available','reserved') and b.finish = v_finish
          and b.qc_status in ('released','not_required') and b.piece_length_m > 0 and b.total_weight_kg > 0
          and (s.balance #>> '{available,weight_kg}')::numeric > 0
          and p.alloy = private.ap9_code_key(b.alloy) and p.temper = private.ap9_code_key(b.temper)
      )
      select coalesce(jsonb_agg(to_jsonb(x)), '[]') from (
        select * from sources where pieces > 0 and reference is not null order by kind, profile_code, length_mm, id limit 2000
      ) x);
  end if;
  if p_command not in ('signoff','signoff.record') then raise exception 'Unknown engineering command.'; end if;
  perform private.ap_keys(p_payload, case when p_command = 'signoff' then array['template_id']
    else array['template_id','fingerprint','drawing_reference','sample_reference','note','checks'] end);
  select * into t from public.system_templates where company_id = c.company_id and id = private.ap_uuid(p_payload, 'template_id') for share;
  if not found then raise exception 'System template is unavailable.'; end if;
  v_fingerprint := private.sales_formula_fingerprint(t);
  if p_command = 'signoff.record' then
    perform private.ap4_need(c.role, array['owner','admin']);
    if not t.is_active or v_fingerprint is distinct from p_payload ->> 'fingerprint' then raise exception 'The template changed. Reload it and verify the current formula.'; end if;
    if p_payload -> 'checks' is distinct from '{"deductions":true,"glass":true,"hardware":true,"gaskets":true}'::jsonb then
      raise exception 'Confirm deductions, glass clearances, hardware and gasket quantities against the drawing and sample.';
    end if;
    if jsonb_typeof(t.formula_json -> 'profileRules') is distinct from 'array'
      and jsonb_typeof(t.formula_json -> 'profile_rules') is distinct from 'array' then
      raise exception 'Save explicit versioned profile rules before signing off.';
    end if;
    insert into public.system_formula_signoffs(company_id, template_id, formula_version, formula_fingerprint, drawing_reference, sample_reference, note, signed_by)
    values(c.company_id, t.id, t.formula_version, v_fingerprint, private.ap_text(p_payload ->> 'drawing_reference', 'Controlled drawing revision', 5, 160),
      private.ap_text(p_payload ->> 'sample_reference', 'Checked golden sample', 5, 160), private.ap_text(p_payload ->> 'note', 'Verification note', 10, 600), c.actor_id)
    on conflict (company_id, template_id, formula_version, formula_fingerprint) do nothing
    returning id into v_id;
  end if;
  select jsonb_build_object('id', s.id, 'drawing_reference', s.drawing_reference, 'sample_reference', s.sample_reference,
    'note', s.note, 'signed_by', u.full_name, 'signed_at', s.signed_at) into v_row
    from public.system_formula_signoffs s join public.app_users u on u.company_id = s.company_id and u.id = s.signed_by
    where s.company_id = c.company_id and s.template_id = t.id and s.formula_version = t.formula_version and s.formula_fingerprint = v_fingerprint;
  return jsonb_build_object('version', t.formula_version, 'fingerprint', v_fingerprint, 'signoff', v_row);
end
$$;
revoke all on function private.sales_formula_fingerprint(public.system_templates), private.require_sales_formula_signoff() from public, anon, authenticated;
revoke all on function public.configurator_engineering_command(text,jsonb) from public, anon, authenticated;
grant execute on function public.configurator_engineering_command(text,jsonb) to authenticated;

commit;
