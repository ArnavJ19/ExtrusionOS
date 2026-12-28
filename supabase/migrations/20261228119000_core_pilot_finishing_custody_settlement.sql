begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

revoke insert,update,delete,truncate on public.finishing_custody_adjustments from service_role;
create function private.core_pilot_keep_finishing_explanation() returns trigger
language plpgsql set search_path = pg_catalog as $$
begin
  if tg_op='DELETE' then
    raise exception 'Finishing custody evidence is retained; use the reviewed reversal.' using errcode='23514';
  end if;
  if old.reversed_at is not null or new.reversed_at is null
    or (to_jsonb(new)-'reversed_by'-'reversed_at'-'reverse_note') is distinct from
       (to_jsonb(old)-'reversed_by'-'reversed_at'-'reverse_note') then
    raise exception 'Finishing custody evidence is immutable except for its reviewed reversal.' using errcode='23514';
  end if;
  return new;
end;
$$;
revoke all on function private.core_pilot_keep_finishing_explanation() from public,anon,authenticated,service_role;
create trigger core_pilot_finishing_explanation_history before update or delete
  on public.finishing_custody_adjustments for each row execute function private.core_pilot_keep_finishing_explanation();

-- The operations control command already verifies its reviewed fingerprint,
-- staff authority, documented reason and quantity. Connect the same entry to
-- the physical custody journal. Historical explanations remain intact.
create function private.core_pilot_post_finishing_explanation() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
declare
  a public.stock_ledger_accounts%rowtype;
  e public.stock_custody_events%rowtype;
  v_position text;
  v_direction integer;
  v_previous_actor uuid;
  v_vendor_kg numeric;
  v_position_kg numeric;
begin
  if tg_op='UPDATE' then
    if old.reversed_at is not null or new.reversed_at is null then return new; end if;
    if new.reversed_by=old.recorded_by or new.reversed_by is distinct from auth.uid() then
      raise exception 'A different authorized staff member must review the custody reversal.' using errcode='42501';
    end if;
    -- An older explanation may have predated physical posting. Reversing its
    -- explanatory record must not manufacture a physical inbound movement.
    if not exists (select 1 from public.stock_custody_events x where x.company_id=new.company_id
      and x.source_type='finishing_custody_adjustment' and x.source_id=new.id and x.event_kind='finishing_custody_explained') then
      return new;
    end if;
    v_direction := -1;
  else
    if new.recorded_by is distinct from auth.uid() then
      raise exception 'The signed-in reviewer must record the custody evidence.' using errcode='42501';
    end if;
    v_direction := 1;
  end if;

  select * into a from public.stock_ledger_accounts
    where company_id=new.company_id and finishing_job_id=new.finishing_job_id for update;
  if not found or a.opening_custody not like 'vendor:%' then
    raise exception 'Reconcile the recorded finishing vendor issue and opening custody before settling this quantity.' using errcode='23514';
  end if;
  if v_direction=1 then
    select x.actor_staff_id into v_previous_actor from public.stock_custody_events x
      where x.company_id=a.company_id and x.account_id=a.id and x.event_kind in ('finishing_receipt','finishing_signoff','finishing_issue')
        and x.actor_staff_id is not null order by x.recorded_at desc,x.id desc limit 1;
    if v_previous_actor is null then
      -- Previously imported custody may have a signed transition but no
      -- custody event. Read its identity without inventing an opening entry.
      select h.changed_by into v_previous_actor from public.finishing_status_history h
        where h.company_id=new.company_id and h.finishing_job_id=new.finishing_job_id
          and h.to_status in ('sent_to_vendor','received','completed','rejected') and h.changed_by is not null
        order by h.created_at desc,h.id desc limit 1;
    end if;
    if v_previous_actor is null then
      raise exception 'Review the historical finishing issue and receipt with an identified staff member before settling opening custody.' using errcode='23514';
    end if;
    if v_previous_actor=new.recorded_by then
      raise exception 'Another authorized staff member must review the finishing custody evidence.' using errcode='42501';
    end if;
  end if;

  v_position := case new.category when 'returned_unprocessed' then 'finishing_returned_unprocessed'
    when 'lost_claimed' then 'finishing_claimed_loss' end;
  v_vendor_kg := (private.fs_stock_custody_balance(a,a.opening_custody)).kg;
  v_position_kg := case when v_position is not null then (private.fs_stock_custody_balance(a,v_position)).kg else null end;
  if v_direction=1 and new.quantity_kg > v_vendor_kg then
    raise exception 'Finishing custody explanation exceeds the remaining physical vendor quantity.' using errcode='23514';
  elsif v_direction=-1 and v_position is not null and new.quantity_kg>v_position_kg then
    raise exception 'The original finishing custody quantity has moved. Reconcile it before reversing.' using errcode='23514';
  end if;

  e := private.fs_new_custody_event(a,
    case when v_direction=1 then 'finishing_custody_explained' else 'finishing_custody_explanation_reversed' end,
    'finishing_custody_adjustment',new.id,
    jsonb_build_object('vendor_kg',v_vendor_kg,'position',v_position,'position_kg',v_position_kg),
    jsonb_build_object('vendor_kg',v_vendor_kg-new.quantity_kg*v_direction,'position',v_position,
      'position_kg',case when v_position is not null then v_position_kg+new.quantity_kg*v_direction end,
      'category',new.category,'quantity_kg',new.quantity_kg,'evidence',new.evidence,'reverse_note',new.reverse_note,
      'finishing_job_id',new.finishing_job_id));
  perform private.fs_post_custody_leg(e,a.opening_custody,row(-new.quantity_kg*v_direction,0,0));
  -- A returned unprocessed quantity remains segregated pending inspection.
  -- A claim remains disputed and does not enter available or accepted stock.
  if v_position is not null then
    perform private.fs_post_custody_leg(e,v_position,row(new.quantity_kg*v_direction,0,0));
  end if;
  return new;
