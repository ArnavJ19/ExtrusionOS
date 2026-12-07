-- FABLE_SUGGESTIONS workstream "Shop floor operation and safety" (FS-33, FS-34, FS-35, FS-59, FS-60, FS-87).
--
-- * FS-33 shop-floor mode: an operator PIN and badge code per employee, so a shared floor tablet signed in once can
--   record who did each floor entry. A verified PIN gives a 15-minute operator token; five wrong PINs lock the PIN
--   for five minutes. Floor entries made through this gateway carry the operator as well as the signed-in account.
-- * FS-34 offline: help calls, incident reports and daily checklists can be queued on the phone and are sent once
--   through public.ap_offline (now allow-listed for them). Conflicts from every employee's queue are listed to
--   supervisors, so a refused entry is never dropped silently.
-- * FS-35 bilingual: a per-person "show both languages" choice next to the existing floor language.
-- * FS-59 help call: four departments (maintenance, die shop, quality, material). The department's people are
--   notified (named people from the routing list, otherwise the department roles); acknowledge and resolve are
--   timestamped and reported as response and resolution time by department.
-- * FS-60 safety: incident and near-miss reports with photo, investigation with root cause, corrective actions as
--   tasks in the existing task engine, closure only when every action is done; permits to work (hot work, confined
--   space, work at height, electrical isolation) with issue by a supervisor other than the requester, sign-on by the
--   performer and sign-off; daily furnace / press / area checklists (a failed item raises a task and an alert); a PPE
--   issue register; days since the last recordable incident for the wall screen.
-- * FS-87 photo and voice: a private floor-media bucket (images and short audio, 5 MB) and a media register linked
--   to help calls, incidents, permits, checklists, breakdowns and NCRs.
--
-- Additive only. Every table carries company_id with RLS enabled and no direct grants; reads and writes go through
-- public.ap_floor, which takes the company and the actor from the session. Messages meant for people start 'AP: '.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '120s';

-- ---------------------------------------------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------------------------------------------
create table if not exists public.floor_operator_pins (
  user_id uuid primary key references auth.users(id) on delete cascade,
  company_id uuid not null references public.companies(id) on delete cascade,
  pin_hash text,
  badge_code text check (badge_code is null or badge_code ~ '^OP-[A-Z0-9]{10}$'),
  failed_count integer not null default 0 check (failed_count >= 0),
  locked_until timestamptz,
  pin_set_at timestamptz,
  badge_issued_by uuid references auth.users(id),
  badge_issued_at timestamptz,
  updated_at timestamptz not null default now()
);
create unique index if not exists floor_operator_pins_badge_unique on public.floor_operator_pins(company_id, badge_code) where badge_code is not null;

create table if not exists public.floor_operator_tokens (
  token uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  device_actor_id uuid not null references auth.users(id),
  operator_id uuid not null references auth.users(id),
  method text not null check (method in ('pin', 'badge')),
  issued_at timestamptz not null default now(),
  expires_at timestamptz not null,
  ended_at timestamptz
);
create index if not exists floor_operator_tokens_device_idx on public.floor_operator_tokens(company_id, device_actor_id, issued_at desc);

create table if not exists public.floor_help_routes (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  department text not null check (department in ('maintenance', 'die_shop', 'quality', 'material')),
  user_id uuid not null references auth.users(id) on delete cascade,
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  constraint floor_help_routes_unique unique (company_id, department, user_id)
);

create table if not exists public.floor_help_calls (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  call_number text not null,
  request_id uuid not null,
  department text not null check (department in ('maintenance', 'die_shop', 'quality', 'material')),
  station text not null check (station in ('press', 'saw', 'ageing', 'qc_bench', 'packing', 'gate', 'furnace', 'stores')),
  machine_id uuid references public.machines(id),
  note text check (note is null or length(note) <= 300),
  status text not null default 'open' check (status in ('open', 'acknowledged', 'resolved', 'cancelled')),
  raised_by uuid not null references auth.users(id),
  operator_id uuid references auth.users(id),
  raised_at timestamptz not null default now(),
  acknowledged_by uuid references auth.users(id),
  acknowledged_at timestamptz,
  resolved_by uuid references auth.users(id),
  resolved_at timestamptz,
  resolution text check (resolution is null or length(resolution) between 3 and 300),
  cancelled_by uuid references auth.users(id),
  cancelled_at timestamptz,
  cancel_reason text check (cancel_reason is null or length(cancel_reason) between 5 and 300),
  constraint floor_help_calls_number_unique unique (company_id, call_number),
  constraint floor_help_calls_request_unique unique (company_id, request_id),
  constraint floor_help_calls_ack_order check (acknowledged_at is null or acknowledged_at >= raised_at),
  constraint floor_help_calls_resolve_order check (resolved_at is null or (acknowledged_at is not null and resolved_at >= acknowledged_at)),
  constraint floor_help_calls_resolved check (status <> 'resolved' or (resolved_at is not null and resolution is not null)),
  constraint floor_help_calls_cancelled check (status <> 'cancelled' or (cancelled_at is not null and cancel_reason is not null))
);
-- One live call per department per press (or per station when no press is named): a second press of the button
-- returns the call that is already waiting instead of paging people twice.
create unique index if not exists floor_help_calls_one_live on public.floor_help_calls(company_id, department, station, coalesce(machine_id, '00000000-0000-0000-0000-000000000000'::uuid))
  where status in ('open', 'acknowledged');
create index if not exists floor_help_calls_company_status_idx on public.floor_help_calls(company_id, status, raised_at desc);
create index if not exists floor_help_calls_machine_idx on public.floor_help_calls(machine_id);

create table if not exists public.safety_incidents (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  incident_number text not null,
  request_id uuid not null,
  kind text not null check (kind in ('near_miss', 'first_aid', 'injury', 'property_damage', 'fire', 'environment')),
  severity text not null check (severity in ('low', 'medium', 'high', 'critical')),
  occurred_at timestamptz not null,
  area text not null check (length(area) between 2 and 80),
  machine_id uuid references public.machines(id),
  description text not null check (length(description) between 10 and 1000),
  immediate_action text check (immediate_action is null or length(immediate_action) <= 600),
  injured_person text check (injured_person is null or length(injured_person) between 2 and 80),
  lost_time boolean not null default false,
  status text not null default 'reported' check (status in ('reported', 'investigating', 'action_open', 'closed')),
  reported_by uuid not null references auth.users(id),
  operator_id uuid references auth.users(id),
  reported_at timestamptz not null default now(),
  root_cause_category text check (root_cause_category is null or root_cause_category in ('unsafe_act', 'unsafe_condition', 'equipment_failure', 'procedure_gap', 'training_gap', 'ppe', 'other')),
  root_cause text check (root_cause is null or length(root_cause) between 10 and 1000),
  investigated_by uuid references auth.users(id),
  investigated_at timestamptz,
  closed_by uuid references auth.users(id),
  closed_at timestamptz,
  closure_note text check (closure_note is null or length(closure_note) between 10 and 600),
  updated_at timestamptz not null default now(),
  constraint safety_incidents_number_unique unique (company_id, incident_number),
  constraint safety_incidents_request_unique unique (company_id, request_id),
  constraint safety_incidents_injury_person check (kind not in ('first_aid', 'injury') or injured_person is not null),
  constraint safety_incidents_closed check (status <> 'closed' or (root_cause is not null and closure_note is not null and closed_at is not null))
);
create index if not exists safety_incidents_company_status_idx on public.safety_incidents(company_id, status, occurred_at desc);
create index if not exists safety_incidents_company_kind_idx on public.safety_incidents(company_id, kind, occurred_at desc);
create index if not exists safety_incidents_machine_idx on public.safety_incidents(machine_id);

create table if not exists public.safety_permits (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  permit_number text not null,
  permit_type text not null check (permit_type in ('hot_work', 'confined_space', 'work_at_height', 'electrical_isolation')),
  area text not null check (length(area) between 2 and 80),
  machine_id uuid references public.machines(id),
  work_description text not null check (length(work_description) between 10 and 600),
  workers text[] not null check (cardinality(workers) between 1 and 10),
  precautions jsonb not null default '{}'::jsonb,
  isolation_points text check (isolation_points is null or length(isolation_points) between 3 and 300),
  gas_test text check (gas_test is null or length(gas_test) between 3 and 120),
  valid_from timestamptz not null,
  valid_until timestamptz not null,
  status text not null default 'requested' check (status in ('requested', 'issued', 'active', 'closed', 'cancelled')),
  requested_by uuid not null references auth.users(id),
  requested_at timestamptz not null default now(),
  issued_by uuid references auth.users(id),
  issued_at timestamptz,
  accepted_by uuid references auth.users(id),
  accepted_at timestamptz,
  closed_by uuid references auth.users(id),
  closed_at timestamptz,
  close_note text check (close_note is null or length(close_note) between 5 and 300),
  cancelled_by uuid references auth.users(id),
  cancelled_at timestamptz,
  cancel_reason text check (cancel_reason is null or length(cancel_reason) between 5 and 300),
  updated_at timestamptz not null default now(),
  constraint safety_permits_number_unique unique (company_id, permit_number),
  constraint safety_permits_window check (valid_until > valid_from and valid_until <= valid_from + interval '12 hours'),
  constraint safety_permits_issuer_not_requester check (issued_by is null or issued_by <> requested_by),
  constraint safety_permits_electrical check (permit_type <> 'electrical_isolation' or isolation_points is not null),
  constraint safety_permits_confined check (permit_type <> 'confined_space' or gas_test is not null)
);
create index if not exists safety_permits_company_status_idx on public.safety_permits(company_id, status, valid_from desc);
create index if not exists safety_permits_machine_idx on public.safety_permits(machine_id);

create table if not exists public.safety_checklist_templates (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  code text not null check (code ~ '^[a-z0-9_]{2,48}$'),
  area_kind text not null check (area_kind in ('furnace', 'press', 'general')),
  title text not null check (length(title) between 3 and 80),
  title_hi text check (title_hi is null or length(title_hi) between 2 and 120),
  items jsonb not null check (jsonb_typeof(items) = 'array' and jsonb_array_length(items) between 1 and 20),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  constraint safety_checklist_templates_unique unique (company_id, code)
);

create table if not exists public.safety_checklist_runs (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  request_id uuid not null,
  template_id uuid not null references public.safety_checklist_templates(id),
  run_date date not null,
  machine_id uuid references public.machines(id),
  answers jsonb not null,
  notes jsonb not null default '{}'::jsonb,
  failed_count integer not null default 0 check (failed_count >= 0),
  done_by uuid not null references auth.users(id),
  operator_id uuid references auth.users(id),
  done_at timestamptz not null default now(),
  task_id uuid references public.tasks(id),
  constraint safety_checklist_runs_request_unique unique (company_id, request_id)
);
create unique index if not exists safety_checklist_runs_one_per_day on public.safety_checklist_runs(company_id, template_id, run_date, coalesce(machine_id, '00000000-0000-0000-0000-000000000000'::uuid));
create index if not exists safety_checklist_runs_company_date_idx on public.safety_checklist_runs(company_id, run_date desc);
create index if not exists safety_checklist_runs_template_idx on public.safety_checklist_runs(template_id);
create index if not exists safety_checklist_runs_machine_idx on public.safety_checklist_runs(machine_id);
create index if not exists safety_checklist_runs_task_idx on public.safety_checklist_runs(task_id);

create table if not exists public.ppe_issues (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  employee_user_id uuid references auth.users(id),
  employee_name text not null check (length(employee_name) between 2 and 80),
  item text not null check (item in ('safety_shoes', 'helmet', 'heat_gloves', 'cut_gloves', 'aluminised_apron', 'face_shield', 'goggles', 'ear_protection', 'respirator', 'high_vis_vest', 'other')),
  item_detail text check (item_detail is null or length(item_detail) between 2 and 80),
  size text check (size is null or length(size) between 1 and 12),
  quantity integer not null check (quantity between 1 and 20),
  issued_on date not null,
  replace_by date,
  issued_by uuid not null references auth.users(id),
  note text check (note is null or length(note) <= 300),
  returned_on date,
  return_condition text check (return_condition is null or return_condition in ('worn_out', 'damaged', 'lost', 'left_company')),
  created_at timestamptz not null default now(),
  constraint ppe_issues_other_detail check (item <> 'other' or item_detail is not null),
  constraint ppe_issues_replace_after check (replace_by is null or replace_by > issued_on),
  constraint ppe_issues_return check ((returned_on is null) = (return_condition is null))
);
create index if not exists ppe_issues_company_idx on public.ppe_issues(company_id, issued_on desc);
create index if not exists ppe_issues_employee_idx on public.ppe_issues(employee_user_id);

create table if not exists public.floor_media (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  parent_kind text not null check (parent_kind in ('help_call', 'safety_incident', 'safety_permit', 'checklist_run', 'breakdown', 'ncr')),
  parent_id uuid not null,
  kind text not null check (kind in ('photo', 'voice')),
  storage_path text not null check (length(storage_path) between 20 and 400),
  mime_type text not null check (mime_type in ('image/jpeg', 'image/png', 'image/webp', 'audio/webm', 'audio/ogg', 'audio/mp4', 'audio/mpeg')),
  size_bytes bigint not null check (size_bytes between 1 and 5242880),
  duration_seconds integer check (duration_seconds is null or duration_seconds between 1 and 120),
  uploaded_by uuid not null references auth.users(id),
  created_at timestamptz not null default clock_timestamp(),
  constraint floor_media_path_unique unique (company_id, storage_path),
  constraint floor_media_kind_mime check ((kind = 'photo') = (mime_type like 'image/%'))
);
create index if not exists floor_media_parent_idx on public.floor_media(company_id, parent_kind, parent_id, created_at);

