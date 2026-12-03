-- FS-06: revoke/rotate invitation credentials and sign a current access snapshot.
begin;
set local lock_timeout='5s';
alter table public.invitations add column last_resent_at timestamptz;

create function private.fs_serialize_access_change() returns trigger
language plpgsql set search_path=pg_catalog as $$ begin
  perform pg_advisory_xact_lock(hashtextextended(new.company_id::text||':fs-access-review',0));
  return new;
end $$;
revoke all on function private.fs_serialize_access_change() from public,anon,authenticated;
create trigger fs_access_serialization before insert or update on public.app_users for each row execute function private.fs_serialize_access_change();
create trigger fs_access_serialization before insert or update on public.invitations for each row execute function private.fs_serialize_access_change();

create function public.manage_staff_invitation(p_id uuid,p_action text,p_reason text,p_token_hash text default null,p_expires_at timestamptz default null) returns jsonb
language plpgsql security definer set search_path=public,private as $$
declare c uuid:=private.get_current_user_company_id(); inv public.invitations; prior text;
begin
  if c is null or auth.uid() is null or private.get_current_user_role() is distinct from 'owner' then raise exception 'Only an owner can manage invitations' using errcode='42501'; end if;
  if p_action is null or p_action not in ('revoke','resend') or length(btrim(coalesce(p_reason,''))) not between 10 and 2000 then raise exception 'Choose an invitation action and give a clear reason'; end if;
  perform pg_advisory_xact_lock(hashtextextended(c::text||':fs-access-review',0));
  select * into inv from public.invitations where company_id=c and id=p_id for update;
  if not found then raise exception 'Invitation not found for this company'; end if;
  if inv.status='accepted' then raise exception 'Accepted invitations cannot be changed; manage the staff account instead'; end if;
  if p_action='revoke' and inv.status='revoked' then return jsonb_build_object('id',inv.id,'status','revoked','unchanged',true); end if;
  if p_action='resend' and inv.status='revoked' then raise exception 'Create a new invitation for previously revoked access'; end if;
  prior:=inv.status;
  if p_action='resend' then
    if p_token_hash is null or p_token_hash !~ '^[0-9a-f]{64}$' or p_token_hash=inv.token_hash
      or p_expires_at is null or p_expires_at<=now() or p_expires_at>now()+interval '7 days 1 minute' then
      raise exception 'A new server-generated credential and a valid expiry are required'; end if;
    if inv.last_resent_at>now()-interval '30 seconds' then raise exception 'Wait 30 seconds before resending this invitation'; end if;
    update public.invitations set token_hash=p_token_hash,expires_at=p_expires_at,status='pending',last_resent_at=clock_timestamp() where id=inv.id returning * into inv;
  else update public.invitations set status='revoked' where id=inv.id returning * into inv; end if;
  insert into public.audit_logs(company_id,actor_id,action,entity_type,entity_id,metadata_json)
    values(c,auth.uid(),'invitation_'||p_action,'invitation',inv.id,jsonb_build_object('prior_status',prior,'status',inv.status,'reason',btrim(p_reason),'expires_at',inv.expires_at));
  return jsonb_build_object('id',inv.id,'status',inv.status,'email',inv.email,'full_name',inv.full_name,'expires_at',inv.expires_at);
end $$;
revoke all on function public.manage_staff_invitation(uuid,text,text,text,timestamptz) from public,anon;
grant execute on function public.manage_staff_invitation(uuid,text,text,text,timestamptz) to authenticated;

create table public.staff_access_reviews (
  id uuid primary key,
  company_id uuid not null references public.companies(id) on delete restrict,
  quarter_start date not null, reviewed_by uuid not null references public.app_users(id) on delete restrict,
  reviewed_at timestamptz not null default clock_timestamp(), note text not null check(length(btrim(note)) between 10 and 2000),
  snapshot_hash text not null, snapshot jsonb not null check(jsonb_typeof(snapshot)='object' and snapshot->>'version'='1'),
  unique(company_id,id)
);
alter table public.staff_access_reviews enable row level security;
revoke all on public.staff_access_reviews from public,anon,authenticated;
grant select on public.staff_access_reviews to authenticated;
create policy fs_access_reviews_read on public.staff_access_reviews for select to authenticated
  using(company_id=(select private.get_current_user_company_id()) and (select private.get_current_user_role()) in ('owner','admin'));
create index fs_access_reviews_quarter_idx on public.staff_access_reviews(company_id,quarter_start,reviewed_at desc);
create trigger fs_access_reviews_immutable before update or delete on public.staff_access_reviews for each row execute function private.fs_immutable_ledger();

create function private.fs_access_snapshot(p_company uuid) returns jsonb
language sql stable security definer set search_path=public,private as $$
  select jsonb_build_object('version',1,
    'users',coalesce((select jsonb_agg(jsonb_build_object('id',id,'name',full_name,'email',email,'role',role,'is_active',is_active,'dealer_id',dealer_id,'department',department) order by id)
      from public.app_users where company_id=p_company),'[]'::jsonb),
    'pending_invitations',coalesce((select jsonb_agg(jsonb_build_object('id',i.id,'full_name',i.full_name,'email',i.email,'role_id',i.role_id,'role_key',r.role_key,'dealer_id',i.dealer_id,'expires_at',i.expires_at) order by i.id)
      from public.invitations i join public.roles r on r.id=i.role_id and r.company_id=i.company_id where i.company_id=p_company and i.status='pending'),'[]'::jsonb))
