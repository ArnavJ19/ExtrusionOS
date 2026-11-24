-- FS-42: preserve business history structurally and retain a separate reversal fact.
begin;
set local lock_timeout = '5s';

do $$ declare r record; definition text; begin
  for r in select c.oid,c.conrelid,c.conname from pg_constraint c
    where c.contype='f' and c.confdeltype='c'
      and c.confrelid in ('public.quotes'::regclass,'public.orders'::regclass,
        'public.production_jobs'::regclass,'public.foundry_batches'::regclass,
        'public.dispatches'::regclass,'public.invoices'::regclass,'public.payments'::regclass)
    order by c.conrelid,c.conname loop
    definition := replace(pg_get_constraintdef(r.oid), 'ON DELETE CASCADE', 'ON DELETE RESTRICT');
    execute format('alter table %s drop constraint %I, add constraint %I %s',
      r.conrelid::regclass,r.conname,r.conname,definition);
  end loop;
end $$;

create function private.fs_refuse_business_delete() returns trigger
language plpgsql set search_path=pg_catalog as $$ begin
  raise exception 'Historical % records cannot be deleted; use the supported cancel, void or reversal workflow',tg_table_name
    using errcode='23514';
end $$;
revoke all on function private.fs_refuse_business_delete() from public,anon,authenticated;
do $$ declare name text; begin
  foreach name in array array['quotes','orders','production_jobs','foundry_batches','dispatches','invoices'] loop
    execute format('create trigger fs_preserve_business_history before delete on public.%I for each row execute function private.fs_refuse_business_delete()',name);
  end loop;
end $$;

create unique index if not exists fs_payments_company_key on public.payments(company_id,id);
create table public.payment_reversals (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete restrict,
  payment_id uuid not null,
  amount numeric(14,2) not null check(amount>0),
  reason text not null check(length(btrim(reason))>=5),
  reversed_by uuid not null references public.app_users(id) on delete restrict,
  reversed_at timestamptz not null,
  idempotency_key uuid not null,
  foreign key(company_id,payment_id) references public.payments(company_id,id) on delete restrict,
  unique(company_id,payment_id), unique(company_id,idempotency_key)
);
alter table public.payment_reversals enable row level security;
revoke all on public.payment_reversals from public,anon,authenticated;
grant select on public.payment_reversals to authenticated;
create policy fs_payment_reversals_read on public.payment_reversals for select to authenticated
  using(company_id=(select private.get_current_user_company_id())
    and (select private.get_current_user_role()) in ('owner','admin','accounts'));
create index fs_payment_reversals_date_idx on public.payment_reversals(company_id,reversed_at desc);

-- Historical reversals keep their recorded actors/times; incomplete old evidence is
-- left untouched and reported, never attributed to the migration operator.
insert into public.payment_reversals(company_id,payment_id,amount,reason,reversed_by,reversed_at,idempotency_key)
select p.company_id,p.id,p.amount,p.reversal_reason,p.reversed_by,p.reversed_at,p.reversal_idempotency_key
from public.payments p join public.app_users u on u.id=p.reversed_by and u.company_id=p.company_id
where p.payment_status='CANCELLED' and p.amount>0 and length(btrim(p.reversal_reason))>=5
  and p.reversed_at is not null and p.reversal_idempotency_key is not null;

create function private.fs_immutable_payment_facts() returns trigger
language plpgsql security definer set search_path=public,private as $$ begin
  if tg_op='DELETE' then
    raise exception 'Payment history is immutable; reverse the receipt instead' using errcode='23514';
  end if;
  if (to_jsonb(new)-array['payment_status','reversed_at','reversed_by','reversal_reason','reversal_idempotency_key','updated_at'])
    is distinct from (to_jsonb(old)-array['payment_status','reversed_at','reversed_by','reversal_reason','reversal_idempotency_key','updated_at']) then
    raise exception 'Posted payment facts are immutable; reverse and record a corrected receipt' using errcode='23514';
  end if;
  if (to_jsonb(new)-'updated_at') is not distinct from (to_jsonb(old)-'updated_at') then return new; end if;
  if old.payment_status<>'PAID' or new.payment_status<>'CANCELLED'
    or old.reversed_at is not null or new.reversed_at is null
    or new.reversed_by is distinct from auth.uid() or new.reversal_idempotency_key is null
    or length(btrim(coalesce(new.reversal_reason,'')))<5
    or new.company_id is distinct from private.get_current_user_company_id()
    or coalesce(private.get_current_user_role(),'') not in ('owner','admin','accounts') then
    raise exception 'Only the audited payment reversal workflow may change receipt state' using errcode='23514';
  end if;
  insert into public.payment_reversals(company_id,payment_id,amount,reason,reversed_by,reversed_at,idempotency_key)
    values(old.company_id,old.id,old.amount,new.reversal_reason,new.reversed_by,new.reversed_at,new.reversal_idempotency_key);
  return new;
