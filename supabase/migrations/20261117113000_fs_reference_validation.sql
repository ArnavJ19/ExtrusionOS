-- FS-116: finish a clean NOT VALID expansion through an audited allowlist.
-- No repair deletes or nulls a reference, and no maintenance parent is guessed.
begin;
create function public.validate_fs_reference_constraints(p_reason text) returns jsonb
language plpgsql security definer set search_path=public,private as $$
declare c uuid:=private.get_current_user_company_id(); r record; invalid boolean; done jsonb:='[]'; pending jsonb:='[]';
begin
  if c is null or auth.uid() is null or coalesce(private.get_current_user_role(),'') not in ('owner','admin') then raise exception 'Only an active owner or admin may validate reference repairs' using errcode='42501'; end if;
  if length(btrim(coalesce(p_reason,''))) not between 10 and 2000 then raise exception 'Record the reviewed reconciliation evidence'; end if;
  perform set_config('lock_timeout','3s',true);
  for r in select t.* from private.fs_reference_targets t join pg_constraint k on k.conname=t.constraint_name
    and k.conrelid=to_regclass('public.'||t.child_table) where not k.convalidated order by t.child_table,t.child_column loop
    execute format('select exists(select 1 from public.%I ch where ch.%I is not null and not exists(select 1 from public.%I p where (p.company_id,p.id)=(ch.company_id,ch.%I)))',
      r.child_table,r.child_column,r.parent_table,r.child_column) into invalid;
    if invalid then pending:=pending||to_jsonb(r.constraint_name);
    else
      execute format('alter table public.%I validate constraint %I',r.child_table,r.constraint_name);
      done:=done||to_jsonb(r.constraint_name);
    end if;
  end loop;
  insert into public.audit_logs(company_id,actor_id,action,entity_type,entity_id,metadata_json)
    values(c,auth.uid(),'structural_references_validated','company',c,jsonb_build_object('reason',btrim(p_reason),'validated',done,'pending',pending));
  return jsonb_build_object('validated',done,'pending',pending,'maintenance_mapping_required',true);
end $$;
revoke all on function public.validate_fs_reference_constraints(text) from public,anon;
grant execute on function public.validate_fs_reference_constraints(text) to authenticated;
commit;
