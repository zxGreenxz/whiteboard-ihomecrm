-- Dùng trong scripts/test-env/contract-receipt-check.mjs. Mỗi dạng chạy trong một savepoint riêng.
-- Công ty tạm đã được runner đối chiếu project TEST và tài khoản chủ. Không gọi độc lập.
DO $detach_proof$
DECLARE
  scenario text:=current_setting('qa.detach_case');
  org uuid:=current_setting('qa.org')::uuid;
  inv public.invoices;
  src uuid; dst uuid; third uuid; anchor uuid;
  d date:=public.org_today_v1(org);
  doc jsonb; preview jsonb; check_row jsonb;
  moves jsonb:=jsonb_build_array(jsonb_build_object('payment_method','TM','gross_amount',25000,
    'account_id',current_setting('qa.cash')));
  initial_paid numeric:=CASE scenario WHEN 'partial' THEN 150000 WHEN 'invaded' THEN 220000 ELSE 0 END;
  copied numeric:=CASE WHEN scenario='negative' THEN 0 ELSE 80000 END;
  discount numeric:=CASE WHEN scenario='offset' THEN 80000 WHEN scenario='negative' THEN 220000 ELSE 0 END;
  due numeric; expected numeric;
BEGIN
  IF org IS NULL OR auth.uid() IS DISTINCT FROM current_setting('qa.owner')::uuid THEN
    RAISE EXCEPTION 'Sai công ty thử'; END IF;
  SELECT * INTO STRICT inv FROM public.invoices i WHERE i.id=current_setting('qa.current')::uuid
    AND i.organization_id=org AND i.contract_id=current_setting('qa.contract')::uuid;
  INSERT INTO public.invoices(organization_id,user_id,contract_id,building_id,room_id,kind,
    billing_month,issue_date,due_date,status,subtotal,total_amount,created_at)
  VALUES(org,inv.user_id,inv.contract_id,inv.building_id,inv.room_id,'MONTHLY',
    to_char(d-interval '4 months','YYYY-MM'),(d-interval '4 months')::date,d,'APPROVED',
    80000,80000,now()-interval '4 minutes') RETURNING id INTO src;
  INSERT INTO public.invoice_items(invoice_id,organization_id,accounting_class,type,description,unit_price,quantity,coefficient,amount,sort_order)
    VALUES(src,org,'REVENUE','RENT','Tháng trước',80000,1,1,80000,1);
  INSERT INTO public.invoices(organization_id,user_id,contract_id,building_id,room_id,kind,
    billing_month,issue_date,due_date,status,subtotal,total_amount,discount_amount,previous_debt,previous_debt_sources,created_at)
  VALUES(org,inv.user_id,inv.contract_id,inv.building_id,inv.room_id,'MONTHLY',
    to_char(d-interval '3 months','YYYY-MM'),(d-interval '3 months')::date,d,
    CASE WHEN scenario='draft' THEN 'DRAFT' ELSE 'APPROVED' END::public.invoice_status,
    190000,190000+copied-discount,discount,copied,
    CASE WHEN copied=0 THEN '[]'::jsonb ELSE jsonb_build_array(jsonb_build_object('type','invoice','id',src,'amount',copied)) END,
    now()-interval '3 minutes') RETURNING id INTO dst;
  INSERT INTO public.invoice_items(invoice_id,organization_id,accounting_class,type,description,unit_price,quantity,coefficient,amount,sort_order)
    VALUES(dst,org,'REVENUE','RENT','Tháng sau',190000,1,1,190000,1);
  IF scenario IN ('chain','chain-invaded') THEN
    INSERT INTO public.invoices(organization_id,user_id,contract_id,building_id,room_id,kind,
      billing_month,issue_date,due_date,status,subtotal,total_amount,previous_debt,previous_debt_sources,created_at)
    VALUES(org,inv.user_id,inv.contract_id,inv.building_id,inv.room_id,'MONTHLY',
      to_char(d-interval '2 months','YYYY-MM'),(d-interval '2 months')::date,d,'APPROVED',
      130000,400000,270000,jsonb_build_array(jsonb_build_object('type','invoice','id',dst,'amount',270000)),
      now()-interval '2 minutes') RETURNING id INTO third;
    INSERT INTO public.invoice_items(invoice_id,organization_id,accounting_class,type,description,unit_price,quantity,coefficient,amount,sort_order)
      VALUES(third,org,'REVENUE','RENT','Kỳ thứ ba',130000,1,1,130000,1);
  END IF;

  SET LOCAL ROLE authenticated;
  IF scenario='chain-invaded' THEN
    PERFORM public.record_invoice_collection_v5(third,d,jsonb_set(moves,'{0,gross_amount}',to_jsonb(150000)),
      'REJECT',false,NULL,NULL,0,'fixture-before-'||scenario);
  ELSIF initial_paid>0 THEN
    PERFORM public.record_invoice_collection_v5(dst,d,jsonb_set(moves,'{0,gross_amount}',to_jsonb(initial_paid)),
      'REJECT',false,NULL,NULL,0,'fixture-before-'||scenario);
  ELSIF scenario IN ('offset','paid-source') THEN
    PERFORM public.record_invoice_collection_v5(src,d,jsonb_set(moves,'{0,gross_amount}',
      to_jsonb(CASE WHEN scenario='offset' THEN 80000 ELSE 30000 END)),
      'REJECT',false,NULL,NULL,0,'fixture-before-'||scenario);
  END IF;
  RESET ROLE;
  due:=app_private.contract_open_debt_v1(org,inv.contract_id);
  preview:=app_private.detach_carried_invoice_debt_v1(org);
  doc:=app_private.detach_carried_invoice_debt_v1(org,true);
  IF doc->'rows' IS DISTINCT FROM preview->'rows'
     OR due IS DISTINCT FROM app_private.contract_open_debt_v1(org,inv.contract_id) THEN
    RAISE EXCEPTION 'Sai tổng trước và sau hoặc khác bản xem trước'; END IF;
  SELECT x INTO check_row FROM jsonb_array_elements(doc->'rows') x WHERE x->>'invoice_id'=dst::text;
  expected:=CASE WHEN scenario IN ('chain','partial','draft') THEN 80000 ELSE 0 END;
  IF scenario='negative' THEN
    IF check_row IS NOT NULL THEN RAISE EXCEPTION 'Đụng tờ âm'; END IF;
  ELSIF (check_row->>'detach')::numeric IS DISTINCT FROM expected THEN RAISE EXCEPTION 'Gỡ sai phần nợ'; END IF;
  IF expected>0 AND NOT EXISTS (SELECT FROM public.invoices i WHERE i.id=dst AND i.previous_debt=0
      AND i.total_amount=190000 AND i.previous_debt_sources='[]'::jsonb
      AND i.adjustment_revision=CASE WHEN scenario='draft' THEN 0 ELSE 1 END) THEN
    RAISE EXCEPTION 'Sai tổng hoặc phiên bản'; END IF;
  IF scenario='chain-invaded' AND (
       coalesce(check_row#>>'{review,0,reason}','') NOT LIKE '%vẫn đang gánh%'
       OR NOT EXISTS (SELECT FROM public.invoices i WHERE i.id=dst AND i.previous_debt=80000 AND i.adjustment_revision=0)
       OR NOT EXISTS (SELECT FROM public.invoices i WHERE i.id=third AND i.previous_debt=270000 AND i.paid_amount=150000)) THEN
    RAISE EXCEPTION 'Gỡ nhầm chuỗi khi tờ mới nhất đã thu lấn vào nợ'; END IF;
  IF scenario='chain' AND NOT EXISTS (SELECT FROM public.invoices i WHERE i.id=third
      AND i.previous_debt=0 AND i.total_amount=130000 AND i.adjustment_revision=1) THEN
    RAISE EXCEPTION 'Bỏ sót tờ thứ ba'; END IF;
  UPDATE app_private.server_feature_flags SET mode='ON',commit_sha='qa-rollback',migration_sha256=repeat('a',64),
    maintenance_window_id='qa-rollback',approval_reference='qa-rollback' WHERE feature_key='thu_tien.no_o_to_cu.v1';
  anchor:=CASE WHEN scenario IN ('draft','negative') THEN src WHEN scenario='chain-invaded' THEN third ELSE dst END;
  IF scenario='chain-invaded' THEN initial_paid:=150000; END IF;
  SET LOCAL ROLE authenticated;
  doc:=public.record_invoice_collection_v5(anchor,d,moves,'REJECT',false,NULL,NULL,initial_paid,'fixture-after-'||scenario);
  IF (doc->>'applied_amount')::numeric IS DISTINCT FROM 25000 OR NOT (doc?'parts') THEN
    RAISE EXCEPTION 'Không thu được sau gỡ'; END IF;
  PERFORM public.reverse_invoice_collection_v5((doc->>'collection_id')::uuid,d,'Thử lùi thu sau khi gỡ nợ','fixture-undo-'||scenario);
  RESET ROLE;
  IF due IS DISTINCT FROM app_private.contract_open_debt_v1(org,inv.contract_id) THEN
    RAISE EXCEPTION 'Huỷ thu làm sai tổng nợ'; END IF;
  RAISE NOTICE 'QA-PASS gỡ, thu và huỷ %',scenario;
END
$detach_proof$;
