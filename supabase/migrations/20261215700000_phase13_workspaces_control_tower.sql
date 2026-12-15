-- Phase 13 (§40–44) UI/UX consolidation: role workspaces and the management control tower.
--
-- Re-audit first: the home page already shows My Work (assigned, unassigned and department queues), the approval inbox,
-- AP-042 approved role navigation, the owner digest and late lines; /command-center and /insights/cockpit show owner
-- figures from public.fs_kpi and the FS-38 cockpit; the floor has eight stations with operator PINs, bilingual labels,
-- offline queue and sync, help calls and shift handovers. Nothing here replaces them. This migration adds:
--   §40–41  one catalogue of 22 workspaces mapped onto the 15 application roles, owner/admin assignment of a workspace to a
--           person (so a production-role employee who runs the furnace sees the furnace workspace, not every production
--           screen), and one attention read per workspace answering: what needs attention, what is assigned to me, what is
--           blocked, what is overdue, what evidence is missing, what is waiting for my approval, and the next action.
--   §42     one control-tower read: 19 metrics, each drillable to its records, each in an explicit state — measured,
--           measured zero, not recorded, unavailable (the source cannot measure it or failed) or restricted (money for
--           roles that do not read money). No figure is invented; a failed source shows as unavailable, never as zero.
-- Reading changes nothing. Assignment is audited and adds no permission: every screen keeps its own role and route checks.
begin;

-- ---------------------------------------------------------------- §41 the workspace catalogue (mirrors lib/workspaces/catalog.ts)
create function private.p13_workspaces()
returns table(key text, seq integer, label text, roles text[], default_for text[], departments text[], domains text[], surface text)
language sql immutable set search_path = pg_catalog as $$
  values
    ('owner', 1, 'Owner', array['owner'], array['owner'], array['finance','factory_management'], array['management','financial','metal','commercial'], 'app'),
    ('management', 2, 'Management', array['owner','admin'], array['admin'], array['factory_management','finance','sales'], array['management','planning','production','quality','financial'], 'app'),
    ('factory_manager', 3, 'Factory manager', array['owner','admin','factory_manager'], array['factory_manager'], array['factory_management','production','foundry','quality','packaging'], array['production','planning','quality','maintenance','die'], 'app'),
    ('production_planner', 4, 'Production planner', array['owner','admin','production_manager','factory_manager'], array['production_manager'], array['production_planning','production'], array['planning','production','die','inventory'], 'app'),
    ('sales_manager', 5, 'Sales manager', array['owner','admin','sales_manager'], array['sales_manager'], array['sales'], array['sales','customer','commercial'], 'app'),
    ('sales_executive', 6, 'Sales executive', array['owner','admin','sales_manager','sales'], array['sales'], array['sales'], array['sales','customer'], 'app'),
    ('accounts', 7, 'Accounts', array['owner','admin','accounts'], array['accounts'], array['finance'], array['financial','commercial','metal'], 'app'),
    ('procurement', 8, 'Procurement', array['owner','admin','inventory_manager','accounts','factory_manager','production_manager'], array[]::text[], array['procurement'], array['procurement','inventory'], 'app'),
    ('foundry_manager', 9, 'Foundry manager', array['owner','admin','production_manager','factory_manager'], array[]::text[], array['foundry','billet_inventory'], array['foundry','metal'], 'app'),
    ('foundry_operator', 10, 'Foundry operator', array['owner','admin','production_manager','production','factory_manager'], array[]::text[], array['foundry'], array['foundry'], 'app'),
    ('tool_room', 11, 'Tool room', array['owner','admin','production_manager','production','factory_manager','quality'], array[]::text[], array['production'], array['die'], 'app'),
    ('press_operator', 12, 'Press operator', array['owner','admin','production_manager','production','factory_manager'], array['production'], array['production'], array['production'], 'app'),
    ('quality_inspector', 13, 'Quality inspector', array['owner','admin','quality','factory_manager'], array['quality'], array['quality'], array['quality'], 'app'),
    ('ageing_operator', 14, 'Ageing operator', array['owner','admin','production_manager','production','factory_manager'], array[]::text[], array['production'], array['production'], 'app'),
    ('cutting_operator', 15, 'Cutting operator', array['owner','admin','production_manager','production','factory_manager'], array[]::text[], array['production'], array['production'], 'app'),
    ('maintenance', 16, 'Maintenance', array['owner','admin','production_manager','production','factory_manager'], array[]::text[], array['production','factory_management'], array['maintenance','energy'], 'app'),
    ('packaging', 17, 'Packaging', array['owner','admin','production_manager','production','factory_manager','dispatch_manager','dispatch'], array[]::text[], array['packaging'], array['production','inventory'], 'app'),
    ('stores', 18, 'Stores', array['owner','admin','inventory_manager','factory_manager'], array['inventory_manager'], array['billet_inventory','procurement'], array['inventory','procurement'], 'app'),
    ('dispatch', 19, 'Dispatch', array['owner','admin','dispatch_manager','dispatch','factory_manager'], array['dispatch_manager','dispatch'], array['dispatch'], array['customer','inventory'], 'app'),
    ('dealer', 20, 'Dealer', array['dealer_admin','dealer_staff'], array['dealer_admin','dealer_staff'], array[]::text[], array[]::text[], 'portal'),
    ('retail', 21, 'Retail counter', array['owner','admin','inventory_manager','sales_manager','sales','accounts'], array[]::text[], array['sales'], array['inventory','sales'], 'app'),
    ('customer', 22, 'Customer', array[]::text[], array[]::text[], array[]::text[], array[]::text[], 'portal')
