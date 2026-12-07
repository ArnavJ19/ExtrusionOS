begin;
set local lock_timeout = '5s';

-- The raw table is readable through the foundry policy for lot-linked counts.
-- The monthly scrap reconciliation RPC owns access to historical summaries.
drop policy if exists "ap2 company read" on public.scrap_yard_weighings;

commit;