end $$;
revoke all on function private.fs_immutable_payment_facts() from public,anon,authenticated;
create trigger fs_immutable_payment_facts before update or delete on public.payments
  for each row execute function private.fs_immutable_payment_facts();

create function private.fs_immutable_ledger() returns trigger
language plpgsql set search_path=pg_catalog as $$ begin
  raise exception '% is append-only; post a traceable reversing entry',tg_table_name using errcode='23514';
end $$;
revoke all on function private.fs_immutable_ledger() from public,anon,authenticated;
do $$ declare name text; begin
  foreach name in array array['inventory_movements','order_stage_history','production_job_status_history','payment_reversals'] loop
    execute format('revoke update,delete,truncate on public.%I from public,anon,authenticated',name);
    execute format('create trigger fs_immutable_ledger before update or delete on public.%I for each row execute function private.fs_immutable_ledger()',name);
  end loop;
end $$;
revoke update,delete,truncate on public.payments from public,anon,authenticated;
revoke insert on public.order_stage_history,public.production_job_status_history from public,anon,authenticated;

create table public.cutover_reversal_records (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete restrict,
  section_id uuid not null references public.cutover_sections(id) on delete restrict,
  section text not null, opening_evidence jsonb not null,
  reason text not null, reversed_by uuid not null references public.app_users(id) on delete restrict,
  reversed_at timestamptz not null default clock_timestamp()
);
alter table public.cutover_reversal_records enable row level security;
revoke all on public.cutover_reversal_records from public,anon,authenticated;
grant select on public.cutover_reversal_records to authenticated;
create policy fs_cutover_reversals_read on public.cutover_reversal_records for select to authenticated
  using(company_id=(select private.get_current_user_company_id())
    and (select private.get_current_user_role()) in ('owner','admin','accounts'));
create index fs_cutover_reversals_company_date_idx on public.cutover_reversal_records(company_id,reversed_at desc);
create trigger fs_cutover_reversal_immutable before update or delete on public.cutover_reversal_records
  for each row execute function private.fs_immutable_ledger();

-- Keep the existing cutover authorization, reference checks and atomic reset.
-- Replace only its destructive business-document operations and archive each
-- original import before its staging rows are cleared for a corrected upload.
do $$ declare original text; patched text; begin
  original:=pg_get_functiondef('public.ap_cutover(text,jsonb)'::regprocedure);
  patched:=replace(original,
    'if s.status = ''open'' then raise exception ''AP: Nothing is loaded in this section.''; end if;',
    'if s.status = ''open'' then raise exception ''AP: Nothing is loaded in this section.''; end if;
    insert into public.cutover_reversal_records(company_id,section_id,section,opening_evidence,reason,reversed_by)
      select c.company_id,s.id,v_section,jsonb_build_object(''section'',to_jsonb(s),''lines'',coalesce(jsonb_agg(to_jsonb(l) order by l.row_number),''[]''::jsonb)),
        private.ap_text(p_payload ->> ''reason'',''Reason'',10,300),c.actor_id
      from public.cutover_opening_lines l where l.section_id=s.id;');
  patched:=replace(patched,'delete from public.order_items where order_id = any(v_ids);','null; -- Retain the original opening order lines.');
  patched:=replace(patched,'delete from public.orders where id = any(v_ids) and opening_cutover_id = p.id;',
    'update public.orders set current_stage=''cancelled'',updated_at=now() where company_id=c.company_id and id=any(v_ids) and opening_cutover_id=p.id;');
  patched:=replace(patched,'execute format(''delete from public.%I where company_id = $1 and id = any($2)'', v_table) using c.company_id, v_ids;',
    'if v_section=''receivables'' then
      update public.invoices set status=''cancelled'',updated_at=now() where company_id=c.company_id and id=any(v_ids) and opening_cutover_id=p.id;
    else execute format(''delete from public.%I where company_id = $1 and id = any($2)'', v_table) using c.company_id,v_ids; end if;');
  if patched=original or position('delete from public.orders' in patched)>0 or position('cutover_reversal_records' in patched)=0 then
    raise exception 'FS-42: cutover source contract changed; inspect reversal compatibility before applying'; end if;
  execute patched;
  original:=pg_get_functiondef('private.ap_cutover_post(uuid,uuid,public.cutover_plans,public.cutover_sections)'::regprocedure);
  patched:=replace(original,'o.opening_cutover_id = p_plan.id and o.customer_id = v_customer',
    'o.opening_cutover_id = p_plan.id and o.current_stage<>''cancelled'' and o.customer_id = v_customer');
  if patched=original then raise exception 'FS-42: inspect opening order repost contract'; end if;
  execute patched;
end $$;

commit;
