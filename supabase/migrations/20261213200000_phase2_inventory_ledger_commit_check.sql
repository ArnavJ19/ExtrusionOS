-- Phase 2 stock authority: an inventory balance can only change together with a stock movement.
--
-- Finished stock, packaging, billets and spares are captured into public.stock_movements by row triggers, so their
-- balances cannot drift from the ledger. public.inventory_items is different: its balance is posted by inserting
-- public.inventory_movements, and private.fs_capture_inventory_movement copies each movement into the ledger. A
-- privileged function or SQL session that changed current_stock without a movement left the ledger behind; the drift
-- was found only when the next movement was refused. This deferred check runs at commit, after every movement of
-- the transaction has been posted, and refuses any inventory balance the ledger does not explain.
--
-- Additive: one function and one constraint trigger. Existing rows are not touched. An item that already disagrees
-- with its ledger is unaffected until its balance changes, and would have been refused at that point already.
begin;
set local lock_timeout = '5s';

create function private.fs_check_inventory_ledger_balance() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
declare
  current_balance numeric;
  account public.stock_ledger_accounts;
  ledger numeric;
begin
  select i.current_stock into current_balance from public.inventory_items i
  where i.company_id = new.company_id and i.id = new.id;
  if not found then return null; end if;

  select * into account from public.stock_ledger_accounts a
  where a.company_id = new.company_id and a.inventory_item_id = new.id;
  if not found then
    -- No movement has ever been posted for this item, so its balance must still be the one it was created with.
    -- (A movement with a non-zero quantity always opens the account in the same transaction.)
    if (tg_op = 'INSERT' and coalesce(current_balance, 0) = 0)
       or (tg_op = 'UPDATE' and coalesce(current_balance, 0) = coalesce(old.current_stock, 0)) then
      return null;
    end if;
    raise exception 'Inventory balance changed without a stock movement; post a receipt, issue or approved adjustment'
      using errcode = '23514';
  end if;

  select account.observed_opening_quantity + coalesce(sum(m.quantity), 0) into ledger
  from public.stock_movements m where m.company_id = account.company_id and m.account_id = account.id;
  if ledger is distinct from current_balance then
    raise exception 'Inventory balance % does not match the stock ledger % for item %; post the change as a stock movement',
      current_balance, ledger, new.id using errcode = '23514';
  end if;
  return null;
end;
$$;
revoke all on function private.fs_check_inventory_ledger_balance() from public, anon, authenticated, service_role;

create constraint trigger fs_inventory_ledger_balance
  after insert or update of current_stock on public.inventory_items
  deferrable initially deferred
  for each row execute function private.fs_check_inventory_ledger_balance();

comment on trigger fs_inventory_ledger_balance on public.inventory_items is
  'Phase 2 stock authority: at commit, current_stock must equal the stock ledger balance.';
commit;