end;
$$;
revoke all on function private.core_pilot_post_finishing_explanation() from public, anon, authenticated, service_role;
create trigger core_pilot_finishing_explanation_post after insert or update of reversed_at
  on public.finishing_custody_adjustments for each row execute function private.core_pilot_post_finishing_explanation();
create unique index core_pilot_finishing_adjustment_event_unique on public.stock_custody_events(company_id,source_id,event_kind)
  where source_type='finishing_custody_adjustment';

create or replace function public.get_finishing_custody(p_job uuid) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog as $$
declare c uuid := private.get_current_user_company_id(); f public.finishing_jobs; a public.stock_ledger_accounts; signoff public.stock_custody_events;
  v_loss numeric; v_unposted numeric;
begin
  if c is null or private.get_current_user_dealer_id() is not null
    or coalesce(private.get_current_user_role(),'') not in ('owner','admin','factory_manager','production_manager','production','quality','inventory_manager','dispatch_manager','dispatch','viewer') then
    raise exception 'Finishing custody is restricted to the operating company' using errcode='42501';
  end if;
  select * into f from public.finishing_jobs where company_id=c and id=p_job;
  if not found then raise exception 'Finishing job is unavailable' using errcode='P0002'; end if;
  select * into a from public.stock_ledger_accounts where company_id=c and finishing_job_id=f.id;
  if not found then return jsonb_build_object('basis',case when f.status in ('planned','not_required') then 'awaiting_movement' else 'missing_account' end); end if;
  select * into signoff from public.stock_custody_events where company_id=c and account_id=a.id and event_kind='finishing_signoff'
    order by recorded_at desc,id desc limit 1;
  select coalesce(sum(x.quantity_kg) filter (where x.category='process_loss' and applied),0),
    coalesce(sum(x.quantity_kg) filter (where not applied),0) into v_loss,v_unposted
    from (select j.*,exists(select 1 from public.stock_custody_events e where e.company_id=c and e.account_id=a.id
      and e.source_type='finishing_custody_adjustment' and e.source_id=j.id and e.event_kind='finishing_custody_explained') applied
      from public.finishing_custody_adjustments j where j.company_id=c and j.finishing_job_id=f.id and j.reversed_at is null) x;
  return jsonb_build_object('basis',a.opening_snapshot->>'basis','sent_kg',(a.opening_snapshot->>'sent_kg')::numeric,
    'vendor_kg',case when a.opening_custody like 'vendor:%' then (private.fs_stock_custody_balance(a,a.opening_custody)).kg else 0 end,
    'accepted_kg',(private.fs_stock_custody_balance(a,'finishing_accepted')).kg,
    'rejected_in_custody_kg',(private.fs_stock_custody_balance(a,'finishing_rejected')).kg,
    'returned_unprocessed_kg',(private.fs_stock_custody_balance(a,'finishing_returned_unprocessed')).kg,
    'documented_process_loss_kg',v_loss,
    'claimed_loss_kg',(private.fs_stock_custody_balance(a,'finishing_claimed_loss')).kg,
    'legacy_unposted_adjustment_kg',v_unposted,
    'signoff_at',signoff.recorded_at,'signoff_name',signoff.actor_name);
end;
$$;
revoke all on function public.get_finishing_custody(uuid) from public,anon,authenticated,service_role;
grant execute on function public.get_finishing_custody(uuid) to authenticated;

-- Preserve the historical reported observations. A legacy explanation that
-- never reached the physical ledger still requires an independent review.
do $migration$
declare definition text := replace(pg_get_functiondef('private.fs_metal_balance_evidence(uuid,text,uuid)'::regprocedure),chr(13),'');
  old_text text; new_text text;
begin
  for old_text,new_text in values
  ($old$      and f.output_weight_kg is not null and f.rejection_weight_kg is not null,$old$,
   $new$      and f.output_weight_kg is not null and f.rejection_weight_kg is not null and a.unposted_kg=0,$new$),
  ($old$      'loss_claim_kg',a.claimed_kg,'status',f.status,$old$,
   $new$      'loss_claim_kg',a.claimed_kg,'legacy_unposted_adjustment_kg',a.unposted_kg,'status',f.status,$new$),
  ($old$    coalesce(sum(quantity_kg) filter(where category='lost_claimed'),0) claimed_kg from public.finishing_custody_adjustments a0$old$,
   $new$    coalesce(sum(quantity_kg) filter(where category='lost_claimed'),0) claimed_kg,
    coalesce(sum(quantity_kg) filter(where not exists(select 1 from public.stock_custody_events e where e.company_id=a0.company_id
      and e.source_type='finishing_custody_adjustment' and e.source_id=a0.id and e.event_kind='finishing_custody_explained')),0) unposted_kg
    from public.finishing_custody_adjustments a0$new$)
  loop
    if length(definition)-length(replace(definition,old_text,''))<>length(old_text) then
      raise exception 'Review installed finishing metal balance before adding historical settlement evidence.';
    end if;
    definition := replace(definition,old_text,new_text);
  end loop;
  execute definition;
end;
$migration$;

commit;
