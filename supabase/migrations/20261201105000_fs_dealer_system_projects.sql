begin;

create table public.dealer_configurator_accounts (
  company_id uuid not null references public.companies(id),
  dealer_id uuid not null references public.dealers(id),
  customer_id uuid not null references public.customers(id),
  enabled_by uuid not null references public.app_users(id),
  primary key (company_id, dealer_id),
  unique (company_id, customer_id)
);
create table public.dealer_configurator_projects (
  company_id uuid not null references public.companies(id),
  configuration_id uuid not null,
  dealer_id uuid not null,
  primary key (company_id, configuration_id),
  foreign key (company_id, configuration_id) references public.system_configurations(company_id, id),
  foreign key (company_id, dealer_id) references public.dealer_configurator_accounts(company_id, dealer_id)
);
create index dealer_configurator_projects_dealer_idx on public.dealer_configurator_projects(company_id, dealer_id, configuration_id);
alter table public.dealer_configurator_accounts enable row level security;
alter table public.dealer_configurator_projects enable row level security;
revoke all on public.dealer_configurator_accounts, public.dealer_configurator_projects from public, anon, authenticated;

create function private.dealer_configurator_quote_scope() returns trigger
language plpgsql security definer set search_path = public, private as $$
declare v_dealer uuid;
begin
  if new.system_configuration_id is not null then
    select dealer_id into v_dealer from public.dealer_configurator_projects
      where company_id = new.company_id and configuration_id = new.system_configuration_id;
  end if;
  if v_dealer is not null then new.dealer_id := v_dealer; end if;
  return new;
end
$$;
create trigger zz_dealer_configurator_quote_scope before insert on public.quotes
  for each row execute function private.dealer_configurator_quote_scope();
revoke all on function private.dealer_configurator_quote_scope() from public, anon, authenticated;

create function public.dealer_configurator_command(p_command text, p_payload jsonb) returns jsonb
language plpgsql security definer set search_path = public, private as $$
declare
  a public.app_users%rowtype;
  cfg public.system_configurations%rowtype;
  t public.system_templates%rowtype;
  v_company uuid;
  v_customer uuid;
  v_dealer uuid;
  v_project uuid;
  v_name text;
  v_width numeric;
  v_height numeric;
  v_quantity integer;
  v_panels integer;
  v_panel_type text;
  v_glass uuid;
  v_finish uuid;