$$;

-- ---------------------------------------------------------------- owner/admin assignment of a workspace to a person
create table public.workspace_assignments (
  company_id uuid not null references public.companies(id) on delete cascade,
  user_id uuid not null,
  workspace text not null,
  reason text not null check (length(btrim(reason)) between 5 and 300),
  assigned_by uuid not null,
  assigned_at timestamptz not null default now(),
  primary key (company_id, user_id, workspace),
  foreign key (company_id, user_id) references public.app_users(company_id, id) on delete cascade,
  foreign key (company_id, assigned_by) references public.app_users(company_id, id)
);
alter table public.workspace_assignments enable row level security;
revoke all on public.workspace_assignments from public, anon, authenticated;
create index workspace_assignments_user_idx on public.workspace_assignments(company_id, user_id, assigned_at);

create function private.p13_guard_workspace() returns trigger
language plpgsql set search_path = pg_catalog as $$
begin
  if not exists (select 1 from private.p13_workspaces() w where w.key = new.workspace and w.surface = 'app') then
    raise exception 'Unknown staff workspace %', new.workspace using errcode = '23514';
  end if;
  return new;
end $$;
create trigger a0_p13_workspace_known before insert or update on public.workspace_assignments for each row execute function private.p13_guard_workspace();

-- ---------------------------------------------------------------- §40 the attention read for one workspace
-- Whether the person may decide a payment release of this amount under the configured payment authority (as
-- private.authority_enforce checks it): allowed at the first step, or as the second approver where a rule needs two.
create function private.p13_release_allowed(p_company uuid, p_actor uuid, p_amount numeric, p_requester uuid)
returns boolean language plpgsql stable security definer set search_path = pg_catalog as $$
declare v jsonb;
begin
  v := private.authority_check_step(p_company, 'payment', p_amount, p_actor, p_requester, 1);
  if not coalesce((v ->> 'configured')::boolean, false) then return true; end if;
  if coalesce((v ->> 'allowed')::boolean, false) then return true; end if;
  if not coalesce((v ->> 'requires_second')::boolean, false) then return false; end if;
  return coalesce((private.authority_check_step(p_company, 'payment', p_amount, p_actor, p_requester, 2) ->> 'allowed')::boolean, false);
end $$;

create function private.p13_attention(p_company uuid, p_actor uuid, p_role text, p_workspace text)
returns jsonb language plpgsql stable security definer set search_path = pg_catalog as $$
declare w record; v_money boolean := p_role = any(private.p6_cost_roles()); v_now timestamptz := clock_timestamp(); v_today date := private.business_today();
  v_attention jsonb; v_assigned jsonb; v_blocked jsonb; v_overdue jsonb; v_evidence jsonb; v_approvals jsonb; v_next jsonb;
  n integer; items jsonb; n2 integer; items2 jsonb;
