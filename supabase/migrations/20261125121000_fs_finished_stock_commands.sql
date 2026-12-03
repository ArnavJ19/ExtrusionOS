begin;
set local lock_timeout = '5s';

-- Keep the reviewed command contracts and attach their document IDs at the physical write.
do $patch$
declare item record; definition text;
begin
  for item in select * from (values
    ('private.consume_dispatch_reservations(uuid)'::regprocedure,
      $old$    update public.profile_stock_batches set$old$,
      $new$    perform private.fs_stock_posting('dispatch_out','dispatch',p_dispatch_id);
    update public.profile_stock_batches set$new$),
    ('private.consume_dispatch_reservations(uuid)'::regprocedure,
      $old$v_batch.total_weight_kg + 0.001 < v_group.consumed_weight_kg
      or v_batch.length_m + 0.001 < v_group.consumed_length_m$old$,
      $new$v_batch.total_weight_kg < v_group.consumed_weight_kg
      or v_batch.length_m < v_group.consumed_length_m$new$),
    ('private.create_order_from_quote_with_dealer_stock(uuid,text,date,date,text,numeric,text)'::regprocedure,
      $old$        update public.profile_stock_batches
        set total_weight_kg = v_new_batch_weight,$old$,
      $new$        perform private.fs_stock_posting('dealer_fulfillment','order',v_order_id);
        update public.profile_stock_batches
        set total_weight_kg = v_new_batch_weight,$new$),
    ('public.cutting_workspace_command(text,jsonb)'::regprocedure,
      $old$  update public.profile_stock_batches set quantity_pieces=quantity_pieces-1$old$,
      $new$  perform private.fs_stock_posting('cutting_input','cutting_run',v_id);
  update public.profile_stock_batches set quantity_pieces=quantity_pieces-1$new$),
    ('public.cutting_workspace_command(text,jsonb)'::regprocedure,
      $old$  insert into public.profile_stock_batches(company_id,profile_id,finish,piece_length_m,length_m,quantity_pieces,total_weight_kg,location,status,origin_type,origin_reference,qc_status,alloy,temper,bundle_number)
    values(v_company,v_batch.profile_id,v_batch.finish,v_line.length_per_piece_m$old$,
      $new$  perform private.fs_stock_posting('cutting_output','cutting_run',v_id);
  insert into public.profile_stock_batches(company_id,profile_id,finish,piece_length_m,length_m,quantity_pieces,total_weight_kg,location,status,origin_type,origin_reference,qc_status,alloy,temper,bundle_number,branch_id,warehouse_id,inventory_location_id)
    values(v_company,v_batch.profile_id,v_batch.finish,v_line.length_per_piece_m$new$),
    ('public.cutting_workspace_command(text,jsonb)'::regprocedure,
      $old$'CUT-'||v_id::text) returning id into v_output_id;$old$,
      $new$'CUT-'||v_id::text,v_batch.branch_id,v_batch.warehouse_id,v_batch.inventory_location_id) returning id into v_output_id;$new$),
    ('public.cutting_workspace_command(text,jsonb)'::regprocedure,
      $old$  if v_remnant>0 then
    insert into public.profile_stock_batches(company_id,profile_id,finish,piece_length_m,length_m,quantity_pieces,total_weight_kg,location,status,origin_type,origin_reference,qc_status,alloy,temper,bundle_number)$old$,
      $new$  if v_remnant>0 then
    perform private.fs_stock_posting('cutting_remnant','cutting_run',v_id);
    insert into public.profile_stock_batches(company_id,profile_id,finish,piece_length_m,length_m,quantity_pieces,total_weight_kg,location,status,origin_type,origin_reference,qc_status,alloy,temper,bundle_number,branch_id,warehouse_id,inventory_location_id)$new$),
    ('public.cutting_workspace_command(text,jsonb)'::regprocedure,
      $old$'REM-'||v_id::text) returning id into v_remnant_id;$old$,
      $new$'REM-'||v_id::text,v_batch.branch_id,v_batch.warehouse_id,v_batch.inventory_location_id) returning id into v_remnant_id;$new$),
    ('private.assurance_apply(uuid,uuid,uuid,jsonb,jsonb)'::regprocedure,
      $old$      update public.profile_stock_batches set quantity_pieces=v_count,total_weight_kg=v_num,$old$,
      $new$      perform private.fs_stock_posting('count_adjustment','cycle_count',cl.count_id);
      update public.profile_stock_batches set quantity_pieces=v_count,total_weight_kg=v_num,$new$),
    ('private.lifecycle_apply(uuid,uuid,uuid,jsonb,jsonb)'::regprocedure,
      $old$    for sb in select * from public.profile_stock_batches where company_id=p_company and id=any(v_ids) order by id loop$old$,
      $new$    perform private.fs_stock_posting('transformation_input','bundle_transformation',p_request);
    for sb in select * from public.profile_stock_batches where company_id=p_company and id=any(v_ids) order by id loop$new$),
    ('private.lifecycle_apply(uuid,uuid,uuid,jsonb,jsonb)'::regprocedure,
      $old$    for e in select value from jsonb_array_elements(p_context->'source'->'outputs') loop
      v_out:=gen_random_uuid();$old$,
      $new$    perform private.fs_stock_posting('transformation_output','bundle_transformation',p_request);
    for e in select value from jsonb_array_elements(p_context->'source'->'outputs') loop
      v_out:=gen_random_uuid();$new$),
    ('private.lifecycle_apply(uuid,uuid,uuid,jsonb,jsonb)'::regprocedure,
      $old$    update public.profile_stock_batches s set status='transformed',notes=concat_ws(E'\n',nullif(s.notes,''),'Reversed by correction '$old$,
      $new$    perform private.fs_stock_posting('transformation_reversal','bundle_transformation',v_id);
    update public.profile_stock_batches s set status='transformed',notes=concat_ws(E'\n',nullif(s.notes,''),'Reversed by correction '$new$),
    ('private.lifecycle_apply(uuid,uuid,uuid,jsonb,jsonb)'::regprocedure,
      $old$qc_released_by,qc_released_at,origin_reference,piece_length_m,notes)
      values(v_out$old$,
      $new$qc_released_by,qc_released_at,origin_reference,piece_length_m,inventory_location_id,notes)
      values(v_out$new$),
    ('private.lifecycle_apply(uuid,uuid,uuid,jsonb,jsonb)'::regprocedure,
      $old$        v_in.piece_length_m,(case a when 'bundle.split'$old$,
      $new$        v_in.piece_length_m,v_in.inventory_location_id,(case a when 'bundle.split'$new$),
    ('private.specialist_apply(uuid,uuid,uuid,jsonb,jsonb)'::regprocedure,
      $old$update public.stock_transfer_lines l set state='in_transit',qc_status_at_issue=sb.qc_status$old$,
      $new$perform private.fs_stock_posting('transfer_issue','stock_transfer',v_tf.id);
    update public.stock_transfer_lines l set state='in_transit',qc_status_at_issue=sb.qc_status,source_inventory_location_id=sb.inventory_location_id$new$),
    ('private.specialist_apply(uuid,uuid,uuid,jsonb,jsonb)'::regprocedure,
      $old$update public.profile_stock_batches sb set status='in_transit',location=$old$,
      $new$update public.profile_stock_batches sb set status='in_transit',custody_transfer_line_id=l.id,location=$new$),
    ('private.specialist_apply(uuid,uuid,uuid,jsonb,jsonb)'::regprocedure,
      $old$    update public.profile_stock_batches set status='available',location=v_tf.destination,updated_at=now() where id=v_tl.batch_id and company_id=p_company;$old$,
      $new$    perform private.fs_stock_posting('transfer_receipt','stock_transfer',v_tf.id);
    update public.profile_stock_batches set status='available',location=v_tf.destination,inventory_location_id=v_tf.to_location_id,
      custody_transfer_line_id=null,updated_at=now() where id=v_tl.batch_id and company_id=p_company;$new$),
    ('private.specialist_apply(uuid,uuid,uuid,jsonb,jsonb)'::regprocedure,
      $old$    update public.profile_stock_batches set status=case p_mutation->>'disposition' when 'damaged' then 'rejected' when 'returned_to_source' then 'available' else 'scrap' end,$old$,
      $new$    perform private.fs_stock_posting('transfer_'||(p_mutation->>'disposition'),'stock_transfer',v_tf.id);
    update public.profile_stock_batches set status=case p_mutation->>'disposition' when 'damaged' then 'rejected' when 'returned_to_source' then 'available' else 'scrap' end,
      custody_transfer_line_id=null,inventory_location_id=case p_mutation->>'disposition' when 'damaged' then v_tf.to_location_id
        when 'returned_to_source' then v_tl.source_inventory_location_id end,$new$),
    ('private.specialist_ctx_transfer(uuid,uuid,text,jsonb,boolean)'::regprocedure,
      $old$    if p_lock then perform 1 from public.stock_transfer_lines where id=private.specialist_uuid(p_m,'line_id') and company_id=p_company for update; end if;
    select * into v_line from public.stock_transfer_lines$old$,
      $new$    if p_lock then
      perform 1 from public.stock_transfers t join public.stock_transfer_lines l on (l.company_id,l.transfer_id)=(t.company_id,t.id)
        where l.id=private.specialist_uuid(p_m,'line_id') and l.company_id=p_company for update of t;
      perform 1 from public.stock_transfer_lines where id=private.specialist_uuid(p_m,'line_id') and company_id=p_company for update;
    end if;
    select * into v_line from public.stock_transfer_lines$new$),
    ('private.specialist_ctx_transfer(uuid,uuid,text,jsonb,boolean)'::regprocedure,
      $old$    if v_line.state<>'in_transit' then raise exception 'NOV: Only a bundle still in transit is dispositioned; this one is %.',replace(v_line.state,'_',' '); end if;$old$,
      $new$    if v_line.state<>'in_transit' then raise exception 'NOV: Only a bundle still in transit is dispositioned; this one is %.',replace(v_line.state,'_',' '); end if;
    perform private.fs_transfer_stock_at_resolution(v_line,p_lock);$new$),
    ('private.specialist_ctx_transfer(uuid,uuid,text,jsonb,boolean)'::regprocedure,
      $old$and transfer_id=v_tf.id and state='requested' loop$old$,
      $new$and transfer_id=v_tf.id and state='requested' order by batch_id loop$new$),
    ('private.specialist_ctx_transfer(uuid,uuid,text,jsonb,boolean)'::regprocedure,
      $old$      end loop;
      v_warn:=v_warn||jsonb_build_array('Issued bundles$old$,
      $new$        if (v_sb.total_weight_kg,v_sb.quantity_pieces,v_sb.location) is distinct from (v_line.weight_kg,v_line.pieces,v_line.source_location) then
          raise exception 'NOV: Bundle % weight, pieces or location changed. Cancel the transfer and request it again.',v_line.bundle_label;
        end if;
      end loop;
      v_warn:=v_warn||jsonb_build_array('Issued bundles$new$),
    ('private.specialist_ctx_transfer(uuid,uuid,text,jsonb,boolean)'::regprocedure,
      $old$      select * into v_sb from public.profile_stock_batches where id=v_line.batch_id and company_id=p_company;
      if v_sb.qc_status$old$,
      $new$      v_sb := private.fs_transfer_stock_at_resolution(v_line,p_lock);
      if v_sb.qc_status$new$)
  ) as changes(target, old_text, new_text) loop
    definition := replace(pg_get_functiondef(item.target),chr(13),'');
    if (length(definition) - length(replace(definition,replace(item.old_text,chr(13),''),''))) <> length(replace(item.old_text,chr(13),'')) then
      raise exception 'Expected exactly one writer anchor in %: %',item.target,left(item.old_text,100);
    end if;
    execute replace(definition,replace(item.old_text,chr(13),''),replace(item.new_text,chr(13),''));
  end loop;
end;
$patch$;

create function private.fs_transfer_stock_at_resolution(l public.stock_transfer_lines, p_lock boolean)
returns public.profile_stock_batches language plpgsql set search_path = pg_catalog as $$
declare b public.profile_stock_batches;
begin
  if p_lock then
    perform 1 from public.profile_stock_batches where (company_id,id)=(l.company_id,l.batch_id) for update;
  end if;
  select * into b from public.profile_stock_batches where (company_id,id)=(l.company_id,l.batch_id);
  if b.id is null or b.status <> 'in_transit' or (b.custody_transfer_line_id is not null and b.custody_transfer_line_id <> l.id)
    or (b.total_weight_kg,b.quantity_pieces) is distinct from (l.weight_kg,l.pieces) then
    raise exception 'NOV: Transfer custody or bundle measurements changed. Reconcile the bundle before receiving or resolving it.';
  end if;
  return b;
end;
$$;
revoke all on function private.fs_transfer_stock_at_resolution(public.stock_transfer_lines,boolean) from public,anon,authenticated,service_role;

-- Supabase's migration role cannot attach a custom parameter with ALTER FUNCTION SET.
-- Copy the writer into a private routine and preserve the original entry point and grants.
create function private.fs_scope_stock_posting(p_target regprocedure) returns void
language plpgsql set search_path=pg_catalog as $$
declare p pg_proc; definition text; signature text; inner_name text; args text; result_type text;
begin
  select * into strict p from pg_proc where oid=p_target;
  definition:=pg_get_functiondef(p_target);
  signature:=split_part(definition,E'\nAS $function$',1);
  result_type:=pg_get_function_result(p_target);
  inner_name:='fs_stock_inner_'||p.proname;
  if signature=definition or p.proretset or p.proargmodes is not null then
    raise exception 'Unsupported custody entry point %',p_target;
  end if;
  select string_agg('$'||n,',' order by n) into args from generate_series(1,p.pronargs) n;
  execute regexp_replace(definition,'^CREATE OR REPLACE FUNCTION [^(]+',format('CREATE OR REPLACE FUNCTION private.%I',inner_name));
  execute format('revoke all on function private.%I(%s) from public,anon,authenticated,service_role',inner_name,
    pg_get_function_identity_arguments(p_target));
  execute signature || format($wrapper$
AS $function$
declare previous_context text:=coalesce(current_setting('extrusionos.stock_posting',true),'');
%s
begin
  perform set_config('extrusionos.stock_posting','',true);
  %s private.%I(%s);
  perform set_config('extrusionos.stock_posting',previous_context,true);
  %s
end;
$function$;$wrapper$,
    case when result_type='void' then '' else 'result '||result_type||';' end,
    case when result_type='void' then 'perform' else 'result:=' end,inner_name,coalesce(args,''),
    case when result_type='void' then 'return;' else 'return result;' end);
end;
$$;
revoke all on function private.fs_scope_stock_posting(regprocedure) from public,anon,authenticated,service_role;
do $$ begin
  perform private.fs_scope_stock_posting(f) from unnest(array[
    'private.consume_dispatch_reservations(uuid)'::regprocedure,
    'private.create_order_from_quote_with_dealer_stock(uuid,text,date,date,text,numeric,text)'::regprocedure,
    'public.cutting_workspace_command(text,jsonb)'::regprocedure,
    'private.assurance_apply(uuid,uuid,uuid,jsonb,jsonb)'::regprocedure,
    'private.lifecycle_apply(uuid,uuid,uuid,jsonb,jsonb)'::regprocedure,
    'private.specialist_apply(uuid,uuid,uuid,jsonb,jsonb)'::regprocedure]) f;
end $$;

alter table public.stock_transfers
  add constraint fs_transfer_requested_by_fk foreign key(company_id,requested_by) references public.app_users(company_id,id) not valid,
  add constraint fs_transfer_issued_by_fk foreign key(company_id,issued_by) references public.app_users(company_id,id) not valid,
  add constraint fs_transfer_closed_by_fk foreign key(company_id,closed_by) references public.app_users(company_id,id) not valid;
alter table public.stock_transfer_lines
  add constraint fs_transfer_resolved_by_fk foreign key(company_id,resolved_by) references public.app_users(company_id,id) not valid,
  add constraint fs_transfer_profile_fk foreign key(company_id,profile_id) references public.aluminium_profiles(company_id,id) not valid;

revoke insert, update, delete, truncate on public.profile_stock_batches, public.stock_transfers, public.stock_transfer_lines from public,anon,authenticated;

commit;
