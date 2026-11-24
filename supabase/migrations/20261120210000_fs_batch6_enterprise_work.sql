begin;
set local lock_timeout = '5s';

create function public.create_manual_task(p_request uuid, p_record jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare
  company uuid:=private.get_current_user_company_id();
  actor uuid:=auth.uid();
  actor_role text:=private.get_current_user_role();
  actor_dealer uuid:=private.get_current_user_dealer_id();
  dealer uuid;
  assignee uuid;
  source_id uuid;
  source_type text;
  task_title text;
  task_status text;
  task_priority text;
  task_due date;
  task public.tasks;
  saved jsonb;
  request_digest text;
begin
  if company is null or not (
    (actor_dealer is null and actor_role in ('owner','admin')) or
    (actor_dealer is not null and actor_role in ('dealer_admin','dealer_staff'))
  ) then raise exception 'Permission denied to create tasks' using errcode='42501'; end if;

  if p_request is null or jsonb_typeof(p_record) is distinct from 'object'
    or p_record-array['title','description','priority','status','assigned_to','due_date',
      'dealership_id','related_entity_type','related_entity_id'] <> '{}'::jsonb then
    raise exception 'Invalid task request or unsupported fields' using errcode='22023';
  end if;
  task_title:=private.fs_commercial_text(p_record,'title',200);
  task_priority:=coalesce(p_record->>'priority','normal');
  task_status:=coalesce(p_record->>'status','open');
  if task_priority not in ('low','normal','high','urgent')
    or task_status not in ('open','in_progress','completed','cancelled')
    or coalesce(jsonb_typeof(p_record->'description'),'null') not in ('null','string')
    or length(p_record->>'description')>4000 then
    raise exception 'Invalid task priority, status or description' using errcode='22023';
  end if;
  if nullif(p_record->>'due_date','') is not null then
    if (p_record->>'due_date') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
      raise exception 'Enter a valid task due date' using errcode='22023';
    end if;
    task_due:=(p_record->>'due_date')::date;
  end if;
  dealer:=coalesce(nullif(p_record->>'dealership_id','')::uuid,actor_dealer);
  assignee:=nullif(p_record->>'assigned_to','')::uuid;
  source_id:=nullif(p_record->>'related_entity_id','')::uuid;
  source_type:=nullif(btrim(p_record->>'related_entity_type'),'');
  if actor_dealer is not null and (dealer is distinct from actor_dealer or task_status<>'open') then
    raise exception 'Permission denied to create a task in this scope' using errcode='42501';
  end if;
  if (dealer is not null and (source_id is not null or source_type is not null))
    or (actor_role='dealer_staff' and assignee is not null) then
    raise exception 'Permission denied to assign or link this task' using errcode='42501';
  end if;

  request_digest:=encode(extensions.digest(convert_to(p_record::text,'UTF8'),'sha256'),'hex');
  saved:=private.fs_commercial_replay(company,p_request,'manual_task',request_digest);
  if saved is not null then return saved; end if;

  if dealer is not null then
    perform 1 from public.dealers where id=dealer and company_id=company and is_active for share;
    if not found then raise exception 'The dealership is unavailable' using errcode='23503'; end if;
  end if;
  if assignee is not null then
    perform 1 from public.app_users where id=assignee and company_id=company and is_active
      and dealer_id is not distinct from dealer for share;
    if not found then raise exception 'The assignee is unavailable in this task scope' using errcode='23503'; end if;
  end if;
  source_type:=private.fs_check_entity_reference(company,source_type,source_id,true);
  insert into public.tasks(company_id,title,description,priority,status,assigned_to,due_date,related_entity_type,
    related_entity_id,created_by,dealership_id,assigned_by_user_id,completed_at)
  values(company,task_title,nullif(btrim(p_record->>'description'),''),task_priority,task_status,assignee,task_due,
    source_type,source_id,actor,dealer,actor,case when task_status='completed' then now() end)
  returning * into task;

  insert into public.audit_logs_enterprise(company_id,actor_user_id,actor_role,actor_company_id,actor_dealer_id,
    action_type,module_name,entity_type,entity_id,new_value,change_summary)
  values(company,actor,actor_role,company,actor_dealer,'task_created','tasks','task',task.id,
    jsonb_build_object('status',task.status,'assigned_to',task.assigned_to,'dealership_id',task.dealership_id),
    'Manual task created');
  saved:=to_jsonb(task);
  insert into private.fs_commercial_requests(company_id,request_id,actor_id,command,payload_digest,result)
  values(company,p_request,actor,'manual_task',request_digest,saved);
  return saved;
end $$;

create function public.set_manual_task_status(p_task uuid, p_status text)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare
  company uuid:=private.get_current_user_company_id();
  actor uuid:=auth.uid();
  actor_role text:=private.get_current_user_role();
  actor_dealer uuid:=private.get_current_user_dealer_id();
  task public.tasks;
  previous_status text;
begin
  if company is null or coalesce(actor_role,'') not in
    ('owner','admin','sales_manager','factory_manager','dealer_admin','dealer_staff') then
    raise exception 'Permission denied to update tasks' using errcode='42501';
  end if;
  if p_task is null or p_status is null or p_status not in ('open','in_progress','completed','cancelled') then
    raise exception 'Invalid task or status' using errcode='22023';
  end if;
  select * into task from public.tasks where company_id=company and id=p_task for update;
  if not found or not (
    (actor_dealer is null and actor_role in ('owner','admin')) or
    (actor_dealer is null and actor_role in ('sales_manager','factory_manager') and task.assigned_to is not distinct from actor) or
    (actor_dealer is not null and task.dealership_id is not distinct from actor_dealer and
      (actor_role='dealer_admin' or (actor_role='dealer_staff' and task.assigned_to is not distinct from actor)))
  ) then raise exception 'Permission denied to update this task' using errcode='42501'; end if;
  if task.status=p_status then return to_jsonb(task); end if;
  previous_status:=task.status;
  update public.tasks set status=p_status, completed_at=case when p_status='completed' then now() end
    where id=p_task and company_id=company returning * into task;
  insert into public.audit_logs_enterprise(company_id,actor_user_id,actor_role,actor_company_id,actor_dealer_id,
    action_type,module_name,entity_type,entity_id,previous_value,new_value,change_summary)
  values(company,actor,actor_role,company,actor_dealer,'task_status_changed','tasks','task',task.id,
    jsonb_build_object('status',previous_status),jsonb_build_object('status',task.status),'Task status changed');
  return to_jsonb(task);
end $$;

create function public.publish_manual_notification(p_request uuid, p_record jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare
  company uuid:=private.get_current_user_company_id();
  actor uuid:=auth.uid();
  recipient uuid;
  recipient_dealer uuid;
  message_title text;
  severity text;
  notification public.notifications;
  saved jsonb;
  request_digest text;
begin
  if company is null or private.get_current_user_dealer_id() is not null
    or coalesce(private.get_current_user_role(),'') not in ('owner','admin') then
    raise exception 'Permission denied to publish notifications' using errcode='42501';
  end if;
  if p_request is null or jsonb_typeof(p_record) is distinct from 'object'
    or p_record-array['title','body','severity','recipient_user_id'] <> '{}'::jsonb then
    raise exception 'Invalid notification request or unsupported fields' using errcode='22023';
  end if;
  message_title:=private.fs_commercial_text(p_record,'title',200);
  severity:=coalesce(p_record->>'severity','info');
  if severity not in ('info','success','warning','critical')
    or coalesce(jsonb_typeof(p_record->'body'),'null') not in ('null','string')
    or length(p_record->>'body')>4000 then
    raise exception 'Invalid notification severity or message' using errcode='22023';
  end if;
  recipient:=nullif(p_record->>'recipient_user_id','')::uuid;
  request_digest:=encode(extensions.digest(convert_to(p_record::text,'UTF8'),'sha256'),'hex');
  saved:=private.fs_commercial_replay(company,p_request,'manual_notification',request_digest);
  if saved is not null then return saved; end if;
  if recipient is not null then
    select dealer_id into recipient_dealer from public.app_users where id=recipient and company_id=company and is_active for share;
    if not found then raise exception 'The notification recipient is unavailable' using errcode='23503'; end if;
  end if;

  insert into public.notifications(company_id,recipient_user_id,dealer_id,notification_type,severity,title,body,created_by)
  values(company,recipient,recipient_dealer,'system',severity,message_title,nullif(btrim(p_record->>'body'),''),actor)
  returning * into notification;
  insert into public.audit_logs(company_id,actor_id,action,entity_type,entity_id,metadata_json)
  values(company,actor,'manual_notification_published','notification',notification.id,
    jsonb_build_object('recipient_user_id',recipient,'severity',severity));
  saved:=to_jsonb(notification);
  insert into private.fs_commercial_requests(company_id,request_id,actor_id,command,payload_digest,result)
  values(company,p_request,actor,'manual_notification',request_digest,saved);
  return saved;
end $$;

create function public.record_invite_notification(p_invitation uuid)
returns void language plpgsql security definer set search_path=pg_catalog as $$
declare
  company uuid:=private.get_current_user_company_id();
  actor uuid:=auth.uid();
  actor_role text:=private.get_current_user_role();
  actor_dealer uuid:=private.get_current_user_dealer_id();
  invite public.invitations;
begin
  if company is null or coalesce(actor_role,'') not in ('owner','dealer_admin') then
    raise exception 'Permission denied to record an invitation notification' using errcode='42501';
  end if;
  if p_invitation is null then
    raise exception 'Invalid invitation notification' using errcode='22023';
  end if;
  select * into invite from public.invitations where id=p_invitation and company_id=company and invited_by=actor for update;
  if not found or (actor_role='dealer_admin' and (actor_dealer is null or invite.dealer_id is distinct from actor_dealer)) then
    raise exception 'Permission denied to record this invitation notification' using errcode='42501';
  end if;
  if exists(select 1 from public.notifications where company_id=company and notification_type='invite_sent'
    and related_entity_type='invitation' and related_entity_id=p_invitation) then return; end if;

  insert into public.notifications(company_id,recipient_user_id,dealer_id,notification_type,severity,title,body,
    related_entity_type,related_entity_id,created_by,action_link)
  values(company,actor,invite.dealer_id,'invite_sent','info','User invitation created',
    'Review the invitation status in Access control.',
    'invitation',p_invitation,actor,'/settings/access');
end $$;

create function private.notify_shared_dealer_comment()
returns trigger language plpgsql security definer set search_path=pg_catalog as $$
declare
  company uuid:=private.get_current_user_company_id();
  actor uuid:=auth.uid();
  actor_dealer uuid:=private.get_current_user_dealer_id();
  dealer_order public.dealer_orders;
begin
  if new.visibility<>'dealer_factory' or company is null or company is distinct from new.company_id then
    return new;
  end if;
  select * into dealer_order from public.dealer_orders where id=new.dealer_order_id and company_id=company;
  if not found or (actor_dealer is not null and actor_dealer is distinct from dealer_order.dealer_id) then
    raise exception 'The dealer order is unavailable' using errcode='23503';
  end if;
  insert into public.notifications(company_id,dealer_id,recipient_role,notification_type,severity,title,body,
    related_entity_type,related_entity_id,entity_reference,action_link,created_by)
  values(company,dealer_order.dealer_id,case when actor_dealer is null then 'dealer_admin' else 'factory_manager' end,
    'dealer_order_comment','info','New comment on '||dealer_order.order_number,left(new.comment_text,240),
    'dealer_order',dealer_order.id,dealer_order.order_number,'/dealer-orders/'||dealer_order.id,actor);
  return new;
end $$;
revoke all on function private.notify_shared_dealer_comment() from public,anon,authenticated;
create trigger fs_notify_shared_dealer_comment after insert on public.dealer_order_comments
  for each row execute function private.notify_shared_dealer_comment();

revoke all on function public.create_manual_task(uuid,jsonb),public.set_manual_task_status(uuid,text),
  public.publish_manual_notification(uuid,jsonb),public.record_invite_notification(uuid) from public,anon,authenticated;
grant execute on function public.create_manual_task(uuid,jsonb),public.set_manual_task_status(uuid,text),
  public.publish_manual_notification(uuid,jsonb),public.record_invite_notification(uuid) to authenticated;
revoke insert,update,delete,truncate on public.tasks,public.notifications from public,anon,authenticated;

commit;
