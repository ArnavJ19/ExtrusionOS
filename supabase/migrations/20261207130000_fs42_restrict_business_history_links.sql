-- FS-42: no relationship to a business record (quote, order, production job, heat, dispatch, invoice, payment) may
-- cascade a delete. Two later tables reintroduced one: the press queue position (20261120100000) and the invoice
-- packing link (20261202100000). Both now refuse the parent delete instead; business records are cancelled, never
-- deleted, so no existing flow depends on the cascade.
alter table public.production_queue_positions drop constraint production_queue_positions_production_job_id_fkey,
  add constraint production_queue_positions_production_job_id_fkey foreign key (production_job_id)
    references public.production_jobs(id) on delete restrict;
alter table public.invoice_packing_links drop constraint invoice_packing_links_company_id_dispatch_id_invoice_id_fkey,
  add constraint invoice_packing_links_company_id_dispatch_id_invoice_id_fkey foreign key (company_id, dispatch_id, invoice_id)
    references public.invoices(company_id, dispatch_id, id) on delete restrict;
