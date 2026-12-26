-- FS-101 and FS-104 for the dealer system and the Reports & Documents Centre, which reached main after those rules
-- were written: the purpose of each trigger they add to the core tables, and why each state column has no list of its
-- own. Descriptions only: no table, rule, permission or row of business data changes.
begin;
set local lock_timeout = '10s';

comment on trigger zz_doc_source_event on public.dispatches is 'Prepares the documents whose rules start from this dispatch';
comment on trigger zz_doc_source_event on public.orders is 'Prepares the documents whose rules start from this order';
comment on trigger zz_doc_source_event on public.production_jobs is 'Prepares the documents whose rules start from this production job';
comment on trigger zz_doc_gate on public.dispatches is 'Stops the dispatch while a document required at this step is still open';
comment on trigger zz_doc_gate on public.production_jobs is 'Stops the production job while a document required at this step is still open';
comment on trigger zzzz_trade_dispatch_left on public.dispatches is 'Tells the dealer that its goods have left the factory';
comment on trigger b_trade_guard_open_receipt on public.dispatches is 'Refuses delivered while a problem the dealer reported is unanswered';
comment on trigger a_trade_guard_onboarding on public.quotes is 'Refuses a dealer''s quotation until its business details are complete';

insert into private.fs_state_columns(table_name, column_name, free_text_reason) values
  ('trade_customers', 'state', 'Postal address'),
  ('trade_vendors', 'state', 'Postal address'),
  ('trade_docs', 'status', 'The states differ by document type; private.trade_guard_doc allows only the moves in private.trade_transitions'),
  ('trade_movements', 'from_status', 'Copy of trade_lots.status, which has its own check, written with the movement'),
  ('trade_movements', 'to_status', 'Copy of trade_lots.status, which has its own check, written with the movement'),
  ('trade_rack_audit_lines', 'system_status', 'Copy of trade_lots.status, which has its own check, at the time of the rack check'),
  ('doc_instances', 'resume_state', 'Copy of doc_instances.state, which has its own check, kept while the document is on hold'),
  ('doc_status_history', 'from_state', 'Copy of doc_instances.state, which has its own check'),
  ('doc_status_history', 'to_state', 'Copy of doc_instances.state, which has its own check');

commit;
