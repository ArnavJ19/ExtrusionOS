begin;

create function public.fs_issue_scanned_billet(p_job uuid,p_label text)
returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare
  actor record;
  billet public.foundry_billets;
  label text;
begin
  select * into actor from private.ap_ctx(array['owner','admin','factory_manager','production_manager','production']);
  label := private.ap_text(p_label,'Billet label',1,80);
  perform 1 from public.production_jobs where (company_id,id) = (actor.company_id,p_job) for update;
  if not found then raise exception 'AP: The production job is unavailable.'; end if;
  select * into billet from public.foundry_billets b
    where (b.company_id,b.production_job_id) = (actor.company_id,p_job)
      and lower(b.billet_code) = lower(label) and b.status in ('allocated','issued','consumed') for update;
  if not found then raise exception 'AP: The scanned billet is not allocated to this job.'; end if;
  if billet.status in ('issued','consumed') then
    return jsonb_build_object('message','This billet was already issued to this job.');
  end if;
  perform private.issue_production_billets(p_job,array[billet.id]);
  insert into public.scan_events(company_id,entity_type,entity_id,scanned_by,action_type,metadata_json)
    values (actor.company_id,'foundry_billet',billet.id,actor.actor_id,'issued_to_production',
      jsonb_build_object('job_id',p_job,'billet_code',billet.billet_code));
  return jsonb_build_object('message',billet.billet_code || ' issued to the press.');
end;
$$;
revoke all on function public.fs_issue_scanned_billet(uuid,text) from public,anon;
grant execute on function public.fs_issue_scanned_billet(uuid,text) to authenticated;

commit;
