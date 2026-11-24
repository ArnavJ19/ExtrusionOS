begin;
set local lock_timeout = '5s';

create table private.fs_commercial_requests (
  company_id uuid not null references public.companies(id) on delete restrict,
  request_id uuid not null,
  actor_id uuid not null references public.app_users(id) on delete restrict,
  command text not null,
  payload_digest text not null,
  result jsonb not null,
  primary key (company_id, request_id)
);
alter table private.fs_commercial_requests enable row level security;
revoke all on private.fs_commercial_requests from public,anon,authenticated;

create function private.fs_commercial_replay(p_company uuid,p_request uuid,p_command text,p_digest text)
returns jsonb language plpgsql set search_path=pg_catalog as $$
declare prior private.fs_commercial_requests;
begin
  perform pg_advisory_xact_lock(hashtextextended('fs-commercial:' || p_company::text || ':' || p_request::text,0));
  select * into prior from private.fs_commercial_requests where company_id=p_company and request_id=p_request;
  if not found then return null; end if;
  if prior.actor_id<>auth.uid() or prior.command<>p_command or prior.payload_digest<>p_digest then
    raise exception 'This request was already used with different details' using errcode='23514';
  end if;
  return prior.result;
end $$;
revoke all on function private.fs_commercial_replay(uuid,uuid,text,text) from public,anon,authenticated;

create function private.fs_commercial_text(p_payload jsonb,p_key text,p_limit integer)
returns text language plpgsql immutable set search_path=pg_catalog as $$
declare value text:=btrim(p_payload->>p_key);
begin
  if jsonb_typeof(p_payload->p_key) is distinct from 'string' or value !~ '[^[:space:]]'
    or char_length(value)>p_limit then
    raise exception 'Enter a valid %',replace(p_key,'_',' ') using errcode='22023';
  end if;
  return value;
end $$;
revoke all on function private.fs_commercial_text(jsonb,text,integer) from public,anon,authenticated;

create function private.fs_quotation_assistant_company()
returns uuid language plpgsql stable set search_path=pg_catalog as $$
declare company uuid:=private.get_current_user_company_id();
begin
  if company is null or auth.uid() is null or private.get_current_user_dealer_id() is not null
    or coalesce(private.get_current_user_role(),'') not in ('owner','admin','sales_manager','sales') then
    raise exception 'Permission denied to use the quotation assistant' using errcode='42501';
  end if;
  if not exists(select 1 from public.feature_flags where company_id=company and module_name='ai_assistant' and is_enabled) then
    raise exception 'The quotation assistant is disabled for this company' using errcode='42501';
  end if;
  return company;
end $$;
revoke all on function private.fs_quotation_assistant_company() from public,anon,authenticated;