alter table public.user_language_preferences add column if not exists bilingual boolean not null default false;

do $$
declare t text;
begin
  foreach t in array array['floor_operator_pins', 'floor_operator_tokens', 'floor_help_routes', 'floor_help_calls', 'safety_incidents', 'safety_permits',
    'safety_checklist_templates', 'safety_checklist_runs', 'ppe_issues', 'floor_media'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated', t);
  end loop;
end $$;

-- ---------------------------------------------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------------------------------------------
create or replace function private.fsf_page(p jsonb)
returns integer language plpgsql immutable set search_path = public, private as $$
declare v text := p ->> 'page';
begin
  if v is null then return 1; end if;
  if v !~ '^[0-9]{1,6}$' or v::integer < 1 then raise exception 'AP: Invalid page.'; end if;
  return v::integer;
end;
$$;

create or replace function private.fsf_ts(p jsonb, p_key text, p_label text, p_required boolean default true)
returns timestamptz language plpgsql stable set search_path = public, private as $$
declare v text := nullif(btrim(coalesce(p ->> p_key, '')), '');
begin
  if v is null then
    if p_required then raise exception 'AP: % is required.', p_label; end if;
    return null;
  end if;
  begin
    return v::timestamptz;
  exception when others then
    raise exception 'AP: % is not a valid date and time.', p_label;
  end;
end;
$$;

create or replace function private.fsf_bool(p jsonb, p_key text, p_default boolean default false)
returns boolean language plpgsql immutable set search_path = public, private as $$
begin
  if p -> p_key is null or jsonb_typeof(p -> p_key) = 'null' then return p_default; end if;
  if jsonb_typeof(p -> p_key) <> 'boolean' then raise exception 'AP: Invalid request.'; end if;
  return (p ->> p_key)::boolean;
end;
$$;

create or replace function private.fsf_name(p_user uuid)
returns text language sql stable security definer set search_path = public, private as $$
  select coalesce(nullif(btrim(u.full_name), ''), u.email, 'Employee') from public.app_users u where u.id = p_user
$$;

-- People who answer each department's help call when no named person is routed.
create or replace function private.fsf_dept_roles(p_department text)
returns text[] language sql immutable set search_path = public, private as $$
  select case p_department
    when 'maintenance' then array['factory_manager', 'production_manager']
    when 'die_shop' then array['production_manager', 'factory_manager']
    when 'quality' then array['quality']
    when 'material' then array['inventory_manager']
    else array[]::text[] end
$$;

create or replace function private.fsf_machine(p_company uuid, p jsonb, p_key text default 'machine_id', p_required boolean default false)
returns uuid language plpgsql stable security definer set search_path = public, private as $$
declare v uuid := private.ap_uuid(p, p_key, p_required);
begin
  if v is not null and not exists (select 1 from public.machines m where m.id = v and m.company_id = p_company) then
    raise exception 'AP: This machine was not found.';
  end if;
  return v;
end;
$$;

-- The operator behind a floor entry: the PIN-verified person on a shared tablet, otherwise the signed-in employee.
-- The token is refused once it has ended, expired, or when another signed-in account presents it.
create or replace function private.fsf_operator(p_company uuid, p_actor uuid, p jsonb)
returns uuid language plpgsql volatile security definer set search_path = public, private as $$
declare v_token uuid := private.ap_uuid(p, 'operator_token', false); v_operator uuid;
begin
  if v_token is null then return p_actor; end if;
  select t.operator_id into v_operator from public.floor_operator_tokens t
    where t.token = v_token and t.company_id = p_company and t.device_actor_id = p_actor and t.ended_at is null and t.expires_at > clock_timestamp();
  if v_operator is null then raise exception 'AP: The operator PIN has expired. Enter the PIN again.'; end if;
  -- Each entry keeps the operator signed in for another 15 minutes (the PIN replaces the auto-logout).
  update public.floor_operator_tokens set expires_at = greatest(expires_at, clock_timestamp() + interval '15 minutes') where token = v_token;
  if not exists (select 1 from public.app_users u where u.id = v_operator and u.company_id = p_company and u.is_active) then
    raise exception 'AP: This operator is no longer active.';
  end if;
  return v_operator;
end;
$$;

create or replace function private.fsf_notify(p_company uuid, p_roles text[], p_users uuid[], p_type text, p_severity text, p_title text, p_body text,
  p_link text, p_entity_type text, p_entity_id uuid, p_key text, p_actor uuid)
returns integer language plpgsql security definer set search_path = public, private as $$
declare v_count integer := 0; v_n integer;
begin
  if coalesce(cardinality(p_users), 0) > 0 then
    insert into public.notifications(company_id, recipient_user_id, notification_type, severity, title, body, action_link, related_entity_type, related_entity_id, condition_key, created_by)
    select p_company, u.id, p_type, p_severity, p_title, p_body, p_link, p_entity_type, p_entity_id, p_key || ':u:' || u.id, p_actor
      from public.app_users u where u.id = any(p_users) and u.company_id = p_company and u.is_active;
    get diagnostics v_n = row_count; v_count := v_count + v_n;
  end if;
  if coalesce(cardinality(p_roles), 0) > 0 then
    insert into public.notifications(company_id, recipient_role, notification_type, severity, title, body, action_link, related_entity_type, related_entity_id, condition_key, created_by)
    select p_company, r, p_type, p_severity, p_title, p_body, p_link, p_entity_type, p_entity_id, p_key || ':r:' || r, p_actor from unnest(p_roles) r;
    get diagnostics v_n = row_count; v_count := v_count + v_n;
  end if;
  return v_count;
end;
$$;

create or replace function private.fsf_resolve_notifications(p_company uuid, p_key text)
returns void language sql security definer set search_path = public, private as $$
  update public.notifications set resolved_at = clock_timestamp(), updated_at = now()
   where company_id = p_company and condition_key like p_key || ':%' and resolved_at is null
$$;

-- Default daily checklists (furnace, press, other areas). Hindi labels keep shop-floor words (billet, die, press) as
-- operators say them; a supervisor should review the wording before go-live.
create or replace function private.fsf_seed_checklists(p_company uuid)
returns void language plpgsql security definer set search_path = public, private as $$
begin
  insert into public.safety_checklist_templates(company_id, code, area_kind, title, title_hi, items) values
  (p_company, 'furnace_daily', 'furnace', 'Furnace daily safety check', 'भट्ठी की रोज़ की सुरक्षा जाँच', jsonb_build_array(
    jsonb_build_object('key', 'charge_dry', 'en', 'Scrap and charge are dry (no water, oil or sealed tins)', 'hi', 'स्क्रैप और चार्ज सूखा है (पानी, तेल या बंद डिब्बे नहीं)'),
    jsonb_build_object('key', 'tools_preheated', 'en', 'Skimming and stirring tools preheated', 'hi', 'स्किमिंग और हिलाने के औज़ार पहले से गरम किए'),
    jsonb_build_object('key', 'aluminised_ppe', 'en', 'Aluminised apron, face shield and heat gloves worn', 'hi', 'एल्युमिनाइज़्ड एप्रन, फ़ेस शील्ड और हीट दस्ताने पहने'),
    jsonb_build_object('key', 'moulds_dry', 'en', 'Launder and moulds dry and preheated', 'hi', 'लॉन्डर और साँचे सूखे और गरम'),
    jsonb_build_object('key', 'spill_area_clear', 'en', 'Spill path and pit clear, no water nearby', 'hi', 'गिरने का रास्ता और गड्ढा साफ़, पास में पानी नहीं'),
    jsonb_build_object('key', 'dry_sand_ready', 'en', 'Dry sand / Class D extinguisher at hand', 'hi', 'सूखी रेत / क्लास D अग्निशामक पास में'))),
  (p_company, 'press_daily', 'press', 'Press daily safety check', 'प्रेस की रोज़ की सुरक्षा जाँच', jsonb_build_array(
    jsonb_build_object('key', 'guards_in_place', 'en', 'All guards and covers in place', 'hi', 'सभी गार्ड और कवर लगे हैं'),
    jsonb_build_object('key', 'emergency_stop_tested', 'en', 'Emergency stop tested and working', 'hi', 'इमरजेंसी स्टॉप जाँचा, काम कर रहा है'),
    jsonb_build_object('key', 'no_hydraulic_leaks', 'en', 'No hydraulic oil leak at press or pump', 'hi', 'प्रेस या पंप पर हाइड्रोलिक तेल का रिसाव नहीं'),
    jsonb_build_object('key', 'die_heat_gloves', 'en', 'Heat gloves and tongs at the die oven', 'hi', 'die ओवन पर हीट दस्ताने और चिमटा'),
    jsonb_build_object('key', 'puller_runout_clear', 'en', 'Puller and run-out table clear of people', 'hi', 'पुलर और रन-आउट टेबल पर कोई व्यक्ति नहीं'),
    jsonb_build_object('key', 'billet_oven_clear', 'en', 'Billet oven area clear and dry', 'hi', 'billet ओवन का क्षेत्र साफ़ और सूखा'))),
  (p_company, 'area_daily', 'general', 'Area daily safety check', 'क्षेत्र की रोज़ की सुरक्षा जाँच', jsonb_build_array(
    jsonb_build_object('key', 'walkways_clear', 'en', 'Walkways and marked lanes clear', 'hi', 'रास्ते और निशान वाली लेन साफ़'),
    jsonb_build_object('key', 'forklift_checked', 'en', 'Forklift / crane checked before use', 'hi', 'फ़ोर्कलिफ़्ट / क्रेन इस्तेमाल से पहले जाँची'),
    jsonb_build_object('key', 'fire_exits_clear', 'en', 'Fire exits and extinguishers unblocked', 'hi', 'फ़ायर एग्ज़िट और अग्निशामक खुले'),
    jsonb_build_object('key', 'first_aid_stocked', 'en', 'First-aid box stocked', 'hi', 'फ़र्स्ट-एड बॉक्स भरा है')))
  on conflict (company_id, code) do nothing;
end;
$$;

create or replace function private.fsf_parent_ok(p_company uuid, p_kind text, p_id uuid)
returns boolean language plpgsql stable security definer set search_path = public, private as $$
begin
  return case p_kind
    when 'help_call' then exists (select 1 from public.floor_help_calls x where x.id = p_id and x.company_id = p_company)
    when 'safety_incident' then exists (select 1 from public.safety_incidents x where x.id = p_id and x.company_id = p_company)
    when 'safety_permit' then exists (select 1 from public.safety_permits x where x.id = p_id and x.company_id = p_company)
    when 'checklist_run' then exists (select 1 from public.safety_checklist_runs x where x.id = p_id and x.company_id = p_company)
    when 'breakdown' then exists (select 1 from public.breakdown_logs x where x.id = p_id and x.company_id = p_company)
    when 'ncr' then exists (select 1 from public.quality_ncrs x where x.id = p_id and x.company_id = p_company)
    else false end;
end;
$$;

create or replace function private.fsf_media(p_company uuid, p_kind text, p_id uuid)
returns jsonb language sql stable security definer set search_path = public, private as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', m.id, 'kind', m.kind, 'storage_path', m.storage_path, 'mime_type', m.mime_type, 'size_bytes', m.size_bytes,
    'duration_seconds', m.duration_seconds, 'uploaded_by', private.fsf_name(m.uploaded_by), 'created_at', m.created_at) order by m.created_at, m.id), '[]'::jsonb)
  from public.floor_media m where m.company_id = p_company and m.parent_kind = p_kind and m.parent_id = p_id
$$;

create or replace function private.fsf_help_row(h public.floor_help_calls)
returns jsonb language sql stable security definer set search_path = public, private as $$
  select jsonb_build_object('id', h.id, 'call_number', h.call_number, 'department', h.department, 'station', h.station, 'machine_id', h.machine_id,
    'machine_name', (select m.machine_name from public.machines m where m.id = h.machine_id), 'note', h.note, 'status', h.status,
    'raised_by', private.fsf_name(h.raised_by), 'operator', private.fsf_name(coalesce(h.operator_id, h.raised_by)), 'raised_at', h.raised_at,
    'acknowledged_by', private.fsf_name(h.acknowledged_by), 'acknowledged_at', h.acknowledged_at,
    'resolved_by', private.fsf_name(h.resolved_by), 'resolved_at', h.resolved_at, 'resolution', h.resolution, 'cancel_reason', h.cancel_reason,
    'ack_minutes', case when h.acknowledged_at is not null then round(extract(epoch from h.acknowledged_at - h.raised_at) / 60.0, 1) end,
    'resolve_minutes', case when h.resolved_at is not null then round(extract(epoch from h.resolved_at - h.raised_at) / 60.0, 1) end)
$$;

create or replace function private.fsf_incident_row(s public.safety_incidents)
returns jsonb language sql stable security definer set search_path = public, private as $$
  select jsonb_build_object('id', s.id, 'incident_number', s.incident_number, 'kind', s.kind, 'severity', s.severity, 'occurred_at', s.occurred_at, 'area', s.area,
    'machine_id', s.machine_id, 'machine_name', (select m.machine_name from public.machines m where m.id = s.machine_id), 'description', s.description,
    'immediate_action', s.immediate_action, 'injured_person', s.injured_person, 'lost_time', s.lost_time, 'status', s.status,
    'reported_by', private.fsf_name(s.reported_by), 'operator', private.fsf_name(coalesce(s.operator_id, s.reported_by)), 'reported_at', s.reported_at,
    'root_cause_category', s.root_cause_category, 'root_cause', s.root_cause, 'investigated_by', private.fsf_name(s.investigated_by), 'investigated_at', s.investigated_at,
    'closed_by', private.fsf_name(s.closed_by), 'closed_at', s.closed_at, 'closure_note', s.closure_note)