begin
  select * into w from private.p13_workspaces() x where x.key = p_workspace;

  -- What needs attention: the Phase 12 recommendations of this workspace's domains (money kinds only for money roles).
  begin
    with s as (
      select sg.*, c.title, case sg.severity when 'critical' then 1 when 'high' then 2 when 'medium' then 3 else 4 end rank
      from private.p12_signals(p_company) sg join private.p12_catalog() c on c.kind = sg.kind
      where c.domain = any(w.domains) and (not c.money or v_money))
    select count(*), coalesce((select jsonb_agg(jsonb_build_object('title', s2.title || ': ' || s2.subject, 'detail', s2.condition, 'href', s2.href, 'due', null, 'severity', s2.severity)
        order by s2.rank, s2.observed_at desc nulls last, s2.subject) from (select * from s order by rank, observed_at desc nulls last, subject limit 5) s2), '[]'::jsonb)
      into n, items from s;
    v_attention := jsonb_build_object('count', n, 'state', 'ok', 'items', items,
      'href', '/insights/intelligence/recommendations' || coalesce('?domain=' || w.domains[1], ''));
  exception when others then
    v_attention := jsonb_build_object('count', null, 'state', 'unavailable', 'items', '[]'::jsonb, 'href', '/insights/intelligence/recommendations');
  end;

  -- What is assigned to me: my open tasks, earliest due first.
  select count(*), coalesce((select jsonb_agg(jsonb_build_object('title', t2.title, 'detail', replace(t2.status, '_', ' '), 'href', '/tasks/' || t2.id,
      'due', coalesce(t2.workflow_due_at::text, t2.due_date::text), 'severity', t2.priority) order by t2.d nulls last, t2.created_at)
      from (select t.*, coalesce(t.workflow_due_at, t.due_date::timestamptz) d from public.tasks t
        where t.company_id = p_company and t.assigned_to = p_actor and t.status in ('open', 'in_progress') order by d nulls last, t.created_at limit 5) t2), '[]'::jsonb)
    into n, items from public.tasks t where t.company_id = p_company and t.assigned_to = p_actor and t.status in ('open', 'in_progress');
  v_assigned := jsonb_build_object('count', n, 'state', 'ok', 'items', items, 'href', '/tasks');

  -- What is blocked: open operational exceptions owned by this workspace's departments, and open production holds.
  select count(*), coalesce((select jsonb_agg(jsonb_build_object('title', x2.exception_number || ' ' || x2.type_title, 'detail', x2.action_plan, 'href', '/orders/exceptions/' || x2.id,
      'due', x2.due_at::text, 'severity', x2.severity) order by x2.due_at)
      from (select x.*, t.title type_title from public.olo_exceptions x join public.olo_exception_types t on t.code = x.code
        where x.company_id = p_company and x.status in ('open', 'acknowledged') and x.owner_department = any(w.departments) order by x.due_at limit 5) x2), '[]'::jsonb)
    into n, items from public.olo_exceptions x where x.company_id = p_company and x.status in ('open', 'acknowledged') and x.owner_department = any(w.departments);
  if w.departments && array['production', 'factory_management', 'production_planning'] then
    select count(*), coalesce((select jsonb_agg(jsonb_build_object('title', 'Job on hold: ' || coalesce(j.job_number, 'job'), 'detail', h2.reason || ' · resumes when ' || h2.resume_condition,
        'href', '/production/' || h2.production_job_id, 'due', null, 'severity', 'high') order by h2.held_at)
        from (select h.* from public.production_job_holds h where h.company_id = p_company and h.status = 'active' order by h.held_at limit 5) h2
        left join public.production_jobs j on j.id = h2.production_job_id and j.company_id = p_company), '[]'::jsonb)
      into n2, items2 from public.production_job_holds h where h.company_id = p_company and h.status = 'active';
    n := n + n2;
    items := (select coalesce(jsonb_agg(e), '[]'::jsonb) from (select e from jsonb_array_elements(items || items2) e limit 5) z);
  end if;
  v_blocked := jsonb_build_object('count', n, 'state', 'ok', 'items', items, 'href', '/orders/exceptions');

  -- What is overdue: my tasks, and unassigned department tasks of this workspace, past their due time.
  select count(*), coalesce((select jsonb_agg(jsonb_build_object('title', t2.title, 'detail', case when t2.assigned_to is null then 'Unassigned, ' || replace(coalesce(t2.workflow_department, ''), '_', ' ') else 'Assigned to you' end,
      'href', '/tasks/' || t2.id, 'due', t2.d::text, 'severity', t2.priority) order by t2.d)
      from (select t.*, coalesce(t.workflow_due_at, t.due_date::timestamptz) d from public.tasks t
        where t.company_id = p_company and t.status in ('open', 'in_progress')
          and (t.assigned_to = p_actor or (t.assigned_to is null and t.workflow_department = any(w.departments)))
          and coalesce(t.workflow_due_at, (t.due_date + 1)::timestamptz) < v_now order by d limit 5) t2), '[]'::jsonb)
    into n, items from public.tasks t
    where t.company_id = p_company and t.status in ('open', 'in_progress')
      and (t.assigned_to = p_actor or (t.assigned_to is null and t.workflow_department = any(w.departments)))
      and coalesce(t.workflow_due_at, (t.due_date + 1)::timestamptz) < v_now;
  v_overdue := jsonb_build_object('count', n, 'state', 'ok', 'items', items, 'href', '/tasks/database');

  -- What evidence is missing: records whose required evidence was never recorded, by department. Shipment evidence
  -- (load photo, lorry receipt, test certificate, e-way bill) is not proof of delivery, so it does not clear the POD gap.
  n := 0; items := '[]'::jsonb;
  if 'dispatch' = any(w.departments) then
    select count(*), coalesce((select jsonb_agg(jsonb_build_object('title', 'No proof of delivery: ' || coalesce(d2.dispatch_number, 'dispatch'), 'detail', 'Delivered ' || to_char(d2.delivered_at at time zone 'Asia/Kolkata', 'DD Mon'),
        'href', '/dispatches/' || d2.id, 'due', null, 'severity', 'medium') order by d2.delivered_at)
        from (select d.* from public.dispatches d where d.company_id = p_company and d.delivery_status = 'delivered' and d.delivered_at >= v_now - interval '30 days'
          and d.proof_of_delivery_url is null order by d.delivered_at limit 5) d2), '[]'::jsonb)
      into n2, items2 from public.dispatches d where d.company_id = p_company and d.delivery_status = 'delivered' and d.delivered_at >= v_now - interval '30 days'
        and d.proof_of_delivery_url is null;
    n := n + n2; items := items || items2;
  end if;
  if w.departments && array['production', 'factory_management', 'production_planning'] then
    select count(*), coalesce((select jsonb_agg(jsonb_build_object('title', 'No billet input: ' || coalesce(j2.job_number, 'job'), 'detail', 'Completed without issued billet weight, so its recovery is not known',
        'href', '/production/' || j2.id, 'due', null, 'severity', 'medium') order by j2.completed_at)
        from (select j.* from public.production_jobs j where j.company_id = p_company and j.status = 'completed' and j.completed_at >= v_now - interval '30 days'
          and coalesce(j.input_billet_weight, 0) <= 0 order by j.completed_at limit 5) j2), '[]'::jsonb)
      into n2, items2 from public.production_jobs j where j.company_id = p_company and j.status = 'completed' and j.completed_at >= v_now - interval '30 days' and coalesce(j.input_billet_weight, 0) <= 0;
    n := n + n2; items := items || items2;
  end if;
  if 'foundry' = any(w.departments) then
    select count(*), coalesce((select jsonb_agg(jsonb_build_object('title', 'No chemistry test: heat ' || coalesce(b2.heat_number, b2.batch_number), 'detail', 'Cast in the last 7 days without a recorded spectrometer result',
        'href', '/foundry/' || b2.id, 'due', null, 'severity', 'high') order by b2.created_at)
        from (select b.* from public.foundry_batches b where b.company_id = p_company and b.created_at >= v_now - interval '7 days'
          and not exists (select 1 from public.foundry_chemistry_tests c where c.company_id = p_company and c.foundry_batch_id = b.id) order by b.created_at limit 5) b2), '[]'::jsonb)
      into n2, items2 from public.foundry_batches b where b.company_id = p_company and b.created_at >= v_now - interval '7 days'
        and not exists (select 1 from public.foundry_chemistry_tests c where c.company_id = p_company and c.foundry_batch_id = b.id);
    n := n + n2; items := items || items2;
  end if;
  v_evidence := jsonb_build_object('count', n, 'state', 'ok', 'items', (select coalesce(jsonb_agg(e), '[]'::jsonb) from (select e from jsonb_array_elements(items) e limit 5) z), 'href', '/tasks');

  -- What is waiting for my decision: proposals I may decide, and the approvals my role gives.
  -- Quotations and expenses use the approval inbox's own predicate (role defaults, configured authority bands, second
  -- approver), so a decision the person cannot take is never counted; payment releases use the same authority check.
  select (select count(*) from public.proposals pr where pr.company_id = p_company and pr.status = 'open' and p_role = any(pr.decide_roles))
    + case when p_role in ('owner', 'admin', 'sales_manager') then (select count(*) from public.quotes q where q.company_id = p_company and q.deleted_at is null and q.status = 'internal_review'
        and private.approval_role_allowed(p_role, 'quote', q.low_margin_approval_required, q.grand_total)) else 0 end
    + case when p_role in ('owner', 'admin', 'accounts') then (select count(*) from public.expense_ledger e where e.company_id = p_company and e.deleted_at is null and e.approval_status = 'pending_approval'
        and private.approval_role_allowed(p_role, 'expense', null, e.total_amount)) else 0 end
    + case when p_role in ('owner', 'admin') then (select count(*) from public.payment_release_requests r where r.company_id = p_company and r.status = 'requested'
        and r.requested_by is distinct from p_actor and private.p13_release_allowed(p_company, p_actor, r.amount, r.requested_by)) else 0 end
    into n;
  v_approvals := jsonb_build_object('count', n, 'state', 'ok', 'items', '[]'::jsonb,
    'href', case when p_role in ('owner', 'admin', 'sales_manager', 'accounts') then '/tasks/approvals' else '/automation/proposals' end);

  -- The next action: an overdue task first, then a critical or high recommendation, then a decision waiting, then my earliest task.
  v_next := coalesce(v_overdue -> 'items' -> 0,
    (select e from jsonb_array_elements(v_attention -> 'items') e where e ->> 'severity' in ('critical', 'high') limit 1),
    case when n > 0 then jsonb_build_object('title', n || ' decision(s) waiting for you', 'detail', null, 'href', v_approvals ->> 'href', 'due', null, 'severity', 'high') end,
    v_assigned -> 'items' -> 0, v_blocked -> 'items' -> 0, v_evidence -> 'items' -> 0);

  return jsonb_build_object('workspace', p_workspace, 'read_at', v_now, 'restricted', not v_money,
    'attention', v_attention, 'assigned', v_assigned, 'blocked', v_blocked, 'overdue', v_overdue, 'evidence', v_evidence, 'approvals', v_approvals, 'next_action', v_next);
