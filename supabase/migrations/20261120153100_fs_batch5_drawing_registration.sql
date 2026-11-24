begin;
set local lock_timeout = '5s';

-- Keep the existing bucket private and support the technical drawing form's file types and size.
update storage.buckets b
set file_size_limit=greatest(coalesce(b.file_size_limit,0),26214400),
    allowed_mime_types=array(
      select distinct media_type from unnest(coalesce(b.allowed_mime_types,array[
        'application/pdf','image/jpeg','image/png','image/webp','text/csv','application/vnd.ms-excel',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      ])||array['image/vnd.dxf','image/vnd.dwg','application/octet-stream']) m(media_type)
      order by media_type
    )
where b.id='technical-drawings';

create policy fs_drawing_upload_actor on storage.objects as restrictive for insert to authenticated
with check (
  not (bucket_id='technical-drawings' and coalesce((storage.foldername(name))[2],'')='registered-drawings')
  or (
    (storage.foldername(name))[1]=private.get_current_user_company_id()::text
    and (storage.foldername(name))[3]=auth.uid()::text
    and cardinality(storage.foldername(name))=4
    and (storage.foldername(name))[4] ~ '^[0-9a-f-]{36}$'
    and private.get_current_user_dealer_id() is null
    and private.get_current_user_role() in ('owner','admin','sales_manager','production_manager','quality')
  )
);
create policy fs_drawing_upload_no_replace on storage.objects as restrictive for update to authenticated
using (not (bucket_id='technical-drawings' and coalesce((storage.foldername(name))[2],'')='registered-drawings'))
with check (not (bucket_id='technical-drawings' and coalesce((storage.foldername(name))[2],'')='registered-drawings'));
create policy fs_drawing_upload_no_remove on storage.objects as restrictive for delete to authenticated
using (not (bucket_id='technical-drawings' and coalesce((storage.foldername(name))[2],'')='registered-drawings'));

