begin;
set local lock_timeout = '5s';

create or replace function private.fs_stock_custody_balance(a public.stock_ledger_accounts, p_custody text default null)
returns private.fs_stock_amount language sql stable set search_path = pg_catalog as $$
  select row(
    case when p_custody is null then a.observed_opening_quantity
      when a.opening_snapshot ? 'positions' then coalesce((a.opening_snapshot->'positions'->>p_custody)::numeric,0)
      when a.opening_custody = p_custody then a.observed_opening_quantity else 0 end + coalesce(sum(m.quantity),0),
    case when p_custody is null or a.opening_custody = p_custody then a.opening_pieces else 0 end + coalesce(sum(m.quantity_pieces),0),
    case when p_custody is null or a.opening_custody = p_custody then a.opening_length_m else 0 end + coalesce(sum(m.length_m),0)
  )::private.fs_stock_amount from public.stock_movements m
  where (m.company_id,m.account_id) = (a.company_id,a.id) and (p_custody is null or m.custody = p_custody);
$$;

-- Historic receipts and open vendor custody start from the recorded evidence.
-- A sent date by itself was editable on the old in-house workflow.
with historic as (
  select f.*, case when f.sent_date is not null and f.vendor_id is not null and (f.status = 'sent_to_vendor' or exists (
    select 1 from public.finishing_status_history h where (h.company_id,h.finishing_job_id)=(f.company_id,f.id)
      and h.to_status='sent_to_vendor')) then 'vendor:' || f.vendor_id else 'in_house' end position,
    case when f.status in ('received','completed','rejected') then coalesce(f.output_weight_kg,0) else 0 end good,
    case when f.status in ('received','completed','rejected') then coalesce(f.rejection_weight_kg,0) else 0 end rejected
  from public.finishing_jobs f where f.status in ('sent_to_vendor','in_process','received','completed','rejected')
), opening as (
  select f.*, case when f.position like 'vendor:%' then greatest(f.input_weight_kg-f.good-f.rejected,0) else 0 end vendor_kg,
    greatest(f.rejected - coalesce((select sum(d.weight_kg) from public.material_dispositions d
      where (d.company_id,d.finishing_job_id)=(f.company_id,f.id) and d.disposition <> 'quarantine'),0)
      - coalesce((select sum(r.input_weight_kg) from public.finishing_jobs r
        where (r.company_id,r.retry_of_finishing_job_id)=(f.company_id,f.id)),0),0) reject_kg
  from historic f
)
insert into public.stock_ledger_accounts(company_id,material_kind,finishing_job_id,unit,observed_opening_quantity,opening_custody,opening_snapshot)
select company_id,'finishing_custody',id,'kg',vendor_kg+good+reject_kg,position,
  jsonb_build_object('basis','observed_projection','sent_kg',case when position like 'vendor:%' then input_weight_kg else 0 end,
    'positions',jsonb_build_object(position,vendor_kg,'finishing_accepted',good,'finishing_rejected',reject_kg))
from opening;

create function private.fs_capture_finishing_custody() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
declare
  v_account public.stock_ledger_accounts;
  v_original public.stock_ledger_accounts;
  v_event public.stock_custody_events;
  v_position text;
  v_sent boolean := false;
  v_received boolean := new.status in ('received','completed','rejected');
  v_good numeric := 0;
  v_reject numeric := 0;
  v_prior_good numeric := 0;
  v_prior_reject numeric := 0;
  v_kind text;
  v_before jsonb;
