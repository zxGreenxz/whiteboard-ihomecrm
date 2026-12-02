-- Hai đời hồ sơ có thể mô tả cùng một lần nhượng. Hai guard vẫn kiểm snapshot và ghi
-- lịch sử riêng; engine chỉ nhận nguyên payload khách đã xác nhận, có tối đa một dòng phí.
CREATE OR REPLACE FUNCTION app_private.assert_exit_transfer_fees_v1(p_case uuid,p_kind text,p_settlement jsonb)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,app_private AS $fn$
DECLARE
  l public.contract_transfer_links%ROWTYPE;
  t public.contract_exit_early_terms%ROWTYPE;
  charges jsonb:=coalesce(p_settlement->'extra_charges','[]'::jsonb);
  rest jsonb;
  fee jsonb;
  fee_count integer;
  legacy_line jsonb;
  early_line jsonb;
BEGIN
  IF jsonb_typeof(charges) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'Các khoản thu thêm phải là danh sách' USING ERRCODE='22023';
  END IF;
  SELECT * INTO l FROM public.contract_transfer_links WHERE old_exit_case_id=p_case AND state='LINKED' FOR UPDATE;
  IF NOT FOUND THEN
    IF EXISTS(SELECT 1 FROM jsonb_array_elements(charges) j WHERE j->>'description' LIKE 'TRANSFER_BROKER_FEE:%') THEN
      RAISE EXCEPTION 'Dòng phí nhượng cũ không có liên kết tương ứng' USING ERRCODE='22023';
    END IF;
    PERFORM app_private.assert_exit_early_terms_settlement_v1(p_case,p_kind,p_settlement);
    RETURN;
  END IF;

  SELECT * INTO t FROM public.contract_exit_early_terms WHERE exit_case_id=p_case FOR UPDATE;
  IF t.exit_case_id IS NOT NULL AND (
       t.early_reason IS DISTINCT FROM CASE WHEN l.mode='BROKER' THEN 'SALE_ASSISTED' ELSE 'SELF_FOUND' END
       OR t.new_contract_id IS DISTINCT FROM l.new_contract_id
       OR (l.mode='BROKER' AND (t.broker_fee IS DISTINCT FROM l.broker_fee
         OR btrim(t.sale_name) IS DISTINCT FROM btrim(l.broker_name)))) THEN
    RAISE EXCEPTION 'Hai hồ sơ nhượng khác trường hợp, hợp đồng nhận, phí hoặc người nhận. Đối chiếu trước khi quyết toán' USING ERRCODE='PT409';
  END IF;
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(charges) j WHERE j->>'kind'='DEPOSIT_RETAINED') THEN
    RAISE EXCEPTION 'Hồ sơ nhượng phòng không giữ thêm cọc theo thoả thuận' USING ERRCODE='22023';
  END IF;

  WITH lines AS (
    SELECT j,ord,(j->>'kind'='BROKER_FEE' OR j->>'description' LIKE 'TRANSFER_BROKER_FEE:%') IS TRUE AS is_fee
    FROM jsonb_array_elements(charges) WITH ORDINALITY a(j,ord)
  )
  SELECT count(*) FILTER(WHERE is_fee),(jsonb_agg(j ORDER BY ord) FILTER(WHERE is_fee))->0,
    coalesce(jsonb_agg(j ORDER BY ord) FILTER(WHERE NOT is_fee),'[]'::jsonb)
    INTO fee_count,fee,rest FROM lines;
  IF l.mode='SELF_FOUND' THEN
    IF fee_count<>0 THEN RAISE EXCEPTION 'Khách tự tìm phòng không có phí môi giới' USING ERRCODE='22023'; END IF;
  ELSE
    IF (l.broker_fee>0 AND fee_count<>1) OR fee_count>1 THEN
      RAISE EXCEPTION 'Chỉ ghi một dòng phí môi giới cho cùng lần sang nhượng' USING ERRCODE='22023';
    END IF;
    IF fee_count=1 AND (
      ((fee->>'kind'='CUSTOM' AND fee->>'description'='TRANSFER_BROKER_FEE:'||l.id::text)
         OR (fee->>'kind'='BROKER_FEE' AND coalesce(fee->>'description','') NOT LIKE 'TRANSFER_BROKER_FEE:%')) IS NOT TRUE
      OR (fee->>'amount')::numeric IS DISTINCT FROM l.broker_fee) THEN
      RAISE EXCEPTION 'Dòng phí môi giới sai liên kết hoặc sai số tiền đã thoả thuận' USING ERRCODE='22023';
    END IF;
    legacy_line:=jsonb_build_object('kind','CUSTOM','description','TRANSFER_BROKER_FEE:'||l.id::text,'amount',l.broker_fee);
    early_line:=jsonb_build_object('kind','BROKER_FEE','description','Phí môi giới sang nhượng phòng','amount',l.broker_fee);
    PERFORM app_private.assert_contract_transfer_exit_terms_v1(p_case,p_kind,
      p_settlement||jsonb_build_object('extra_charges',rest||jsonb_build_array(legacy_line)));
  END IF;
  IF t.exit_case_id IS NOT NULL THEN
    PERFORM app_private.assert_exit_early_terms_settlement_v1(p_case,p_kind,
      p_settlement||jsonb_build_object('extra_charges',CASE WHEN l.mode='BROKER' AND l.broker_fee>0
        THEN rest||jsonb_build_array(early_line) ELSE rest END));
  ELSIF p_kind IS DISTINCT FROM 'EARLY_RETURN' THEN
    PERFORM app_private.assert_exit_early_terms_settlement_v1(p_case,p_kind,p_settlement||jsonb_build_object('extra_charges',rest));
  END IF;
  -- Ca chỉ có liên kết cũ đã ghi rõ BROKER/SELF_FOUND: gọi finalize trước ký theo trình tự cũ
  -- vẫn giữ đủ điều kiện và dấu đã áp phí của liên kết. Không tự tạo hồ sơ loại mới.
