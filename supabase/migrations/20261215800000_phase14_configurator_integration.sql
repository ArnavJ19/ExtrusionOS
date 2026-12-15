-- Phase 14 (master directive §45): systems configurator engineering integration.
-- The configurator's manufacturing output (cut list, glass list, hardware BOM) must use the same controlled profiles,
-- materials and commercial records as the rest of ExtrusionOS. This migration adds one read that checks every live
-- configuration against those records and maps each configuration onto the sixteen integrations §45 names.
-- Read only: no table is added and nothing existing changes. Policy: weight drift tolerance 2 % (D-35).
-- The advanced fenestration workstream (D-01) is separate; integrations it owns are reported as "not in this release".
begin;

create function private.p14_weight_tolerance_percent() returns numeric
language sql immutable set search_path = pg_catalog as $$ select 2.0::numeric $$;

-- Findings for every configuration that has left draft and is not cancelled (or one configuration).
create function private.p14_configuration_findings(p_company uuid, p_configuration uuid default null)
returns table (configuration_id uuid, configuration_number text, code text, area text, severity text, subject text, message text, href text)
language sql stable security definer set search_path = pg_catalog as $$
  with cfg as (
    select c.* from public.system_configurations c
    where c.company_id = p_company and coalesce(c.status, 'draft') not in ('draft', 'cancelled')
      and (p_configuration is null or c.id = p_configuration)
  ), cut as (
    select c.id cid, c.configuration_number cno, pc.profile_code, pc.profile_name, pc.profile_id, pc.section_weight_kg_per_m w,
      p.id pid, p.profile_code p_code, p.is_active p_active, p.deleted_at p_deleted, p.drawing_approval_status p_drawing, p.section_weight_kg_per_m p_w
    from cfg c join public.system_profile_cuts pc on pc.company_id = c.company_id and pc.configuration_id = c.id
    left join public.aluminium_profiles p on p.company_id = c.company_id and p.id = pc.profile_id
  ), hw as (
    select c.id cid, c.configuration_number cno, h.item_code, h.item_name, h.hardware_item_id, i.id iid, i.is_active i_active
    from cfg c join public.system_hardware_bom h on h.company_id = c.company_id and h.configuration_id = c.id
    left join public.hardware_items i on i.company_id = c.company_id and i.id = h.hardware_item_id
  ), gl as (
    select c.id cid, c.configuration_number cno, g.panel_index, coalesce(g.glass_label, g.glass_type::text, 'glass') label, g.glass_id, g.thickness_mm,
      gi.id gid, gi.is_active g_active, gi.thickness_mm g_thick, gi.glass_code
    from cfg c join public.system_glass_cuts g on g.company_id = c.company_id and g.configuration_id = c.id
    left join public.glass_items gi on gi.company_id = c.company_id and gi.id = g.glass_id
  )
  -- Profiles: linked to the profile master, live, with an approved drawing, and the weight the cut list costs at.
  select distinct cid, cno, 'profile_unlinked', 'engineering', 'high', profile_code,
    'Cut list line ' || profile_code || ' (' || profile_name || ') is not linked to a profile in the profile master', '/systems-configurator/projects/' || cid || '/cutting-list'
  from cut where pid is null
  union all
  select distinct cid, cno, 'profile_inactive', 'engineering', 'high', p_code,
    'Profile ' || p_code || ' is ' || case when p_deleted is not null then 'deleted' else 'inactive' end || ' in the profile master but is on the cut list', '/profiles/' || pid
  from cut where pid is not null and (p_deleted is not null or not p_active)
  union all
  select distinct cid, cno, 'profile_drawing_unapproved', 'engineering', 'medium', p_code,
    'Profile ' || p_code || ' drawing is ' || coalesce(p_drawing, 'not recorded') || ', not approved', '/profiles/' || pid
  from cut where pid is not null and p_deleted is null and p_drawing is distinct from 'approved'
  union all
  select distinct cid, cno, 'profile_weight_drift', 'engineering', 'medium', p_code,
    'Cut list weighs ' || p_code || ' at ' || round(w, 3) || ' kg/m; the profile master says ' || round(p_w, 3) || ' kg/m', '/systems-configurator/projects/' || cid || '/cutting-list'
  from cut where pid is not null and p_w > 0 and abs(w - p_w) * 100 / p_w > private.p14_weight_tolerance_percent()
  union all
  select distinct cid, cno, 'profile_code_drift', 'engineering', 'low', p_code,
    'Cut list names ' || profile_code || ' but the linked profile is ' || p_code, '/systems-configurator/projects/' || cid || '/cutting-list'
  from cut where pid is not null and profile_code is distinct from p_code
  -- Hardware and glass: from the controlled libraries.
  union all
  select distinct cid, cno, case when iid is null then 'hardware_unlinked' else 'hardware_inactive' end, 'materials', 'high', item_code,
    'Hardware ' || item_code || ' (' || item_name || ') ' || case when iid is null then 'is not linked to the hardware library' else 'is inactive in the hardware library' end,
    '/systems-configurator/projects/' || cid || '/bom'
  from hw where iid is null or not i_active
  union all
  select distinct cid, cno, case when gid is null then 'glass_unlinked' else 'glass_inactive' end, 'materials', 'medium', label,
    'Glass for panel ' || panel_index || ' (' || label || ') ' || case when gid is null then 'is not linked to a glass specification' else 'uses inactive glass ' || glass_code end,
    '/systems-configurator/projects/' || cid || '/glass-list'
  from gl where gid is null or not g_active
  union all
  select distinct cid, cno, 'glass_thickness_drift', 'materials', 'medium', glass_code,
    'Glass list cuts ' || glass_code || ' at ' || thickness_mm || ' mm; the specification is ' || g_thick || ' mm', '/systems-configurator/projects/' || cid || '/glass-list'
  from gl where gid is not null and thickness_mm is distinct from g_thick
  -- Manufacturing output exists once the configuration is calculated.
  union all
  select c.id, c.configuration_number, 'cut_list_missing', 'manufacturing', 'high', coalesce(c.configuration_number, c.project_name),
    'The configuration is ' || c.status || ' but has no cut list', '/systems-configurator/projects/' || c.id
  from cfg c where not exists (select 1 from public.system_profile_cuts pc where pc.company_id = c.company_id and pc.configuration_id = c.id)
  -- Commercial records: quotation, customer and order are the controlled ones.
  union all
  select c.id, c.configuration_number, 'quote_missing', 'commercial', 'high', coalesce(c.configuration_number, c.project_name),
    'The configuration is ' || c.status || ' but is not linked to a quotation', '/systems-configurator/projects/' || c.id || '/quote'
  from cfg c where c.status in ('quoted', 'sent', 'approved', 'converted_to_order', 'in_production', 'completed') and c.quote_id is null
  union all
  select c.id, c.configuration_number, 'quote_deleted', 'commercial', 'high', q.quote_number,
    'Linked quotation ' || q.quote_number || ' is deleted', '/quotes/' || q.id
  from cfg c join public.quotes q on q.company_id = c.company_id and q.id = c.quote_id where q.deleted_at is not null
  union all
  select c.id, c.configuration_number, 'customer_mismatch', 'commercial', 'high', q.quote_number,
    case when c.customer_id is null then 'The configuration has no customer but its quotation ' || q.quote_number || ' has one'
      else 'The configuration customer differs from the customer on quotation ' || q.quote_number end, '/quotes/' || q.id
  from cfg c join public.quotes q on q.company_id = c.company_id and q.id = c.quote_id where c.customer_id is distinct from q.customer_id
  union all
  select c.id, c.configuration_number, 'customer_mismatch', 'commercial', 'high', o.order_number,
    case when c.customer_id is null then 'The configuration has no customer but its order ' || o.order_number || ' has one'
      else 'The configuration customer differs from the customer on order ' || o.order_number end, '/orders/' || o.id
  from cfg c join public.orders o on o.company_id = c.company_id and o.id = c.order_id where c.customer_id is distinct from o.customer_id
  union all
  select c.id, c.configuration_number, 'order_link_stale', 'manufacturing', 'high', o.order_number,
    'The configuration changed after it was put on order ' || o.order_number || '; the order lines no longer match', '/orders/' || o.id
  from cfg c join public.system_order_links l on l.company_id = c.company_id and l.configuration_id = c.id
  join public.orders o on o.company_id = l.company_id and o.id = l.order_id where l.configuration_updated
  union all
  select c.id, c.configuration_number, 'order_without_lines', 'manufacturing', 'medium', o.order_number,
    'Order ' || o.order_number || ' is set on the configuration but its lines were never created from it', '/orders/' || o.id
  from cfg c join public.orders o on o.company_id = c.company_id and o.id = c.order_id
  where not exists (select 1 from public.system_order_links l where l.company_id = c.company_id and l.configuration_id = c.id and l.order_id = c.order_id)
  union all
  select c.id, c.configuration_number, 'not_handed_off', 'manufacturing', 'medium', coalesce(c.configuration_number, c.project_name),
    'The configuration is ' || c.status || ' but its released output was never handed off to production', '/systems-configurator/projects/' || c.id
  from cfg c where c.status in ('in_production', 'completed')
    and not exists (select 1 from public.configuration_output_handoffs h where h.company_id = c.company_id and h.configuration_id = c.id)
