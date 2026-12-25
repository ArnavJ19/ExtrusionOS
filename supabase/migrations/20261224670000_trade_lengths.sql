-- What the earlier system had and this one lacked: a minimum for one length of a section at one site, in pieces; a stock count of one category;
-- a length for customers who name none, when the dealer sets one; and the rest of the figures on the AI sales page.
begin;
set local lock_timeout = '5s';

create table public.trade_length_levels (
  id uuid primary key default gen_random_uuid(), company_id uuid not null, unit_id uuid not null, site_id uuid not null, product_id uuid not null, length_mm integer not null check (length_mm between 1 and 20000), min_qty numeric(14,3) not null check (min_qty > 0), fill_to numeric(14,3) check (fill_to >= min_qty), updated_by uuid not null, updated_at timestamptz not null default clock_timestamp(),
  unique (site_id, product_id, length_mm), foreign key (company_id, unit_id) references public.trade_units(company_id, id), foreign key (company_id, site_id) references public.trade_sites(company_id, id), foreign key (company_id, product_id) references public.trade_products(company_id, id));
create index trade_length_levels_unit on public.trade_length_levels(unit_id, site_id);

/* Whole pieces of one length that nobody has reserved. */
create function private.trade_length_free(p_product uuid, p_site uuid, p_length integer) returns numeric language sql stable security definer set search_path = public, private as $$
  select coalesce(sum(l.qty - private.trade_open_reserved(l.id)), 0) from public.trade_lots l where l.product_id = p_product and l.site_id = p_site and l.length_mm = p_length and l.status = 'available' and l.qty > 0 $$;

create function private.trade_length_level(c private.trade_ctx, p jsonb) returns jsonb language plpgsql security definer set search_path = public, private as $$
declare s public.trade_sites := private.trade_site_row(c, private.trade_uid(p, 'site_id', 'a site')); pr public.trade_products; v_len integer; v_min numeric;
begin
  perform private.trade_need(c, 'replenish', s.id); pr := private.trade_product_row(c, private.trade_uid(p, 'product_id', 'a product'));
  if pr.kind <> 'profile' then raise exception 'Only a section has a minimum for one length' using errcode = '22023'; end if;
  v_len := private.trade_num(p, 'length_mm', 'Length', 1, 20000)::integer; v_min := private.trade_num(p, 'min_qty', 'Minimum', 0, 100000000, false);
  if v_min > 0 then
    if v_min <> trunc(v_min) or coalesce(private.trade_num(p, 'fill_to', 'Fill up to', v_min, 100000000, false), 0) % 1 <> 0 then raise exception 'Count one length in whole pieces' using errcode = '22023'; end if;
    insert into public.trade_length_levels(company_id, unit_id, site_id, product_id, length_mm, min_qty, fill_to, updated_by) values (c.company_id, c.unit_id, s.id, pr.id, v_len, v_min, (p ->> 'fill_to')::numeric, c.actor_id)
      on conflict (site_id, product_id, length_mm) do update set min_qty = excluded.min_qty, fill_to = excluded.fill_to, updated_by = excluded.updated_by, updated_at = clock_timestamp();
  else delete from public.trade_length_levels where site_id = s.id and product_id = pr.id and length_mm = v_len; end if;
  return jsonb_build_object('id', pr.id, 'message', 'Minimum of ' || pr.sku || ' at ' || s.name || ' saved');
end $$;

/* What a site is short of in one length, and the site that can give whole pieces without falling below its own minimum. */
create function private.trade_refill_lengths(p_unit uuid) returns jsonb language sql stable security definer set search_path = public, private as $$
  select coalesce(jsonb_agg(to_jsonb(z) order by z.site, z.sku, z.length_mm), '[]'::jsonb) from (
    select v.product_id, q.sku, q.name, 'pcs' uom, v.length_mm, v.site_id, s.name site, v.min_qty, v.fill_to, f.free, greatest(coalesce(v.fill_to, v.min_qty) - f.free, 0) wanted, g.site_id from_site_id, g.name from_site, g.spare
    from public.trade_length_levels v join public.trade_products q on q.id = v.product_id and q.is_active join public.trade_sites s on s.id = v.site_id and s.is_active cross join lateral (select private.trade_length_free(q.id, v.site_id, v.length_mm) free) f
    left join lateral (select o.id site_id, o.name, x.free - coalesce(m.min_qty, 0) spare from public.trade_sites o left join public.trade_length_levels m on m.site_id = o.id and m.product_id = q.id and m.length_mm = v.length_mm cross join lateral (select private.trade_length_free(q.id, o.id, v.length_mm) free) x
      where o.unit_id = p_unit and o.is_active and o.id <> v.site_id and x.free > coalesce(m.min_qty, 0) order by x.free - coalesce(m.min_qty, 0) desc limit 1) g on true
    where v.unit_id = p_unit and f.free < v.min_qty) z $$;