begin
  if tg_op = 'INSERT' and new.retry_of_finishing_job_id is not null then
    select * into v_original from public.stock_ledger_accounts
      where company_id=new.company_id and finishing_job_id=new.retry_of_finishing_job_id for update;
    if not found or (private.fs_stock_custody_balance(v_original,'finishing_rejected')).kg < new.input_weight_kg then
      raise exception 'Finishing retry exceeds the rejected material still in custody' using errcode='23514';
    end if;
    v_event := private.fs_new_custody_event(v_original,'finishing_retry','finishing_job',new.id,null,
      jsonb_build_object('kg',new.input_weight_kg,'production_job_id',new.production_job_id));
    perform private.fs_post_custody_leg(v_event,'finishing_rejected',row(-new.input_weight_kg,0,0));
  end if;
  if new.status in ('planned','not_required') then return new; end if;
  if tg_op = 'UPDATE' then
    if (new.status,new.vendor_id,new.sent_date,new.received_date,new.input_weight_kg,new.output_weight_kg,new.rejection_weight_kg)
      is not distinct from (old.status,old.vendor_id,old.sent_date,old.received_date,old.input_weight_kg,old.output_weight_kg,old.rejection_weight_kg) then return new; end if;
    v_sent := new.status = 'sent_to_vendor' and old.status <> 'sent_to_vendor';
    if old.status in ('received','completed','rejected') then
      v_prior_good := coalesce(old.output_weight_kg,0); v_prior_reject := coalesce(old.rejection_weight_kg,0);
    end if;
    v_before := jsonb_build_object('status',old.status,'input_kg',old.input_weight_kg,'accepted_kg',v_prior_good,
      'rejected_kg',v_prior_reject,'vendor_id',old.vendor_id,'sent_date',old.sent_date,'received_date',old.received_date);
  end if;
  if v_received then
    v_good := coalesce(new.output_weight_kg,0); v_reject := coalesce(new.rejection_weight_kg,0);
    if new.input_weight_kg <= 0 or v_good < 0 or v_reject < 0 or v_good+v_reject > new.input_weight_kg
      or v_good::text='NaN' or v_reject::text='NaN' then
      raise exception 'Accepted and rejected kilograms must reconcile to the finishing input' using errcode='23514';
    end if;
    if new.received_date > private.business_today() or (new.sent_date is not null and new.received_date < new.sent_date) then
      raise exception 'Finishing receipt date must be between dispatch and today' using errcode='23514';
    end if;
  end if;
  select * into v_account from public.stock_ledger_accounts
    where company_id=new.company_id and finishing_job_id=new.id for update;
  if not found then
    v_position := case when v_sent then 'vendor:' || new.vendor_id else 'in_house' end;
    insert into public.stock_ledger_accounts(company_id,material_kind,finishing_job_id,unit,observed_opening_quantity,opening_custody,opening_snapshot)
    values(new.company_id,'finishing_custody',new.id,'kg',0,v_position,
      jsonb_build_object('basis','created_with_ledger','sent_kg',case when v_sent then new.input_weight_kg else 0 end))
    returning * into v_account;
  end if;
  v_position := v_account.opening_custody;
  if v_position like 'vendor:%' then
    if v_position is distinct from ('vendor:' || new.vendor_id) or new.sent_date is null or new.sent_date > private.business_today()
      or (not v_sent and (new.input_weight_kg,new.sent_date) is distinct from (old.input_weight_kg,old.sent_date)) then
      raise exception 'Vendor, sent date and input kilograms are fixed after custody is issued' using errcode='23514';
    end if;
    if v_received and v_good+v_reject > 0 and new.received_date is null then
      raise exception 'Record when the material returned from the finishing vendor' using errcode='23514';
    end if;
    if not v_sent and (private.fs_stock_custody_balance(v_account,v_position)).kg < v_good+v_reject-v_prior_good-v_prior_reject then
      raise exception 'Finishing receipt exceeds the remaining vendor custody' using errcode='23514';
    end if;
  end if;
  if v_sent and (new.input_weight_kg <= 0 or new.input_weight_kg::text='NaN') then
    raise exception 'An outward finishing movement needs positive measured input' using errcode='23514';
  end if;
  v_kind := case when v_sent then 'finishing_issue' when new.status in ('completed','rejected') then 'finishing_signoff'
    when v_received then 'finishing_receipt' else 'finishing_started' end;
  v_event := private.fs_new_custody_event(v_account,v_kind,'finishing_job',new.id,v_before,
    jsonb_build_object('status',new.status,'production_job_id',new.production_job_id,'input_kg',new.input_weight_kg,
      'accepted_kg',v_good,'rejected_kg',v_reject,'vendor_id',new.vendor_id,'sent_date',new.sent_date,
      'received_date',new.received_date,'remarks',new.remarks));
  if v_sent then
    perform private.fs_post_custody_leg(v_event,v_position,row(new.input_weight_kg,0,0),null,new.sent_date);
  elsif v_received then
    if v_position like 'vendor:%' then
      perform private.fs_post_custody_leg(v_event,v_position,row(v_prior_good+v_prior_reject-v_good-v_reject,0,0),null,new.received_date);
    end if;
    perform private.fs_post_custody_leg(v_event,'finishing_accepted',row(v_good-v_prior_good,0,0),null,new.received_date);
    perform private.fs_post_custody_leg(v_event,'finishing_rejected',row(v_reject-v_prior_reject,0,0),null,new.received_date);
  end if;
  return new;
