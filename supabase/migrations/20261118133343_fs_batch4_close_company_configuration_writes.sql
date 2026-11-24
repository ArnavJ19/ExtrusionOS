-- Release after the production settings, branding and operational controls use the configuration RPC.
begin;
set local lock_timeout = '5s';

revoke update on public.companies from public, anon, authenticated;
revoke insert, update, delete, truncate on public.company_settings from public, anon, authenticated;

commit;
