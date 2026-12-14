-- Hosted created private.ap8_spc_chart from a CRLF copy of its migration (owner decision D-06, the Windows line-ending
-- defect), so the body stored on hosted has CR LF line ends. Phase 8 (20261215100000) patches that body by multi-line
-- text anchor and refused to apply on hosted because the anchor, written with LF, did not match. Re-create the
-- function from its own definition with CR removed. Behaviour is unchanged; where the body has no CR this is a no-op.
do $normalise$
declare v_def text := pg_get_functiondef('private.ap8_spc_chart(uuid,uuid,text)'::regprocedure);
begin
  if strpos(v_def, E'\r') > 0 then
    execute replace(v_def, E'\r', '');
  end if;
end
$normalise$;