end;
$$;
revoke all on function private.fs_capture_finishing_custody() from public,anon,authenticated,service_role;
create trigger ab_fs_finishing_custody after insert or update on public.finishing_jobs
  for each row execute function private.fs_capture_finishing_custody();

create function private.fs_capture_finishing_disposition() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
declare v_account public.stock_ledger_accounts; v_event public.stock_custody_events;
begin
  if new.source_type <> 'finishing_reject' or new.disposition = 'quarantine' then return new; end if;
  select * into v_account from public.stock_ledger_accounts
    where company_id=new.company_id and finishing_job_id=new.finishing_job_id for update;
  if not found or (private.fs_stock_custody_balance(v_account,'finishing_rejected')).kg < new.weight_kg then
    raise exception 'Disposition exceeds rejected material still in finishing custody' using errcode='23514';
  end if;
  v_event := private.fs_new_custody_event(v_account,'finishing_reject_disposition','material_disposition',new.id,null,
    jsonb_build_object('kg',new.weight_kg,'disposition',new.disposition,'scrap_id',new.foundry_scrap_id,'reason',new.reason));
  perform private.fs_post_custody_leg(v_event,'finishing_rejected',row(-new.weight_kg,0,0));
  return new;
end;
$$;
revoke all on function private.fs_capture_finishing_disposition() from public,anon,authenticated,service_role;
create trigger fs_finishing_reject_movement after insert on public.material_dispositions
  for each row execute function private.fs_capture_finishing_disposition();

-- The original RPC remains compatible. New forms carry the receipt version that the operator reviewed.
create function public.record_finishing_transition(p_job_id uuid,p_expected_updated_at timestamptz,p_status text,p_vendor_id uuid,
  p_sent_date date,p_received_date date,p_output_weight_kg numeric,p_rejection_weight_kg numeric,p_remarks text) returns uuid
language plpgsql security definer set search_path = pg_catalog as $$
declare c uuid := private.get_current_user_company_id(); f public.finishing_jobs;
begin
  if c is null or auth.uid() is null or private.get_current_user_dealer_id() is not null
    or coalesce(private.get_current_user_role(),'') not in ('owner','admin','factory_manager','production_manager','production') then
    raise exception 'Permission denied for finishing updates' using errcode='42501';
  end if;
  if exists(select 1 from unnest(array[p_output_weight_kg,p_rejection_weight_kg]) q(kg) where q.kg is not null
    and (q.kg<0 or q.kg>100000000 or q.kg<>round(q.kg,3) or q.kg::text='NaN')) then
    raise exception 'Record finite finishing weights to three decimal places' using errcode='22023';
  end if;
  select * into f from public.finishing_jobs where company_id=c and id=p_job_id for update;
  if not found then raise exception 'Finishing job is unavailable' using errcode='P0002'; end if;
  if f.updated_at is distinct from p_expected_updated_at then
    raise exception 'Finishing receipt changed. Reload and review the recorded quantities.' using errcode='40001';
  end if;
  return private.transition_finishing_job_atomic(p_job_id,p_status,p_vendor_id,p_sent_date,p_received_date,
    p_output_weight_kg,p_rejection_weight_kg,p_remarks);
