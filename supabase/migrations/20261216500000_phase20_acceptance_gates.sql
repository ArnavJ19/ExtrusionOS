-- Phase 20 (§55): mandatory go-live gates for factory acceptance and production release.
--
-- What already existed and is kept (20261205090000_fs_go_live_readiness.sql):
--   * public.get_go_live_readiness(): role accounts, master-data completeness and the signed cutover plan;
--   * private.go_live_evidence: role walkthrough sign-offs (and older pilot evidence), append-only;
--   * /settings/go-live showed an average completion percentage over all of it.
--
-- What this migration adds:
--   1. private.p20_gates(): the 27 §55 gates in four tracks. Engineering decides software release; manufacturing,
--      finance and factory implementation decide factory acceptance. Every gate is mandatory: a release is authorised
--      only when every gate passes. No gate is averaged into a score.
--   2. public.acceptance_evidence: append-only results recorded by an owner or administrator, each confirmed or
--      disputed by a second person. Engineering results name the 40-character commit they verified and count only for
--      the build that reports that commit.
--   3. private.p20_gate_states(): each gate's state from the live records it can measure (security checks, inventory
--      integrity, incidents, masters, cutover, pricing and payment rules, devices, continuity drills, walkthroughs)
--      and from its latest confirmed evidence.
--   4. public.acceptance_command for owner and admin: status, history, evidence.record, evidence.review.
--   5. private.go_live_roles() also lists the sales manager, dispatch manager and factory manager roles added on
--      7 Dec 2026, so their accounts and walkthroughs are counted.
--
-- Nothing here records a sign-off, commissioning, reconciliation or integration result on anyone's behalf; with no
-- evidence a gate stays open.

begin;

-- ---------------------------------------------------------------------------------------------------------------
-- 0. Roles counted by go-live readiness: the existing 13 plus the three added with staff direct logins.
-- ---------------------------------------------------------------------------------------------------------------
create or replace function private.go_live_roles() returns text[]
language sql immutable set search_path = '' as $$
  select array['owner','admin','sales_manager','sales','accounts','production_manager','production','quality',
    'inventory_manager','dispatch_manager','dispatch','factory_manager','dealer_admin','dealer_staff','viewer','portal_customer']
$$;

-- Departmental roles that must have an active account before go-live (proposed, D-50).
create function private.p20_required_roles() returns text[]
language sql immutable set search_path = '' as $$
  select array['owner','admin','sales','accounts','production_manager','production','quality','inventory_manager','dispatch']
$$;