/* The figures of the AI page that are counted over conversations. "By a person": a conversation of the last 30 days that a person took over, or was given. */
create function private.trade_sales_figures(c private.trade_ctx, p_sites uuid[], p_from timestamptz) returns jsonb language sql stable security definer set search_path = public, private as $$
  select jsonb_build_object('today', (select count(*) from public.trade_conversations v where v.unit_id = c.unit_id and v.site_id = any(p_sites) and (v.last_in_at at time zone 'Asia/Kolkata')::date = private.business_today()),
    'asked', (select count(*) from public.trade_docs d where d.unit_id = c.unit_id and d.site_id = any(p_sites) and d.doc_type = 'enquiry' and d.status = 'clarification' and d.data ? 'conversation_id'),
    'price', (select count(*) from public.trade_approvals a where a.unit_id = c.unit_id and a.site_id = any(p_sites) and a.by_ai and a.status = 'pending'),
    'sent', (select count(distinct o.doc_id) from public.trade_outbox o join public.trade_docs d on d.id = o.doc_id where o.unit_id = c.unit_id and d.site_id = any(p_sites) and d.doc_type = 'proforma' and d.data ? 'ai_sales' and o.created_at > p_from and o.status in ('sent', 'delivered', 'read')),
    'delivered', (select count(distinct o.doc_id) from public.trade_outbox o join public.trade_docs d on d.id = o.doc_id where o.unit_id = c.unit_id and d.site_id = any(p_sites) and d.doc_type = 'proforma' and d.data ? 'ai_sales' and o.created_at > p_from and o.status in ('delivered', 'read')),
    'talks', count(*), 'by_person', count(*) filter (where z.person)) from (select x.conversation_id, bool_or(x.step = 'person') person from public.trade_ai_steps x join public.trade_conversations v on v.id = x.conversation_id where x.unit_id = c.unit_id and v.site_id = any(p_sites) and x.created_at > p_from group by 1) z $$;