end;
$$;
revoke all on function public.record_finishing_transition(uuid,timestamptz,text,uuid,date,date,numeric,numeric,text) from public,anon,authenticated,service_role;
grant execute on function public.record_finishing_transition(uuid,timestamptz,text,uuid,date,date,numeric,numeric,text) to authenticated;

do $patch$
declare definition text := replace(pg_get_functiondef('private.transition_finishing_job_atomic(uuid,text,uuid,date,date,numeric,numeric,text)'::regprocedure),chr(13),'');
begin
  if strpos(definition,'  update public.finishing_jobs')=0 then raise exception 'Finishing transition writer anchor is missing'; end if;
  definition := replace(replace(definition,'current_date','private.business_today()'),'updated_at = now()','updated_at = clock_timestamp()');
  definition := replace(definition,$old$  update public.finishing_jobs$old$,
    $new$  if v_job.status='received' and p_status='received' then
    if (coalesce(p_output_weight_kg,v_job.output_weight_kg),coalesce(p_rejection_weight_kg,v_job.rejection_weight_kg),
      coalesce(p_received_date,v_job.received_date)) is distinct from (v_job.output_weight_kg,v_job.rejection_weight_kg,v_job.received_date) then
      raise exception 'Receipt already recorded. Review the existing receipt before signing off.' using errcode='40001';
    end if;
    return p_job_id;
  end if;
  update public.finishing_jobs$new$);
  execute definition;
end;
$patch$;

create function public.get_finishing_custody(p_job uuid) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog as $$
declare c uuid := private.get_current_user_company_id(); f public.finishing_jobs; a public.stock_ledger_accounts; signoff public.stock_custody_events;
begin
  if c is null or private.get_current_user_dealer_id() is not null
    or coalesce(private.get_current_user_role(),'') not in ('owner','admin','factory_manager','production_manager','production','quality','inventory_manager','dispatch_manager','dispatch','viewer') then
    raise exception 'Finishing custody is restricted to the operating company' using errcode='42501';
  end if;
  select * into f from public.finishing_jobs where company_id=c and id=p_job;
  if not found then raise exception 'Finishing job is unavailable' using errcode='P0002'; end if;
  select * into a from public.stock_ledger_accounts where company_id=c and finishing_job_id=f.id;
  if not found then return jsonb_build_object('basis','awaiting_movement'); end if;
  select * into signoff from public.stock_custody_events where company_id=c and account_id=a.id and event_kind='finishing_signoff'
    order by recorded_at desc,id desc limit 1;
  return jsonb_build_object('basis',a.opening_snapshot->>'basis','sent_kg',(a.opening_snapshot->>'sent_kg')::numeric,
    'vendor_kg',case when a.opening_custody like 'vendor:%' then (private.fs_stock_custody_balance(a,a.opening_custody)).kg else 0 end,
    'accepted_kg',(private.fs_stock_custody_balance(a,'finishing_accepted')).kg,
    'rejected_in_custody_kg',(private.fs_stock_custody_balance(a,'finishing_rejected')).kg,
    'signoff_at',signoff.recorded_at,'signoff_name',signoff.actor_name);
end;
$$;
revoke all on function public.get_finishing_custody(uuid) from public,anon,authenticated,service_role;
grant execute on function public.get_finishing_custody(uuid) to authenticated;

alter table public.finishing_status_history add constraint fs_finishing_history_staff_fk
  foreign key(company_id,changed_by) references public.app_users(company_id,id) not valid;
revoke insert, update, delete, truncate on public.finishing_jobs,public.finishing_status_history,public.material_dispositions from public,anon,authenticated;

commit;