-- ---------------------------------------------------------------------------------------------------------------
-- 1. Gate catalogue. basis: automatic (measured only), evidence (recorded only) or both (measured and recorded).
--    release_bound: the evidence names the commit it verified. na_allowed: "not applicable" is a valid outcome.
-- ---------------------------------------------------------------------------------------------------------------
create function private.p20_gates() returns jsonb
language sql immutable set search_path = '' as $$
  select jsonb_build_array(
    jsonb_build_object('key','eng_release_gates','track','engineering','basis','evidence','release_bound',true,'na_allowed',false,
      'label','All applicable release gates pass','href',null),
    jsonb_build_object('key','eng_native_postgres','track','engineering','basis','evidence','release_bound',true,'na_allowed',false,
      'label','Native PostgreSQL verification passes','href',null),
    jsonb_build_object('key','eng_database_contracts','track','engineering','basis','evidence','release_bound',true,'na_allowed',false,
      'label','Generated database contracts match the migration chain','href',null),
    jsonb_build_object('key','eng_migration_reconciliation','track','engineering','basis','both','release_bound',true,'na_allowed',false,
      'label','Migration reconciliation complete','href','/settings/continuity'),
    jsonb_build_object('key','eng_security_review','track','engineering','basis','both','release_bound',true,'na_allowed',false,
      'label','Security review complete','href','/settings/security/verification'),
    jsonb_build_object('key','eng_integrity_defects','track','engineering','basis','both','release_bound',false,'na_allowed',false,
      'label','No unresolved critical data-integrity defect','href','/inventory/authority/integrity'),

    jsonb_build_object('key','mfg_profile_master','track','manufacturing','basis','both','release_bound',false,'na_allowed',false,
      'label','Master profile data approved','href','/profiles/database'),
    jsonb_build_object('key','mfg_die_compatibility','track','manufacturing','basis','automatic','release_bound',false,'na_allowed',false,
      'label','Die compatibility verified','href','/dies/database'),
    jsonb_build_object('key','mfg_alloy_specifications','track','manufacturing','basis','automatic','release_bound',false,'na_allowed',false,
      'label','Alloy specifications approved','href','/quality/alloy-specifications'),
    jsonb_build_object('key','mfg_opening_stock','track','manufacturing','basis','both','release_bound',false,'na_allowed',false,
      'label','Physical opening stock reconciled','href','/settings/data/cutover'),
    jsonb_build_object('key','mfg_genealogy','track','manufacturing','basis','evidence','release_bound',false,'na_allowed',false,
      'label','Material genealogy verified','href','/quality/trace'),
    jsonb_build_object('key','mfg_hold_recall','track','manufacturing','basis','evidence','release_bound',false,'na_allowed',false,
      'label','Quality hold and recall procedures tested','href','/quality'),
    jsonb_build_object('key','mfg_workflows','track','manufacturing','basis','evidence','release_bound',false,'na_allowed',false,
      'label','Production and foundry workflows accepted','href','/production'),

    jsonb_build_object('key','fin_pricing_policies','track','finance','basis','both','release_bound',false,'na_allowed',false,
      'label','Approved pricing policies configured','href','/tasks/commercial/database?view=pricing'),
    jsonb_build_object('key','fin_opening_balances','track','finance','basis','both','release_bound',false,'na_allowed',false,
      'label','Opening balances reconciled','href','/settings/data/cutover'),
    jsonb_build_object('key','fin_tally','track','finance','basis','evidence','release_bound',false,'na_allowed',true,
      'label','Tally reconciliation verified','href','/invoices/tally'),
    jsonb_build_object('key','fin_payment_controls','track','finance','basis','both','release_bound',false,'na_allowed',false,
      'label','Payment controls verified','href','/settings/authority/coverage'),
    jsonb_build_object('key','fin_dispatch_clearance','track','finance','basis','evidence','release_bound',false,'na_allowed',false,
      'label','Dispatch clearance verified','href','/dispatches'),
    jsonb_build_object('key','fin_gst','track','finance','basis','evidence','release_bound',false,'na_allowed',true,
      'label','GST integration acceptance recorded','href','/invoices/einvoice'),

    jsonb_build_object('key','fac_accounts','track','factory','basis','automatic','release_bound',false,'na_allowed',false,
      'label','Departmental accounts configured','href','/settings/access'),
    jsonb_build_object('key','fac_walkthroughs','track','factory','basis','automatic','release_bound',false,'na_allowed',false,
      'label','Role-based walkthroughs completed','href','/settings/go-live#walkthroughs'),
    jsonb_build_object('key','fac_training','track','factory','basis','evidence','release_bound',false,'na_allowed',false,
      'label','Staff trained','href','/tasks/practice'),
    jsonb_build_object('key','fac_equipment','track','factory','basis','both','release_bound',false,'na_allowed',true,
      'label','Physical equipment commissioned','href','/foundry/instruments'),
    jsonb_build_object('key','fac_offline','track','factory','basis','automatic','release_bound',false,'na_allowed',false,
      'label','Offline operation tested','href','/settings/continuity/drills?kind=offline_outage'),
    jsonb_build_object('key','fac_qr','track','factory','basis','evidence','release_bound',false,'na_allowed',true,
      'label','QR workflows tested','href','/floor'),
    jsonb_build_object('key','fac_parallel_run','track','factory','basis','evidence','release_bound',false,'na_allowed',false,
      'label','Parallel factory operation reconciled','href',null),
    jsonb_build_object('key','fac_backup_drill','track','factory','basis','automatic','release_bound',false,'na_allowed',false,
      'label','Backup restoration drill completed','href','/settings/continuity/drills?kind=database_restore')
  )
$$;