begin
  select * into a from public.app_users where id = auth.uid() and is_active;
  if not found then raise exception 'Sign in to access dealer projects.' using errcode='42501'; end if;
  v_company := a.company_id;
  if p_command = 'account.link' then
    if a.role::text not in ('owner','admin') or a.dealer_id is not null then raise exception 'Only staff administrators can link dealer accounts.' using errcode='42501'; end if;
    perform private.ap_keys(p_payload, array['dealer_code','customer_id']);
    v_customer := private.ap_uuid(p_payload, 'customer_id');
    select d.id into v_dealer from public.dealers d where d.company_id = v_company and d.is_active
      and d.dealer_code = btrim(p_payload ->> 'dealer_code');
    if v_dealer is null or not exists (select 1 from public.customers k where k.company_id = v_company
      and k.id = v_customer and k.is_active and k.deleted_at is null and k.customer_type = 'dealer') then
      raise exception 'Choose an active dealer code and its active dealer-class billing customer.';
    end if;
    insert into public.dealer_configurator_accounts(company_id, dealer_id, customer_id, enabled_by)
      values(v_company, v_dealer, v_customer, a.id)
      on conflict (company_id, dealer_id) do update set customer_id = excluded.customer_id, enabled_by = excluded.enabled_by;
    return jsonb_build_object('linked', true);
  end if;
  v_dealer := a.dealer_id;
  if a.role::text not in ('dealer_admin','dealer_staff') or v_dealer is null then raise exception 'A dealer session is required.' using errcode='42501'; end if;
  select m.customer_id into v_customer from public.dealer_configurator_accounts m
    join public.customers k on k.company_id = m.company_id and k.id = m.customer_id and k.deleted_at is null and k.is_active
    join public.dealers d on d.id = m.dealer_id and d.company_id = m.company_id and d.is_active
    where m.company_id = v_company and m.dealer_id = v_dealer;
  if v_customer is null or not exists (select 1 from public.systems_order_settings where company_id = v_company and enabled) then
    if p_command = 'workspace' then return jsonb_build_object('enabled', false); end if;
    raise exception 'Dealer configurator pricing is unavailable. Ask the factory to enable your account.' using errcode='42501';
  end if;
  if p_command = 'workspace' then
    perform private.ap_keys(p_payload, array['page']);
    return jsonb_build_object('enabled', true,
      'templates', (select coalesce(jsonb_agg(to_jsonb(x) order by x.label), '[]') from (
        select candidate.id, candidate.template_name label from public.system_templates candidate
        where candidate.company_id = v_company and candidate.is_active and candidate.series_id is not null
          and exists (select 1 from public.system_formula_signoffs s
            where s.company_id = v_company and s.template_id = candidate.id and s.formula_fingerprint = private.sales_formula_fingerprint(candidate))
        order by candidate.template_name, candidate.id limit 50
      ) x),
      'projects', (select coalesce(jsonb_agg(to_jsonb(x) order by x.updated_at desc, x.id), '[]') from (
        select c.id, c.project_name, c.configuration_number, c.width_mm, c.height_mm, c.quantity, c.updated_at, c.template_id, c.status,
          q.id quote_id, q.quote_number, q.status quote_status, q.grand_total, q.valid_until, o.id order_id, o.order_number,
          exists (select 1 from public.quote_items i where i.company_id = q.company_id and i.quote_id = q.id)
          and not exists (select 1 from public.quote_items i where i.company_id = q.company_id and i.quote_id = q.id
            and lower(coalesce(i.drawing_approval_status, '')) <> 'approved') drawings_approved,
          count(*) over () total_count
        from public.dealer_configurator_projects p join public.system_configurations c on c.company_id = p.company_id and c.id = p.configuration_id
        left join public.quotes q on q.company_id = p.company_id and q.id = c.quote_id and q.dealer_id = p.dealer_id
          and q.deleted_at is null and q.status in ('sent','customer_approved','customer_rejected','converted_to_order','expired')
        left join public.orders o on o.company_id = p.company_id and o.quote_id = q.id and o.dealer_id = p.dealer_id and o.deleted_at is null
        where p.company_id = v_company and p.dealer_id = v_dealer
        order by c.updated_at desc, c.id limit 10 offset ((private.ap3_page(p_payload) - 1) * 10)
      ) x)
    );
  end if;
  if p_command <> 'save' then raise exception 'Unknown dealer configurator command.'; end if;
  perform private.ap_keys(p_payload, array['id','expected_updated_at','template_id','name','width_mm','height_mm','quantity']);
  v_project := private.ap_uuid(p_payload, 'id', false);
  select * into t from public.system_templates where company_id = v_company and id = private.ap_uuid(p_payload, 'template_id')
    and is_active and series_id is not null for share;
  if not found or not exists (select 1 from public.system_formula_signoffs s where s.company_id = v_company
    and s.template_id = t.id and s.formula_fingerprint = private.sales_formula_fingerprint(t)) then
    raise exception 'Choose an engineering-signed system template.';
  end if;
  v_name := private.ap_text(p_payload ->> 'name', 'Project name', 3, 120);
  v_width := private.ap4_num(p_payload, 'width_mm', 'Width', 100, 10000);
  v_height := private.ap4_num(p_payload, 'height_mm', 'Height', 100, 10000);
  v_quantity := private.ap9_int(p_payload, 'quantity', 'Quantity', 1, 1000);
  if v_quantity is null then raise exception 'Enter a project quantity.'; end if;
  v_panels := case t.system_type::text when 'three_track_sliding_window' then 3 when 'two_track_sliding_window' then 2 when 'sliding_door' then 2 else 1 end;
  v_panel_type := case when t.system_type::text in ('three_track_sliding_window','two_track_sliding_window','sliding_door') then 'sliding'
    when t.system_type::text = 'casement_window' then 'casement'
    when t.system_type::text in ('hinged_door','swing_door') then 'door_leaf' else 'fixed' end;
  select id into v_finish from public.finish_options where company_id = v_company and is_active and finish_type = 'mill_finish' order by finish_code, id limit 1;
  if v_project is not null then
    select k.* into cfg from public.system_configurations k join public.dealer_configurator_projects p
      on p.company_id = k.company_id and p.configuration_id = k.id
      where p.company_id = v_company and p.dealer_id = v_dealer and k.id = v_project for update of k;
    if not found then raise exception 'This project is unavailable.' using errcode='42501'; end if;
    if cfg.updated_at is distinct from (p_payload ->> 'expected_updated_at')::timestamptz then raise exception 'This project changed. Refresh it before saving.'; end if;
    if cfg.quote_id is not null or cfg.order_id is not null or cfg.status in ('cancelled','archived') then
      raise exception 'Start a new revision from the quoted project.';
    end if;
    v_glass := cfg.glass_id;
  else
    v_project := gen_random_uuid();
    insert into public.system_configurations(id,company_id,customer_id,series_id,width_mm,height_mm,created_by,configuration_number)
    values(v_project,v_company,v_customer,t.series_id,v_width,v_height,a.id,
      private.next_business_number_locked('public.system_configurations'::regclass,'configuration_number',v_company,'CFG',private.ist_today()));
    insert into public.dealer_configurator_projects values(v_company,v_project,v_dealer);
  end if;
  update public.system_configurations set project_name = v_name, width_mm = v_width, height_mm = v_height, quantity = v_quantity,
    series_id = t.series_id, template_id = t.id, system_type = t.system_type, no_of_panels = v_panels, status = 'draft',
    finish_type = 'mill_finish', finish_id = v_finish, glass_id = v_glass, updated_at = clock_timestamp(),
    options_json = jsonb_build_object('track_count', v_panels), panel_layout_json = jsonb_build_object('panels', (
      select jsonb_agg(jsonb_build_object('index',p,'type',v_panel_type,'function','glass','widthRatio',1.0/v_panels,
        'heightRatio',1,'openingDirection',case when v_panel_type = 'sliding' then 'sliding_left' when v_panel_type = 'fixed' then 'fixed' else 'right' end)
        order by p) from generate_series(1,v_panels) p))
  where company_id = v_company and id = v_project;
  return jsonb_build_object('id', v_project);
end
$$;
revoke all on function public.dealer_configurator_command(text,jsonb) from public, anon, authenticated;
grant execute on function public.dealer_configurator_command(text,jsonb) to authenticated;

commit;
