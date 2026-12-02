-- Cọc đã chuyển sang hợp đồng nhận làm giảm dòng cọc hoá đơn đầu tại lúc ký.
-- Khi đảo, hạng mục của hoá đơn giữ nguyên. Khoản chưa lập hoá đơn đi đường phiếu thu cọc của hợp đồng.
CREATE OR REPLACE FUNCTION app_private.reconcile_first_invoice_after_exit_support_v1(p_contract_id uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SET search_path=pg_catalog AS $fn$
DECLARE c public.contracts%ROWTYPE; quote jsonb;
BEGIN
  SELECT * INTO STRICT c FROM public.contracts WHERE id=p_contract_id AND deleted_at IS NULL FOR UPDATE;
  IF c.deposit_debt_mode IS DISTINCT FROM 'FIRST_INVOICE' THEN RETURN '{}'::jsonb; END IF;
  quote:=app_private.quote_room_transfer_deposit_v1(c.id,c.room_id,c.total_deposit);
  IF (quote->>'deposit_unbilled_shortfall')::numeric>0 THEN
    UPDATE public.contracts SET deposit_debt_mode='DEBT', deposit_debt_reason=concat_ws(E'\n',nullif(deposit_debt_reason,''),
      'Đảo cọc hỗ trợ sang nhượng. Thu phần cọc đã lập hoá đơn qua hoá đơn đó; phần thiếu ngoài hoá đơn có thể thu bằng phiếu cọc riêng.')
      WHERE id=c.id AND deposit_debt_mode='FIRST_INVOICE';
  END IF;
  RETURN jsonb_build_object('deposit_invoiced_shortfall',quote->'deposit_invoiced_shortfall',
    'deposit_unbilled_shortfall',quote->'deposit_unbilled_shortfall');
END
$fn$;
REVOKE ALL ON FUNCTION app_private.reconcile_first_invoice_after_exit_support_v1(uuid) FROM PUBLIC,anon,authenticated,service_role;

DO $patch$
DECLARE signature constant regprocedure:='public.reverse_contract_exit_support_v1(uuid,uuid,bigint,uuid,text)'::regprocedure;
  body text:=pg_get_functiondef(signature);
  old_text constant text:=$old$'support_in_voucher_id',v_in,'new_contract_id',t.new_contract_id));$old$;
  new_text constant text:=$new$'support_in_voucher_id',v_in,'new_contract_id',t.new_contract_id)
      ||app_private.reconcile_first_invoice_after_exit_support_v1(t.new_contract_id));$new$;
BEGIN
  IF strpos(body,new_text)=0 THEN
    IF length(body)-length(replace(body,old_text,''))<>length(old_text) THEN
      RAISE EXCEPTION 'Thân hàm đảo cọc hỗ trợ lệch điểm ghi lịch sử' USING ERRCODE='55000';
    END IF;
    EXECUTE replace(body,old_text,new_text);
  ELSIF length(body)-length(replace(body,new_text,''))<>length(new_text) THEN
    RAISE EXCEPTION 'Điểm đối chiếu cọc hỗ trợ bị lặp' USING ERRCODE='55000';
  END IF;
END
$patch$;

-- Hồ sơ đảo từ trước migration chỉ có receipt SUPPORT_REVERSED. Số cần thu ở màn hình luôn đo
-- theo hoá đơn và phiếu đã ghi hiện tại; không sửa dữ liệu lịch sử.
CREATE OR REPLACE FUNCTION app_private.read_reversed_deposit_coverage_v1(p_contract uuid,p_room uuid,p_required numeric)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path=pg_catalog AS $fn$
DECLARE coverage jsonb;
BEGIN
  coverage:=app_private.quote_room_transfer_deposit_v1(p_contract,p_room,p_required);
  RETURN jsonb_build_object('state','READY','invoiced',(coverage->>'deposit_invoiced_shortfall')::numeric,
    'unbilled',(coverage->>'deposit_unbilled_shortfall')::numeric);
EXCEPTION WHEN object_not_in_prerequisite_state THEN
  -- Hóa đơn đang có dòng cọc vượt phần còn thiếu của hợp đồng (quote_room_transfer_deposit_v1).
  RETURN jsonb_build_object('state','REVIEW');
END
$fn$;
REVOKE ALL ON FUNCTION app_private.read_reversed_deposit_coverage_v1(uuid,uuid,numeric) FROM PUBLIC,anon,authenticated,service_role;

DO $reader$
DECLARE signature constant regprocedure:='app_private.contract_exit_early_terms_response_v1(uuid)'::regprocedure;
  body text:=pg_get_functiondef(signature);
  old_text constant text:=$old$'exit_state',e.state,'exit_version',e.version,'current_kind',e.current_kind,$old$;
  new_text constant text:=$new$'exit_state',e.state,'exit_version',e.version,'current_kind',e.current_kind,
      'receiving_deposit_due',CASE WHEN t.support_amount=0 AND nc.id IS NOT NULL AND nc.deleted_at IS NULL
        AND nc.status IN ('ACTIVE','EXTENDED') AND nc.total_deposit>coalesce(nc.deposit_paid,0)
        AND EXISTS(SELECT 1 FROM app_private.contract_exit_early_term_events h WHERE h.exit_case_id=t.exit_case_id
          AND h.event='SUPPORT_REVERSED' AND h.payload->>'new_contract_id'=nc.id::text)
        THEN app_private.read_reversed_deposit_coverage_v1(nc.id,nc.room_id,nc.total_deposit) END,$new$;
BEGIN
  IF strpos(body,new_text)=0 THEN
    IF length(body)-length(replace(body,old_text,''))<>length(old_text) THEN
      RAISE EXCEPTION 'Lệch điểm đọc cọc khách nhận sau đảo hỗ trợ' USING ERRCODE='55000';
    END IF;
    EXECUTE replace(body,old_text,new_text);
  ELSIF length(body)-length(replace(body,new_text,''))<>length(new_text) THEN
    RAISE EXCEPTION 'Điểm đọc cọc khách nhận bị lặp' USING ERRCODE='55000';
  END IF;
END
$reader$;