$$;

create or replace function private.fsf_permit_row(t public.safety_permits)
returns jsonb language sql stable security definer set search_path = public, private as $$
  select jsonb_build_object('id', t.id, 'permit_number', t.permit_number, 'permit_type', t.permit_type, 'area', t.area, 'machine_id', t.machine_id,
    'machine_name', (select m.machine_name from public.machines m where m.id = t.machine_id), 'work_description', t.work_description, 'workers', to_jsonb(t.workers),
    'precautions', t.precautions, 'isolation_points', t.isolation_points, 'gas_test', t.gas_test, 'valid_from', t.valid_from, 'valid_until', t.valid_until,
    'status', t.status, 'expired', t.status in ('issued', 'active') and t.valid_until < clock_timestamp(),
    'requested_by', private.fsf_name(t.requested_by), 'requested_by_id', t.requested_by, 'requested_at', t.requested_at,
    'issued_by', private.fsf_name(t.issued_by), 'issued_at', t.issued_at, 'accepted_by', private.fsf_name(t.accepted_by), 'accepted_at', t.accepted_at,
    'closed_by', private.fsf_name(t.closed_by), 'closed_at', t.closed_at, 'close_note', t.close_note, 'cancel_reason', t.cancel_reason)
$$;

-- The precautions each permit type needs ticked before a supervisor can issue it.
create or replace function private.fsf_permit_keys(p_type text)
returns text[] language sql immutable set search_path = public, private as $$
  select case p_type
    when 'hot_work' then array['combustibles_cleared', 'extinguisher_ready', 'fire_watch_named', 'cylinders_secured', 'sparks_screened']
    when 'confined_space' then array['atmosphere_tested', 'ventilation_running', 'standby_named', 'rescue_ready', 'entry_log_kept']
    when 'work_at_height' then array['harness_inspected', 'anchor_checked', 'area_below_barricaded', 'ladder_scaffold_tagged', 'crane_movement_stopped']
    when 'electrical_isolation' then array['supply_isolated', 'lock_and_tag_applied', 'zero_voltage_verified', 'stored_energy_released', 'keys_with_holder']
    else array[]::text[] end
$$;

do $$
declare f text;
begin
  foreach f in array array['private.fsf_page(jsonb)', 'private.fsf_ts(jsonb,text,text,boolean)', 'private.fsf_bool(jsonb,text,boolean)', 'private.fsf_name(uuid)',
    'private.fsf_dept_roles(text)', 'private.fsf_machine(uuid,jsonb,text,boolean)', 'private.fsf_operator(uuid,uuid,jsonb)',
    'private.fsf_notify(uuid,text[],uuid[],text,text,text,text,text,text,uuid,text,uuid)', 'private.fsf_resolve_notifications(uuid,text)',
    'private.fsf_seed_checklists(uuid)', 'private.fsf_parent_ok(uuid,text,uuid)', 'private.fsf_media(uuid,text,uuid)', 'private.fsf_help_row(public.floor_help_calls)',
    'private.fsf_incident_row(public.safety_incidents)', 'private.fsf_permit_row(public.safety_permits)', 'private.fsf_permit_keys(text)'] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
  end loop;
end $$;