$$;
revoke all on function private.fs_access_snapshot(uuid) from public,anon,authenticated;
create function public.get_staff_access_review() returns jsonb
language plpgsql stable security definer set search_path=public,private as $$
declare c uuid:=private.get_current_user_company_id(); snapshot jsonb; latest jsonb;
begin
  if c is null or private.get_current_user_role() is distinct from 'owner' then raise exception 'Only an owner can review all staff access' using errcode='42501'; end if;
  snapshot:=private.fs_access_snapshot(c);
  select jsonb_build_object('reviewed_at',reviewed_at,'quarter_start',quarter_start,'reviewed_by',reviewed_by,'snapshot_hash',snapshot_hash)
    into latest from public.staff_access_reviews where company_id=c order by reviewed_at desc,id desc limit 1;
  return jsonb_build_object('snapshot',snapshot,'hash',md5(snapshot::text),'latest',latest,'quarter_start',date_trunc('quarter',private.business_today())::date);
end $$;
create function public.sign_staff_access_review(p_request uuid,p_expected_hash text,p_note text) returns uuid
language plpgsql security definer set search_path=public,private as $$
declare c uuid:=private.get_current_user_company_id(); snapshot jsonb; prior public.staff_access_reviews;
begin
  if c is null or private.get_current_user_role() is distinct from 'owner' then raise exception 'Only an owner can sign an access review' using errcode='42501'; end if;
  if p_request is null or length(btrim(coalesce(p_note,''))) not between 10 and 2000 then raise exception 'A retry key and review note are required'; end if;
  perform pg_advisory_xact_lock(hashtextextended(c::text||':fs-access-review',0));
  select * into prior from public.staff_access_reviews where id=p_request;
  if found then
    if prior.company_id<>c or prior.reviewed_by<>auth.uid() or prior.snapshot_hash is distinct from p_expected_hash or prior.note is distinct from btrim(p_note) then raise exception 'This retry key was used for another review'; end if;
    return prior.id;
  end if;
  snapshot:=private.fs_access_snapshot(c);
  if p_expected_hash is distinct from md5(snapshot::text) then raise exception 'Access changed after review. Reload every user and invitation before signing'; end if;
  insert into public.staff_access_reviews(id,company_id,quarter_start,reviewed_by,note,snapshot_hash,snapshot)
    values(p_request,c,date_trunc('quarter',private.business_today())::date,auth.uid(),btrim(p_note),p_expected_hash,snapshot);
  insert into public.audit_logs(company_id,actor_id,action,entity_type,entity_id,metadata_json)
    values(c,auth.uid(),'staff_access_review_signed','access_review',p_request,jsonb_build_object('snapshot_hash',p_expected_hash,'user_count',jsonb_array_length(snapshot->'users'),'note',btrim(p_note)));
  return p_request;
end $$;
revoke all on function public.get_staff_access_review(),public.sign_staff_access_review(uuid,text,text) from public,anon;
grant execute on function public.get_staff_access_review(),public.sign_staff_access_review(uuid,text,text) to authenticated;

create function public.get_staff_access_review_page(p_page integer default 1) returns jsonb
language plpgsql stable security definer set search_path=public,private as $$
declare review jsonb; snapshot jsonb; users jsonb; invites jsonb;
begin
  if p_page is null or p_page<1 or p_page>100000 then raise exception 'Invalid access review page'; end if;
  review:=public.get_staff_access_review(); snapshot:=review->'snapshot';
  select coalesce(jsonb_agg(value order by n),'[]') into users from (
    select value,n from jsonb_array_elements(snapshot->'users') with ordinality a(value,n) order by n limit 10 offset (p_page-1)*10) x;
  select coalesce(jsonb_agg(value order by n),'[]') into invites from (
    select value,n from jsonb_array_elements(snapshot->'pending_invitations') with ordinality a(value,n) order by n limit 10 offset (p_page-1)*10) x;
  return (review-'snapshot')||jsonb_build_object('users',users,'invitations',invites,'user_count',jsonb_array_length(snapshot->'users'),
    'invitation_count',jsonb_array_length(snapshot->'pending_invitations'),'page',p_page,'page_size',10);
end $$;
revoke all on function public.get_staff_access_review_page(integer) from public,anon;
grant execute on function public.get_staff_access_review_page(integer) to authenticated;
create function public.ensure_staff_default_roles() returns void
language plpgsql security definer set search_path=public,private as $$
declare c uuid:=private.get_current_user_company_id(); begin
  if c is null or private.get_current_user_role() is distinct from 'owner' then raise exception 'Only an owner can initialize staff roles' using errcode='42501'; end if;
  perform public.seed_default_roles_for_company(c);
end $$;
revoke all on function public.ensure_staff_default_roles() from public,anon;
grant execute on function public.ensure_staff_default_roles() to authenticated;
commit;
