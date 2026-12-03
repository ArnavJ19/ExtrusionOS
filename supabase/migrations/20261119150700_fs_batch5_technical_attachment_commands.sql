begin;
set local lock_timeout = '5s';

update storage.buckets as bucket
set allowed_mime_types = array(
  select distinct mime_type from unnest(coalesce(bucket.allowed_mime_types, array[
    'application/pdf','image/jpeg','image/png','image/webp','text/csv','application/vnd.ms-excel',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  ]) || array['image/vnd.dwg','image/vnd.dxf']) as media(mime_type)
  order by mime_type
)
where bucket.id='documents';

-- The attachment namespace is immutable to user sessions from the moment an
-- object is uploaded. Registration can safely retry after a lost response.
create policy fs_document_attachment_no_replace on storage.objects
as restrictive for update to authenticated
using (not (bucket_id='documents' and storage.filename(name) ~ '^attachment-[0-9a-f-]{36}-'))
with check (not (bucket_id='documents' and storage.filename(name) ~ '^attachment-[0-9a-f-]{36}-'));

create policy fs_document_attachment_no_remove on storage.objects
as restrictive for delete to authenticated
using (not (bucket_id='documents' and storage.filename(name) ~ '^attachment-[0-9a-f-]{36}-'));

create function public.technical_document_attachment(
  p_operation text, p_request uuid, p_entity_type text, p_entity_id uuid,
  p_document_type text, p_file_name text, p_notes text default null
) returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare
  company uuid := private.get_current_user_company_id();
  actor uuid := auth.uid();
  role_name text := coalesce(private.get_current_user_role(),'');
  file_name text := btrim(p_file_name);
  note text := nullif(btrim(p_notes),'');
  extension text;
  allowed_mimes text[];
  object_path text;
  object_metadata jsonb;
  file_size text;
  mime_type text;
  existing public.technical_documents%rowtype;
begin
  if company is null or actor is null or private.get_current_user_dealer_id() is not null then
    raise exception 'Document attachment permission denied' using errcode='42501';
  end if;
  if p_entity_type='dispatch' then
    if role_name not in ('owner','admin','dispatch_manager','dispatch')
      or p_document_type is distinct from 'proof_of_delivery' then
      raise exception 'Proof of delivery attachment permission denied' using errcode='42501';
    end if;
  elsif p_entity_type not in ('die','profile') or p_entity_type is null
    or role_name not in ('owner','admin','sales_manager','production_manager','quality') then
    raise exception 'Document attachment permission denied' using errcode='42501';
  elsif p_document_type is null or p_document_type not in (
    'die_drawing','profile_drawing','cad_file','dxf_file','dwg_file','trial_report',
    'nitriding_certificate','die_correction_report','die_inspection_certificate',
    'material_test_certificate','chemical_composition_certificate','quality_inspection_report',
    'customer_approval_document','production_route_sheet','costing_sheet',
    'technical_data_sheet','compliance_certificate','other') then
    raise exception 'Select a valid technical document type' using errcode='22023';
  end if;

  if p_operation is null or p_operation not in ('prepare','register') or p_request is null
    or p_entity_id is null or file_name is null or length(file_name) not between 1 and 170
    or file_name ~ '[[:cntrl:]/]' or strpos(file_name,chr(92))>0 or length(note)>2000 then
    raise exception 'Invalid technical attachment details' using errcode='22023';
  end if;
  extension := lower(storage.extension(file_name));
  allowed_mimes := case extension
    when 'pdf' then array['application/pdf']
    when 'jpg' then array['image/jpeg']
    when 'jpeg' then array['image/jpeg']
    when 'png' then array['image/png']
    when 'webp' then array['image/webp']
    when 'dxf' then array['image/vnd.dxf']
    when 'dwg' then array['image/vnd.dwg']
    when 'csv' then array['text/csv','application/vnd.ms-excel']
    when 'xlsx' then array['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet']
  end;
  if allowed_mimes is null or (p_entity_type='dispatch' and extension not in ('pdf','jpg','jpeg','png','webp')) then
    raise exception 'This attachment file type is unavailable' using errcode='22023';
  end if;

  perform private.fs_check_entity_reference(company,p_entity_type,p_entity_id);
  object_path := company::text || '/' || case when p_entity_type='dispatch'
    then 'dispatches/' || p_entity_id::text || '/proof-of-delivery'
    else p_entity_type || '/' || p_entity_id::text end
    || '/attachment-' || p_request::text || '-' || regexp_replace(file_name,'[^a-zA-Z0-9._-]','-','g');
  if p_operation='prepare' then return jsonb_build_object('path',object_path); end if;

  perform pg_advisory_xact_lock(hashtextextended('technical-document:' || p_request::text,0));
  select * into existing from public.technical_documents where id=p_request;
  if found then
    if (existing.company_id,existing.uploaded_by,existing.linked_entity_type,existing.linked_entity_id,
      existing.document_type,existing.file_name,existing.storage_bucket,existing.storage_path,existing.notes)
      is distinct from (company,actor,p_entity_type,p_entity_id,p_document_type,file_name,'documents'::text,object_path,note) then
      raise exception 'The attachment request was already used for different evidence' using errcode='23505';
    end if;
    return jsonb_build_object('id',p_request,'path',object_path);
  end if;

  select o.metadata into object_metadata
  from storage.objects o
  where o.bucket_id='documents' and o.name=object_path
    and coalesce(to_jsonb(o)->>'owner_id',to_jsonb(o)->>'owner')=actor::text
  for share;
  file_size := object_metadata->>'size';
  mime_type := lower(object_metadata->>'mimetype');
  if file_size is null or file_size !~ '^[0-9]{1,8}$' or mime_type is null or not (mime_type=any(allowed_mimes)) then
    raise exception 'The private upload is missing or does not match this attachment' using errcode='23514';
  end if;
  if file_size::integer not between 1 and 10485760 then
    raise exception 'The attachment must be 10 MB or less and contain data' using errcode='23514';
  end if;
  insert into public.technical_documents(
    id,company_id,document_type,linked_entity_type,linked_entity_id,file_name,file_url,storage_bucket,storage_path,
    mime_type,uploaded_by,approval_status,version_number,notes
  ) values (
    p_request,company,p_document_type,p_entity_type,p_entity_id,file_name,object_path,'documents',object_path,
    mime_type,actor,'pending',1,note
  );
  return jsonb_build_object('id',p_request,'path',object_path);
end $$;

create trigger fs_audit_technical_attachment after insert on public.technical_documents
for each row when (new.storage_bucket='documents' and storage.filename(new.storage_path) like 'attachment-%')
execute function private.audit_row_change('documents');

revoke insert,update,delete,truncate on public.technical_documents from public,anon,authenticated;
revoke all on function public.technical_document_attachment(text,uuid,text,uuid,text,text,text) from public,anon;
grant execute on function public.technical_document_attachment(text,uuid,text,uuid,text,text,text) to authenticated;

commit;