-- ---------------------------------------------------------------------------------------------------------------
-- 2. Evidence register.
-- ---------------------------------------------------------------------------------------------------------------
create table public.acceptance_evidence (
  id uuid primary key,
  company_id uuid not null references public.companies(id) on delete cascade,
  gate_key text not null check (gate_key ~ '^(eng|mfg|fin|fac)_[a-z_]{2,40}$'),
  outcome text not null check (outcome in ('passed', 'failed', 'not_applicable')),
  checked_on date not null check (isfinite(checked_on)),
  reference text not null check (length(btrim(reference)) between 5 and 500 and reference !~ '[[:cntrl:]]'
    and reference !~* '://[^/[:space:]]*@' and reference !~* '(key|token|secret|password|sig)='),
  release_ref text check (release_ref is null or release_ref ~ '^[0-9a-f]{40}$'),
  note text check (note is null or length(note) <= 1000),
  previous_id uuid references public.acceptance_evidence(id),
  recorded_by uuid not null references public.app_users(id),
  recorded_at timestamptz not null default clock_timestamp(),
  reviewed_by uuid references public.app_users(id),
  reviewed_at timestamptz,
  review_decision text check (review_decision is null or review_decision in ('confirmed', 'disputed')),
  review_note text check (review_note is null or length(btrim(review_note)) between 10 and 1000),
  constraint acceptance_evidence_review_check check ((reviewed_at is null) = (reviewed_by is null)
    and (reviewed_at is null) = (review_decision is null) and (reviewed_at is null) = (review_note is null)),
  constraint acceptance_evidence_reviewer_check check (reviewed_by is null or reviewed_by <> recorded_by)
);
create index acceptance_evidence_latest_idx on public.acceptance_evidence (company_id, gate_key, recorded_at desc, id desc);
create index acceptance_evidence_previous_idx on public.acceptance_evidence (previous_id);
create index acceptance_evidence_recorded_by_idx on public.acceptance_evidence (recorded_by);
create index acceptance_evidence_reviewed_by_idx on public.acceptance_evidence (reviewed_by);

-- Append-only: a result is never edited or deleted; it gains its one review.
create function private.p20_keep_evidence() returns trigger
language plpgsql set search_path = pg_catalog as $$
begin
  if tg_op = 'UPDATE' and old.reviewed_at is null and new.reviewed_at is not null
    and (to_jsonb(new) - array['reviewed_by', 'reviewed_at', 'review_decision', 'review_note'])
      = (to_jsonb(old) - array['reviewed_by', 'reviewed_at', 'review_decision', 'review_note']) then
    return new;
  end if;
  raise exception 'Acceptance results are kept; record a new result instead' using errcode = '42501';
end $$;
create trigger p20_keep_evidence before update or delete on public.acceptance_evidence
  for each row execute function private.p20_keep_evidence();
create trigger p20_audit_history after insert or update on public.acceptance_evidence
  for each row execute function private.audit_row_change('acceptance');

alter table public.acceptance_evidence enable row level security;
create policy acceptance_evidence_read on public.acceptance_evidence for select to authenticated
  using (company_id = (select private.get_current_user_company_id()) and (select private.get_current_user_role()) in ('owner', 'admin'));
revoke all on public.acceptance_evidence from anon, authenticated;
grant select on public.acceptance_evidence to authenticated;

-- ---------------------------------------------------------------------------------------------------------------
-- 3. Gate states.
--    p_ready is public.get_go_live_readiness() for the same company (read by the command for the signed-in owner or
--    admin). p_release is the commit this build reports, or null. p_required lists the functions this build calls.
-- ---------------------------------------------------------------------------------------------------------------
create function private.p20_evidence_json(e public.acceptance_evidence) returns jsonb
language sql stable security definer set search_path = public, private, pg_catalog as $$
  select jsonb_build_object('id', e.id, 'gate_key', e.gate_key, 'outcome', e.outcome, 'checked_on', e.checked_on, 'reference', e.reference,
    'release_ref', e.release_ref, 'note', e.note, 'previous_id', e.previous_id, 'recorded_at', e.recorded_at, 'recorded_by_id', e.recorded_by,
    'recorded_by', (select u.full_name from app_users u where u.id = e.recorded_by),
    'reviewed_at', e.reviewed_at, 'reviewed_by', (select u.full_name from app_users u where u.id = e.reviewed_by),
    'review_decision', e.review_decision, 'review_note', e.review_note)