$$;

-- The sixteen §45 integrations for one configuration: linked, gap, not recorded, or not in this release.
create function private.p14_integration_map(p_company uuid, p_configuration uuid)
returns jsonb language plpgsql stable security definer set search_path = pg_catalog as $$
declare c public.system_configurations%rowtype; f jsonb; n_cuts integer; n_hw integer; n_glass integer; n_runs integer; n_res integer; n_handoff integer;
  v_signed boolean; v_rel boolean;
begin
  select * into c from public.system_configurations where company_id = p_company and id = p_configuration;
  if not found then raise exception 'Configuration not found' using errcode = 'P0002'; end if;
  select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) into f from private.p14_configuration_findings(p_company, p_configuration) x;
  select count(*) into n_cuts from public.system_profile_cuts where company_id = p_company and configuration_id = c.id;
  select count(*) into n_hw from public.system_hardware_bom where company_id = p_company and configuration_id = c.id;
  select count(*) into n_glass from public.system_glass_cuts where company_id = p_company and configuration_id = c.id;
  select count(*) into n_runs from public.profile_optimization_runs where company_id = p_company and configuration_id = c.id;
  select count(*) into n_res from public.profile_stock_reservations where company_id = p_company and configuration_id = c.id and released_at is null;
  select count(*) into n_handoff from public.configuration_output_handoffs where company_id = p_company and configuration_id = c.id;
  select exists (select 1 from public.system_templates t join public.system_formula_signoffs s on s.company_id = t.company_id and s.template_id = t.id
      and s.formula_version = t.formula_version and s.formula_fingerprint = private.sales_formula_fingerprint(t)
    where t.company_id = p_company and t.id = c.template_id and t.is_active) into v_signed;
  select exists (select 1 from public.configuration_output_revisions r where r.company_id = p_company and r.configuration_id = c.id) into v_rel;

  return jsonb_build_object('configuration', jsonb_build_object('id', c.id, 'number', c.configuration_number, 'project', c.project_name, 'status', c.status,
      'width_mm', c.width_mm, 'height_mm', c.height_mm, 'quantity', c.quantity),
    'findings', f,
    'integrations', jsonb_build_array(
      private.p14_target('profile_master', 'Profile master data', n_cuts, f, array['profile_unlinked', 'profile_inactive', 'profile_code_drift', 'profile_weight_drift'], '/profiles'),
      private.p14_target('drawing_revisions', 'Profile drawing revisions', n_cuts, f, array['profile_drawing_unapproved'], '/profiles'),
      private.p14_target('hardware_library', 'Hardware library', n_hw, f, array['hardware_unlinked', 'hardware_inactive'], '/systems-configurator/libraries'),
      private.p14_target('glass_specifications', 'Glass specifications', n_glass, f, array['glass_unlinked', 'glass_inactive', 'glass_thickness_drift'], '/systems-configurator/libraries'),
      jsonb_build_object('key', 'system_rules', 'label', 'Approved system rules', 'href', '/systems-configurator/templates',
        'state', case when c.template_id is null then 'not_recorded' when v_signed then 'linked' else 'gap' end,
        'detail', case when c.template_id is null then 'No template is recorded' when v_signed then 'The current template formula has engineering sign-off' else 'The template formula has no engineering sign-off for its current version' end),
      jsonb_build_object('key', 'bom', 'label', 'Bill of materials', 'href', '/systems-configurator/projects/' || c.id || '/bom',
        'state', case when n_cuts + n_hw + n_glass > 0 then 'linked' else 'not_recorded' end, 'detail', n_cuts || ' cut line(s), ' || n_hw || ' hardware line(s), ' || n_glass || ' glass line(s)'),
      private.p14_target('cutting_lists', 'Cutting list', n_cuts, f, array['cut_list_missing'], '/systems-configurator/projects/' || c.id || '/cutting-list'),
      jsonb_build_object('key', 'optimization', 'label', 'Material optimization', 'href', '/systems-configurator/projects/' || c.id || '/optimization',
        'state', case when n_runs > 0 then 'linked' else 'not_recorded' end, 'detail', n_runs || ' optimization run(s)'),
      jsonb_build_object('key', 'inventory', 'label', 'Inventory availability', 'href', '/systems-configurator/projects/' || c.id || '/optimization',
        'state', case when n_res > 0 then 'linked' else 'not_recorded' end,
        'detail', n_res || ' open profile stock reservation(s); hardware and glass are not reserved against stock in this release'),
      jsonb_build_object('key', 'hardware_procurement', 'label', 'Hardware procurement', 'href', '/vendors/purchasing', 'state', 'not_in_release',
        'detail', 'The hardware library is not linked to stock items or purchase orders; component supply is in the fenestration workstream (D-01)'),
      jsonb_build_object('key', 'costing', 'label', 'Costing', 'href', '/systems-configurator/projects/' || c.id || '/quote',
        'state', case when c.internal_cost > 0 then 'linked' else 'not_recorded' end, 'detail', case when c.internal_cost > 0 then 'Costed from the cut list, glass list and hardware BOM' else 'No cost is calculated' end),
      private.p14_target('quotations', 'Quotation', case when c.quote_id is null then 0 else 1 end, f, array['quote_missing', 'quote_deleted'], coalesce('/quotes/' || c.quote_id, '/systems-configurator/projects/' || c.id || '/quote')),
      jsonb_build_object('key', 'manufacturing_orders', 'label', 'Manufacturing order', 'href', coalesce('/orders/' || c.order_id, '/systems-configurator/projects/' || c.id),
        'state', case when exists (select 1 from jsonb_array_elements(f) e where e ->> 'code' in ('order_link_stale', 'order_without_lines', 'not_handed_off')) then 'gap'
          when c.order_id is null then 'not_recorded' else 'linked' end,
        'detail', case when c.order_id is null then 'Not on an order' else n_handoff || ' production hand-off(s)' end),
      jsonb_build_object('key', 'installation_documentation', 'label', 'Installation documentation', 'href', '/systems-configurator/projects/' || c.id, 'state', 'not_in_release',
        'detail', 'Installation drawings and sets are in the fenestration workstream (D-01)'),
      private.p14_target('customer_projects', 'Customer and project', case when c.customer_id is null then 0 else 1 end, f, array['customer_mismatch'], coalesce('/customers/' || c.customer_id, '/systems-configurator/projects/' || c.id)),
      jsonb_build_object('key', 'warranty', 'label', 'Warranty and replacement', 'href', '/quality/complaints', 'state', 'not_in_release',
        'detail', 'Warranty and replacement records for installed units are in the fenestration workstream (D-01); complaints use the quality module')),
    'released', v_rel);