create function public.record_quotation_assistant_analysis(p_request uuid,p_source_type text,p_input_digest text,p_output jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare
  company uuid:=private.fs_quotation_assistant_company();
  prior jsonb;
  digest text;
  suggestion public.quote_suggestions;
  interaction public.ai_interactions;
  customer uuid;
  source_item jsonb;
  similar_quotes jsonb;
  source_text text;
  confidence numeric;
begin
  if p_request is null or p_source_type is null
    or p_source_type not in ('natural_language','whatsapp_message','drawing_note','past_quote','manual')
    or p_input_digest is null or p_input_digest !~ '^[a-f0-9]{64}$' then
    raise exception 'Invalid quotation analysis request' using errcode='22023';
  end if;
  digest:=p_source_type || ':' || p_input_digest;
  prior:=private.fs_commercial_replay(company,p_request,'quotation_analysis',digest);
  if prior is not null then
    select * into suggestion from public.quote_suggestions where company_id=company and id=(prior->>'suggestion')::uuid;
    select * into interaction from public.ai_interactions where company_id=company and id=(prior->>'interaction')::uuid;
    if suggestion.id is null or interaction.id is null then
      raise exception 'The original analysis is unavailable' using errcode='23503';
    end if;
  elsif p_output is null then
    return null;
  else
    similar_quotes:=coalesce(p_output->'similarQuotes','[]'::jsonb);
    if jsonb_typeof(p_output) is distinct from 'object' or octet_length(p_output::text)>524288
      or jsonb_typeof(p_output->'confidenceScore') is distinct from 'number'
      or jsonb_typeof(p_output->'suggestedItems') is distinct from 'array'
      or jsonb_typeof(similar_quotes) is distinct from 'array'
      or coalesce(jsonb_typeof(p_output->'matchedCustomer'),'null') not in ('object','null') then
      raise exception 'Invalid quotation analysis output' using errcode='22023';
    end if;
    if jsonb_array_length(p_output->'suggestedItems')>50 or jsonb_array_length(similar_quotes)>50 then
      raise exception 'Too many linked records in the quotation analysis' using errcode='22023';
    end if;
    confidence:=(p_output->>'confidenceScore')::numeric;
    if confidence<0 or confidence>100 then
      raise exception 'Invalid quotation analysis confidence' using errcode='22023';
    end if;
    source_text:=private.fs_commercial_text(p_output,'redactedInputText',30000);
    customer:=(p_output#>>'{matchedCustomer,id}')::uuid;
    if jsonb_typeof(p_output->'matchedCustomer')='object' then
      perform 1 from public.customers where company_id=company and id=customer for key share;
      if not found then raise exception 'The matched customer is unavailable' using errcode='23503'; end if;
    end if;
    for source_item in select value from jsonb_array_elements(p_output->'suggestedItems') loop
      if jsonb_typeof(source_item) is distinct from 'object' then
        raise exception 'Invalid quotation analysis item' using errcode='22023';
      end if;
      if source_item->>'profile_id' is not null then
        perform private.fs_check_entity_reference(company,'profile',(source_item->>'profile_id')::uuid,true);
      end if;
    end loop;
    for source_item in select value from jsonb_array_elements(similar_quotes) loop
      if jsonb_typeof(source_item) is distinct from 'object' or source_item->>'id' is null then
        raise exception 'Invalid quotation analysis reference' using errcode='22023';
      end if;
      perform private.fs_check_entity_reference(company,'quote',(source_item->>'id')::uuid,true);
    end loop;
    insert into public.ai_interactions(company_id,user_id,interaction_type,input_text,output_json,status)
    values(company,auth.uid(),'quotation_assist',source_text,p_output,
      case p_output#>>'{externalAi,status}' when 'failed' then 'failed' when 'skipped' then 'external_blocked' else 'completed' end)
    returning * into interaction;
    insert into public.quote_suggestions(company_id,customer_id,suggested_by,source_type,source_text,suggestion_json,confidence_score,status)
    values(company,customer,auth.uid(),p_source_type,source_text,p_output,confidence,'draft')
    returning * into suggestion;
    insert into private.fs_commercial_requests(company_id,request_id,actor_id,command,payload_digest,result)
    values(company,p_request,auth.uid(),'quotation_analysis',digest,
      jsonb_build_object('suggestion',suggestion.id,'interaction',interaction.id));
  end if;
  return jsonb_build_object('suggestion',to_jsonb(suggestion),'interaction',to_jsonb(interaction),'output',interaction.output_json);
end $$;

create function public.mark_quotation_suggestion(p_suggestion uuid,p_expected text,p_status text)
returns text language plpgsql security definer set search_path=pg_catalog as $$
declare company uuid:=private.fs_quotation_assistant_company(); current_status text;
begin
  if p_suggestion is null or p_expected is null or p_status is null
    or p_expected not in ('draft','accepted','rejected') or p_status not in ('accepted','rejected') then
    raise exception 'Invalid quotation suggestion status' using errcode='22023';
  end if;
  select status into current_status from public.quote_suggestions where company_id=company and id=p_suggestion for update;
  if not found then raise exception 'The quotation suggestion is unavailable' using errcode='23503'; end if;
  if current_status=p_status then return current_status; end if;
  if current_status is distinct from p_expected then
    raise exception 'The quotation suggestion status changed. Reload the analysis before trying again.' using errcode='40001';
  end if;
  update public.quote_suggestions set status=p_status where company_id=company and id=p_suggestion;
  return p_status;
end $$;

insert into public.entity_types(type_key,table_name,display_label,page_url_pattern)
values('payment','payments','Payment','/payments/{id}');

create function public.save_whatsapp_record(p_request uuid,p_kind text,p_payload jsonb)
returns uuid language plpgsql security definer set search_path=pg_catalog as $$
declare
  company uuid:=private.get_current_user_company_id();
  role_name text:=coalesce(private.get_current_user_role(),'');
  command text;
  digest text;
  prior jsonb;
  new_id uuid;
  template uuid;
  customer uuid;
  source_id uuid;
  source_type text;
  delay numeric;
  phone text;
begin
  if company is null or auth.uid() is null or private.get_current_user_dealer_id() is not null
    or role_name not in ('owner','admin','sales_manager','sales')
    or (p_kind in ('template','campaign') and role_name='sales') then
    raise exception 'Permission denied to save this WhatsApp record' using errcode='42501';
  end if;
  if p_request is null or p_kind is null or p_kind not in ('template','campaign','log')
    or jsonb_typeof(p_payload) is distinct from 'object' or octet_length(p_payload::text)>45000 then
    raise exception 'Invalid WhatsApp request' using errcode='22023';
  end if;
  if p_payload - (case p_kind
    when 'template' then array['template_name','template_category','body']
    when 'campaign' then array['campaign_name','trigger_event','delay_hours','template_id']
    else array['customer_id','template_id','related_entity_type','related_entity_id','recipient_phone','message_body'] end) <> '{}'::jsonb then
    raise exception 'Invalid WhatsApp fields' using errcode='22023';
  end if;
  command:='whatsapp_' || p_kind;
  digest:=encode(extensions.digest(convert_to(p_payload::text,'UTF8'),'sha256'),'hex');
  prior:=private.fs_commercial_replay(company,p_request,command,digest);
  if prior is not null then return (prior->>'id')::uuid; end if;

  template:=nullif(p_payload->>'template_id','')::uuid;
  if template is not null then
    perform 1 from public.whatsapp_templates where company_id=company and id=template for key share;
    if not found then raise exception 'The WhatsApp template is unavailable' using errcode='23503'; end if;
  end if;
  if p_kind='template' then
    insert into public.whatsapp_templates(company_id,template_name,template_category,body,approval_status,is_active)
    values(company,private.fs_commercial_text(p_payload,'template_name',200),
      private.fs_commercial_text(p_payload,'template_category',200),private.fs_commercial_text(p_payload,'body',10000),'draft',false)
    returning id into new_id;
  elsif p_kind='campaign' then
    if jsonb_typeof(p_payload->'delay_hours') is distinct from 'number' then
      raise exception 'Enter the campaign delay in whole hours' using errcode='22023';
    end if;
    delay:=(p_payload->>'delay_hours')::numeric;
    if delay<0 or delay<>trunc(delay) or delay>2147483647 then
      raise exception 'Enter the campaign delay in nonnegative whole hours' using errcode='22023';
    end if;
    insert into public.message_campaigns(company_id,campaign_name,trigger_event,delay_hours,template_id,is_active)
    values(company,private.fs_commercial_text(p_payload,'campaign_name',200),
      private.fs_commercial_text(p_payload,'trigger_event',200),delay::integer,template,false)
    returning id into new_id;
  else
    customer:=nullif(p_payload->>'customer_id','')::uuid;
    if customer is not null then
      perform 1 from public.customers where company_id=company and id=customer and is_active for key share;
      if not found then raise exception 'The WhatsApp customer is unavailable' using errcode='23503'; end if;
    end if;
    source_id:=nullif(p_payload->>'related_entity_id','')::uuid;
    if source_id is not null then
      source_type:=p_payload->>'related_entity_type';
      if source_type is null or source_type not in ('quote','order','dispatch','invoice','payment','task') then
        raise exception 'Choose a supported WhatsApp source type' using errcode='22023';
      end if;
      if source_type in ('invoice','payment') and role_name not in ('owner','admin') then
        raise exception 'Permission denied to link this finance record' using errcode='42501';
      end if;
      source_type:=private.fs_check_entity_reference(company,source_type,source_id,true);
    end if;
    phone:=private.fs_commercial_text(p_payload,'recipient_phone',80);
    if phone !~ '^\+?[0-9() .-]+$' or phone !~ '[0-9]' then
      raise exception 'Enter a valid recipient phone number' using errcode='22023';
    end if;
    insert into public.outbound_messages(company_id,customer_id,related_entity_type,related_entity_id,
      channel,template_id,message_body,recipient_phone,status,sent_at,created_by)
    values(company,customer,source_type,source_id,'whatsapp',template,
      private.fs_commercial_text(p_payload,'message_body',10000),phone,'manually_logged',now(),auth.uid())
    returning id into new_id;
  end if;
  insert into private.fs_commercial_requests(company_id,request_id,actor_id,command,payload_digest,result)
  values(company,p_request,auth.uid(),command,digest,jsonb_build_object('id',new_id));
  return new_id;
end $$;

create or replace view private.fs_record_source_links as
select 'tasks'::text source_table,id,company_id,related_entity_type entity_type,related_entity_id entity_id,created_at
  from public.tasks where related_entity_type is not null or related_entity_id is not null
union all select 'notifications',id,company_id,related_entity_type,related_entity_id,created_at
  from public.notifications where related_entity_type is not null or related_entity_id is not null
union all select 'documents',id,company_id,related_entity_type,related_entity_id,created_at from public.documents
union all select 'technical_documents',id,company_id,linked_entity_type,linked_entity_id,created_at from public.technical_documents
union all select 'outbound_messages',id,company_id,related_entity_type,related_entity_id,created_at
  from public.outbound_messages where related_entity_id is not null or nullif(related_entity_type,'') is not null;

drop trigger if exists audit_ai_interactions on public.ai_interactions;
drop trigger if exists audit_quote_suggestions on public.quote_suggestions;
create trigger audit_ai_interactions after insert or update or delete on public.ai_interactions
  for each row execute function private.audit_row_change('ai_assistant');
create trigger audit_quote_suggestions after insert or update or delete on public.quote_suggestions
  for each row execute function private.audit_row_change('ai_assistant');
create trigger audit_whatsapp_templates after insert or update or delete on public.whatsapp_templates
  for each row execute function private.audit_row_change('whatsapp');
create trigger audit_message_campaigns after insert or update or delete on public.message_campaigns
  for each row execute function private.audit_row_change('whatsapp');
create trigger audit_outbound_messages after insert or update or delete on public.outbound_messages
  for each row execute function private.audit_row_change('whatsapp');

-- Preserve the existing tenant policies and enforce the communications route's staff roles at the table.
create policy whatsapp_templates_staff_read on public.whatsapp_templates as restrictive for select to authenticated using (
  private.get_current_user_dealer_id() is null and private.get_current_user_role() in ('owner','admin','sales_manager','sales'));
create policy message_campaigns_staff_read on public.message_campaigns as restrictive for select to authenticated using (
  private.get_current_user_dealer_id() is null and private.get_current_user_role() in ('owner','admin','sales_manager','sales'));
create policy outbound_messages_staff_read on public.outbound_messages as restrictive for select to authenticated using (
  private.get_current_user_dealer_id() is null and private.get_current_user_role() in ('owner','admin','sales_manager','sales'));

revoke insert,update,delete,truncate on public.ai_interactions,public.quote_suggestions,
  public.whatsapp_templates,public.message_campaigns,public.outbound_messages from public,anon,authenticated;
revoke all on function public.record_quotation_assistant_analysis(uuid,text,text,jsonb),
  public.mark_quotation_suggestion(uuid,text,text),public.save_whatsapp_record(uuid,text,jsonb) from public,anon;
grant execute on function public.record_quotation_assistant_analysis(uuid,text,text,jsonb),
  public.mark_quotation_suggestion(uuid,text,text),public.save_whatsapp_record(uuid,text,jsonb) to authenticated;
commit;
