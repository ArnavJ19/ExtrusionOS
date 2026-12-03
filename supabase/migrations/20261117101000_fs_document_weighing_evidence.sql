-- FS-115: existing sessions already key to dispatches/receipts. Read through
-- that key, keep metal and vehicle-load weights distinct, approve manual evidence.
begin;
set local lock_timeout='5s';
create table public.weighing_manual_approvals (
  id uuid primary key default gen_random_uuid(),company_id uuid not null references public.companies(id) on delete restrict,
  session_id uuid not null,source_hash text not null,approved_by uuid not null references public.app_users(id) on delete restrict,
  approved_at timestamptz not null default clock_timestamp(),reason text not null check(length(btrim(reason)) between 10 and 2000),
  foreign key(company_id,session_id) references public.weighing_sessions(company_id,id) on delete restrict,
  unique(company_id,session_id,source_hash)
);
alter table public.weighing_manual_approvals enable row level security;
revoke all on public.weighing_manual_approvals from public,anon,authenticated;
grant select on public.weighing_manual_approvals to authenticated;
create policy fs_weighing_approvals_read on public.weighing_manual_approvals for select to authenticated using(
  company_id=(select private.get_current_user_company_id()) and (select private.get_current_user_role()) in ('owner','admin','dispatch_manager','dispatch','inventory_manager','factory_manager','accounts'));
create trigger fs_weighing_approval_immutable before update or delete on public.weighing_manual_approvals for each row execute function private.fs_immutable_ledger();
revoke update,delete,truncate on public.weighing_readings from public,anon,authenticated;
create trigger fs_weighing_readings_immutable before update or delete on public.weighing_readings for each row execute function private.fs_immutable_ledger();

create function private.fs_weighing_evidence_hash(s public.weighing_sessions) returns text
language sql immutable set search_path=pg_catalog as $$
  select md5(jsonb_build_object('id',s.id,'gross',s.gross_reading_id,'tare',s.tare_reading_id,'net',s.net_kg,
    'expected',s.expected_kg,'difference',s.difference_kg,'tolerance',s.tolerance_kg,'calibration',s.calibration_valid_until,'vehicle',s.vehicle_registration)::text)
$$;
revoke all on function private.fs_weighing_evidence_hash(public.weighing_sessions) from public,anon,authenticated;
create function public.approve_manual_weighing(p_session uuid,p_expected_hash text,p_reason text) returns uuid
language plpgsql security definer set search_path=public,private as $$
declare c uuid:=private.get_current_user_company_id(); s public.weighing_sessions; result uuid;
begin
  if c is null or coalesce(private.get_current_user_role(),'') not in ('owner','admin','dispatch_manager','inventory_manager','factory_manager') then raise exception 'Only a responsible manager can approve manual weighing' using errcode='42501'; end if;
  if length(btrim(coalesce(p_reason,''))) not between 10 and 2000 then raise exception 'Give the manual weighing evidence and approval reason'; end if;
  select * into s from public.weighing_sessions where company_id=c and id=p_session for update;
  if not found or s.status<>'paired' then raise exception 'Pair the current gross and tare readings before requesting approval'; end if;
  if p_expected_hash is distinct from private.fs_weighing_evidence_hash(s) then raise exception 'The weighing changed after review. Reload before approval'; end if;
  if s.calibration_valid_until<private.business_today() then raise exception 'Calibration evidence has expired'; end if;
  if not exists(select 1 from public.weighing_readings where company_id=c and session_id=s.id and id in (s.gross_reading_id,s.tare_reading_id) and source='manual') then raise exception 'This session has no manual reading to approve'; end if;
  if s.opened_by=auth.uid() or exists(select 1 from public.weighing_readings where company_id=c and session_id=s.id and id in (s.gross_reading_id,s.tare_reading_id) and recorded_by=auth.uid()) then
    raise exception 'A different manager must approve the manual weighing' using errcode='42501'; end if;
  select id into result from public.weighing_manual_approvals where company_id=c and session_id=s.id and source_hash=p_expected_hash;
  if result is not null then return result; end if;
  insert into public.weighing_manual_approvals(company_id,session_id,source_hash,approved_by,reason)
    values(c,s.id,p_expected_hash,auth.uid(),btrim(p_reason)) returning id into result;
  insert into public.audit_logs(company_id,actor_id,action,entity_type,entity_id,metadata_json)
    values(c,auth.uid(),'manual_weighing_approved','weighing_session',s.id,jsonb_build_object('approval_id',result,'source_hash',p_expected_hash,'reason',btrim(p_reason)));
  return result;