$$;

create function private.p20_gate_states(p_company uuid, p_ready jsonb, p_release text, p_required text[])
returns table (gate_key text, track text, label text, basis text, release_bound boolean, na_allowed boolean, href text,
  state text, measured text, measured_detail text, evidence jsonb, blockers text[])
language plpgsql stable security definer set search_path = public, private, pg_catalog as $$
#variable_conflict use_column
declare g jsonb; e public.acceptance_evidence%rowtype; v_found boolean; v_n integer; v_m integer; v_text text; v_list text[];
  v_measured text; v_detail text; v_blockers text[]; v_failed boolean; v_today date := private.business_today();
  t jsonb := private.p17_thresholds();
begin
  for g in select x from jsonb_array_elements(private.p20_gates()) x loop
    gate_key := g ->> 'key'; track := g ->> 'track'; label := g ->> 'label'; basis := g ->> 'basis';
    release_bound := (g ->> 'release_bound')::boolean; na_allowed := (g ->> 'na_allowed')::boolean; href := g ->> 'href';
    v_measured := null; v_detail := null; v_blockers := '{}'; v_failed := false;

    -- Measured part.
    if basis in ('automatic', 'both') then
      v_measured := 'ok';
      if gate_key = 'eng_migration_reconciliation' then
        if p_required is null or cardinality(p_required) = 0 then
          v_measured := 'unknown'; v_detail := 'This build did not list the database functions it calls';
        else
          select coalesce(array_agg(r order by r), '{}') into v_list from unnest(p_required) r
            where not exists (select 1 from pg_proc x where x.pronamespace = 'public'::regnamespace and x.proname = r);
          if cardinality(v_list) > 0 then v_measured := 'fail';
            v_detail := format('The database lacks %s function(s) this build calls: %s', cardinality(v_list), array_to_string(v_list[1:8], ', '));
          else v_detail := format('All %s functions this build calls exist', cardinality(p_required)); end if;
        end if;
      elsif gate_key = 'eng_security_review' then
        select count(*), coalesce(array_agg(s.label order by s.label), '{}') into v_n, v_list
          from private.p15_security_checks() s where s.state = 'fail';
        if v_n > 0 then v_measured := 'fail'; v_detail := format('%s security check(s) fail: %s', v_n, array_to_string(v_list[1:5], '; '));
        else v_detail := 'Every database security check passes'; end if;
      elsif gate_key = 'eng_integrity_defects' then
        select count(*) into v_n from private.p10_integrity(p_company) x where x.severity = 'critical';
        select count(*) into v_m from operational_incidents o where o.company_id = p_company and o.severity = 'critical' and o.status <> 'resolved';
        if v_n + v_m > 0 then v_measured := 'fail';
          v_detail := format('%s critical inventory integrity finding(s); %s unresolved critical incident(s)', v_n, v_m);
        else v_detail := 'No critical inventory integrity finding and no unresolved critical incident'; end if;
      elsif gate_key = 'mfg_profile_master' then
        v_n := coalesce((p_ready #>> '{masters,profiles,total}')::integer, 0); v_m := coalesce((p_ready #>> '{masters,profiles,complete}')::integer, 0);
        if v_n = 0 or v_m < v_n then v_measured := 'fail'; end if;
        v_detail := case when v_n = 0 then 'No active profile' else format('%s of %s active profiles have a section weight and a drawing', v_m, v_n) end;
      elsif gate_key = 'mfg_die_compatibility' then
        v_n := coalesce((p_ready #>> '{masters,dies,total}')::integer, 0); v_m := coalesce((p_ready #>> '{masters,dies,complete}')::integer, 0);
        select count(*) into v_text from dies d where d.company_id = p_company and d.deleted_at is null and d.die_status not in ('inactive', 'dead')
          and not exists (select 1 from die_engineering_approvals a where a.company_id = p_company and a.die_id = d.id
            and a.approval_kind = 'press' and a.revoked_at is null);
        if v_n = 0 or v_m < v_n or v_text::integer > 0 then v_measured := 'fail'; end if;
        v_detail := case when v_n = 0 then 'No active die'
          else format('%s of %s active dies mapped to an active profile; %s without a current press approval', v_m, v_n, v_text) end;
      elsif gate_key = 'mfg_alloy_specifications' then
        v_n := coalesce((p_ready #>> '{masters,alloys,total}')::integer, 0); v_m := coalesce((p_ready #>> '{masters,alloys,complete}')::integer, 0);
        if v_n = 0 or v_m < v_n then v_measured := 'fail'; end if;
        v_detail := case when v_n = 0 then 'No alloy configured' else format('%s of %s alloys in use have approved chemistry limits', v_m, v_n) end;
      elsif gate_key in ('mfg_opening_stock', 'fin_opening_balances') then
        if coalesce((p_ready #>> '{opening,signed}')::boolean, false) then
          v_detail := format('Cutover plan for %s signed off with the accounting lock', p_ready #>> '{opening,cutover_date}');
        else v_measured := 'fail';
          v_detail := case when p_ready -> 'opening' is null or jsonb_typeof(p_ready -> 'opening') = 'null' then 'No cutover plan'
            else 'The cutover plan is not signed off with the accounting lock' end;
        end if;
      elsif gate_key = 'fin_pricing_policies' then
        select count(*) into v_n from pricing_rules r where r.company_id = p_company and r.status = 'approved'
          and r.effective_from <= v_today and (r.effective_to is null or r.effective_to >= v_today);
        if v_n = 0 then v_measured := 'fail'; v_detail := 'No approved pricing rule in effect today';
        else v_detail := format('%s approved pricing rule(s) in effect, each approved by a second person', v_n); end if;
      elsif gate_key = 'fin_payment_controls' then
        select count(*) into v_n from authority_rules a where a.company_id = p_company and a.transaction_type = 'payment' and a.retired_at is null;
        if v_n = 0 then v_measured := 'fail'; v_detail := 'No payment authority rule is published, so payments are not routed for approval';
        else v_detail := format('%s payment authority rule(s) in force', v_n); end if;
      elsif gate_key = 'fac_accounts' then
        select coalesce(array_agg(r order by r), '{}') into v_list from unnest(private.p20_required_roles()) r
          where coalesce((p_ready #>> array['roles', r, 'active'])::integer, 0) = 0;
        if cardinality(v_list) > 0 then v_measured := 'fail';
          v_detail := format('No active account for %s', array_to_string(v_list, ', '));
        else v_detail := format('Every one of the %s departmental roles has an active account', cardinality(private.p20_required_roles())); end if;
      elsif gate_key = 'fac_walkthroughs' then
        -- Every required role, and every other role someone actively uses, needs a passed walkthrough.
        select coalesce(array_agg(r order by r), '{}') into v_list from (
          select unnest(private.p20_required_roles()) r
          union select k from jsonb_each(coalesce(p_ready -> 'roles', '{}'::jsonb)) j(k, v)
            where coalesce((v ->> 'active')::integer, 0) > 0 and k = any(private.go_live_roles())
        ) roles where not exists (
          select 1 from jsonb_array_elements(coalesce(p_ready -> 'evidence', '[]'::jsonb)) ev
          where ev ->> 'check_key' = 'role:' || roles.r and (ev ->> 'passed')::boolean);
        if cardinality(v_list) > 0 then v_measured := 'fail';
          v_detail := format('Walkthrough not passed for %s', array_to_string(v_list, ', '));
        else v_detail := 'Every role in use has a passed walkthrough'; end if;
      elsif gate_key = 'fac_equipment' then
        select count(*) filter (where d.mode <> 'commissioned'),
               count(*) filter (where d.calibration_until is not null and d.calibration_until < v_today), count(*)
          into v_n, v_m, v_text from private.foundry_edge_devices d where d.company_id = p_company and d.enabled;
        if v_n + v_m > 0 then v_measured := 'fail'; end if;
        v_detail := case when v_text::integer = 0 then 'No device is enabled'
          else format('%s enabled device(s): %s not commissioned, %s past calibration', v_text, v_n, v_m) end;
      elsif gate_key in ('fac_offline', 'fac_backup_drill') then
        select count(*) into v_n from continuity_drills x where x.company_id = p_company
          and x.kind = case gate_key when 'fac_offline' then 'offline_outage' else 'database_restore' end
          and x.outcome = 'passed' and x.review_decision = 'confirmed'
          and x.finished_at >= now() - make_interval(days => (t ->> case gate_key when 'fac_offline' then 'outage_drill_days' else 'database_drill_days' end)::integer);
        if v_n = 0 then v_measured := 'fail';
          v_detail := case gate_key when 'fac_offline' then 'No passed floor outage drill confirmed by a second person in the last 365 days'
            else 'No passed database restore drill confirmed by a second person in the last 90 days' end;
        else v_detail := format('%s passed drill(s) confirmed by a second person in the period', v_n); end if;
      else
        v_measured := 'unknown'; v_detail := 'Not measured';
      end if;
      if v_measured = 'fail' then v_failed := true; v_blockers := v_blockers || v_detail;
      elsif v_measured = 'unknown' then v_blockers := v_blockers || v_detail; end if;
    end if;

    -- Recorded part: the latest result for the gate.
    evidence := null;
    if basis in ('evidence', 'both') then
      select * into e from acceptance_evidence x where x.company_id = p_company and x.gate_key = g ->> 'key'
        order by x.recorded_at desc, x.id desc limit 1;
      v_found := found;
      if not v_found then v_blockers := v_blockers || text 'No result recorded';
      else
        evidence := private.p20_evidence_json(e);
        if e.outcome = 'failed' then v_failed := true; v_blockers := v_blockers || text 'The latest result is a failure'; end if;
        if e.review_decision is null then v_blockers := v_blockers || text 'Waiting for a second person to confirm the result';
        elsif e.review_decision = 'disputed' then v_failed := true; v_blockers := v_blockers || text 'A second person disputed the result'; end if;
        if release_bound then
          if p_release is null then v_blockers := v_blockers || text 'This build does not report its commit, so the result cannot be matched to it';
          elsif e.release_ref is distinct from p_release then
            v_blockers := v_blockers || format('Recorded for commit %s, not for this build (%s)', left(coalesce(e.release_ref, 'none'), 12), left(p_release, 12));
          end if;
        end if;
      end if;
    end if;

    measured := v_measured; measured_detail := v_detail; blockers := v_blockers;
    state := case when cardinality(v_blockers) = 0 then 'passed' when v_failed then 'failed'
      when v_blockers = array['Waiting for a second person to confirm the result'] then 'awaiting_review' else 'open' end;
    return next;
  end loop;
end $$;

-- ---------------------------------------------------------------------------------------------------------------
-- 4. Command.
-- ---------------------------------------------------------------------------------------------------------------
create function public.acceptance_command(p_command text, p_payload jsonb default '{}'::jsonb)
returns jsonb language plpgsql security definer set search_path = public, private, pg_catalog as $$
declare a jsonb; p jsonb := coalesce(p_payload, '{}'::jsonb); v_company uuid; v_actor uuid; v_gate jsonb; v_key text;
  v_release text; v_required text[]; v_ready jsonb; v_gates jsonb; v_tracks jsonb; e public.acceptance_evidence%rowtype; v_latest uuid;
  v_page integer := greatest(1, least(1000, coalesce(nullif(p ->> 'page', '')::integer, 1))); v_total integer; v_rows jsonb;
  v_ref text; v_date date;
begin
  a := private.olo_actor(array['owner', 'admin']);
  v_company := (a ->> 'company')::uuid; v_actor := (a ->> 'actor')::uuid;

  if p_command = 'status' then
    v_release := nullif(p ->> 'release_ref', '');
    if v_release is not null and v_release !~ '^[0-9a-f]{40}$' then raise exception 'release_ref must be a 40-character commit' using errcode = '22023'; end if;
    if p ? 'required_functions' then
      if jsonb_typeof(p -> 'required_functions') <> 'array' or jsonb_array_length(p -> 'required_functions') > 300 then
        raise exception 'required_functions must be a list of at most 300 names' using errcode = '22023';
      end if;
      select coalesce(array_agg(x), '{}') into v_required from jsonb_array_elements_text(p -> 'required_functions') x;
      if exists (select 1 from unnest(v_required) r where r !~ '^[a-z_][a-z0-9_]{0,62}$') then
        raise exception 'Invalid function name' using errcode = '22023';
      end if;
    end if;
    v_ready := public.get_go_live_readiness();
    select coalesce(jsonb_agg(jsonb_build_object('key', s.gate_key, 'track', s.track, 'label', s.label, 'basis', s.basis,
        'release_bound', s.release_bound, 'na_allowed', s.na_allowed, 'href', s.href, 'state', s.state, 'measured', s.measured,
        'measured_detail', s.measured_detail, 'evidence', s.evidence, 'blockers', to_jsonb(s.blockers))), '[]'::jsonb)
      into v_gates from private.p20_gate_states(v_company, v_ready, v_release, v_required) s;
    select jsonb_object_agg(t.track, jsonb_build_object('total', t.total, 'passed', t.passed, 'failed', t.failed, 'awaiting_review', t.awaiting)) into v_tracks
      from (select g ->> 'track' track, count(*) total, count(*) filter (where g ->> 'state' = 'passed') passed,
          count(*) filter (where g ->> 'state' = 'failed') failed, count(*) filter (where g ->> 'state' = 'awaiting_review') awaiting
        from jsonb_array_elements(v_gates) g group by g ->> 'track') t;
    return jsonb_build_object(
      'gates', v_gates, 'tracks', v_tracks, 'release_ref', v_release,
      'engineering_passed', not exists (select 1 from jsonb_array_elements(v_gates) g where g ->> 'track' = 'engineering' and g ->> 'state' <> 'passed'),
      'factory_accepted', not exists (select 1 from jsonb_array_elements(v_gates) g where g ->> 'track' <> 'engineering' and g ->> 'state' <> 'passed'),
      'release_authorised', not exists (select 1 from jsonb_array_elements(v_gates) g where g ->> 'state' <> 'passed'),
      'required_roles', to_jsonb(private.p20_required_roles()),
      'business_day', private.business_today(), 'read_at', now());

  elsif p_command = 'history' then
    v_key := coalesce(p ->> 'gate_key', '');
    if not exists (select 1 from jsonb_array_elements(private.p20_gates()) g where g ->> 'key' = v_key) then
      raise exception 'Unknown gate' using errcode = '22023';
    end if;
    select count(*) into v_total from acceptance_evidence x where x.company_id = v_company and x.gate_key = v_key;
    select coalesce(jsonb_agg(private.p20_evidence_json(y.x) order by y.rank), '[]'::jsonb) into v_rows
      from (select x, row_number() over (order by x.recorded_at desc, x.id desc) rank from acceptance_evidence x
        where x.company_id = v_company and x.gate_key = v_key order by rank limit 10 offset (v_page - 1) * 10) y;
    return jsonb_build_object('rows', v_rows, 'total', v_total, 'page', v_page, 'read_at', now());

  elsif p_command = 'evidence.record' then
    v_key := coalesce(p ->> 'gate_key', '');
    select g into v_gate from jsonb_array_elements(private.p20_gates()) g where g ->> 'key' = v_key;
    if v_gate is null then raise exception 'Unknown gate' using errcode = '22023'; end if;
    if v_gate ->> 'basis' = 'automatic' then
      raise exception 'This gate is measured from the live records and takes no recorded result' using errcode = '22023';
    end if;
    if nullif(p ->> 'id', '') is null or (p ->> 'id') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      raise exception 'A request id is required' using errcode = '22023';
    end if;
    if coalesce(p ->> 'outcome', '') not in ('passed', 'failed', 'not_applicable') then raise exception 'Choose passed, failed or not applicable' using errcode = '22023'; end if;
    if p ->> 'outcome' = 'not_applicable' and not (v_gate ->> 'na_allowed')::boolean then
      raise exception 'This gate applies to every go-live and cannot be marked not applicable' using errcode = '22023';
    end if;
    begin v_date := (p ->> 'checked_on')::date; exception when others then v_date := null; end;
    if v_date is null or not isfinite(v_date) or v_date > private.business_today() or v_date < private.business_today() - 365 then
      raise exception 'The check date must be within the last year and not in the future' using errcode = '22023';
    end if;
    v_ref := btrim(coalesce(p ->> 'reference', ''));
    if length(v_ref) not between 5 and 500 or v_ref ~ '[[:cntrl:]]' then
      raise exception 'Name the evidence in 5 to 500 characters on one line' using errcode = '22023';
    end if;
    if v_ref ~* '://[^/[:space:]]*@|(key|token|secret|password|sig)=' then
      raise exception 'Name the evidence without credentials or a signed link' using errcode = '22023';
    end if;
    v_release := nullif(p ->> 'release_ref', '');
    if (v_gate ->> 'release_bound')::boolean then
      if v_release is null or v_release !~ '^[0-9a-f]{40}$' then
        raise exception 'An engineering result names the 40-character commit it verified' using errcode = '22023';
      end if;
    elsif v_release is not null then
      raise exception 'Only an engineering result names a commit' using errcode = '22023';
    end if;

    perform pg_advisory_xact_lock(hashtextextended('acceptance-evidence:' || v_company::text, 0));
    select * into e from acceptance_evidence x where x.id = (p ->> 'id')::uuid;
    if found then
      if e.company_id <> v_company or (e.gate_key, e.outcome, e.checked_on, e.reference, e.release_ref, e.recorded_by)
        is distinct from (v_key, p ->> 'outcome', v_date, v_ref, v_release, v_actor) then
        raise exception 'This request already recorded a different result' using errcode = '22023';
      end if;
      return private.p20_evidence_json(e);
    end if;
    select x.id into v_latest from acceptance_evidence x where x.company_id = v_company and x.gate_key = v_key
      order by x.recorded_at desc, x.id desc limit 1;
    if v_latest is distinct from nullif(p ->> 'previous_id', '')::uuid then
      raise exception 'This gate has a newer result. Reload before recording another.' using errcode = '40001';
    end if;
    insert into acceptance_evidence (id, company_id, gate_key, outcome, checked_on, reference, release_ref, note, previous_id, recorded_by)
      values ((p ->> 'id')::uuid, v_company, v_key, p ->> 'outcome', v_date, v_ref, v_release,
        nullif(left(btrim(coalesce(p ->> 'note', '')), 1000), ''), v_latest, v_actor)
      returning * into e;
    return private.p20_evidence_json(e);

  elsif p_command = 'evidence.review' then
    select * into e from acceptance_evidence x where x.id = nullif(p ->> 'id', '')::uuid and x.company_id = v_company for update;
    if not found then raise exception 'This result is not available' using errcode = '22023'; end if;
    if e.reviewed_at is not null then raise exception 'This result has already been reviewed' using errcode = '22023'; end if;
    if e.recorded_by = v_actor then raise exception 'A second person reviews the result, not the one who recorded it' using errcode = '22023'; end if;
    if exists (select 1 from acceptance_evidence x where x.company_id = v_company and x.gate_key = e.gate_key
      and (x.recorded_at, x.id) > (e.recorded_at, e.id)) then
      raise exception 'A newer result replaced this one; review the latest result' using errcode = '22023';
    end if;
    if coalesce(p ->> 'decision', '') not in ('confirmed', 'disputed') then raise exception 'Confirm or dispute the result' using errcode = '22023'; end if;
    if length(btrim(coalesce(p ->> 'note', ''))) < 10 then raise exception 'Say what you checked (at least 10 characters)' using errcode = '22023'; end if;
    update acceptance_evidence set reviewed_by = v_actor, reviewed_at = now(), review_decision = p ->> 'decision', review_note = left(btrim(p ->> 'note'), 1000)
      where id = e.id returning * into e;
    return private.p20_evidence_json(e);
  end if;
  raise exception 'Unknown acceptance command' using errcode = '22023';
end $$;

revoke all on function private.p20_required_roles() from public, anon, authenticated;
revoke all on function private.p20_gates() from public, anon, authenticated;
revoke all on function private.p20_keep_evidence() from public, anon, authenticated;
revoke all on function private.p20_evidence_json(public.acceptance_evidence) from public, anon, authenticated;
revoke all on function private.p20_gate_states(uuid, jsonb, text, text[]) from public, anon, authenticated;
revoke all on function public.acceptance_command(text, jsonb) from public, anon;
grant execute on function public.acceptance_command(text, jsonb) to authenticated;

commit;
