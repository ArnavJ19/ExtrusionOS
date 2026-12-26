-- FS-01 (PA2-005) and FS-43. Six storage areas checked only that the first folder was the caller's company, so a dealer
-- login could read, replace and delete quotation PDFs, drawings, dispatch documents and internal reports. Each area now
-- follows the roles of the records it belongs to, and only an owner or admin may delete a stored file.
begin;
set local lock_timeout = '10s';

create table private.fs_storage_roles (
  bucket_id text not null, folder text not null default '*', operation text not null check (operation in ('read','write')),
  roles text[] not null check (cardinality(roles) > 0), primary key (bucket_id, folder, operation)
);
revoke all on private.fs_storage_roles from public, anon, authenticated;
comment on table private.fs_storage_roles is
  'FS-43: who may read or write each storage area. folder is the second path folder for reports ("reports/<record type>"), * elsewhere. Same roles as lib/auth/permissions.ts and lib/reports/pcda/templates.ts.';
insert into private.fs_storage_roles(bucket_id, folder, operation, roles) values
  -- The logo appears on dealer screens and documents too.
  ('company-assets','*','read','{owner,admin,sales_manager,sales,production_manager,production,factory_manager,inventory_manager,dispatch_manager,dispatch,accounts,quality,viewer,dealer_admin,dealer_staff}'),
  ('company-assets','*','write','{owner,admin}'),
  ('profile-drawings','*','read','{owner,admin,sales_manager,sales,production_manager,production,factory_manager,quality,viewer}'),
  ('profile-drawings','*','write','{owner,admin,sales_manager,production_manager,quality}'),
  ('die-drawings','*','read','{owner,admin,sales_manager,sales,production_manager,production,factory_manager,quality,viewer}'),
  ('die-drawings','*','write','{owner,admin,sales_manager,production_manager,quality}'),
  ('quote-pdfs','*','read','{owner,admin,sales_manager,sales,accounts,viewer}'),
  ('quote-pdfs','*','write','{owner,admin,sales_manager,sales}'),
  ('dispatch-documents','*','read','{owner,admin,factory_manager,production_manager,dispatch_manager,dispatch,sales_manager,sales,accounts,viewer}'),
  ('dispatch-documents','*','write','{owner,admin,dispatch_manager,dispatch}'),
  -- Reports: the role that may generate a template may read and store it.
  ('reports','quote','read','{owner,admin,sales_manager,sales,accounts}'),
  ('reports','quote','write','{owner,admin,sales_manager,sales,accounts}'),
  ('reports','order','read','{owner,admin,sales_manager,production_manager,accounts}'),
  ('reports','order','write','{owner,admin,sales_manager,production_manager,accounts}'),
  ('reports','profile','read','{owner,admin,sales_manager,production_manager,quality}'),
  ('reports','profile','write','{owner,admin,sales_manager,production_manager,quality}'),
  ('reports','die','read','{owner,admin,production_manager,quality}'),
  ('reports','die','write','{owner,admin,production_manager,quality}'),
  ('reports','die_trial','read','{owner,admin,production_manager,quality}'),
  ('reports','die_trial','write','{owner,admin,production_manager,quality}'),
  ('reports','production_job','read','{owner,admin,production_manager,production}'),
  ('reports','production_job','write','{owner,admin,production_manager,production}'),
  ('reports','quality_inspection','read','{owner,admin,production_manager,quality}'),
  ('reports','quality_inspection','write','{owner,admin,production_manager,quality}'),
  ('reports','dispatch_package','read','{owner,admin,production_manager,dispatch}'),
  ('reports','dispatch_package','write','{owner,admin,production_manager,dispatch}'),
  ('reports','dispatch','read','{owner,admin,sales_manager,dispatch,accounts}'),
  ('reports','dispatch','write','{owner,admin,sales_manager,dispatch,accounts}'),
  ('reports','export_shipment','read','{owner,admin,accounts}'),
  ('reports','export_shipment','write','{owner,admin,accounts}'),
  ('reports','compliance_record','read','{owner,admin,quality}'),
  ('reports','compliance_record','write','{owner,admin,quality}'),
  ('reports','analysis','read','{owner,admin,accounts}'),
  ('reports','analysis','write','{owner,admin,accounts}');

-- One check for the six areas. An unknown report folder has no roles, so only an owner or admin reaches it.
create function private.fs_storage_allowed(p_bucket text, p_name text, p_operation text) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((storage.foldername(p_name))[1] = private.get_current_user_company_id()::text, false)
    and (private.get_current_user_role() in ('owner','admin')
      or exists (select 1 from private.fs_storage_roles r where r.bucket_id = p_bucket and r.operation = p_operation
        and r.folder = case when p_bucket = 'reports' then coalesce((storage.foldername(p_name))[3], '') else '*' end
        and private.get_current_user_role() = any(r.roles)));
$$;
revoke all on function private.fs_storage_allowed(text,text,text) from public, anon;
grant execute on function private.fs_storage_allowed(text,text,text) to authenticated;

drop policy if exists "tenant storage read" on storage.objects;
drop policy if exists "tenant storage insert" on storage.objects;
drop policy if exists "tenant storage update" on storage.objects;
drop policy if exists "tenant storage delete" on storage.objects;
create policy fs_company_files_read on storage.objects for select to authenticated
  using (bucket_id in ('company-assets','profile-drawings','die-drawings','quote-pdfs','dispatch-documents','reports')
    and private.fs_storage_allowed(bucket_id, name, 'read'));
create policy fs_company_files_insert on storage.objects for insert to authenticated
  with check (bucket_id in ('company-assets','profile-drawings','die-drawings','quote-pdfs','dispatch-documents','reports')
    and private.fs_storage_allowed(bucket_id, name, 'write'));
create policy fs_company_files_update on storage.objects for update to authenticated
  using (bucket_id in ('company-assets','profile-drawings','die-drawings','quote-pdfs','dispatch-documents','reports')
    and private.fs_storage_allowed(bucket_id, name, 'write'))
  with check (bucket_id in ('company-assets','profile-drawings','die-drawings','quote-pdfs','dispatch-documents','reports')
    and private.fs_storage_allowed(bucket_id, name, 'write'));
create policy fs_company_files_delete on storage.objects for delete to authenticated
  using (bucket_id in ('company-assets','profile-drawings','die-drawings','quote-pdfs','dispatch-documents','reports')
    and (storage.foldername(name))[1] = (private.get_current_user_company_id())::text
    and private.get_current_user_role() in ('owner','admin'));

-- FS-43: the read rule on portal_users asked portal_users itself, so every read failed with "infinite recursion" (the
-- fault of PA2-001). It now asks the existing helper, and dealer logins no longer count as internal staff here.
do $portal$
begin
  if exists (select 1 from pg_policy where polrelid = 'public.portal_users'::regclass and polname = 'fs103_read') then
    alter policy fs103_read on public.portal_users using (
      (company_id = (select private.get_current_user_company_id()) and (select private.get_current_user_role()) not in ('dealer_admin','dealer_staff'))
      or public.current_portal_user_owns(company_id, customer_id));
  else
    raise exception 'Review the installed portal_users read rule before replacing it';
  end if;
end $portal$;
commit;