do $$ declare x text[]; v_def text; v_hits integer; begin
  foreach x slice 1 in array array[
    -- A paper that nobody at the dealer made says "Customer message" or "AI sales", not the owner under whose rights the system works.
    ['private.trade_doc_new', E'coalesce(p_fields -> ''data'', ''{}''::jsonb)', E'(coalesce(p_fields -> ''data'', ''{}''::jsonb) - ''made_by'') || case when c.app_role = ''system'' and c.actor_name is distinct from (select full_name from public.app_users where id = c.actor_id) then jsonb_build_object(''made_by'', case c.actor_name when ''AI sales'' then ''AI sales'' else ''Customer message'' end) else ''{}''::jsonb end'],
    ['private.trade_doc_json', E'''created_by_name'', (select full_name from public.app_users where id = d.created_by)', E'''created_by_name'', coalesce(d.data ->> ''made_by'', (select full_name from public.app_users where id = d.created_by))'],
    -- "The rest is as recorded": the quantity comes from the system, and a bundle somebody has counted since the page was opened keeps what was written down.
    ['private.trade_cmd_count', E'    v_loc := case when p ? ''location'' or p ? ''location_id''', E'    if p ->> ''rest'' = ''true'' then\n      if d.status <> ''counting'' or coalesce((d.data ->> ''blind'')::boolean, false) then raise exception ''In a blind count and in a recount every bundle is counted'' using errcode = ''23514''; end if;\n      if r.status <> ''to_count'' then return jsonb_build_object(''id'', d.id, ''line_id'', r.id, ''kept'', true, ''message'', ''Already counted''); end if; v_q := r.qty; v_k := null;\n    end if;\n    v_loc := case when p ? ''location'' or p ? ''location_id'''],
    ['private.trade_cmd_extra', E'elsif p_command = ''level.save'' then', E'elsif p_command = ''level.save'' and p ->> ''length_mm'' is not null then return private.trade_length_level(c, p);\n  elsif p_command = ''level.save'' then'],
    ['public.trade_read', E'''rows'', private.trade_refill(c.unit_id)', E'''rows'', private.trade_refill(c.unit_id) || private.trade_refill_lengths(c.unit_id)'],
    ['public.trade_read', E'        ''levels'', (select', E'        ''length_levels'', (select coalesce(jsonb_agg(jsonb_build_object(''id'', y.id, ''site_id'', w.id, ''site'', w.name, ''length_mm'', y.length_mm, ''min_qty'', y.min_qty, ''fill_to'', y.fill_to, ''free'', private.trade_length_free(x.id, w.id, y.length_mm)) order by w.name, y.length_mm), ''[]''::jsonb) from public.trade_length_levels y join public.trade_sites w on w.id = y.site_id where y.product_id = x.id and w.is_active and w.id = any(v_sites)),\n        ''levels'', (select'],
    ['public.trade_read', E'when ''count.plans'' then return jsonb_build_object(', E'when ''count.plans'' then return jsonb_build_object(''categories'', (select coalesce(jsonb_agg(z.category order by z.category), ''[]''::jsonb) from (select distinct on (lower(btrim(q.category))) btrim(q.category) category from public.trade_products q where q.unit_id = c.unit_id and btrim(coalesce(q.category, '''')) <> '''' order by lower(btrim(q.category))) z), '],
    ['private.trade_cmd_count', E'if v_scope not in (''location'', ''product'', ''random'', ''full'') then', E'if v_scope not in (''location'', ''product'', ''category'', ''random'', ''full'') then'],
    ['private.trade_cmd_count', E'''blind'', v_blind, ''counter'', c.actor_id)', E'''blind'', v_blind, ''counter'', c.actor_id) || case when v_scope = ''category'' then jsonb_build_object(''category'', private.trade_txt(p, ''category'', ''Category'', 1, 80)) else ''{}''::jsonb end'],
    ['private.trade_cmd_count', E'or (v_scope = ''product'' and x.product_id = v_ref))', E'or (v_scope = ''product'' and x.product_id = v_ref) or (v_scope = ''category'' and exists (select 1 from public.trade_products q where q.id = x.product_id and lower(btrim(q.category)) = lower(d.data ->> ''category''))))'],
    -- Without this setting the customer is asked, as before. A section with exactly one usual length uses that first.
    ['private.trade_settings_check', E'if k in (''kerf_mm'') and not', E'if k = ''usual_length_mm'' and not (jsonb_typeof(v) = ''number'' and v::text ~ ''^[0-9]+$'' and v::text::numeric between 10 and 20000) then raise exception ''Enter the usual length in whole mm, 10 to 20000'' using errcode = ''22023'';\n    elsif k in (''kerf_mm'') and not'],
    ['private.trade_settings_check', E'''kerf_mm'', ''remnant_min_mm'', ''discount_limits''', E'''kerf_mm'', ''usual_length_mm'', ''remnant_min_mm'', ''discount_limits'''],
    ['private.trade_cmd_enquiry', E'if v_len is null and v_uom in (''piece'', ''bundle'') then v_reason', E'if v_len is null and e ->> ''length'' is null and v_reason is null then v_len := (private.trade_setting(c.unit_id, ''usual_length_mm'') #>> ''{}'')::numeric; end if;\n        if v_len is null and v_uom in (''piece'', ''bundle'') then v_reason'],
    ['private.trade_read_sales', E'v.unit_id = c.unit_id and v.site_id = any(v_mine)),\n', E'v.unit_id = c.unit_id and v.site_id = any(v_mine)) || private.trade_sales_figures(c, v_mine, v_from),\n'],
    ['private.trade_cmd_dealer', E'''trade_channels'',', E'''trade_channels'', ''trade_length_levels'',']] loop
    select replace(pg_get_functiondef(p.oid), chr(13), '') into strict v_def from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname || '.' || p.proname = x[1]; v_hits := (length(v_def) - length(replace(v_def, x[2], ''))) / length(x[2]);
    if v_hits <> 1 then raise exception 'The function % is not the expected one (%): %', x[1], v_hits, left(x[2], 80); end if; execute replace(v_def, x[2], x[3]); end loop; end $$;

alter table public.trade_length_levels enable row level security;
revoke all on public.trade_length_levels from public, anon, authenticated, service_role;
create trigger zz_trade_history after insert or update or delete on public.trade_length_levels for each row execute function private.audit_row_change('trade');
do $$ declare f record; r record; begin
  for f in select p.oid::regprocedure sig from pg_proc p where p.pronamespace = 'private'::regnamespace and p.proname like 'trade\_%' loop execute format('revoke all on function %s from public, anon, authenticated, service_role', f.sig); end loop;
  for r in select * from private.p16_unindexed_business_fks() where table_name = 'trade_length_levels' order by 1, 2 loop
    execute format('create index if not exists %I on public.%I (%s)', left(r.table_name, 44) || '_p16fk_' || left(md5(r.constraint_name), 8), r.table_name, (select string_agg(quote_ident(col), ', ') from unnest(r.columns) col)); end loop; end $$;
commit;