end $$;

-- ---------------------------------------------------------------- §42 the control tower
create function private.p13_metric(p_key text, p_label text, p_area text, p_unit text, p_value numeric, p_status text, p_detail text, p_basis text, p_href text, p_as_of timestamptz)
returns jsonb language sql immutable set search_path = pg_catalog as $$
  select jsonb_build_object('key', p_key, 'label', p_label, 'area', p_area, 'unit', p_unit,
    'state', case
      when p_status = 'restricted' then 'restricted'
      when p_status in ('not_measurable', 'unavailable') then 'unavailable'
      when p_status = 'measured' and p_value is not null then case when p_value = 0 then 'zero' else 'measured' end
      else 'missing' end,
    'value', case when p_status = 'measured' then p_value end, 'detail', p_detail, 'basis', p_basis, 'href', p_href, 'as_of', p_as_of)
$$;

create function private.p13_control_tower(p_company uuid, p_role text)
returns jsonb language plpgsql stable security definer set search_path = pg_catalog as $$
declare v_money boolean := p_role = any(private.p6_cost_roles()); v_today date := private.business_today(); v_month date := date_trunc('month', private.business_today())::date;
  v_now timestamptz := clock_timestamp(); m jsonb := '[]'::jsonb; k jsonb; kd jsonb; x jsonb; v numeric; v2 numeric; n integer;
  i1 integer; i2 integer; i3 integer; i4 integer;
  restricted constant text := 'Shown to owner, admin and accounts.';