-- ---------------------------------------------------------------------------------------------------------------
-- Gateway
-- ---------------------------------------------------------------------------------------------------------------
create or replace function public.ap_floor(p_command text, p_payload jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public, private
as $$
declare
  c record;
  -- Everyone who works on the floor or in the plant office (viewers read only).
  v_floor constant text[] := array['owner', 'admin', 'production_manager', 'production', 'factory_manager', 'quality', 'inventory_manager', 'dispatch_manager', 'dispatch',
    'sales_manager', 'sales', 'accounts'];
  v_readers constant text[] := v_floor || array['viewer'];
  v_supervisors constant text[] := array['owner', 'admin', 'factory_manager', 'production_manager'];
  v_ppe constant text[] := array['owner', 'admin', 'factory_manager', 'production_manager', 'inventory_manager'];
  v_departments constant text[] := array['maintenance', 'die_shop', 'quality', 'material'];
  v_stations constant text[] := array['press', 'saw', 'ageing', 'qc_bench', 'packing', 'gate', 'furnace', 'stores'];
  p jsonb := coalesce(p_payload, '{}'::jsonb);
  v_today date := private.business_today();
  v_now timestamptz := clock_timestamp();
  h public.floor_help_calls%rowtype;
  s public.safety_incidents%rowtype;
  t public.safety_permits%rowtype;
  tpl public.safety_checklist_templates%rowtype;
  run public.safety_checklist_runs%rowtype;
  pin public.floor_operator_pins%rowtype;
  v_id uuid; v_req uuid; v_operator uuid; v_machine uuid; v_user uuid; v_task uuid;
  v_text text; v_note text; v_dept text; v_station text; v_number text; v_kind text; v_status text; v_sort text; v_search text; v_path text;
  v_page integer; v_total integer; v_rows jsonb; v_users uuid[]; v_roles text[]; v_keys text[]; v_key text; v_answer text; v_failed integer;
  v_from timestamptz; v_until timestamptz; v_at timestamptz; v_days integer; v_qty integer; v_date date; v_value jsonb; v_workers text[]; v_labels text[];
  v_existing boolean;
begin
  if p_command in ('wall', 'help_board', 'help_history', 'help_report', 'help_get', 'help_routes', 'safety_overview', 'incidents', 'incident_get', 'permits', 'permit_get',
    'checklist_templates', 'checklist_today', 'checklist_runs', 'checklist_get', 'ppe_list', 'media', 'stations', 'operator_status', 'pin_status', 'operators') then
    select * into c from private.ap_ctx(v_readers);
  elsif p_command in ('help_route_set', 'badge_issue', 'sync_conflicts', 'incident_investigate', 'incident_action', 'incident_close', 'permit_issue', 'permit_close') then
    select * into c from private.ap_ctx(v_supervisors);
  elsif p_command in ('ppe_issue', 'ppe_return') then
    select * into c from private.ap_ctx(v_ppe);
  else
    select * into c from private.ap_ctx(v_floor);
  end if;

  -- ================================================================ FS-33 operator PIN and badge
  if p_command = 'pin_status' then
    perform private.ap_keys(p, array[]::text[]);
    select * into pin from public.floor_operator_pins where user_id = c.actor_id;
    return jsonb_build_object('has_pin', pin.pin_hash is not null, 'badge_code', pin.badge_code, 'pin_set_at', pin.pin_set_at,
      'locked_until', case when pin.locked_until > v_now then pin.locked_until end);

  elsif p_command = 'pin_set' then
    perform private.ap_keys(p, array['pin']);
    v_text := coalesce(p ->> 'pin', '');
    if v_text !~ '^[0-9]{4,6}$' then raise exception 'AP: The PIN must be 4 to 6 digits.'; end if;
    if v_text ~ '^(.)\1+$' or v_text in ('1234', '12345', '123456', '4321', '54321', '654321', '0123', '01234', '012345') then
      raise exception 'AP: Choose a PIN that is harder to guess (not repeated or sequential digits).';
    end if;
    insert into public.floor_operator_pins(user_id, company_id, pin_hash, failed_count, locked_until, pin_set_at, updated_at)
      values (c.actor_id, c.company_id, extensions.crypt(v_text, extensions.gen_salt('bf', 8)), 0, null, v_now, v_now)
      on conflict (user_id) do update set pin_hash = excluded.pin_hash, failed_count = 0, locked_until = null, pin_set_at = excluded.pin_set_at, updated_at = excluded.updated_at;
    insert into public.audit_logs(company_id, actor_id, action, entity_type, entity_id, metadata_json)
      values (c.company_id, c.actor_id, 'floor_pin_set', 'floor_operator_pins', c.actor_id, '{}'::jsonb);
    return jsonb_build_object('has_pin', true);

  elsif p_command = 'badge_issue' then
    perform private.ap_keys(p, array['user_id']);
    v_user := private.ap_uuid(p, 'user_id');
    if not exists (select 1 from public.app_users u where u.id = v_user and u.company_id = c.company_id and u.is_active and u.dealer_id is null) then
      raise exception 'AP: This employee was not found.';
    end if;
    v_text := 'OP-' || upper(substr(regexp_replace(encode(extensions.gen_random_bytes(16), 'base64'), '[^A-Za-z0-9]', '', 'g'), 1, 10));
    if length(v_text) <> 13 then v_text := 'OP-' || upper(substr(md5(gen_random_uuid()::text), 1, 10)); end if;
    insert into public.floor_operator_pins(user_id, company_id, badge_code, badge_issued_by, badge_issued_at, updated_at)
      values (v_user, c.company_id, v_text, c.actor_id, v_now, v_now)
      on conflict (user_id) do update set badge_code = excluded.badge_code, badge_issued_by = excluded.badge_issued_by, badge_issued_at = excluded.badge_issued_at, updated_at = excluded.updated_at;
    insert into public.audit_logs(company_id, actor_id, action, entity_type, entity_id, metadata_json)
      values (c.company_id, c.actor_id, 'floor_badge_issued', 'floor_operator_pins', v_user, '{}'::jsonb);
    return jsonb_build_object('user_id', v_user, 'name', private.fsf_name(v_user), 'badge_code', v_text);

  elsif p_command = 'operators' then
    perform private.ap_keys(p, array['search', 'page']);
    v_page := private.fsf_page(p);
    v_search := nullif(btrim(coalesce(p ->> 'search', '')), '');
    -- People with a floor PIN come first: they are the ones who can step up on a shared tablet.
    select count(*), coalesce(jsonb_agg(x.j order by x.k) filter (where x.k > (v_page - 1) * 10 and x.k <= v_page * 10), '[]'::jsonb) into v_total, v_rows from (
      select jsonb_build_object('user_id', u.id, 'name', private.fsf_name(u.id), 'role', u.role, 'has_pin', o.pin_hash is not null, 'has_badge', o.badge_code is not null) j,
        row_number() over (order by (o.pin_hash is null), private.fsf_name(u.id), u.id) k
      from public.app_users u left join public.floor_operator_pins o on o.user_id = u.id
      where u.company_id = c.company_id and u.is_active and u.dealer_id is null and u.role not in ('dealer_admin', 'dealer_staff')
        and (v_search is null or private.fsf_name(u.id) ilike '%' || v_search || '%')) x;
    return jsonb_build_object('rows', v_rows, 'page', v_page, 'total_count', v_total);

  elsif p_command = 'operator_verify' then
    perform private.ap_keys(p, array['user_id', 'badge_code', 'pin']);
    v_text := upper(btrim(coalesce(p ->> 'badge_code', '')));
    if v_text <> '' then
      select * into pin from public.floor_operator_pins where company_id = c.company_id and badge_code = v_text;
      if pin.user_id is null then raise exception 'AP: This badge is not recognised. Ask the supervisor for a new badge.'; end if;
    else
      v_user := private.ap_uuid(p, 'user_id');
      select * into pin from public.floor_operator_pins where user_id = v_user and company_id = c.company_id;
      if pin.user_id is null or pin.pin_hash is null then raise exception 'AP: This person has not set a floor PIN yet.'; end if;
    end if;
    if not exists (select 1 from public.app_users u where u.id = pin.user_id and u.company_id = c.company_id and u.is_active) then
      raise exception 'AP: This operator is no longer active.';
    end if;
    if pin.locked_until is not null and pin.locked_until > v_now then
      raise exception 'AP: Too many wrong PINs. Try again after %.', to_char(pin.locked_until at time zone 'Asia/Kolkata', 'HH24:MI');
    end if;
    -- A badge alone identifies the holder only when the badge's owner has no PIN; otherwise the PIN is also needed.
    if pin.pin_hash is not null then
      if coalesce(p ->> 'pin', '') !~ '^[0-9]{4,6}$' or extensions.crypt(p ->> 'pin', pin.pin_hash) <> pin.pin_hash then
        update public.floor_operator_pins set failed_count = failed_count + 1,
          locked_until = case when failed_count + 1 >= 5 then v_now + interval '5 minutes' end,
          updated_at = v_now
          where user_id = pin.user_id returning * into pin;
        if pin.failed_count >= 5 then
          update public.floor_operator_pins set failed_count = 0 where user_id = pin.user_id;
          insert into public.audit_logs(company_id, actor_id, action, entity_type, entity_id, metadata_json)
            values (c.company_id, c.actor_id, 'floor_pin_locked', 'floor_operator_pins', pin.user_id, '{}'::jsonb);
          return jsonb_build_object('verified', false, 'locked_until', pin.locked_until, 'message', 'Too many wrong PINs. The PIN is locked for 5 minutes.');
        end if;
        return jsonb_build_object('verified', false, 'attempts_left', 5 - pin.failed_count, 'message', 'Wrong PIN.');
      end if;
    elsif v_text = '' then
      raise exception 'AP: This person has not set a floor PIN yet.';
    end if;
    update public.floor_operator_pins set failed_count = 0, locked_until = null, updated_at = v_now where user_id = pin.user_id;
    update public.floor_operator_tokens set ended_at = v_now where company_id = c.company_id and device_actor_id = c.actor_id and ended_at is null;
    insert into public.floor_operator_tokens(company_id, device_actor_id, operator_id, method, expires_at)
      values (c.company_id, c.actor_id, pin.user_id, case when v_text <> '' then 'badge' else 'pin' end, v_now + interval '15 minutes') returning token into v_id;
    return jsonb_build_object('verified', true, 'token', v_id, 'operator_id', pin.user_id, 'name', private.fsf_name(pin.user_id), 'expires_at', v_now + interval '15 minutes');

  elsif p_command = 'operator_status' then
    perform private.ap_keys(p, array['operator_token']);
    v_id := private.ap_uuid(p, 'operator_token', false);
    return coalesce((select jsonb_build_object('active', true, 'operator_id', x.operator_id, 'name', private.fsf_name(x.operator_id), 'expires_at', x.expires_at)
      from public.floor_operator_tokens x where x.token = v_id and x.company_id = c.company_id and x.device_actor_id = c.actor_id and x.ended_at is null and x.expires_at > v_now),
      jsonb_build_object('active', false));

  elsif p_command = 'operator_end' then
    perform private.ap_keys(p, array['operator_token']);
    update public.floor_operator_tokens set ended_at = v_now
      where token = private.ap_uuid(p, 'operator_token') and company_id = c.company_id and device_actor_id = c.actor_id and ended_at is null;
    return jsonb_build_object('ended', true);

  -- ================================================================ Station data
  elsif p_command = 'stations' then
    perform private.ap_keys(p, array[]::text[]);
    perform private.fsf_seed_checklists(c.company_id);
    return jsonb_build_object(
      'machines', coalesce((select jsonb_agg(jsonb_build_object('id', m.id, 'name', m.machine_name, 'type', m.machine_type) order by m.machine_name)
        from public.machines m where m.company_id = c.company_id and coalesce(m.is_active, true)), '[]'::jsonb),
      'open_calls', (select count(*) from public.floor_help_calls x where x.company_id = c.company_id and x.status in ('open', 'acknowledged')),
      'business_date', v_today);

  -- ================================================================ FS-59 help calls
  elsif p_command = 'help_raise' then
    perform private.ap_keys(p, array['request_id', 'department', 'station', 'machine_id', 'note', 'operator_token']);
    v_req := private.ap_uuid(p, 'request_id');
    select * into h from public.floor_help_calls where company_id = c.company_id and request_id = v_req;
    if h.id is not null then return private.fsf_help_row(h) || jsonb_build_object('replayed', true); end if;
    v_dept := p ->> 'department';
    if v_dept is null or not (v_dept = any(v_departments)) then raise exception 'AP: Choose who to call.'; end if;
    v_station := p ->> 'station';
    if v_station is null or not (v_station = any(v_stations)) then raise exception 'AP: Choose the station.'; end if;
    v_machine := private.fsf_machine(c.company_id, p);
    v_note := private.ap_text(p ->> 'note', 'Note', 2, 300, false);
    v_operator := private.fsf_operator(c.company_id, c.actor_id, p);
    perform pg_advisory_xact_lock(hashtextextended(c.company_id::text || ':help:' || v_dept || ':' || v_station || ':' || coalesce(v_machine::text, '-'), 0));
    select * into h from public.floor_help_calls x where x.company_id = c.company_id and x.department = v_dept and x.station = v_station
      and x.machine_id is not distinct from v_machine and x.status in ('open', 'acknowledged');
    if h.id is not null then return private.fsf_help_row(h) || jsonb_build_object('already_open', true); end if;
    v_number := private.next_business_number_locked('public.floor_help_calls'::regclass, 'call_number', c.company_id, 'HC', v_today);
    insert into public.floor_help_calls(company_id, call_number, request_id, department, station, machine_id, note, raised_by, operator_id, raised_at)
      values (c.company_id, v_number, v_req, v_dept, v_station, v_machine, v_note, c.actor_id, v_operator, v_now) returning * into h;
    select array_agg(r.user_id) into v_users from public.floor_help_routes r join public.app_users u on u.id = r.user_id and u.is_active
      where r.company_id = c.company_id and r.department = v_dept;
    perform private.fsf_notify(c.company_id, case when coalesce(cardinality(v_users), 0) = 0 then private.fsf_dept_roles(v_dept) end, v_users, 'floor_help_call', 'warning',
      concat('Help needed: ', replace(initcap(replace(v_dept, '_', ' ')), 'Die Shop', 'Die shop'), ' at ', coalesce((select m.machine_name from public.machines m where m.id = v_machine), initcap(replace(v_station, '_', ' ')))),
      concat(v_number, ' raised by ', private.fsf_name(v_operator), coalesce('. ' || v_note, ''), '. Acknowledge when you are on the way.'),
      '/floor/help', 'floor_help_calls', h.id, 'fsf:help:' || h.id, c.actor_id);
    return private.fsf_help_row(h) || jsonb_build_object('notified', coalesce(cardinality(v_users), cardinality(private.fsf_dept_roles(v_dept))));

  elsif p_command in ('help_ack', 'help_resolve', 'help_cancel') then
    perform private.ap_keys(p, array['id', 'resolution', 'reason', 'operator_token']);
    v_id := private.ap_uuid(p, 'id');
    select * into h from public.floor_help_calls where id = v_id and company_id = c.company_id for update;
    if h.id is null then raise exception 'AP: This help call was not found.'; end if;
    v_operator := private.fsf_operator(c.company_id, c.actor_id, p);
    if p_command = 'help_cancel' then
      if h.status not in ('open', 'acknowledged') then raise exception 'AP: This help call is already closed.'; end if;
      if h.raised_by <> c.actor_id and v_operator <> coalesce(h.operator_id, h.raised_by) and not (c.role = any(v_supervisors)) then
        raise exception 'AP: Only the person who called or a supervisor can cancel this call.';
      end if;
      update public.floor_help_calls set status = 'cancelled', cancelled_by = v_operator, cancelled_at = v_now, cancel_reason = private.ap_text(p ->> 'reason', 'Reason', 5, 300)
        where id = v_id returning * into h;
    else
      -- The department's people, anyone routed to it, and supervisors answer a call.
      if not (c.role = any(v_supervisors) or c.role = any(private.fsf_dept_roles(h.department))
        or exists (select 1 from public.floor_help_routes r where r.company_id = c.company_id and r.department = h.department and r.user_id in (c.actor_id, v_operator))) then
        raise exception 'AP: This call is answered by the % team.', replace(h.department, '_', ' ');
      end if;
      if p_command = 'help_ack' then
        if h.status <> 'open' then raise exception 'AP: This call was already acknowledged or closed.'; end if;
        update public.floor_help_calls set status = 'acknowledged', acknowledged_by = v_operator, acknowledged_at = greatest(v_now, h.raised_at) where id = v_id returning * into h;
      else
        if h.status not in ('open', 'acknowledged') then raise exception 'AP: This help call is already closed.'; end if;
        update public.floor_help_calls set status = 'resolved', acknowledged_by = coalesce(acknowledged_by, v_operator), acknowledged_at = coalesce(acknowledged_at, greatest(v_now, h.raised_at)),
          resolved_by = v_operator, resolved_at = greatest(v_now, h.raised_at), resolution = private.ap_text(p ->> 'resolution', 'What was done', 3, 300)
          where id = v_id returning * into h;
      end if;
    end if;
    if h.status in ('resolved', 'cancelled') then
      perform private.fsf_resolve_notifications(c.company_id, 'fsf:help:' || h.id);
      -- The caller hears that the call is closed.
      perform private.fsf_notify(c.company_id, null, array[coalesce(h.operator_id, h.raised_by)], 'floor_help_closed', 'success',
        concat(h.call_number, case when h.status = 'resolved' then ' resolved' else ' cancelled' end), coalesce(h.resolution, h.cancel_reason), '/floor/help', 'floor_help_calls', h.id,
        'fsf:help-closed:' || h.id, c.actor_id);
    end if;
    return private.fsf_help_row(h);

  elsif p_command = 'help_board' then
    perform private.ap_keys(p, array[]::text[]);
    return jsonb_build_object('departments', (select jsonb_agg(jsonb_build_object('department', d,
        'calls', coalesce((select jsonb_agg(private.fsf_help_row(x) order by x.raised_at) from (select * from public.floor_help_calls y
          where y.company_id = c.company_id and y.department = d and y.status in ('open', 'acknowledged') order by y.raised_at limit 10) x), '[]'::jsonb),
        'open_count', (select count(*) from public.floor_help_calls y where y.company_id = c.company_id and y.department = d and y.status in ('open', 'acknowledged')),
        'can_answer', c.role = any(v_supervisors) or c.role = any(private.fsf_dept_roles(d))
          or exists (select 1 from public.floor_help_routes r where r.company_id = c.company_id and r.department = d and r.user_id = c.actor_id))
      order by array_position(v_departments, d)) from unnest(v_departments) d), 'as_of', v_now);

  elsif p_command = 'help_get' then
    perform private.ap_keys(p, array['id']);
    select * into h from public.floor_help_calls where id = private.ap_uuid(p, 'id') and company_id = c.company_id;
    if h.id is null then raise exception 'AP: This help call was not found.'; end if;
    return private.fsf_help_row(h) || jsonb_build_object('media', private.fsf_media(c.company_id, 'help_call', h.id));

  elsif p_command = 'help_history' then
    perform private.ap_keys(p, array['page', 'department', 'status', 'search', 'sort']);
    v_page := private.fsf_page(p);
    v_dept := nullif(p ->> 'department', ''); v_status := nullif(p ->> 'status', ''); v_sort := coalesce(nullif(p ->> 'sort', ''), 'newest');
    v_search := nullif(btrim(coalesce(p ->> 'search', '')), '');
    if v_dept is not null and not (v_dept = any(v_departments)) then raise exception 'AP: Invalid department.'; end if;
    if v_status is not null and v_status not in ('open', 'acknowledged', 'resolved', 'cancelled') then raise exception 'AP: Invalid status.'; end if;
    if v_sort not in ('newest', 'oldest', 'slowest') then raise exception 'AP: Invalid sort.'; end if;
    select count(*), coalesce(jsonb_agg(x.j order by x.k) filter (where x.k > (v_page - 1) * 10 and x.k <= v_page * 10), '[]'::jsonb) into v_total, v_rows from (
      select private.fsf_help_row(y) j, row_number() over (order by
        case when v_sort = 'oldest' then y.raised_at end asc,
        case when v_sort = 'slowest' then coalesce(y.resolved_at, v_now) - y.raised_at end desc,
        y.raised_at desc, y.id) k
      from public.floor_help_calls y left join public.machines m on m.id = y.machine_id
      where y.company_id = c.company_id and (v_dept is null or y.department = v_dept) and (v_status is null or y.status = v_status)
        and (v_search is null or y.call_number ilike '%' || v_search || '%' or coalesce(y.note, '') ilike '%' || v_search || '%' or coalesce(m.machine_name, '') ilike '%' || v_search || '%')) x;
    return jsonb_build_object('rows', v_rows, 'page', v_page, 'total_count', v_total);

  elsif p_command = 'help_report' then
    perform private.ap_keys(p, array['days']);
    v_days := coalesce(nullif(p ->> 'days', '')::integer, 30);
    if v_days not between 1 and 365 then raise exception 'AP: Choose 1 to 365 days.'; end if;
    return jsonb_build_object('days', v_days, 'departments', (select jsonb_agg(jsonb_build_object('department', d,
      'calls', (select count(*) from public.floor_help_calls y where y.company_id = c.company_id and y.department = d and y.raised_at >= v_now - make_interval(days => v_days) and y.status <> 'cancelled'),
      'open_now', (select count(*) from public.floor_help_calls y where y.company_id = c.company_id and y.department = d and y.status in ('open', 'acknowledged')),
      'avg_ack_minutes', (select round(avg(extract(epoch from y.acknowledged_at - y.raised_at) / 60.0)::numeric, 1) from public.floor_help_calls y
        where y.company_id = c.company_id and y.department = d and y.raised_at >= v_now - make_interval(days => v_days) and y.acknowledged_at is not null),
      'median_ack_minutes', (select round((percentile_cont(0.5) within group (order by extract(epoch from y.acknowledged_at - y.raised_at) / 60.0))::numeric, 1) from public.floor_help_calls y
        where y.company_id = c.company_id and y.department = d and y.raised_at >= v_now - make_interval(days => v_days) and y.acknowledged_at is not null),
      'avg_resolve_minutes', (select round(avg(extract(epoch from y.resolved_at - y.raised_at) / 60.0)::numeric, 1) from public.floor_help_calls y
        where y.company_id = c.company_id and y.department = d and y.raised_at >= v_now - make_interval(days => v_days) and y.resolved_at is not null),
      'median_resolve_minutes', (select round((percentile_cont(0.5) within group (order by extract(epoch from y.resolved_at - y.raised_at) / 60.0))::numeric, 1) from public.floor_help_calls y
        where y.company_id = c.company_id and y.department = d and y.raised_at >= v_now - make_interval(days => v_days) and y.resolved_at is not null),
      'acked_within_5_pct', (select round(100.0 * count(*) filter (where y.acknowledged_at - y.raised_at <= interval '5 minutes') / nullif(count(*), 0), 0) from public.floor_help_calls y
        where y.company_id = c.company_id and y.department = d and y.raised_at >= v_now - make_interval(days => v_days) and y.status <> 'cancelled'))
      order by array_position(v_departments, d)) from unnest(v_departments) d),
      'basis', 'Minutes from the button press to acknowledge and to resolve. Cancelled calls are left out; calls still open count in "open now" only.');

  elsif p_command = 'help_routes' then
    perform private.ap_keys(p, array[]::text[]);
    return jsonb_build_object('routes', (select jsonb_agg(jsonb_build_object('department', d, 'default_roles', to_jsonb(private.fsf_dept_roles(d)),
      'people', coalesce((select jsonb_agg(jsonb_build_object('user_id', r.user_id, 'name', private.fsf_name(r.user_id)) order by private.fsf_name(r.user_id))
        from public.floor_help_routes r where r.company_id = c.company_id and r.department = d), '[]'::jsonb)) order by array_position(v_departments, d)) from unnest(v_departments) d),
      'can_edit', c.role in ('owner', 'admin', 'factory_manager'));

  elsif p_command = 'help_route_set' then
    perform private.ap_keys(p, array['department', 'user_ids']);
    if c.role not in ('owner', 'admin', 'factory_manager') then raise exception 'Not permitted' using errcode = '42501'; end if;
    v_dept := p ->> 'department';
    if v_dept is null or not (v_dept = any(v_departments)) then raise exception 'AP: Choose a department.'; end if;
    if jsonb_typeof(p -> 'user_ids') <> 'array' or jsonb_array_length(p -> 'user_ids') > 5 then raise exception 'AP: Name up to five people.'; end if;
    select coalesce(array_agg(distinct x::uuid), array[]::uuid[]) into v_users from jsonb_array_elements_text(p -> 'user_ids') x;
    if exists (select 1 from unnest(v_users) uid where not exists (select 1 from public.app_users u where u.id = uid and u.company_id = c.company_id and u.is_active and u.dealer_id is null)) then
      raise exception 'AP: Choose active employees only.';
    end if;
    delete from public.floor_help_routes where company_id = c.company_id and department = v_dept and not (user_id = any(v_users));
    insert into public.floor_help_routes(company_id, department, user_id, created_by) select c.company_id, v_dept, uid, c.actor_id from unnest(v_users) uid on conflict do nothing;
    insert into public.audit_logs(company_id, actor_id, action, entity_type, entity_id, metadata_json)
      values (c.company_id, c.actor_id, 'floor_help_route_set', 'floor_help_routes', null, jsonb_build_object('department', v_dept, 'people', cardinality(v_users)));
    return jsonb_build_object('department', v_dept, 'people', cardinality(v_users));

  -- ================================================================ Wall screen
  elsif p_command = 'wall' then
    perform private.ap_keys(p, array[]::text[]);
    select max(private.business_date_of(x.occurred_at)) into v_date from public.safety_incidents x where x.company_id = c.company_id and x.kind <> 'near_miss';
    return jsonb_build_object(
      'calls', coalesce((select jsonb_agg(jsonb_build_object('id', y.id, 'department', y.department, 'station', y.station, 'machine_id', y.machine_id, 'status', y.status, 'raised_at', y.raised_at)
        order by y.raised_at) from public.floor_help_calls y where y.company_id = c.company_id and y.status in ('open', 'acknowledged')), '[]'::jsonb),
      'days_since_incident', case when v_date is not null then v_today - v_date end, 'last_incident_on', v_date,
      'near_miss_30d', (select count(*) from public.safety_incidents x where x.company_id = c.company_id and x.kind = 'near_miss' and x.occurred_at >= v_now - interval '30 days'),
      'active_permits', (select count(*) from public.safety_permits x where x.company_id = c.company_id and x.status in ('issued', 'active')),
      'as_of', v_now);

  -- ================================================================ FS-60 incidents and near-misses
  elsif p_command = 'incident_report' then
    perform private.ap_keys(p, array['request_id', 'kind', 'severity', 'occurred_at', 'area', 'machine_id', 'description', 'immediate_action', 'injured_person', 'lost_time', 'operator_token']);
    v_req := private.ap_uuid(p, 'request_id');
    select * into s from public.safety_incidents where company_id = c.company_id and request_id = v_req;
    if s.id is not null then return private.fsf_incident_row(s) || jsonb_build_object('replayed', true); end if;
    v_kind := p ->> 'kind';
    if v_kind is null or v_kind not in ('near_miss', 'first_aid', 'injury', 'property_damage', 'fire', 'environment') then raise exception 'AP: Choose what happened.'; end if;
    v_status := p ->> 'severity';
    if v_status is null or v_status not in ('low', 'medium', 'high', 'critical') then raise exception 'AP: Choose how serious it was.'; end if;
    v_at := coalesce(private.fsf_ts(p, 'occurred_at', 'When it happened', false), v_now);
    if v_at > v_now + interval '10 minutes' then raise exception 'AP: The time cannot be in the future.'; end if;
    if v_at < v_now - interval '30 days' then raise exception 'AP: Report incidents within 30 days. Older events go to the supervisor.'; end if;
    v_text := private.ap_text(p ->> 'injured_person', 'Injured person', 2, 80, false);
    if v_kind in ('first_aid', 'injury') and v_text is null then raise exception 'AP: Name the injured person.'; end if;
    v_operator := private.fsf_operator(c.company_id, c.actor_id, p);
    v_number := private.next_business_number_locked('public.safety_incidents'::regclass, 'incident_number', c.company_id, 'SAF', v_today);
    insert into public.safety_incidents(company_id, incident_number, request_id, kind, severity, occurred_at, area, machine_id, description, immediate_action, injured_person, lost_time,
      reported_by, operator_id, reported_at)
    values (c.company_id, v_number, v_req, v_kind, v_status, v_at, private.ap_text(p ->> 'area', 'Where', 2, 80), private.fsf_machine(c.company_id, p),
      private.ap_text(p ->> 'description', 'What happened', 10, 1000), private.ap_text(p ->> 'immediate_action', 'Immediate action', 2, 600, false), v_text,
      private.fsf_bool(p, 'lost_time'), c.actor_id, v_operator, v_now) returning * into s;
    perform private.fsf_notify(c.company_id,
      case when s.severity in ('high', 'critical') or s.kind in ('injury', 'fire') then array['factory_manager', 'owner', 'admin'] else array['factory_manager'] end, null,
      'safety_incident', case when s.severity in ('high', 'critical') or s.kind in ('injury', 'fire') then 'critical' else 'warning' end,
      concat(case when s.kind = 'near_miss' then 'Near-miss reported: ' else 'Safety incident: ' end, s.area),
      concat(s.incident_number, ' (', s.severity, '): ', left(s.description, 160), ' Reported by ', private.fsf_name(v_operator), '.'),
      '/safety/' || s.id, 'safety_incidents', s.id, 'fsf:incident:' || s.id, c.actor_id);
    insert into public.audit_logs(company_id, actor_id, action, entity_type, entity_id, metadata_json)
      values (c.company_id, c.actor_id, 'safety_incident_reported', 'safety_incidents', s.id, jsonb_build_object('kind', s.kind, 'severity', s.severity, 'operator_id', v_operator));
    return private.fsf_incident_row(s);

  elsif p_command = 'incident_investigate' then
    perform private.ap_keys(p, array['id', 'root_cause_category', 'root_cause']);
    select * into s from public.safety_incidents where id = private.ap_uuid(p, 'id') and company_id = c.company_id for update;
    if s.id is null then raise exception 'AP: This incident was not found.'; end if;
    if s.status = 'closed' then raise exception 'AP: This incident is closed.'; end if;
    v_kind := p ->> 'root_cause_category';
    if v_kind is null or v_kind not in ('unsafe_act', 'unsafe_condition', 'equipment_failure', 'procedure_gap', 'training_gap', 'ppe', 'other') then raise exception 'AP: Choose the type of root cause.'; end if;
    update public.safety_incidents set root_cause_category = v_kind, root_cause = private.ap_text(p ->> 'root_cause', 'Root cause', 10, 1000), investigated_by = c.actor_id,
      investigated_at = v_now, status = case when exists (select 1 from public.tasks k where k.company_id = c.company_id and k.related_entity_type = 'safety_incidents'
        and k.related_entity_id = s.id and k.status in ('open', 'in_progress')) then 'action_open' else 'investigating' end, updated_at = v_now
      where id = s.id returning * into s;
    return private.fsf_incident_row(s);

  elsif p_command = 'incident_action' then
    perform private.ap_keys(p, array['id', 'title', 'description', 'assigned_to', 'due_date']);
    select * into s from public.safety_incidents where id = private.ap_uuid(p, 'id') and company_id = c.company_id for update;
    if s.id is null then raise exception 'AP: This incident was not found.'; end if;
    if s.status = 'closed' then raise exception 'AP: This incident is closed.'; end if;
    v_user := private.ap_uuid(p, 'assigned_to');
    if not exists (select 1 from public.app_users u where u.id = v_user and u.company_id = c.company_id and u.is_active and u.dealer_id is null) then raise exception 'AP: Choose an active employee.'; end if;
    begin v_date := (p ->> 'due_date')::date; exception when others then raise exception 'AP: Due date is not a valid date.'; end;
    if v_date is null or v_date < v_today then raise exception 'AP: The due date must be today or later.'; end if;
    insert into public.tasks(company_id, task_type, title, description, priority, status, assigned_to, due_date, related_entity_type, related_entity_id, created_by)
      values (c.company_id, 'safety_action', private.ap_text(p ->> 'title', 'Action', 5, 160),
        concat('Corrective action for ', s.incident_number, ' (', s.area, ').', coalesce(' ' || private.ap_text(p ->> 'description', 'Details', 2, 600, false), '')),
        case s.severity when 'critical' then 'urgent' when 'high' then 'high' else 'normal' end, 'open', v_user, v_date, 'safety_incidents', s.id, c.actor_id)
      returning id into v_task;
    update public.safety_incidents set status = 'action_open', updated_at = v_now where id = s.id returning * into s;
    perform private.fsf_notify(c.company_id, null, array[v_user], 'safety_action', 'warning', 'Safety action assigned to you',
      concat(s.incident_number, ': ', p ->> 'title', '. Due ', to_char(v_date, 'DD-MM-YYYY'), '.'), '/tasks', 'tasks', v_task, 'fsf:action:' || v_task, c.actor_id);
    return jsonb_build_object('task_id', v_task, 'incident', private.fsf_incident_row(s));

  elsif p_command = 'incident_close' then
    perform private.ap_keys(p, array['id', 'closure_note']);
    select * into s from public.safety_incidents where id = private.ap_uuid(p, 'id') and company_id = c.company_id for update;
    if s.id is null then raise exception 'AP: This incident was not found.'; end if;
    if s.status = 'closed' then raise exception 'AP: This incident is already closed.'; end if;
    if s.root_cause is null then raise exception 'AP: Record the root cause before closing.'; end if;
    if exists (select 1 from public.tasks k where k.company_id = c.company_id and k.related_entity_type = 'safety_incidents' and k.related_entity_id = s.id and k.status in ('open', 'in_progress')) then
      raise exception 'AP: Finish or cancel every corrective action before closing.';
    end if;
    if s.kind <> 'near_miss' and s.severity in ('high', 'critical')
      and not exists (select 1 from public.tasks k where k.company_id = c.company_id and k.related_entity_type = 'safety_incidents' and k.related_entity_id = s.id and k.status = 'completed') then
      raise exception 'AP: A high or critical incident needs at least one completed corrective action.';
    end if;
    update public.safety_incidents set status = 'closed', closed_by = c.actor_id, closed_at = v_now, closure_note = private.ap_text(p ->> 'closure_note', 'Closure note', 10, 600), updated_at = v_now
      where id = s.id returning * into s;
    perform private.fsf_resolve_notifications(c.company_id, 'fsf:incident:' || s.id);
    insert into public.audit_logs(company_id, actor_id, action, entity_type, entity_id, metadata_json)
      values (c.company_id, c.actor_id, 'safety_incident_closed', 'safety_incidents', s.id, '{}'::jsonb);
    return private.fsf_incident_row(s);

  elsif p_command = 'incident_get' then
    perform private.ap_keys(p, array['id']);
    select * into s from public.safety_incidents where id = private.ap_uuid(p, 'id') and company_id = c.company_id;
    if s.id is null then raise exception 'AP: This incident was not found.'; end if;
    return private.fsf_incident_row(s) || jsonb_build_object('media', private.fsf_media(c.company_id, 'safety_incident', s.id),
      'actions', coalesce((select jsonb_agg(jsonb_build_object('id', k.id, 'title', k.title, 'status', k.status, 'priority', k.priority, 'due_date', k.due_date,
        'assigned_to', private.fsf_name(k.assigned_to), 'completed_at', k.completed_at) order by k.created_at) from public.tasks k
        where k.company_id = c.company_id and k.related_entity_type = 'safety_incidents' and k.related_entity_id = s.id), '[]'::jsonb),
      'can_manage', c.role = any(v_supervisors));

  elsif p_command = 'incidents' then
    perform private.ap_keys(p, array['page', 'status', 'kind', 'search', 'sort']);
    v_page := private.fsf_page(p);
    v_status := nullif(p ->> 'status', ''); v_kind := nullif(p ->> 'kind', ''); v_sort := coalesce(nullif(p ->> 'sort', ''), 'newest');
    v_search := nullif(btrim(coalesce(p ->> 'search', '')), '');
    if v_status is not null and v_status not in ('reported', 'investigating', 'action_open', 'closed', 'open') then raise exception 'AP: Invalid status.'; end if;
    if v_kind is not null and v_kind not in ('near_miss', 'first_aid', 'injury', 'property_damage', 'fire', 'environment') then raise exception 'AP: Invalid type.'; end if;
    if v_sort not in ('newest', 'oldest', 'severity') then raise exception 'AP: Invalid sort.'; end if;
    select count(*), coalesce(jsonb_agg(x.j order by x.k) filter (where x.k > (v_page - 1) * 10 and x.k <= v_page * 10), '[]'::jsonb) into v_total, v_rows from (
      select private.fsf_incident_row(y) j, row_number() over (order by
        case when v_sort = 'severity' then array_position(array['critical', 'high', 'medium', 'low'], y.severity) end asc,
        case when v_sort = 'oldest' then y.occurred_at end asc, y.occurred_at desc, y.id) k
      from public.safety_incidents y
      where y.company_id = c.company_id and (v_kind is null or y.kind = v_kind)
        and (v_status is null or (v_status = 'open' and y.status <> 'closed') or y.status = v_status)
        and (v_search is null or y.incident_number ilike '%' || v_search || '%' or y.description ilike '%' || v_search || '%' or y.area ilike '%' || v_search || '%')) x;
    return jsonb_build_object('rows', v_rows, 'page', v_page, 'total_count', v_total);

  elsif p_command = 'safety_overview' then
    perform private.ap_keys(p, array[]::text[]);
    perform private.fsf_seed_checklists(c.company_id);
    select max(private.business_date_of(x.occurred_at)) into v_date from public.safety_incidents x where x.company_id = c.company_id and x.kind <> 'near_miss';
    return jsonb_build_object(
      'days_since_incident', case when v_date is not null then v_today - v_date end, 'last_incident_on', v_date,
      'near_miss_30d', (select count(*) from public.safety_incidents x where x.company_id = c.company_id and x.kind = 'near_miss' and x.occurred_at >= v_now - interval '30 days'),
      'incidents_30d', (select count(*) from public.safety_incidents x where x.company_id = c.company_id and x.kind <> 'near_miss' and x.occurred_at >= v_now - interval '30 days'),
      'by_status', (select jsonb_agg(jsonb_build_object('status', st, 'count', (select count(*) from public.safety_incidents y where y.company_id = c.company_id and y.status = st),
          'rows', coalesce((select jsonb_agg(private.fsf_incident_row(z) order by z.occurred_at desc) from (select * from public.safety_incidents y
            where y.company_id = c.company_id and y.status = st order by y.occurred_at desc limit 10) z), '[]'::jsonb)) order by array_position(array['reported', 'investigating', 'action_open'], st))
        from unnest(array['reported', 'investigating', 'action_open']) st),
      'permits', coalesce((select jsonb_agg(private.fsf_permit_row(z) order by z.valid_until) from (select * from public.safety_permits y
        where y.company_id = c.company_id and y.status in ('requested', 'issued', 'active') order by y.valid_until limit 10) z), '[]'::jsonb),
      'checklists_today', (select count(*) from public.safety_checklist_runs r where r.company_id = c.company_id and r.run_date = v_today),
      'checklist_failures_today', (select coalesce(sum(r.failed_count), 0) from public.safety_checklist_runs r where r.company_id = c.company_id and r.run_date = v_today),
      'presses', (select count(*) from public.machines m where m.company_id = c.company_id and coalesce(m.is_active, true) and m.machine_type = 'extrusion_press'),
      'ppe_due', (select count(*) from public.ppe_issues x where x.company_id = c.company_id and x.returned_on is null and x.replace_by is not null and x.replace_by <= v_today + 7),
      'can_manage', c.role = any(v_supervisors), 'can_issue_ppe', c.role = any(v_ppe), 'business_date', v_today);

  -- ================================================================ FS-60 permits to work
  elsif p_command = 'permit_request' then
    perform private.ap_keys(p, array['permit_type', 'area', 'machine_id', 'work_description', 'workers', 'precautions', 'isolation_points', 'gas_test', 'valid_from', 'valid_until']);
    v_kind := p ->> 'permit_type';
    if v_kind is null or v_kind not in ('hot_work', 'confined_space', 'work_at_height', 'electrical_isolation') then raise exception 'AP: Choose the type of permit.'; end if;
    v_from := private.fsf_ts(p, 'valid_from', 'Start');
    v_until := private.fsf_ts(p, 'valid_until', 'End');
    if v_from < v_now - interval '1 hour' then raise exception 'AP: A permit cannot start in the past.'; end if;
    if v_until <= v_from then raise exception 'AP: The end must be after the start.'; end if;
    if v_until > v_from + interval '12 hours' then raise exception 'AP: A permit lasts at most 12 hours. Raise a new one for the next shift.'; end if;
    if jsonb_typeof(p -> 'workers') <> 'array' or jsonb_array_length(p -> 'workers') not between 1 and 10 then raise exception 'AP: Name 1 to 10 people doing the work.'; end if;
    select array_agg(private.ap_text(w, 'Worker name', 2, 80)) into v_workers from jsonb_array_elements_text(p -> 'workers') w;
    if jsonb_typeof(coalesce(p -> 'precautions', '{}'::jsonb)) <> 'object' then raise exception 'AP: Invalid request.'; end if;
    v_keys := private.fsf_permit_keys(v_kind);
    if exists (select 1 from jsonb_each(coalesce(p -> 'precautions', '{}'::jsonb)) e where not (e.key = any(v_keys)) or jsonb_typeof(e.value) <> 'boolean') then raise exception 'AP: Invalid request.'; end if;
    v_number := private.next_business_number_locked('public.safety_permits'::regclass, 'permit_number', c.company_id, 'PTW', v_today);
    insert into public.safety_permits(company_id, permit_number, permit_type, area, machine_id, work_description, workers, precautions, isolation_points, gas_test, valid_from, valid_until, requested_by)
      values (c.company_id, v_number, v_kind, private.ap_text(p ->> 'area', 'Where', 2, 80), private.fsf_machine(c.company_id, p), private.ap_text(p ->> 'work_description', 'Work to be done', 10, 600),
        v_workers, coalesce(p -> 'precautions', '{}'::jsonb), private.ap_text(p ->> 'isolation_points', 'Isolation points', 3, 300, v_kind = 'electrical_isolation'),
        private.ap_text(p ->> 'gas_test', 'Gas test reading', 3, 120, v_kind = 'confined_space'), v_from, v_until, c.actor_id) returning * into t;
    perform private.fsf_notify(c.company_id, array['factory_manager', 'production_manager'], null, 'safety_permit', 'warning', concat('Permit to issue: ', replace(v_kind, '_', ' ')),
      concat(t.permit_number, ' at ', t.area, ', requested by ', c.full_name, '.'), '/safety/permits/' || t.id, 'safety_permits', t.id, 'fsf:permit:' || t.id, c.actor_id);
    return private.fsf_permit_row(t);

  elsif p_command in ('permit_issue', 'permit_sign_on', 'permit_close', 'permit_cancel') then
    perform private.ap_keys(p, array['id', 'precautions', 'note', 'reason']);
    select * into t from public.safety_permits where id = private.ap_uuid(p, 'id') and company_id = c.company_id for update;
    if t.id is null then raise exception 'AP: This permit was not found.'; end if;
    if p_command = 'permit_issue' then
      if t.status <> 'requested' then raise exception 'AP: Only a requested permit can be issued.'; end if;
      if t.requested_by = c.actor_id then raise exception 'AP: A permit is issued by a supervisor other than the person who asked for it.'; end if;
      if t.valid_until <= v_now then raise exception 'AP: This permit''s time has passed. Raise a new one.'; end if;
      v_value := coalesce(p -> 'precautions', t.precautions);
      if jsonb_typeof(v_value) <> 'object' then raise exception 'AP: Invalid request.'; end if;
      v_keys := private.fsf_permit_keys(t.permit_type);
      if exists (select 1 from jsonb_each(v_value) e where not (e.key = any(v_keys)) or jsonb_typeof(e.value) <> 'boolean') then raise exception 'AP: Invalid request.'; end if;
      if exists (select 1 from unnest(v_keys) k where coalesce((v_value ->> k)::boolean, false) is not true) then raise exception 'AP: Confirm every precaution before issuing the permit.'; end if;
      update public.safety_permits set status = 'issued', precautions = v_value, issued_by = c.actor_id, issued_at = v_now, updated_at = v_now where id = t.id returning * into t;
      perform private.fsf_resolve_notifications(c.company_id, 'fsf:permit:' || t.id);
      perform private.fsf_notify(c.company_id, null, array[t.requested_by], 'safety_permit', 'success', concat(t.permit_number, ' issued'),
        concat('Sign on at the site before starting. Valid until ', to_char(t.valid_until at time zone 'Asia/Kolkata', 'DD-MM-YYYY HH24:MI'), '.'), '/safety/permits/' || t.id, 'safety_permits', t.id,
        'fsf:permit-issued:' || t.id, c.actor_id);
    elsif p_command = 'permit_sign_on' then
      if t.status <> 'issued' then raise exception 'AP: Sign on to an issued permit.'; end if;
      if t.valid_from > v_now + interval '15 minutes' then raise exception 'AP: This permit starts at %.', to_char(t.valid_from at time zone 'Asia/Kolkata', 'HH24:MI'); end if;
      if t.valid_until <= v_now then raise exception 'AP: This permit has expired. Raise a new one.'; end if;
      if t.issued_by = c.actor_id then raise exception 'AP: The person doing the work signs on, not the issuer.'; end if;
      update public.safety_permits set status = 'active', accepted_by = c.actor_id, accepted_at = v_now, updated_at = v_now where id = t.id returning * into t;
    elsif p_command = 'permit_close' then
      if t.status not in ('issued', 'active') then raise exception 'AP: Only an issued or active permit is signed off.'; end if;
      update public.safety_permits set status = 'closed', closed_by = c.actor_id, closed_at = v_now, close_note = private.ap_text(p ->> 'note', 'Sign-off note', 5, 300), updated_at = v_now
        where id = t.id returning * into t;
      perform private.fsf_resolve_notifications(c.company_id, 'fsf:permit-issued:' || t.id);
    else
      if t.status not in ('requested', 'issued', 'active') then raise exception 'AP: This permit is already closed.'; end if;
      if t.requested_by <> c.actor_id and not (c.role = any(v_supervisors)) then raise exception 'AP: Only the requester or a supervisor can cancel this permit.'; end if;
      update public.safety_permits set status = 'cancelled', cancelled_by = c.actor_id, cancelled_at = v_now, cancel_reason = private.ap_text(p ->> 'reason', 'Reason', 5, 300), updated_at = v_now
        where id = t.id returning * into t;
      perform private.fsf_resolve_notifications(c.company_id, 'fsf:permit:' || t.id);
    end if;
    insert into public.audit_logs(company_id, actor_id, action, entity_type, entity_id, metadata_json)
      values (c.company_id, c.actor_id, 'safety_' || p_command, 'safety_permits', t.id, jsonb_build_object('status', t.status));
    return private.fsf_permit_row(t);

  elsif p_command = 'permit_get' then
    perform private.ap_keys(p, array['id']);
    select * into t from public.safety_permits where id = private.ap_uuid(p, 'id') and company_id = c.company_id;
    if t.id is null then raise exception 'AP: This permit was not found.'; end if;
    return private.fsf_permit_row(t) || jsonb_build_object('precaution_keys', to_jsonb(private.fsf_permit_keys(t.permit_type)), 'media', private.fsf_media(c.company_id, 'safety_permit', t.id),
      'can_issue', c.role = any(v_supervisors) and t.requested_by <> c.actor_id, 'can_close', c.role = any(v_supervisors),
      'can_sign_on', c.role = any(v_floor) and t.issued_by is distinct from c.actor_id, 'is_requester', t.requested_by = c.actor_id);

  elsif p_command = 'permits' then
    perform private.ap_keys(p, array['page', 'status', 'permit_type', 'search']);
    v_page := private.fsf_page(p);
    v_status := nullif(p ->> 'status', ''); v_kind := nullif(p ->> 'permit_type', ''); v_search := nullif(btrim(coalesce(p ->> 'search', '')), '');
    if v_status is not null and v_status not in ('requested', 'issued', 'active', 'closed', 'cancelled', 'live') then raise exception 'AP: Invalid status.'; end if;
    if v_kind is not null and v_kind not in ('hot_work', 'confined_space', 'work_at_height', 'electrical_isolation') then raise exception 'AP: Invalid type.'; end if;
    select count(*), coalesce(jsonb_agg(x.j order by x.k) filter (where x.k > (v_page - 1) * 10 and x.k <= v_page * 10), '[]'::jsonb) into v_total, v_rows from (
      select private.fsf_permit_row(y) j, row_number() over (order by y.valid_from desc, y.id) k from public.safety_permits y
      where y.company_id = c.company_id and (v_kind is null or y.permit_type = v_kind)
        and (v_status is null or (v_status = 'live' and y.status in ('requested', 'issued', 'active')) or y.status = v_status)
        and (v_search is null or y.permit_number ilike '%' || v_search || '%' or y.area ilike '%' || v_search || '%' or y.work_description ilike '%' || v_search || '%')) x;
    return jsonb_build_object('rows', v_rows, 'page', v_page, 'total_count', v_total);

  -- ================================================================ FS-60 daily checklists
  elsif p_command = 'checklist_templates' then
    perform private.ap_keys(p, array[]::text[]);
    perform private.fsf_seed_checklists(c.company_id);
    return jsonb_build_object('templates', coalesce((select jsonb_agg(jsonb_build_object('id', x.id, 'code', x.code, 'area_kind', x.area_kind, 'title', x.title, 'title_hi', x.title_hi, 'items', x.items)
      order by array_position(array['furnace', 'press', 'general'], x.area_kind), x.title) from public.safety_checklist_templates x where x.company_id = c.company_id and x.is_active), '[]'::jsonb));

  elsif p_command = 'checklist_today' then
    perform private.ap_keys(p, array[]::text[]);
    perform private.fsf_seed_checklists(c.company_id);
    -- One furnace and one area check per day; one press check per active press per day.
    return jsonb_build_object('business_date', v_today, 'checks', coalesce((select jsonb_agg(x.j order by x.o, x.n) from (
      select jsonb_build_object('template_id', tp.id, 'code', tp.code, 'area_kind', tp.area_kind, 'title', tp.title, 'title_hi', tp.title_hi, 'machine_id', m.id, 'machine_name', m.machine_name,
        'run', (select jsonb_build_object('id', r.id, 'done_by', private.fsf_name(coalesce(r.operator_id, r.done_by)), 'done_at', r.done_at, 'failed_count', r.failed_count)
          from public.safety_checklist_runs r where r.company_id = c.company_id and r.template_id = tp.id and r.run_date = v_today and r.machine_id is not distinct from m.id)) j,
        array_position(array['furnace', 'press', 'general'], tp.area_kind) o, coalesce(m.machine_name, '') n
      from public.safety_checklist_templates tp
      left join public.machines m on tp.area_kind = 'press' and m.company_id = c.company_id and coalesce(m.is_active, true) and m.machine_type = 'extrusion_press'
      where tp.company_id = c.company_id and tp.is_active and (tp.area_kind <> 'press' or m.id is not null)) x), '[]'::jsonb));

  elsif p_command = 'checklist_submit' then
    perform private.ap_keys(p, array['request_id', 'template_id', 'machine_id', 'answers', 'notes', 'operator_token']);
    v_req := private.ap_uuid(p, 'request_id');
    select * into run from public.safety_checklist_runs where company_id = c.company_id and request_id = v_req;
    if run.id is not null then return jsonb_build_object('id', run.id, 'failed_count', run.failed_count, 'task_id', run.task_id, 'replayed', true); end if;
    select * into tpl from public.safety_checklist_templates where id = private.ap_uuid(p, 'template_id') and company_id = c.company_id and is_active;
    if tpl.id is null then raise exception 'AP: This checklist was not found.'; end if;
    v_machine := private.fsf_machine(c.company_id, p, 'machine_id', tpl.area_kind = 'press');
    if tpl.area_kind <> 'press' then v_machine := null; end if;
    if jsonb_typeof(p -> 'answers') <> 'object' then raise exception 'AP: Answer every item.'; end if;
    if jsonb_typeof(coalesce(p -> 'notes', '{}'::jsonb)) <> 'object' then raise exception 'AP: Invalid request.'; end if;
    select array_agg(i ->> 'key'), array_agg(i ->> 'en') into v_keys, v_labels from jsonb_array_elements(tpl.items) i;
    if exists (select 1 from jsonb_object_keys(p -> 'answers') k where not (k = any(v_keys))) or exists (select 1 from jsonb_object_keys(coalesce(p -> 'notes', '{}'::jsonb)) k where not (k = any(v_keys))) then
      raise exception 'AP: Invalid request.';
    end if;
    v_failed := 0; v_note := '';
    foreach v_key in array v_keys loop
      v_answer := p -> 'answers' ->> v_key;
      if v_answer is null or v_answer not in ('ok', 'not_ok', 'na') then raise exception 'AP: Answer every item.'; end if;
      if v_answer = 'not_ok' then
        v_failed := v_failed + 1;
        v_text := private.ap_text(p -> 'notes' ->> v_key, 'What is wrong', 3, 300, false);
        if v_text is null then raise exception 'AP: Say what is wrong for each item marked not OK.'; end if;
        v_note := v_note || '• ' || v_labels[array_position(v_keys, v_key)] || ': ' || v_text || E'\n';
      end if;
    end loop;
    v_operator := private.fsf_operator(c.company_id, c.actor_id, p);
    if exists (select 1 from public.safety_checklist_runs r where r.company_id = c.company_id and r.template_id = tpl.id and r.run_date = v_today and r.machine_id is not distinct from v_machine) then
      raise exception 'AP: This check is already done today.';
    end if;
    insert into public.safety_checklist_runs(company_id, request_id, template_id, run_date, machine_id, answers, notes, failed_count, done_by, operator_id, done_at)
      values (c.company_id, v_req, tpl.id, v_today, v_machine, p -> 'answers', coalesce(p -> 'notes', '{}'::jsonb), v_failed, c.actor_id, v_operator, v_now) returning * into run;
    if v_failed > 0 then
      v_text := concat(tpl.title, coalesce(' — ' || (select m.machine_name from public.machines m where m.id = v_machine), ''));
      insert into public.tasks(company_id, task_type, title, description, priority, status, due_date, related_entity_type, related_entity_id, created_by)
        values (c.company_id, 'safety_check', concat('Fix before work: ', v_text), concat(v_failed, ' item(s) not OK on ', to_char(v_today, 'DD-MM-YYYY'), E':\n', v_note, 'Checked by ', private.fsf_name(v_operator), '.'),
          case when tpl.area_kind = 'furnace' then 'urgent' else 'high' end, 'open', v_today, 'safety_checklist_runs', run.id, c.actor_id) returning id into v_task;
      update public.safety_checklist_runs set task_id = v_task where id = run.id returning * into run;
      perform private.fsf_notify(c.company_id, array['factory_manager', 'production_manager'], null, 'safety_checklist', case when tpl.area_kind = 'furnace' then 'critical' else 'warning' end,
        concat('Safety check failed: ', v_text),
        concat(case when tpl.area_kind = 'furnace' and (p -> 'answers' ->> 'charge_dry') = 'not_ok' then 'Do not charge the furnace until the charge is dry. ' else '' end, v_failed, ' item(s) not OK. ', left(v_note, 300)),
        '/tasks', 'safety_checklist_runs', run.id, 'fsf:check:' || run.id, c.actor_id);
    end if;
    return jsonb_build_object('id', run.id, 'failed_count', run.failed_count, 'task_id', run.task_id);

  elsif p_command = 'checklist_get' then
    perform private.ap_keys(p, array['id']);
    select * into run from public.safety_checklist_runs where id = private.ap_uuid(p, 'id') and company_id = c.company_id;
    if run.id is null then raise exception 'AP: This checklist was not found.'; end if;
    select * into tpl from public.safety_checklist_templates where id = run.template_id;
    return jsonb_build_object('id', run.id, 'title', tpl.title, 'title_hi', tpl.title_hi, 'items', tpl.items, 'answers', run.answers, 'notes', run.notes, 'run_date', run.run_date,
      'machine_name', (select m.machine_name from public.machines m where m.id = run.machine_id), 'done_by', private.fsf_name(coalesce(run.operator_id, run.done_by)), 'done_at', run.done_at,
      'failed_count', run.failed_count, 'task_id', run.task_id, 'media', private.fsf_media(c.company_id, 'checklist_run', run.id));

  elsif p_command = 'checklist_runs' then
    perform private.ap_keys(p, array['page', 'failed_only', 'search']);
    v_page := private.fsf_page(p); v_search := nullif(btrim(coalesce(p ->> 'search', '')), '');
    select count(*), coalesce(jsonb_agg(x.j order by x.k) filter (where x.k > (v_page - 1) * 10 and x.k <= v_page * 10), '[]'::jsonb) into v_total, v_rows from (
      select jsonb_build_object('id', r.id, 'run_date', r.run_date, 'title', tp.title, 'machine_name', m.machine_name, 'failed_count', r.failed_count,
        'done_by', private.fsf_name(coalesce(r.operator_id, r.done_by)), 'done_at', r.done_at, 'task_id', r.task_id) j, row_number() over (order by r.done_at desc, r.id) k
      from public.safety_checklist_runs r join public.safety_checklist_templates tp on tp.id = r.template_id left join public.machines m on m.id = r.machine_id
      where r.company_id = c.company_id and (not private.fsf_bool(p, 'failed_only') or r.failed_count > 0)
        and (v_search is null or tp.title ilike '%' || v_search || '%' or coalesce(m.machine_name, '') ilike '%' || v_search || '%')) x;
    return jsonb_build_object('rows', v_rows, 'page', v_page, 'total_count', v_total);

  -- ================================================================ FS-60 PPE register
  elsif p_command = 'ppe_issue' then
    perform private.ap_keys(p, array['employee_user_id', 'employee_name', 'item', 'item_detail', 'size', 'quantity', 'replace_after_days', 'note']);
    v_user := private.ap_uuid(p, 'employee_user_id', false);
    if v_user is not null and not exists (select 1 from public.app_users u where u.id = v_user and u.company_id = c.company_id and u.is_active) then raise exception 'AP: This employee was not found.'; end if;
    v_text := coalesce(private.ap_text(p ->> 'employee_name', 'Employee name', 2, 80, v_user is null), private.fsf_name(v_user));
    v_kind := p ->> 'item';
    if v_kind is null or v_kind not in ('safety_shoes', 'helmet', 'heat_gloves', 'cut_gloves', 'aluminised_apron', 'face_shield', 'goggles', 'ear_protection', 'respirator', 'high_vis_vest', 'other') then
      raise exception 'AP: Choose the PPE item.';
    end if;
    v_qty := coalesce(nullif(p ->> 'quantity', '')::integer, 1);
    if v_qty not between 1 and 20 then raise exception 'AP: Quantity must be 1 to 20.'; end if;
    v_days := nullif(p ->> 'replace_after_days', '')::integer;
    if v_days is not null and v_days not between 1 and 730 then raise exception 'AP: Replace after 1 to 730 days.'; end if;
    insert into public.ppe_issues(company_id, employee_user_id, employee_name, item, item_detail, size, quantity, issued_on, replace_by, issued_by, note)
      values (c.company_id, v_user, v_text, v_kind, private.ap_text(p ->> 'item_detail', 'Item', 2, 80, v_kind = 'other'), private.ap_text(p ->> 'size', 'Size', 1, 12, false), v_qty, v_today,
        case when v_days is not null then v_today + v_days end, c.actor_id, private.ap_text(p ->> 'note', 'Note', 2, 300, false)) returning id into v_id;
    return jsonb_build_object('id', v_id);

  elsif p_command = 'ppe_return' then
    perform private.ap_keys(p, array['id', 'condition']);
    if coalesce(p ->> 'condition', '') not in ('worn_out', 'damaged', 'lost', 'left_company') then raise exception 'AP: Choose why it came back.'; end if;
    update public.ppe_issues set returned_on = v_today, return_condition = p ->> 'condition'
      where id = private.ap_uuid(p, 'id') and company_id = c.company_id and returned_on is null returning id into v_id;
    if v_id is null then raise exception 'AP: This issue was not found or is already returned.'; end if;
    return jsonb_build_object('id', v_id);

  elsif p_command = 'ppe_list' then
    perform private.ap_keys(p, array['page', 'search', 'item', 'due_only']);
    if not (c.role = any(v_ppe) or c.role = 'quality') then raise exception 'Not permitted' using errcode = '42501'; end if;
    v_page := private.fsf_page(p); v_search := nullif(btrim(coalesce(p ->> 'search', '')), ''); v_kind := nullif(p ->> 'item', '');
    select count(*), coalesce(jsonb_agg(x.j order by x.k) filter (where x.k > (v_page - 1) * 10 and x.k <= v_page * 10), '[]'::jsonb) into v_total, v_rows from (
      select jsonb_build_object('id', y.id, 'employee_name', y.employee_name, 'item', y.item, 'item_detail', y.item_detail, 'size', y.size, 'quantity', y.quantity, 'issued_on', y.issued_on,
        'replace_by', y.replace_by, 'due', y.returned_on is null and y.replace_by is not null and y.replace_by <= v_today + 7, 'issued_by', private.fsf_name(y.issued_by),
        'returned_on', y.returned_on, 'return_condition', y.return_condition, 'note', y.note) j, row_number() over (order by y.issued_on desc, y.created_at desc, y.id) k
      from public.ppe_issues y where y.company_id = c.company_id and (v_kind is null or y.item = v_kind)
        and (not private.fsf_bool(p, 'due_only') or (y.returned_on is null and y.replace_by is not null and y.replace_by <= v_today + 7))
        and (v_search is null or y.employee_name ilike '%' || v_search || '%')) x;
    return jsonb_build_object('rows', v_rows, 'page', v_page, 'total_count', v_total, 'can_issue', c.role = any(v_ppe));

  -- ================================================================ FS-87 photo and voice
  elsif p_command = 'add_media' then
    perform private.ap_keys(p, array['parent_kind', 'parent_id', 'kind', 'storage_path', 'mime_type', 'size_bytes', 'duration_seconds']);
    v_kind := p ->> 'parent_kind';
    if v_kind is null or v_kind not in ('help_call', 'safety_incident', 'safety_permit', 'checklist_run', 'breakdown', 'ncr') then raise exception 'AP: Invalid request.'; end if;
    v_id := private.ap_uuid(p, 'parent_id');
    if not private.fsf_parent_ok(c.company_id, v_kind, v_id) then raise exception 'AP: The record for this photo or voice note was not found.'; end if;
    v_text := p ->> 'kind';
    if v_text is null or v_text not in ('photo', 'voice') then raise exception 'AP: Invalid request.'; end if;
    v_path := p ->> 'storage_path';
    if v_path is null or v_path like '%..%' or v_path !~ '^[0-9a-f-]{36}/[a-z_]+/[0-9a-f-]{36}/[0-9a-f-]{36}\.(jpg|png|webp|webm|ogg|m4a|mp3)$'
      or split_part(v_path, '/', 1) <> c.company_id::text or split_part(v_path, '/', 2) <> v_kind or split_part(v_path, '/', 3) <> v_id::text then
      raise exception 'AP: Upload the file again.';
    end if;
    if not exists (select 1 from storage.objects o where o.bucket_id = 'floor-media' and o.name = v_path) then raise exception 'AP: The uploaded file was not found. Upload it again.'; end if;
    v_note := p ->> 'mime_type';
    if v_note is null or (v_text = 'photo' and v_note not in ('image/jpeg', 'image/png', 'image/webp')) or (v_text = 'voice' and v_note not in ('audio/webm', 'audio/ogg', 'audio/mp4', 'audio/mpeg')) then
      raise exception 'AP: Photos must be JPG, PNG or WEBP; voice notes WEBM, OGG, M4A or MP3.';
    end if;
    if coalesce(p ->> 'size_bytes', '') !~ '^[0-9]{1,8}$' or (p ->> 'size_bytes')::bigint not between 1 and 5242880 then raise exception 'AP: A photo or voice note must be 5 MB or less.'; end if;
    if v_text = 'voice' and (coalesce(p ->> 'duration_seconds', '') !~ '^[0-9]{1,3}$' or (p ->> 'duration_seconds')::integer not between 1 and 120) then
      raise exception 'AP: A voice note is 1 to 120 seconds.';
    end if;
    insert into public.floor_media(company_id, parent_kind, parent_id, kind, storage_path, mime_type, size_bytes, duration_seconds, uploaded_by)
      values (c.company_id, v_kind, v_id, v_text, v_path, v_note, (p ->> 'size_bytes')::bigint, case when v_text = 'voice' then (p ->> 'duration_seconds')::integer end, c.actor_id)
      on conflict (company_id, storage_path) do nothing returning id into v_req;
    return jsonb_build_object('id', v_req, 'media', private.fsf_media(c.company_id, v_kind, v_id));

  elsif p_command = 'media' then
    perform private.ap_keys(p, array['parent_kind', 'parent_id']);
    v_kind := p ->> 'parent_kind';
    v_id := private.ap_uuid(p, 'parent_id');
    if v_kind is null or not private.fsf_parent_ok(c.company_id, v_kind, v_id) then raise exception 'AP: This record was not found.'; end if;
    -- The caller's own company folder is returned so a screen can upload more files under it.
    return jsonb_build_object('media', private.fsf_media(c.company_id, v_kind, v_id), 'company_id', c.company_id);

  -- ================================================================ FS-34 queued-entry conflicts for supervisors
  elsif p_command = 'sync_conflicts' then
    perform private.ap_keys(p, array['page', 'state']);
    v_page := private.fsf_page(p); v_status := coalesce(nullif(p ->> 'state', ''), 'open');
    if v_status not in ('open', 'resolved', 'all') then raise exception 'AP: Invalid filter.'; end if;
    select count(*), coalesce(jsonb_agg(x.j order by x.k) filter (where x.k > (v_page - 1) * 10 and x.k <= v_page * 10), '[]'::jsonb) into v_total, v_rows from (
      select jsonb_build_object('request_id', o.request_id, 'person', private.fsf_name(o.actor_id), 'rpc', o.rpc, 'command', o.command, 'message', o.message, 'queued_at', o.queued_at,
        'received_at', o.received_at, 'resolved_at', o.resolved_at, 'resolution', o.resolution) j, row_number() over (order by (o.resolved_at is null) desc, o.received_at desc, o.request_id) k
      from public.offline_receipts o where o.company_id = c.company_id and o.state = 'conflict'
        and (v_status = 'all' or (v_status = 'open' and o.resolved_at is null) or (v_status = 'resolved' and o.resolved_at is not null))) x;
    return jsonb_build_object('rows', v_rows, 'page', v_page, 'total_count', v_total,
      'open_count', (select count(*) from public.offline_receipts o where o.company_id = c.company_id and o.state = 'conflict' and o.resolved_at is null));
  end if;

  raise exception 'AP: Unknown request.';
end;
$$;
revoke all on function public.ap_floor(text, jsonb) from public, anon;
grant execute on function public.ap_floor(text, jsonb) to authenticated;

-- ---------------------------------------------------------------------------------------------------------------
-- FS-34: help calls, incident reports and daily checklists may be queued on the phone and sent once.
-- (Same function as Autopilot batch 6 with three more allowed entries.)
-- ---------------------------------------------------------------------------------------------------------------
create or replace function public.ap_offline(p_command text, p_payload jsonb)
returns jsonb language plpgsql security definer set search_path = public, private as $$
declare c record; r public.offline_receipts%rowtype; v_id uuid; v_rpc text; v_cmd text; v_hash text; v_result jsonb; v_msg text; v_state text; v_page integer := private.ap3_page(p_payload); v_rows jsonb;
begin
  select * into c from private.ap_ctx();
  if p_command = 'submit' then
    perform private.ap_keys(p_payload, array['request_id', 'rpc', 'command', 'payload', 'queued_at']);
    v_id := private.ap_uuid(p_payload, 'request_id'); v_rpc := p_payload ->> 'rpc'; v_cmd := p_payload ->> 'command';
    if (v_rpc, v_cmd) not in (('ap_press', 'push'), ('ap_dispatch', 'scan'), ('ap_sampling', 'sample_record'),
        ('ap_floor', 'help_raise'), ('ap_floor', 'incident_report'), ('ap_floor', 'checklist_submit')) or jsonb_typeof(p_payload -> 'payload') <> 'object' then
      raise exception 'AP: This entry cannot be sent from the offline queue.';
    end if;
    v_hash := md5(jsonb_build_array(v_rpc, v_cmd, p_payload -> 'payload')::text);
    perform pg_advisory_xact_lock(hashtextextended(c.company_id::text || ':offline:' || v_id::text, 0));
    select * into r from public.offline_receipts where company_id = c.company_id and request_id = v_id;
    if r.request_id is not null then
      if r.actor_id <> c.actor_id or r.payload_hash <> v_hash then raise exception 'AP: This entry identity was already used for different details.'; end if;
      return jsonb_build_object('state', r.state, 'result', r.result, 'message', r.message, 'replayed', true);
    end if;
    begin
      execute format('select public.%I($1, $2)', v_rpc) into v_result using v_cmd, p_payload -> 'payload';
      v_state := 'applied';
    exception when sqlstate 'P0001' or sqlstate '23514' or sqlstate '23505' or sqlstate '23503' or sqlstate '42501' or sqlstate '22P02' or sqlstate '23P01' then
      v_state := 'conflict'; v_msg := regexp_replace(sqlerrm, '^AP: ', '');
      if sqlstate = '42501' then v_msg := 'This record or action is not available to your current session.'; end if;
    end;
    insert into public.offline_receipts(company_id, request_id, actor_id, rpc, command, payload_hash, state, result, message, queued_at)
      values (c.company_id, v_id, c.actor_id, v_rpc, v_cmd, v_hash, v_state, v_result, v_msg, nullif(p_payload ->> 'queued_at', '')::timestamptz);
    return jsonb_build_object('state', v_state, 'result', v_result, 'message', v_msg, 'replayed', false);
  elsif p_command = 'conflicts' then
    perform private.ap_keys(p_payload, array['page']);
    select coalesce(jsonb_agg(to_jsonb(x) - 'k' order by x.k), '[]') into v_rows from (
      select o.request_id, o.rpc, o.command, o.message, o.queued_at, o.received_at, row_number() over (order by o.received_at desc, o.request_id) k
      from public.offline_receipts o where o.company_id = c.company_id and o.actor_id = c.actor_id and o.state = 'conflict' and o.resolved_at is null) x
      where x.k > (v_page - 1) * 10 and x.k <= v_page * 10;
    return jsonb_build_object('rows', v_rows, 'page', v_page, 'total_count', (select count(*) from public.offline_receipts where company_id = c.company_id and actor_id = c.actor_id and state = 'conflict' and resolved_at is null));
  elsif p_command = 'resolve' then
    perform private.ap_keys(p_payload, array['request_id', 'resolution']);
    if coalesce(p_payload ->> 'resolution', '') not in ('discarded', 'redone') then raise exception 'AP: Choose discard or redone.'; end if;
    update public.offline_receipts set resolved_at = clock_timestamp(), resolution = p_payload ->> 'resolution'
      where company_id = c.company_id and request_id = private.ap_uuid(p_payload, 'request_id') and actor_id = c.actor_id and state = 'conflict' and resolved_at is null;
    if not found then raise exception 'AP: This conflict is already resolved.'; end if;
    return jsonb_build_object('resolved', true);
  end if;
  raise exception 'AP: Unknown request.';
end;
$$;
revoke all on function public.ap_offline(text, jsonb) from public, anon;
grant execute on function public.ap_offline(text, jsonb) to authenticated;

-- ---------------------------------------------------------------------------------------------------------------
-- FS-35: "show both languages" beside the floor language (the person's own row only)
-- ---------------------------------------------------------------------------------------------------------------
create or replace function public.ap_language(p_command text, p_payload jsonb)
returns jsonb language plpgsql security definer set search_path = public, private as $$
declare c record; v_lang text; v_bi boolean;
begin
  select * into c from private.ap_ctx(null);
  if p_command = 'get' then
    perform private.ap_keys(p_payload, array[]::text[]);
    return coalesce((select jsonb_build_object('language', l.language, 'bilingual', l.bilingual) from public.user_language_preferences l where l.user_id = c.actor_id and l.company_id = c.company_id),
      jsonb_build_object('language', 'en', 'bilingual', false));
  elsif p_command = 'set' then
    perform private.ap_keys(p_payload, array['language', 'bilingual']);
    v_lang := p_payload ->> 'language';
    if v_lang is null or v_lang not in ('en', 'hi') then raise exception 'AP: Choose English or Hindi.'; end if;
    v_bi := private.fsf_bool(p_payload, 'bilingual');
    insert into public.user_language_preferences(user_id, company_id, language, bilingual) values (c.actor_id, c.company_id, v_lang, v_bi)
      on conflict (user_id) do update set language = excluded.language, bilingual = excluded.bilingual, company_id = excluded.company_id, updated_at = clock_timestamp();
    return jsonb_build_object('language', v_lang, 'bilingual', v_bi);
  end if;
  raise exception 'AP: Unknown request.';
end;
$$;
revoke all on function public.ap_language(text, jsonb) from public, anon;
grant execute on function public.ap_language(text, jsonb) to authenticated;

-- ---------------------------------------------------------------------------------------------------------------
-- Live screens: the help board and the wall refresh when a call or an incident changes. Realtime delivers rows only
-- through row-level security, so internal staff of the same company get a read policy (writes stay gateway-only).
-- ---------------------------------------------------------------------------------------------------------------
grant select on public.floor_help_calls, public.safety_incidents to authenticated;
drop policy if exists floor_help_calls_read on public.floor_help_calls;
create policy floor_help_calls_read on public.floor_help_calls for select to authenticated using (
  company_id = public.get_current_user_company_id()
  and public.get_current_user_role() in ('owner', 'admin', 'production_manager', 'production', 'factory_manager', 'quality', 'inventory_manager', 'dispatch_manager', 'dispatch',
    'sales_manager', 'sales', 'accounts', 'viewer'));
drop policy if exists safety_incidents_read on public.safety_incidents;
create policy safety_incidents_read on public.safety_incidents for select to authenticated using (
  company_id = public.get_current_user_company_id()
  and public.get_current_user_role() in ('owner', 'admin', 'production_manager', 'production', 'factory_manager', 'quality', 'inventory_manager', 'dispatch_manager', 'dispatch',
    'sales_manager', 'sales', 'accounts', 'viewer'));
do $$
declare t text;
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    foreach t in array array['floor_help_calls', 'safety_incidents'] loop
      if not exists (select 1 from pg_publication_rel pr join pg_publication p on p.oid = pr.prpubid
        where p.pubname = 'supabase_realtime' and pr.prrelid = ('public.' || quote_ident(t))::regclass) then
        execute format('alter publication supabase_realtime add table public.%I', t);
      end if;
    end loop;
  end if;
end $$;

-- ---------------------------------------------------------------------------------------------------------------
-- Storage: floor photos and voice notes (company folder first; written and read by internal staff only)
-- ---------------------------------------------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('floor-media', 'floor-media', false, 5242880, array['image/jpeg', 'image/png', 'image/webp', 'audio/webm', 'audio/ogg', 'audio/mp4', 'audio/mpeg'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "floor media read" on storage.objects;
create policy "floor media read" on storage.objects
  for select using (
    bucket_id = 'floor-media'
    and (storage.foldername(name))[1] = public.get_current_user_company_id()::text
    and public.get_current_user_role() in ('owner', 'admin', 'production_manager', 'production', 'factory_manager', 'quality', 'inventory_manager', 'dispatch_manager', 'dispatch',
      'sales_manager', 'sales', 'accounts', 'viewer')
  );
drop policy if exists "floor media insert" on storage.objects;
create policy "floor media insert" on storage.objects
  for insert with check (
    bucket_id = 'floor-media'
    and (storage.foldername(name))[1] = public.get_current_user_company_id()::text
    and (storage.foldername(name))[2] in ('help_call', 'safety_incident', 'safety_permit', 'checklist_run', 'breakdown', 'ncr')
    and public.get_current_user_role() in ('owner', 'admin', 'production_manager', 'production', 'factory_manager', 'quality', 'inventory_manager', 'dispatch_manager', 'dispatch',
      'sales_manager', 'sales', 'accounts')
  );

commit;