end $$;

-- One integration target: linked when records exist and none of its findings is open.
create function private.p14_target(p_key text, p_label text, p_records integer, p_findings jsonb, p_codes text[], p_href text)
returns jsonb language sql immutable set search_path = pg_catalog as $$
  select jsonb_build_object('key', p_key, 'label', p_label, 'href', p_href,
    'state', case when g.n > 0 then 'gap' when p_records = 0 then 'not_recorded' else 'linked' end,
    'detail', case when g.n > 0 then g.n || ' finding(s)' when p_records = 0 then 'Nothing recorded' else p_records || ' record(s), all controlled' end)
  from (select count(*) n from jsonb_array_elements(p_findings) e where e ->> 'code' = any (p_codes)) g
$$;

create function public.configurator_integration_command(p_command text, p_payload jsonb default '{}'::jsonb)
returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare a jsonb; company uuid; p jsonb := coalesce(p_payload, '{}'::jsonb); v_id uuid; v_rows jsonb; v_total integer; v_counts jsonb;
  v_page integer := greatest(1, least(1000, coalesce(nullif(p ->> 'page', '')::integer, 1)));
  v_search text := nullif(btrim(coalesce(p ->> 'search', '')), ''); v_area text := nullif(p ->> 'area', '');
begin
  a := private.olo_actor(array['owner', 'admin', 'sales_manager', 'sales', 'production_manager', 'production', 'factory_manager', 'inventory_manager', 'accounts', 'viewer']);
  company := (a ->> 'company')::uuid;
  if p_command = 'configuration' then
    begin v_id := (p ->> 'configuration_id')::uuid; exception when others then raise exception 'configuration_id must be a uuid' using errcode = '22023'; end;
    if v_id is null then raise exception 'configuration_id is required' using errcode = '22023'; end if;
    return private.p14_integration_map(company, v_id);
  elsif p_command = 'summary' then
    if v_area is not null and v_area not in ('engineering', 'materials', 'manufacturing', 'commercial') then
      raise exception 'Unknown area %', v_area using errcode = '22023';
    end if;
    with fa as materialized (select * from private.p14_configuration_findings(company)),
    per as (
      select f.configuration_id, max(f.configuration_number) configuration_number, count(*) findings, count(*) filter (where f.severity = 'high') high,
        array_agg(distinct f.code order by f.code) codes
      from fa f where v_area is null or f.area = v_area group by f.configuration_id
    ), shown as (
      select per.*, c.project_name, c.status from per join public.system_configurations c on c.company_id = company and c.id = per.configuration_id
      where v_search is null or c.configuration_number ilike '%' || v_search || '%' or c.project_name ilike '%' || v_search || '%'
    )
    select coalesce((select jsonb_object_agg(k.area, jsonb_build_object('findings', k.n, 'configurations', k.c, 'high', k.h))
        from (select f.area, count(*) n, count(distinct f.configuration_id) c, count(*) filter (where f.severity = 'high') h from fa f group by f.area) k), '{}'::jsonb),
      (select count(*) from shown),
      coalesce((select jsonb_agg(jsonb_build_object('configuration_id', s.configuration_id, 'number', s.configuration_number, 'project', s.project_name, 'status', s.status,
        'findings', s.findings, 'high', s.high, 'codes', to_jsonb(s.codes), 'href', '/systems-configurator/projects/' || s.configuration_id || '/integration') order by s.high desc, s.findings desc, s.configuration_number)
        from (select * from shown order by high desc, findings desc, configuration_number limit 10 offset (v_page - 1) * 10) s), '[]'::jsonb)
      into v_counts, v_total, v_rows;
    return jsonb_build_object('areas', v_counts, 'total', v_total, 'page', v_page, 'rows', v_rows,
      'checked', (select count(*) from public.system_configurations c where c.company_id = company and coalesce(c.status, 'draft') not in ('draft', 'cancelled')),
      'weight_tolerance_percent', private.p14_weight_tolerance_percent(), 'read_at', now());
  end if;
  raise exception 'Unknown configurator integration command %', p_command using errcode = '22023';
end $$;

revoke all on function private.p14_weight_tolerance_percent(), private.p14_configuration_findings(uuid, uuid), private.p14_integration_map(uuid, uuid),
  private.p14_target(text, text, integer, jsonb, text[], text) from public, anon, authenticated;
revoke all on function public.configurator_integration_command(text, jsonb) from public, anon;
grant execute on function public.configurator_integration_command(text, jsonb) to authenticated;

commit;