begin
  -- Production figures: one KPI definition (private.kpi_values, the same source as /insights/kpis and the command center).
  begin
    kd := private.kpi_values(p_company, v_today, v_today, false);
    k := private.kpi_values(p_company, v_month, v_today, false);
  exception when others then kd := null; k := null;
  end;

  m := m || private.p13_metric('todays_production', 'Today''s production', 'production', 'kg', (kd -> 'production_completed_kg' ->> 'value')::numeric,
    coalesce(kd -> 'production_completed_kg' ->> 'status', 'unavailable'), 'Actual kg of jobs completed today', 'private.kpi_values: production_completed_kg', '/production/database', v_now);

  v := (k -> 'production_planned_kg' ->> 'value')::numeric; v2 := (k -> 'production_completed_kg' ->> 'value')::numeric;
  m := m || private.p13_metric('planned_vs_actual', 'Planned versus actual (month)', 'production', '%', round(v2 * 100 / nullif(v, 0), 1),
    case when k is null then 'unavailable' when coalesce(v, 0) > 0 and v2 is not null then 'measured' else 'not_captured' end,
    case when k is null then null when coalesce(v, 0) > 0 then round(coalesce(v2, 0)) || ' of ' || round(v) || ' kg planned this month' else 'No job is planned this month' end,
    'Completed kg ÷ planned kg of jobs planned this month', '/production/schedule', v_now);

  -- Live press status: a press is broken down (open breakdown), stopped (open stop), running (a job in progress) or idle.
  begin
    select count(*), count(*) filter (where st = 'running'), count(*) filter (where st = 'breakdown'), count(*) filter (where st = 'stopped'), count(*) filter (where st = 'idle')
      into n, i1, i2, i3, i4
    from (select mc.id, case
        when exists (select 1 from public.breakdown_logs b where b.company_id = p_company and b.machine_ref_id = mc.id and b.status in ('open', 'in_progress')) then 'breakdown'
        when exists (select 1 from public.press_stops ps where ps.company_id = p_company and ps.machine_id = mc.id and ps.ends_at is null) then 'stopped'
        when exists (select 1 from public.production_jobs j where j.company_id = p_company and j.machine_id = mc.id and j.status = 'in_progress') then 'running'
        else 'idle' end st
      from public.machines mc where mc.company_id = p_company and mc.is_active and mc.machine_type ilike '%press%') z;
    m := m || private.p13_metric('machine_status', 'Presses running now', 'production', 'count', i1, case when n > 0 then 'measured' else 'not_captured' end,
      case when n > 0 then i1 || ' running, ' || i4 || ' idle, ' || i3 || ' stopped, ' || i2 || ' broken down of ' || n || ' active presses' else 'No active press is registered' end,
      'Open breakdown, open stop, job in progress, else idle, read now', '/production/wall', v_now);
    m := m || private.p13_metric('press_utilization', 'Press utilisation now', 'production', '%', round(i1 * 100.0 / nullif(n, 0), 1), case when n > 0 then 'measured' else 'not_captured' end,
      case when n > 0 then i1 || ' of ' || n || ' active presses have a job in progress' else 'No active press is registered' end,
      'Presses running ÷ active presses, read now (not time-weighted)', '/production/wall', v_now);
  exception when others then
    m := m || private.p13_metric('machine_status', 'Presses running now', 'production', 'count', null, 'unavailable', null, 'Press status could not be read', '/production/wall', v_now)
           || private.p13_metric('press_utilization', 'Press utilisation now', 'production', '%', null, 'unavailable', null, 'Press status could not be read', '/production/wall', v_now);
  end;

  m := m || private.p13_metric('oee', 'Overall equipment effectiveness (month)', 'production', '%', (k -> 'oee' ->> 'value')::numeric, coalesce(k -> 'oee' ->> 'status', 'unavailable'),
    k -> 'oee' ->> 'note', 'private.kpi_values: oee = availability × performance × quality', '/insights/kpis', v_now);
  m := m || private.p13_metric('recovery', 'Recovery (month)', 'production', '%', (k -> 'recovery' ->> 'value')::numeric, coalesce(k -> 'recovery' ->> 'status', 'unavailable'),
    coalesce(k -> 'recovery' ->> 'note', (k -> 'recovery' ->> 'jobs') || ' completed job(s)'), 'private.kpi_values: (output − QC-rejected) ÷ billet input', '/insights/kpis', v_now);

  -- Metal reconciliation: the Phase 10 integrity scan (negative balances, ledger drift, over-allocation, weight outside tolerance...).
  begin
    select count(*), count(*) filter (where i.severity in ('critical', 'high')) into n, v from private.p10_integrity(p_company) i;
    m := m || private.p13_metric('metal_reconciliation', 'Stock and metal discrepancies', 'inventory', 'count', n, 'measured',
      case when n > 0 then v || ' high or critical' else 'Ledgers, balances and weights agree' end, 'private.p10_integrity scan, read now', '/inventory/authority/integrity', v_now);
  exception when others then
    m := m || private.p13_metric('metal_reconciliation', 'Stock and metal discrepancies', 'inventory', 'count', null, 'unavailable', null, 'The integrity scan could not be read', '/inventory/authority/integrity', v_now);
  end;

  select (select count(*) from public.production_job_holds h where h.company_id = p_company and h.status = 'active'),
    (select count(*) from public.breakdown_logs b where b.company_id = p_company and b.status in ('open', 'in_progress')),
    (select count(*) from public.press_stops ps where ps.company_id = p_company and ps.ends_at is null) into i1, i2, i3;
  m := m || private.p13_metric('bottlenecks', 'Production bottlenecks', 'production', 'count', i1 + i2 + i3, 'measured',
    i1 || ' job(s) on hold, ' || i2 || ' breakdown(s), ' || i3 || ' open press stop(s)', 'Open job holds, breakdowns and press stops, read now', '/production', v_now);

  -- Orders at risk and shortages: the Phase 12 detectors (the same rules as /insights/intelligence/recommendations).
  begin
    select count(*) filter (where sg.kind = 'orders_likely_delayed'), count(*) filter (where sg.kind = 'material_shortages') into n, v from private.p12_signals(p_company) sg;
    m := m || private.p13_metric('orders_at_risk', 'Orders at risk', 'sales', 'count', n, 'measured', 'Not dispatched and due within the delay horizon, or already late',
      'private.p12_signals: orders_likely_delayed', '/orders/at-risk', v_now);
    m := m || private.p13_metric('material_shortages', 'Material shortages', 'inventory', 'count', v, 'measured', 'Items whose free stock does not cover open requirements',
      'private.p12_signals: material_shortages', '/inventory/reorder', v_now);
  exception when others then
    m := m || private.p13_metric('orders_at_risk', 'Orders at risk', 'sales', 'count', null, 'unavailable', null, 'The detectors could not be read', '/orders/at-risk', v_now)
           || private.p13_metric('material_shortages', 'Material shortages', 'inventory', 'count', null, 'unavailable', null, 'The detectors could not be read', '/inventory/reorder', v_now);
  end;

  select (select count(*) from public.profile_stock_batches b where b.company_id = p_company and b.qc_status = 'on_hold' and b.status = 'available'),
    (select count(*) from public.quality_material_restrictions q where q.company_id = p_company and q.lifted_at is null) into i1, i2;
  m := m || private.p13_metric('quality_holds', 'Quality holds', 'quality', 'count', i1 + i2, 'measured',
    i1 || ' finished bundle(s) on hold, ' || i2 || ' open material restriction(s)', 'On-hold stock and open restrictions, read now', '/quality/release', v_now);

  select count(*), count(*) filter (where d.die_status in ('approved', 'active') and not exists (select 1 from public.die_availability_windows aw
      where aw.company_id = p_company and aw.die_id = d.id and aw.status = 'open' and aw.starts_on <= v_today)) into n, v
    from public.dies d where d.company_id = p_company and d.deleted_at is null and d.die_status not in ('retired', 'scrapped', 'dead', 'inactive');
  m := m || private.p13_metric('die_availability', 'Die availability', 'die', '%', round(v * 100 / nullif(n, 0), 1), case when n > 0 then 'measured' else 'not_captured' end,
    case when n > 0 then v || ' of ' || n || ' dies in service are approved and not away' else 'No die in service is registered' end,
    'Approved or active dies without an open unavailability window ÷ dies in service', '/dies', v_now);

  select count(*), coalesce(sum(d.total_weight_kg), 0) into n, v from public.dispatches d
    where d.company_id = p_company and d.delivery_status = 'pending' and d.dispatch_date <= v_today;
  m := m || private.p13_metric('dispatch_readiness', 'Loads due and not dispatched', 'dispatch', 'count', n, 'measured',
    round(v) || ' kg on loads dated today or earlier still pending', 'Pending dispatches dated today or earlier, read now', '/dispatches/ready', v_now);

  -- Money: owner, admin and accounts only.
  if not v_money then
    m := m || private.p13_metric('order_profitability', 'Order profitability (month)', 'finance', '%', null, 'restricted', restricted, 'private.p11_profit by order', '/insights/costing/profit/by', v_now)
           || private.p13_metric('metal_exposure', 'Metal exposure', 'finance', 'kg', null, 'restricted', restricted, 'private.fs4_metal_exposure', '/insights/metal-exposure', v_now)
           || private.p13_metric('receivables', 'Receivables outstanding', 'finance', 'INR', null, 'restricted', restricted, 'private.kpi_values', '/payments/collections', v_now)
           || private.p13_metric('cash_flow', 'Lowest cash balance (13 weeks)', 'finance', 'INR', null, 'restricted', restricted, 'private.ap9_cash_forecast', '/payments/cash-forecast', v_now);
  else
    begin
      select sum(f.revenue), sum(f.net), sum(f.jobs), sum(f.unevidenced_jobs) into v, v2, n, i1 from private.p11_profit(p_company, 'order', v_month, v_today) f;
      m := m || private.p13_metric('order_profitability', 'Order profitability (month)', 'finance', '%', round(v2 * 100 / nullif(v, 0), 1), case when coalesce(v, 0) > 0 then 'measured' else 'not_captured' end,
        case when coalesce(v, 0) > 0 then 'Net ' || round(v2) || ' on revenue ' || round(v) || ' over ' || n || ' job(s)' || case when i1 > 0 then '; ' || i1 || ' job(s) without cost evidence' else '' end
          else 'No costed job completed this month' end, 'private.p11_profit by order: net ÷ revenue of jobs completed this month', '/insights/costing/profit/by', v_now);
    exception when others then
      m := m || private.p13_metric('order_profitability', 'Order profitability (month)', 'finance', '%', null, 'unavailable', null, 'Job costing could not be read', '/insights/costing/profit/by', v_now);
    end;
    begin
      x := private.fs4_metal_exposure(p_company);
      m := m || private.p13_metric('metal_exposure', 'Metal exposure', 'finance', 'kg', abs((x ->> 'net_kg')::numeric), case when x ? 'net_kg' then 'measured' else 'not_captured' end,
        (x ->> 'direction') || case when (x ->> 'over_limit')::boolean then ', over the ' || (x ->> 'limit_kg') || ' kg limit' else '' end,
        'Sold open kg − booked − billet stock − on order', '/insights/metal-exposure', v_now);
    exception when others then
      m := m || private.p13_metric('metal_exposure', 'Metal exposure', 'finance', 'kg', null, 'unavailable', null, 'The metal position could not be read', '/insights/metal-exposure', v_now);
    end;
    begin
      k := private.kpi_values(p_company, v_month, v_today, true);
      m := m || private.p13_metric('receivables', 'Receivables outstanding', 'finance', 'INR', (k -> 'receivables_outstanding' ->> 'value')::numeric, coalesce(k -> 'receivables_outstanding' ->> 'status', 'unavailable'),
        'Overdue ' || coalesce(round((k -> 'receivables_overdue' ->> 'value')::numeric)::text, 'unknown'), 'private.kpi_values: open invoice balances', '/payments/collections', v_now);
    exception when others then
      m := m || private.p13_metric('receivables', 'Receivables outstanding', 'finance', 'INR', null, 'unavailable', null, 'Receivables could not be read', '/payments/collections', v_now);
    end;
    begin
      x := private.ap9_cash_forecast(p_company, 13);
      select min((w ->> 'closing')::numeric) into v from jsonb_array_elements(coalesce(x -> 'weeks', '[]'::jsonb)) w where w ? 'closing';
      m := m || private.p13_metric('cash_flow', 'Lowest cash balance (13 weeks)', 'finance', 'INR', v, case when v is not null then 'measured' else 'not_captured' end,
        case when v is null then 'No verified bank balance is recorded, so no balance can be forecast'
          when x ->> 'first_week_below_minimum' is not null then 'Below the minimum from the week of ' || (x ->> 'first_week_below_minimum') else 'Stays above the minimum balance' end,
        'Verified bank balance plus forecast receipts less payables, by week', '/payments/cash-forecast', v_now);
    exception when others then
      m := m || private.p13_metric('cash_flow', 'Lowest cash balance (13 weeks)', 'finance', 'INR', null, 'unavailable', null, 'The cash forecast could not be read', '/payments/cash-forecast', v_now);
    end;
  end if;

  select (select count(*) from public.proposals pr where pr.company_id = p_company and pr.status = 'open'),
    (select count(*) from public.quotes q where q.company_id = p_company and q.deleted_at is null and q.status = 'internal_review'),
    (select count(*) from public.expense_ledger e where e.company_id = p_company and e.approval_status = 'pending_approval'),
    (select count(*) from public.payment_release_requests pr where pr.company_id = p_company and pr.status = 'requested') into i1, i2, i3, i4;
  m := m || private.p13_metric('pending_approvals', 'Pending approvals', 'management', 'count', i1 + i2 + i3 + i4, 'measured',
    i2 || ' quotation(s), ' || i3 || ' expense(s), ' || i4 || ' payment release(s), ' || i1 || ' proposal(s)', 'Waiting decisions, read now', '/tasks/approvals', v_now);

  select count(*), count(*) filter (where x.severity = 'critical') into n, v from public.olo_exceptions x
    where x.company_id = p_company and x.status in ('open', 'acknowledged') and x.severity in ('critical', 'high');
  m := m || private.p13_metric('major_exceptions', 'Major operational exceptions', 'management', 'count', n, 'measured', v || ' critical', 'Open critical and high exceptions, read now', '/orders/exceptions', v_now);

  return jsonb_build_object('read_at', v_now, 'metrics', m, 'restricted', not v_money);
