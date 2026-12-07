begin;

-- Extend the live policy definitions while retaining their other workflow branches and grants.
do $migration$
declare
  e record;
  definition text;
  old_code text;
begin
  for e in
    select * from (values
      ('public.fs_authority(text,jsonb)',
        $old$array['quote','low_margin_quote','expense','purchase_order','credit_limit_override']$old$,
        $new$array['quote','low_margin_quote','expense','purchase_order','credit_limit_override','write_off']$new$),
      ('public.fs_authority(text,jsonb)',
        $old$v_type in ('purchase_order','credit_limit_override') then array['owner','admin','accounts']$old$,
        $new$v_type in ('purchase_order','credit_limit_override','write_off') then private.olo_finance_roles()$new$),
      ('public.fs_authority(text,jsonb)',
        $old$if not (v_roles <@ v_valid) or (v_second_roles is not null and not (v_second_roles <@ v_valid)) then
      if v_type = any(v_enforced) then
        raise exception 'AP: Quotation and expense approvals are decided in the approval inbox, so choose from owner, admin, sales_manager and accounts.';
      end if;
      raise exception 'AP: Choose valid approving roles.';
    end if;$old$,
        $new$if not (v_roles <@ v_valid) or (v_second_roles is not null and not (v_second_roles <@ v_valid)) then
      if v_type in ('purchase_order','credit_limit_override','write_off') then
        raise exception 'AP: Choose approvers with access to this workflow: %.', array_to_string(v_valid, ', ');
      end if;
      raise exception 'AP: Quotation and expense approvals are decided in the approval inbox, so choose from owner, admin, sales_manager and accounts.';
    end if;$new$),
      ('public.fs_authority(text,jsonb)',
        $old$v_types := private.ap_json_list(p_payload -> 'transaction_types');$old$,
        $new$v_types := private.ap_json_list(p_payload -> 'transaction_types');
    if 'write_off' = any(v_types)
      and not exists (select 1 from public.app_users where id = v_to and company_id = c.company_id and role = any(private.olo_finance_roles())) then
      raise exception 'AP: Write-off delegation requires a stand-in with access to payment follow-up.';
    end if;$new$),
      ('public.fs_authority(text,jsonb)',
        $old$coalesce(q.quote_number, e.expense_number, p.po_number, o.order_number)$old$,
        $new$coalesce(q.quote_number, e.expense_number, p.po_number, o.order_number, writeoff_invoice.invoice_number)$new$),
      ('public.fs_authority(text,jsonb)',
        $old$left join public.app_users ru on ru.id = a.requester_id$old$,
        $new$left join public.receivable_exceptions x on a.source_type = 'receivable_exception' and (x.company_id,x.id) = (a.company_id,a.source_id)
        left join public.invoices writeoff_invoice on (writeoff_invoice.company_id,writeoff_invoice.id) = (x.company_id,x.invoice_id)
        left join public.app_users ru on ru.id = a.requester_id$new$),
      ('private.olo_receivable_json(uuid,uuid,uuid,text)',
        $old$(e.raised_by <> p_actor or p_role = 'owner')$old$,
        $new$e.raised_by <> p_actor$new$),
      ('public.receivable_followup_command(text,jsonb)',
        $old$if e.raised_by = v_actor and v_role <> 'owner' then raise exception 'You proposed this write-off;$old$,
        $new$if e.raised_by = v_actor then raise exception 'You proposed this write-off;$new$),
      ('public.receivable_followup_command(text,jsonb)',
        $old$v_auth := private.authority_check(v_company, 'write_off', e.amount, v_actor, e.raised_by);$old$,
        $new$perform pg_advisory_xact_lock_shared(hashtextextended(v_company::text || ':approval-authority', 0));
        v_auth := private.authority_check(v_company, 'write_off', e.amount, v_actor, e.raised_by);
        if e.first_approved_by is not null and not exists (
          select 1 from public.authority_approvals approval
          where approval.company_id = v_company and approval.source_type = 'receivable_exception' and approval.source_id = e.id
            and approval.rule_id::text = (v_auth ->> 'rule_id') and approval.transaction_type = 'write_off'
            and approval.step = 1 and not approval.completes and approval.approver_id = e.first_approved_by
        ) then
          raise exception 'The write-off rule changed after the first approval. Reject this proposal and submit it under the current rule.' using errcode = 'P0001';
        end if;$new$)
    ) edits(signature, old_code, new_code)
  loop
    definition := replace(pg_get_functiondef(e.signature::regprocedure), chr(13), '');
    old_code := replace(e.old_code, chr(13), '');
    if array_length(string_to_array(definition, old_code), 1) is distinct from 2 then
      raise exception 'Unexpected authority definition for % at %', e.signature, left(old_code, 65);
    end if;
    execute replace(definition, old_code, replace(e.new_code, chr(13), ''));
  end loop;
end
$migration$;

commit;
