-- FS-04. Runtime build identity and the applied database ledger are separate facts.
begin;
create table public.software_releases (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete restrict,
  git_commit text not null check (git_commit ~ '^[0-9a-f]{40}$'),
  deployment_id text not null check (deployment_id ~ '^[A-Za-z0-9_-]{3,200}$'),
  migration_version text not null check (migration_version ~ '^[0-9]{14}$'),
  approved_by uuid not null references public.app_users(id) on delete restrict,
  approved_at timestamptz not null default clock_timestamp(),
  approval_note text not null check(length(btrim(approval_note)) between 10 and 2000)
);
create index software_releases_company_time on public.software_releases(company_id,approved_at desc,id);
alter table public.software_releases enable row level security;
revoke all on public.software_releases from public,anon,authenticated;
grant select on public.software_releases to authenticated;
create policy fs_software_releases_read on public.software_releases for select to authenticated using (
  company_id=private.get_current_user_company_id() and private.get_current_user_role() in ('owner','admin')
);
create trigger fs_software_releases_immutable before update or delete on public.software_releases
  for each row execute function public.prevent_audit_log_mutation();

create function private.fs_applied_migration() returns text
language plpgsql security definer set search_path=pg_catalog as $$
declare v text;
begin
  if to_regclass('supabase_migrations.schema_migrations') is null then return null; end if;
  execute 'select version from supabase_migrations.schema_migrations order by version desc limit 1' into v;
  return v;
end $$;
revoke all on function private.fs_applied_migration() from public,anon,authenticated;
create function public.record_software_release(p_commit text,p_deployment text,p_expected_migration text,p_note text) returns uuid
language plpgsql security definer set search_path=public,private as $$
declare c uuid:=private.get_current_user_company_id(); v text; rid uuid;
begin
  if c is null or private.get_current_user_role()<>'owner' then raise exception 'Only an active owner can approve a release' using errcode='42501'; end if;
  v:=private.fs_applied_migration();
  if v is null or p_expected_migration is distinct from v then
    raise exception 'Applied migration ledger is unavailable or differs from the reviewed release' using errcode='23514'; end if;
  insert into public.software_releases(company_id,git_commit,deployment_id,migration_version,approved_by,approval_note)
    values(c,p_commit,p_deployment,v,auth.uid(),p_note) returning id into rid;
  insert into public.audit_logs(company_id,actor_id,action,entity_type,entity_id,metadata_json)
    values(c,auth.uid(),'software_release_approved','software_release',rid,jsonb_build_object('commit',p_commit,'deployment',p_deployment,'migration',v));
  return rid;
end $$;
revoke all on function public.record_software_release(text,text,text,text) from public,anon;
grant execute on function public.record_software_release(text,text,text,text) to authenticated;
create function public.get_software_release_state() returns jsonb
language plpgsql security definer set search_path=public,private as $$
declare c uuid:=private.get_current_user_company_id(); latest jsonb;
begin
  if c is null or private.get_current_user_role() not in ('owner','admin') then raise exception 'Permission denied to view release evidence' using errcode='42501'; end if;
  select to_jsonb(r) into latest from public.software_releases r where company_id=c order by approved_at desc,id desc limit 1;
  return jsonb_build_object('database_migration',private.fs_applied_migration(),'approved_release',latest);
end $$;
revoke all on function public.get_software_release_state() from public,anon;
grant execute on function public.get_software_release_state() to authenticated;
commit;