end $$;

-- ---------------------------------------------------------------- the gateway
create function public.workspace_command(p_command text, p_payload jsonb default '{}'::jsonb)
returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare a jsonb; company uuid; actor uuid; v_role text; p jsonb := coalesce(p_payload, '{}'::jsonb); v_key text; v_user uuid; v_reason text; v_assigned text[];
  v_page integer := greatest(1, least(1000, coalesce(nullif(p ->> 'page', '')::integer, 1))); v_search text := nullif(btrim(coalesce(p ->> 'search', '')), ''); v_rows jsonb; v_total integer;
begin
  if p_command in ('mine', 'attention') then a := private.olo_actor(private.olo_reader_roles());
  elsif p_command = 'control_tower' then a := private.olo_actor(array['owner', 'admin', 'factory_manager']);
  elsif p_command in ('assignments', 'assign', 'unassign') then a := private.olo_actor(array['owner', 'admin']);
  else raise exception 'Unknown workspace command %', p_command using errcode = '22023';
  end if;
  company := (a ->> 'company')::uuid; actor := (a ->> 'actor')::uuid; v_role := a ->> 'role';

  if p_command = 'mine' then
    select coalesce(array_agg(wa.workspace order by wa.assigned_at, wa.workspace), '{}') into v_assigned from public.workspace_assignments wa
      join private.p13_workspaces() w on w.key = wa.workspace where wa.company_id = company and wa.user_id = actor and v_role = any(w.roles);
    return jsonb_build_object('role', v_role, 'assigned', to_jsonb(v_assigned),
      'default', coalesce(v_assigned[1], (select w.key from private.p13_workspaces() w where v_role = any(w.default_for) order by w.seq limit 1)));

  elsif p_command = 'attention' then
    v_key := p ->> 'workspace';
    if not exists (select 1 from private.p13_workspaces() w where w.key = v_key and w.surface = 'app') then raise exception 'Unknown workspace' using errcode = '22023'; end if;
    if not exists (select 1 from private.p13_workspaces() w where w.key = v_key and v_role = any(w.roles)) then raise exception 'This workspace is not open to your role' using errcode = '42501'; end if;
    return private.p13_attention(company, actor, v_role, v_key);

  elsif p_command = 'control_tower' then
    return private.p13_control_tower(company, v_role);

  elsif p_command = 'assignments' then
    with u as (
      select au.id, au.full_name, au.role, au.department,
        coalesce((select jsonb_agg(wa.workspace order by wa.assigned_at, wa.workspace) from public.workspace_assignments wa where wa.company_id = company and wa.user_id = au.id), '[]'::jsonb) ws
      from public.app_users au where au.company_id = company and au.is_active and au.dealer_id is null
        and (v_search is null or au.full_name ilike '%' || replace(replace(v_search, '%', ''), '_', '') || '%' or au.role ilike '%' || replace(replace(v_search, '%', ''), '_', '') || '%')
    ), c as (select u.*, count(*) over () total from u order by u.full_name nulls last, u.id offset (v_page - 1) * 10 limit 10)
    select coalesce(jsonb_agg(jsonb_build_object('user_id', c.id, 'full_name', c.full_name, 'role', c.role, 'department', c.department, 'workspaces', c.ws) order by c.full_name nulls last, c.id), '[]'::jsonb),
      coalesce(max(c.total), 0) into v_rows, v_total from c;
    return jsonb_build_object('rows', v_rows, 'total', v_total, 'page', v_page);

  else
    v_key := p ->> 'workspace'; v_reason := btrim(coalesce(p ->> 'reason', ''));
    begin v_user := (p ->> 'user_id')::uuid; exception when others then raise exception 'Choose a person' using errcode = '22023'; end;
    if length(v_reason) not between 5 and 300 then raise exception 'Give a reason of 5 to 300 characters' using errcode = '22023'; end if;
    if not exists (select 1 from private.p13_workspaces() w where w.key = v_key and w.surface = 'app') then raise exception 'Unknown staff workspace' using errcode = '22023'; end if;
    if p_command = 'assign' then
      if not exists (select 1 from public.app_users au join private.p13_workspaces() w on w.key = v_key
          where au.company_id = company and au.id = v_user and au.is_active and au.dealer_id is null and au.role = any(w.roles)) then
        raise exception 'This person''s role cannot open that workspace; change the role first' using errcode = '23514';
      end if;
      insert into public.workspace_assignments(company_id, user_id, workspace, reason, assigned_by) values (company, v_user, v_key, v_reason, actor)
        on conflict (company_id, user_id, workspace) do nothing;
    else
      delete from public.workspace_assignments where company_id = company and user_id = v_user and workspace = v_key;
      if not found then raise exception 'That workspace is not assigned to this person' using errcode = 'P0002'; end if;
    end if;
    insert into public.audit_logs(company_id, actor_id, action, entity_type, entity_id, metadata_json)
      values (company, actor, 'workspace.' || p_command, 'app_users', v_user, jsonb_build_object('workspace', v_key, 'reason', v_reason));
    return jsonb_build_object('user_id', v_user, 'workspace', v_key, 'assigned', p_command = 'assign');
  end if;
end $$;
revoke all on function public.workspace_command(text, jsonb) from public, anon;
grant execute on function public.workspace_command(text, jsonb) to authenticated;
revoke all on function private.p13_release_allowed(uuid, uuid, numeric, uuid), private.p13_workspaces(), private.p13_guard_workspace(), private.p13_attention(uuid, uuid, text, text),
  private.p13_metric(text, text, text, text, numeric, text, text, text, text, timestamptz), private.p13_control_tower(uuid, text) from public, anon, authenticated;

comment on table public.workspace_assignments is 'Phase 13 §41: the staff workspace(s) the owner or admin assigned to a person; adds no permission.';

commit;