END
$fn$;
REVOKE ALL ON FUNCTION app_private.assert_exit_transfer_fees_v1(uuid,text,jsonb) FROM PUBLIC,anon,authenticated,service_role;

-- Thay từng điểm gọi trên thân hàm đã triển khai, giữ nguyên dấu idempotency, quyền và các sửa đổi độc lập.
DO $patch$
DECLARE g record; e record; body text; original text;
BEGIN
  FOR g IN SELECT signature,jsonb_agg(jsonb_build_array(old_text,new_text) ORDER BY ord) AS edits FROM (VALUES
    (1,'public.finalize_contract_exit_case_v1(uuid,uuid,bigint,text,text,text,jsonb)',
     'PERFORM app_private.assert_contract_transfer_exit_terms_v1(e.id,p_current_kind,p_settlement);'||chr(10)||
     '  PERFORM app_private.assert_exit_early_terms_settlement_v1(e.id,p_current_kind,p_settlement);',
     'PERFORM app_private.assert_exit_transfer_fees_v1(e.id,p_current_kind,p_settlement);'),
    (2,'app_private.contract_exit_early_terms_link_v1(uuid,uuid)',
     'contract_exit_early_terms_mark_commission_v1(t.exit_case_id,''NOT_APPLICABLE'',false)',
     'contract_exit_early_terms_mark_commission_v1(t.exit_case_id,''NOT_APPLICABLE'',true)'),
    (3,'app_private.contract_exit_early_terms_on_contract_v1()',
     'AND t.new_contract_id IS NULL AND t.reopened_at IS NULL AND e.state=''PENDING''',
     'AND t.new_contract_id IS NULL AND t.reopened_at IS NULL AND t.hold_until>now() AND e.state=''PENDING'''),
    (4,'app_private.contract_exit_early_terms_link_existing_v1(uuid)',
     'AND c.status IN (''ACTIVE'',''EXTENDED'') AND c.start_date>=e.actual_move_out_on AND c.created_at>=e.created_at',
     'AND c.status IN (''ACTIVE'',''EXTENDED'') AND c.start_date>=e.actual_move_out_on AND c.created_at>=e.created_at AND c.created_at<t.hold_until'),
    (5,'app_private.assert_exit_early_deposit_bonus_v1(uuid,uuid,uuid)',
     't.new_contract_id IS NULL AND t.reopened_at IS NULL AND e.state=''PENDING''',
     't.new_contract_id IS NULL AND t.reopened_at IS NULL AND t.hold_until>now() AND e.state=''PENDING'''),
    (6,'public.create_contract_transfer_commission_v1(uuid,uuid,bigint,uuid,uuid,text,text)',
     'IF l.commission_voucher_id IS NOT NULL THEN RETURN app_private.contract_transfer_response_v1(l.id); END IF;',
     $replacement$IF l.commission_voucher_id IS NOT NULL AND EXISTS(SELECT 1 FROM public.income_expenses x
    WHERE x.id=l.commission_voucher_id AND x.deleted_at IS NULL AND x.approval_status IS DISTINCT FROM 'CANCELLED') THEN
    RETURN app_private.contract_transfer_response_v1(l.id);
  END IF;$replacement$),
    (7,'public.create_contract_transfer_commission_v1(uuid,uuid,bigint,uuid,uuid,text,text)',
     'v.recipient_name IS DISTINCT FROM l.broker_name',
     'btrim(coalesce(v.notes,'''')) IS DISTINCT FROM ''Người nhận: ''||btrim(l.broker_name)'),
    (8,'public.create_contract_transfer_commission_v1(uuid,uuid,bigint,uuid,uuid,text,text)',
     'SELECT * INTO v FROM public.income_expenses WHERE organization_id=l.organization_id AND contract_id=l.new_contract_id AND commission_kind=''broker''',
     $replacement$IF EXISTS(SELECT 1 FROM public.contract_exit_early_terms t WHERE t.exit_case_id=l.old_exit_case_id) THEN
    SELECT public.create_contract_exit_commission_v1(l.organization_id,t.exit_case_id,t.version,p_request_id,p_account_id,
      p_recipient_bank,p_recipient_account) INTO v_result FROM public.contract_exit_early_terms t
      WHERE t.exit_case_id=l.old_exit_case_id AND t.new_contract_id=l.new_contract_id AND t.early_reason='SALE_ASSISTED'
        AND t.broker_fee=l.broker_fee AND btrim(t.sale_name)=btrim(l.broker_name);
    IF v_result->>'commission_voucher_id' IS NULL THEN
      RAISE EXCEPTION 'Hai hồ sơ nhượng chưa khớp phiếu hoa hồng' USING ERRCODE='PT409';
    END IF;
    v_result:=jsonb_build_object('id',v_result->>'commission_voucher_id');
  ELSE
    SELECT * INTO v FROM public.income_expenses WHERE organization_id=l.organization_id AND contract_id=l.new_contract_id AND commission_kind='broker'$replacement$),
    (9,'public.create_contract_transfer_commission_v1(uuid,uuid,bigint,uuid,uuid,text,text)',
     'END IF;'||chr(10)||'  UPDATE public.contract_transfer_links SET commission_voucher_id=',
     'END IF;'||chr(10)||'  END IF; -- đường chỉ có liên kết cũ'||chr(10)||'  UPDATE public.contract_transfer_links SET commission_voucher_id=')
    ,(10,'app_private.contract_exit_early_terms_response_v1(uuid)',
     'AND t.reopened_at IS NULL AND e.state=''PENDING''),',
     'AND t.reopened_at IS NULL AND e.state=''PENDING'' AND now()<t.hold_until),')
  ) AS changes(ord,signature,old_text,new_text) GROUP BY signature LOOP
    original:=pg_get_functiondef(g.signature::regprocedure);
    body:=original;
    FOR e IN SELECT edit->>0 AS old_text,edit->>1 AS new_text FROM jsonb_array_elements(g.edits) edit LOOP
    IF strpos(body,e.new_text)>0 THEN
      IF (length(body)-length(replace(body,e.new_text,'')))<>length(e.new_text) THEN
        RAISE EXCEPTION 'Điểm nối phí nhượng bị lặp: %',g.signature USING ERRCODE='55000';
      END IF;
    ELSIF (length(body)-length(replace(body,e.old_text,'')))=length(e.old_text) THEN
      body:=replace(body,e.old_text,e.new_text);
    ELSE
      RAISE EXCEPTION 'Thân hàm % lệch điểm nối phí nhượng',g.signature USING ERRCODE='55000';
    END IF;
    END LOOP;
    IF body<>original THEN EXECUTE body; END IF;
  END LOOP;
END
$patch$;