create function public.technical_drawing_registration(p_operation text,p_request uuid,p_payload jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare
  company uuid:=private.get_current_user_company_id();
  actor uuid:=auth.uid();
  title text;
  note text;
  source_type text;
  source_id uuid;
  file_name text;
  file_size numeric;
  mime_type text;
  path text;
  upload_metadata jsonb;
  stored_size text;
  prior jsonb;
  digest text;
  drawing public.technical_drawings;
begin
  if company is null or actor is null or private.get_current_user_dealer_id() is not null
    or coalesce(private.get_current_user_role(),'') not in ('owner','admin','sales_manager','production_manager','quality') then
    raise exception 'Permission denied to register technical drawings' using errcode='42501';
  end if;
  if p_request is null or p_operation is null or p_operation not in ('prepare','register')
    or jsonb_typeof(p_payload) is distinct from 'object' then
    raise exception 'Invalid technical drawing request' using errcode='22023';
  end if;
  if p_payload-array['title','notes','entity_type','entity_id','file_name','file_size'] <> '{}'::jsonb then
    raise exception 'Unsupported technical drawing fields' using errcode='22023';
  end if;
  title:=private.fs_commercial_text(p_payload,'title',500);
  note:=nullif(btrim(p_payload->>'notes'),'');
  source_type:=p_payload->>'entity_type';
  source_id:=nullif(p_payload->>'entity_id','')::uuid;
  if source_type is null or source_type not in ('die','profile','quote','order','customer','general')
    or (source_type='general' and source_id is not null)
    or coalesce(jsonb_typeof(p_payload->'notes'),'null') not in ('string','null') or length(note)>2000 then
    raise exception 'Check the drawing source and notes' using errcode='22023';
  end if;
  if source_id is not null then perform private.fs_check_entity_reference(company,source_type,source_id,true); end if;

  file_name:=nullif(btrim(p_payload->>'file_name'),'');
  if file_name is not null then
    if jsonb_typeof(p_payload->'file_name') is distinct from 'string' or length(file_name)>170
      or file_name ~ '[[:cntrl:]/]' or strpos(file_name,chr(92))>0
      or jsonb_typeof(p_payload->'file_size') is distinct from 'number' then
      raise exception 'Check the drawing file name and size' using errcode='22023';
    end if;
    file_size:=(p_payload->>'file_size')::numeric;
    if file_size<=0 or file_size>26214400 or file_size<>trunc(file_size) then
      raise exception 'Technical drawings must be between one byte and 25 MiB' using errcode='22023';
    end if;
    mime_type:=case lower(storage.extension(file_name))
      when 'pdf' then 'application/pdf' when 'png' then 'image/png' when 'jpg' then 'image/jpeg'
      when 'jpeg' then 'image/jpeg' when 'webp' then 'image/webp'
      when 'dxf' then 'image/vnd.dxf' when 'dwg' then 'image/vnd.dwg' when 'dgn' then 'application/octet-stream'
      when 'step' then 'application/octet-stream' when 'stp' then 'application/octet-stream'
      when 'iges' then 'application/octet-stream' when 'igs' then 'application/octet-stream'
      when 'sat' then 'application/octet-stream' when 'stl' then 'application/octet-stream'
      when '3dm' then 'application/octet-stream'
    end;
    if mime_type is null then raise exception 'Unsupported technical drawing file type' using errcode='22023'; end if;
    path:=company::text||'/registered-drawings/'||actor::text||'/'||p_request::text||'/'||regexp_replace(file_name,'[^a-zA-Z0-9._-]','-','g');
  elsif p_payload->>'file_size' is not null then
    raise exception 'Choose a file for this technical drawing' using errcode='22023';
  end if;

  digest:=encode(extensions.digest(convert_to(p_payload::text,'UTF8'),'sha256'),'hex');
  prior:=private.fs_commercial_replay(company,p_request,'drawing_registration',digest);
  if p_operation='prepare' then
    return jsonb_build_object('path',path,'mime_type',mime_type,'registered',prior is not null);
  end if;
  if prior is not null then
    select * into drawing from public.technical_drawings where company_id=company and id=(prior->>'id')::uuid;
    if not found then raise exception 'The registered drawing is unavailable' using errcode='23503'; end if;
    return to_jsonb(drawing);
  end if;

  if path is not null then
    select o.metadata into upload_metadata from storage.objects o
      where o.bucket_id='technical-drawings' and o.name=path
        and coalesce(to_jsonb(o)->>'owner_id',to_jsonb(o)->>'owner')=actor::text for share;
    stored_size:=upload_metadata->>'size';
    if not found or coalesce(stored_size,'') !~ '^[0-9]{1,12}$' then
      raise exception 'The private drawing upload is missing or invalid' using errcode='23514';
    end if;
    if stored_size::bigint<>file_size or (upload_metadata->>'mimetype') is distinct from mime_type then
      raise exception 'The private drawing upload has a different size or file type' using errcode='23514';
    end if;
  end if;

  insert into public.technical_drawings(company_id,drawing_number,title,related_entity_type,related_entity_id,
    uploaded_by,notes,file_name,file_size_bytes,file_mime_type,storage_bucket,storage_path)
  values(company,private.next_business_number_locked('public.technical_drawings','drawing_number',company,'DWG',null),title,
    source_type,source_id,actor,note,file_name,file_size::bigint,mime_type,
    case when path is not null then 'technical-drawings' end,path)
  returning * into drawing;
  insert into private.fs_commercial_requests(company_id,request_id,actor_id,command,payload_digest,result)
  values(company,p_request,actor,'drawing_registration',digest,jsonb_build_object('id',drawing.id));
  return to_jsonb(drawing);
end $$;

create or replace view private.fs_record_source_links as
select 'tasks'::text source_table,id,company_id,related_entity_type entity_type,related_entity_id entity_id,created_at
  from public.tasks where related_entity_type is not null or related_entity_id is not null
union all select 'notifications',id,company_id,related_entity_type,related_entity_id,created_at
  from public.notifications where related_entity_type is not null or related_entity_id is not null
union all select 'documents',id,company_id,related_entity_type,related_entity_id,created_at from public.documents
union all select 'technical_documents',id,company_id,linked_entity_type,linked_entity_id,created_at from public.technical_documents
union all select 'outbound_messages',id,company_id,related_entity_type,related_entity_id,created_at
  from public.outbound_messages where related_entity_id is not null or nullif(related_entity_type,'') is not null
union all select 'technical_drawings',id,company_id,related_entity_type,related_entity_id,created_at
  from public.technical_drawings where related_entity_id is not null;

create constraint trigger fs_drawing_entity_source after insert or update of company_id,related_entity_type,related_entity_id
  on public.technical_drawings deferrable initially deferred for each row
  execute function private.fs_validate_document_entity_source();
create trigger audit_technical_drawing_changes after insert or update or delete on public.technical_drawings
  for each row execute function private.audit_row_change('documents','drawing_number');
revoke insert,update,delete,truncate on public.technical_drawings from public,anon,authenticated;
revoke all on function public.technical_drawing_registration(text,uuid,jsonb) from public,anon;
grant execute on function public.technical_drawing_registration(text,uuid,jsonb) to authenticated;
commit;
