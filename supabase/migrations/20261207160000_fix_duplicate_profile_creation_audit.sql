-- Two parallel FS workstreams both added a changed-fields audit for new aluminium profiles: the history trigger on
-- masters (20261119130000, fs_history_audit: insert, update and delete) and the catalog creation trigger
-- (20261120153000, audit_catalog_profile_creation: insert only). Every new profile wrote two identical enterprise audit
-- rows. The history trigger already covers creation with full values, so the creation-only duplicate is removed.
-- Branches keep their creation trigger; they have no history trigger. No audit rows are changed.
drop trigger audit_catalog_profile_creation on public.aluminium_profiles;