end $$;
revoke all on function public.approve_manual_weighing(uuid,text,text) from public,anon;
grant execute on function public.approve_manual_weighing(uuid,text,text) to authenticated;

create function private.fs_guard_manual_weighing_finalization() returns trigger
language plpgsql security definer set search_path=public,private as $$ begin
  if tg_op='UPDATE' and old.status in ('finalized','superseded') and
    ((to_jsonb(new)-array['status','superseded_by_id','closed_note']) is distinct from (to_jsonb(old)-array['status','superseded_by_id','closed_note'])
      or (new.status is distinct from old.status and not(old.status='finalized' and new.status='superseded' and new.superseded_by_id is not null))) then
    raise exception 'Finalized weighing evidence is immutable; supersede it and capture new readings' using errcode='23514'; end if;
  if new.status='finalized' and (tg_op='INSERT' or old.status<>'finalized')
    and exists(select 1 from public.weighing_readings where company_id=new.company_id and session_id=new.id and id in (new.gross_reading_id,new.tare_reading_id) and source='manual')
    and not exists(select 1 from public.weighing_manual_approvals where company_id=new.company_id and session_id=new.id and source_hash=private.fs_weighing_evidence_hash(new)) then
    raise exception 'Manual readings need independent manager approval. Open the linked document weighing evidence before finalizing' using errcode='23514'; end if;
  return new;
end $$;
revoke all on function private.fs_guard_manual_weighing_finalization() from public,anon,authenticated;
create trigger zz_fs_manual_weighing_approval before insert or update on public.weighing_sessions for each row execute function private.fs_guard_manual_weighing_finalization();

create function public.get_document_weighing_evidence(p_kind text,p_id uuid) returns jsonb
language plpgsql stable security definer set search_path=public,private as $$
declare c uuid:=private.get_current_user_company_id(); s public.weighing_sessions; manual boolean; approved boolean; expected jsonb;
begin
  if c is null or coalesce(private.get_current_user_role(),'') not in ('owner','admin','dispatch_manager','dispatch','inventory_manager','factory_manager','accounts') then raise exception 'Document weighing evidence is restricted to dispatch, stores and accounts' using errcode='42501'; end if;
  if p_id is null or p_kind is null or p_kind not in ('dispatch','purchase_receipt') then raise exception 'Select a supported source document'; end if;
  if (p_kind='dispatch' and not exists(select 1 from public.dispatches where company_id=c and id=p_id)) or
     (p_kind='purchase_receipt' and not exists(select 1 from public.purchase_receipts where company_id=c and id=p_id)) then raise exception 'Source document not found for this company'; end if;
  select * into s from public.weighing_sessions where company_id=c and movement_kind=p_kind
    and ((p_kind='dispatch' and dispatch_id=p_id) or (p_kind='purchase_receipt' and purchase_receipt_id=p_id))
    and status in ('open','paired','finalized') order by opened_at desc,id desc limit 1;
  if not found then return jsonb_build_object('state','missing','net_kg',null,'scope','No current weighing session is linked to this document.'); end if;
  manual:=exists(select 1 from public.weighing_readings where company_id=c and session_id=s.id and id in (s.gross_reading_id,s.tare_reading_id) and source='manual');
  approved:=exists(select 1 from public.weighing_manual_approvals where company_id=c and session_id=s.id and source_hash=private.fs_weighing_evidence_hash(s));
  expected:=private.weighing_expected(c,p_kind,s.dispatch_id,s.purchase_receipt_id);
  return jsonb_build_object('state',s.status,'session_id',s.id,'session_number',s.session_number,'net_kg',s.net_kg,'expected_kg',s.expected_kg,
    'metal_kg',expected->'metal_kg','difference_kg',s.difference_kg,'source_hash',private.fs_weighing_evidence_hash(s),'has_manual_reading',manual,'manual_approved',approved,
    'scope','Vehicle-load net includes packaging. Packed metal and partial receipt quantities remain separate measured facts.');
end $$;
revoke all on function public.get_document_weighing_evidence(text,uuid) from public,anon;
grant execute on function public.get_document_weighing_evidence(text,uuid) to authenticated;
commit;
