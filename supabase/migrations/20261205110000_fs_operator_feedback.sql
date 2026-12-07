begin;

insert into public.entity_types (type_key, table_name, display_label, page_url_pattern)
values ('improvement_suggestion', 'improvement_suggestions', 'Improvement suggestion', '/tasks/improvement/suggestions/{id}')
on conflict (type_key) do nothing;

create function private.sync_improvement_feedback_task()
returns trigger
language plpgsql security definer
set search_path = pg_catalog
as $$
begin
  if tg_op = 'INSERT' then
    insert into public.tasks (
      company_id, task_type, title, priority, status, assigned_to, related_entity_type, related_entity_id, created_by
    )
    values (
      new.company_id, 'improvement_feedback', 'Respond to improvement suggestion ' || new.reference,
      'normal', 'open', new.owner_id, 'improvement_suggestion', new.id, new.contributor_id
    );
  elsif new.owner_id is distinct from old.owner_id or new.status is distinct from old.status then
    update public.tasks t
      set assigned_to = new.owner_id,
          status = case when new.status in ('adopted', 'declined', 'resolved', 'merged') then 'completed' else t.status end,
          completed_at = case when new.status in ('adopted', 'declined', 'resolved', 'merged') then now() else t.completed_at end
      where t.company_id = new.company_id and t.related_entity_type = 'improvement_suggestion'
        and t.related_entity_id = new.id and t.task_type = 'improvement_feedback' and t.status in ('open', 'in_progress');
  end if;
  return new;
end;
$$;
revoke all on function private.sync_improvement_feedback_task() from public, anon, authenticated;
create trigger sync_improvement_feedback_task
after insert or update of owner_id, status on public.improvement_suggestions
for each row execute function private.sync_improvement_feedback_task();

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('improvement-screenshots', 'improvement-screenshots', false, 5242880, array['image/png', 'image/jpeg', 'image/webp'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

create function private.improvement_screenshot_access(p_path text, p_upload boolean)
returns boolean
language sql stable security definer
set search_path = pg_catalog
as $$
  select exists (
    select 1
    from public.app_users u
    join public.improvement_suggestions s on s.company_id = u.company_id and s.id = case
      when p_path ~ '^[0-9a-f-]{36}/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/screenshot$'
      then split_part(p_path, '/', 2)::uuid end
    where u.id = auth.uid() and u.is_active and u.dealer_id is null
      and p_path = u.company_id::text || '/' || s.id::text || '/screenshot'
      and private.improvement_read_allowed(u.role::text, 'suggestions')
      and case when p_upload then
        u.id = s.contributor_id and private.improvement_action_allowed(u.role::text, 'suggestion.submit')
        else u.id in (s.contributor_id, s.owner_id) or u.role::text in ('owner', 'admin', 'factory_manager', 'quality')
      end
  );
$$;
revoke all on function private.improvement_screenshot_access(text, boolean) from public, anon, authenticated;
grant execute on function private.improvement_screenshot_access(text, boolean) to authenticated;

create policy improvement_screenshot_read on storage.objects
for select to authenticated using (
  bucket_id = 'improvement-screenshots' and private.improvement_screenshot_access(name, false)
);
create policy improvement_screenshot_upload on storage.objects
for insert to authenticated with check (
  bucket_id = 'improvement-screenshots' and private.improvement_screenshot_access(name, true)
);

commit;
