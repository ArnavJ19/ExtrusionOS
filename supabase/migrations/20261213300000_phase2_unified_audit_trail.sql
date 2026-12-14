-- Phase 2 audit consolidation: one read path over both audit records.
--
-- public.audit_logs holds activity events written by 68 database commands and by server actions (chemistry recorded
-- and approved, exports, approvals, retention changes). public.audit_logs_enterprise holds row-change journals with
-- previous and new values. The Audit Logs page and its CSV export read only the second, so a reviewer could not see
-- the first. This view presents both in one shape. It is security_invoker, so each underlying table's RLS still
-- decides what a reader sees: activity events stay owner/admin only, change journals need view_audit_logs.
--
-- Additive: one view. Both tables stay the tables of record and keep their writers, grants and append-only guards.
-- (public.compliance_audit_records is a register of external compliance audits entered by staff, not an audit log,
-- and is out of scope.)
begin;
set local lock_timeout = '5s';

create view public.audit_trail with (security_invoker = true, security_barrier = true) as
select e.id, e.company_id, e."timestamp" as occurred_at, 'change'::text as source,
  e.actor_user_id as actor_id, e.actor_name, e.actor_role, e.actor_dealer_id,
  e.action_type as action, e.module_name, e.entity_type, e.entity_id, e.entity_reference_number as entity_reference,
  e.change_summary as summary, e.status, e.ip_address
from public.audit_logs_enterprise e
union all
select a.id, a.company_id, a.created_at, 'activity'::text,
  a.actor_id, u.full_name, u.role, null::uuid,
  a.action, a.entity_type, a.entity_type, a.entity_id,
  coalesce(a.metadata_json->>'reference', a.metadata_json->>'document_number', a.metadata_json->>'number'),
  left(coalesce(a.metadata_json->>'summary', a.metadata_json->>'reason', nullif(a.metadata_json::text, '{}')), 500),
  'success'::text, a.ip_address
from public.audit_logs a
left join public.app_users u on u.id = a.actor_id and u.company_id = a.company_id;

comment on view public.audit_trail is
  'Phase 2: activity events (audit_logs) and change journals (audit_logs_enterprise) in one shape; RLS of each table applies.';
revoke all on public.audit_trail from public, anon;
grant select on public.audit_trail to authenticated;
commit;
