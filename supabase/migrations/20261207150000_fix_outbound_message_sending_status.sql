-- The workflow payload contracts (20261201090200) limited outbound message statuses but left out 'sending', the lease
-- state the WhatsApp worker (20261129100000) sets while it delivers a queued message and clears when the lease expires.
-- Every claim was refused, so no queued WhatsApp message could be sent. Same list plus 'sending'; no row changes.
alter table public.outbound_messages drop constraint fs_outbound_message_status;
alter table public.outbound_messages add constraint fs_outbound_message_status
  check (status in ('draft','queued','sending','sent','delivered','read','failed','manually_logged','cancelled')) not valid;
do $validate$
begin
  alter table public.outbound_messages validate constraint fs_outbound_message_status;
exception when check_violation then
  raise notice 'Historical outbound message statuses need review before validating fs_outbound_message_status';
end
$validate$;
