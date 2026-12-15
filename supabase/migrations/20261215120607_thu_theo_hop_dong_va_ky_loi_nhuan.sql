-- A: một khoản nợ có một nơi thu. Không suy diễn hay ghi lại chứng từ lịch sử.

CREATE TABLE IF NOT EXISTS app_private.contract_receipts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL, contract_id uuid NOT NULL, actor_id uuid NOT NULL,
  request_key text NOT NULL, request_hash text NOT NULL, received_on date NOT NULL,
  gross numeric NOT NULL CHECK (gross > 0), bank_ref text,
  review_request jsonb, review_building uuid, review_months date[], review_owner uuid,
  decision text, decided_at timestamptz, approved_xid xid8,
  writing_xid xid8, reversing_xid xid8, result jsonb, reversed_at timestamptz,
  UNIQUE (organization_id, actor_id, request_key)
);
CREATE UNIQUE INDEX IF NOT EXISTS contract_receipt_reference ON app_private.contract_receipts(organization_id,bank_ref)
  WHERE bank_ref IS NOT NULL AND reversed_at IS NULL;
CREATE INDEX IF NOT EXISTS contract_receipt_duplicate ON app_private.contract_receipts(contract_id,received_on,gross)
  WHERE reversed_at IS NULL;
CREATE TABLE IF NOT EXISTS app_private.receipt_parts (
  collection_id uuid PRIMARY KEY REFERENCES public.invoice_payment_collections(id),
  receipt_id uuid NOT NULL REFERENCES app_private.contract_receipts(id),
  seq int NOT NULL, UNIQUE(receipt_id,seq)
);
REVOKE ALL ON app_private.contract_receipts, app_private.receipt_parts FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION app_private.guard_invoice_debt_v1() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP='UPDATE' AND coalesce(NEW.previous_debt,0)=coalesce(OLD.previous_debt,0)
    AND coalesce(NEW.previous_debt_sources,'[]'::jsonb)=coalesce(OLD.previous_debt_sources,'[]'::jsonb) THEN
    RETURN NEW;
  END IF;
  IF TG_OP='UPDATE' OR coalesce(NEW.previous_debt,0)<>0
    OR coalesce(NEW.previous_debt_sources,'[]'::jsonb)<>'[]'::jsonb THEN
    RAISE EXCEPTION 'Nợ kỳ trước giữ ở hoá đơn gốc. Đối chiếu riêng các hoá đơn đã chuyển nợ.' USING ERRCODE='PT409';
  END IF;
  RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER guard_invoice_debt BEFORE INSERT OR UPDATE OF previous_debt,previous_debt_sources
  ON public.invoices FOR EACH ROW EXECUTE FUNCTION app_private.guard_invoice_debt_v1();

-- Khi bỏ tất toán hoặc khôi phục, chạy lại hàm dẫn xuất cho chính các nguồn cũ.
CREATE OR REPLACE FUNCTION app_private.reopen_invoice_sources_v1() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE src uuid;
BEGIN
  IF (OLD.status='PAID' AND OLD.deleted_at IS NULL)=(NEW.status='PAID' AND NEW.deleted_at IS NULL)
    OR (OLD.status<>'PAID' AND NEW.deleted_at IS NULL) THEN RETURN NEW; END IF;
  FOR src IN SELECT i.id FROM public.invoices i
    WHERE i.organization_id=OLD.organization_id AND i.id<>OLD.id AND i.deleted_at IS NULL
      AND EXISTS (SELECT FROM jsonb_array_elements(OLD.previous_debt_sources) x
        WHERE x->>'type'='invoice' AND x->>'id'=i.id::text)
    ORDER BY i.id
  LOOP
    PERFORM public.recompute_invoice_for_id(src);
  END LOOP;
  RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER reopen_invoice_sources AFTER UPDATE ON public.invoices
  FOR EACH ROW EXECUTE FUNCTION app_private.reopen_invoice_sources_v1();

CREATE OR REPLACE FUNCTION app_private.check_contract_debt_v1(p_contract uuid, p_forfeit boolean DEFAULT false)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE ids uuid[]; raw numeric; effective numeric; carried boolean;
BEGIN
  SELECT array_agg(i.id), sum(greatest(i.total_amount-coalesce(i.paid_amount,0),0)),
    bool_or(coalesce(i.previous_debt,0)<>0 OR coalesce(i.previous_debt_sources,'[]'::jsonb)<>'[]'::jsonb)
    INTO ids,raw,carried FROM (SELECT * FROM public.invoices
      WHERE contract_id=p_contract AND deleted_at IS NULL
        AND status IN ('APPROVED','OVERDUE','PARTIAL_PAID') ORDER BY id FOR UPDATE) i;
  IF EXISTS(SELECT FROM app_private.contract_receipts r WHERE r.contract_id=p_contract
      AND r.review_request IS NOT NULL AND r.decided_at IS NULL) THEN
    RAISE EXCEPTION 'Có giao dịch chờ đối chiếu ở Thu tiền. Chưa thể ghi thêm.' USING ERRCODE='PT409';
  END IF;
  IF ids IS NULL THEN RETURN; END IF;
  SELECT sum(effective_outstanding) INTO effective FROM public.invoice_effective_outstanding_v1(ids);
  IF carried OR raw IS DISTINCT FROM effective THEN
    RAISE EXCEPTION 'Cần đối chiếu nợ đã chuyển hoặc giảm tay trước khi thu hay thanh lý.' USING ERRCODE='PT409';
  END IF;
  IF p_forfeit AND EXISTS (SELECT FROM public.customer_credit_applications a
    WHERE a.invoice_id=ANY(ids) AND a.reversed_at IS NULL) THEN
    RAISE EXCEPTION 'Phải xử lý tiền dư đã cấn trên hoá đơn trước khi bỏ cọc.' USING ERRCODE='PT409';
  END IF;
END $$;

-- V5 tiếp tục kiểm từng sổ, người thu, cọc, khoản ngoài KQKD, làm tròn và quyền ghi.
-- Chia dòng theo giao hai khoảng luỹ kế. Thối đi cùng phần cuối của chính dòng TM.
CREATE OR REPLACE FUNCTION app_private.slice_tenders_v1(p_rows jsonb, p_from numeric, p_to numeric,
  p_change numeric, p_explicit boolean)
RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
  WITH lines AS (
    SELECT t,ord,(t->>'gross_amount')::numeric g,t->>'payment_method'='TM' cash
    FROM jsonb_array_elements(p_rows) WITH ORDINALITY e(t,ord)
  ), net AS (
    SELECT *, CASE WHEN NOT cash THEN 0 WHEN p_explicit THEN (t->>'requested_change_amount')::numeric
      ELSE least(g,greatest(0,p_change-coalesce(sum(g) FILTER (WHERE cash)
        OVER (ORDER BY ord ROWS BETWEEN 1 FOLLOWING AND UNBOUNDED FOLLOWING),0))) END ch
    FROM lines
  ), bounds AS (
    SELECT *,sum(g-ch) OVER (ORDER BY ord) stop FROM net
  ), slices AS (
    SELECT *,greatest(0,least(stop,p_to)-greatest(stop-g+ch,p_from)) part,
      CASE WHEN stop<=p_to AND (stop>p_from OR (stop=0 AND p_from=0)) THEN ch ELSE 0 END refund
    FROM bounds
  )
  SELECT jsonb_agg((t-'contract_plan'-'bank_ref'-'duplicate_confirmed'-'requested_change_amount')
    || jsonb_build_object('gross_amount',part+refund)
    || CASE WHEN cash AND (p_change>0 OR p_explicit) THEN jsonb_build_object('requested_change_amount',refund)
            ELSE '{}'::jsonb END ORDER BY ord)
  FROM slices WHERE part+refund>0
$$;

CREATE OR REPLACE FUNCTION app_private.collect_contract_v1(
  anchor public.invoices, day_received date, tenders jsonb, action text, rounding boolean,
  notes text, image_url text, expected numeric, request_key text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,app_private AS $$
<<collect_contract_v1>>
DECLARE
  org uuid:=anchor.organization_id; contract uuid:=anchor.contract_id; actor uuid:=auth.uid();
  plan jsonb:=tenders->0->'contract_plan'; actual jsonb;
  bank text:=nullif(upper(btrim(tenders->0->>'bank_ref')),'');
  payload text:=md5(jsonb_build_array(anchor.id,day_received,tenders,action,rounding,notes,image_url,expected)::text);
  receipt app_private.contract_receipts%ROWTYPE;
  line jsonb; child jsonb; result jsonb; parts jsonb:='[]'; methods jsonb:='[]';
  gross numeric; change numeric; due numeric; retained numeric; taken numeric:=0;
  cash numeric; explicit_change boolean; net numeric; child_args jsonb; part_key text;
  membership uuid; book uuid;
  locked boolean; origin date; months date[]:=ARRAY[date_trunc('month',day_received)::date];
  seq int:=0; inv record; last_part boolean; total_gross numeric:=0; total_change numeric:=0;
BEGIN
  SELECT * INTO receipt FROM app_private.contract_receipts r
    WHERE r.organization_id=org AND ((r.actor_id=actor AND r.request_key=collect_contract_v1.request_key)
      OR (r.actor_id=actor AND r.approved_xid=pg_current_xact_id() AND 'review-'||r.id=collect_contract_v1.request_key))
    ORDER BY r.approved_xid IS NULL LIMIT 1 FOR UPDATE;
  IF FOUND AND receipt.approved_xid=pg_current_xact_id() AND receipt.request_hash=payload THEN
    NULL;
  ELSIF FOUND THEN
    IF receipt.request_hash<>payload OR receipt.reversed_at IS NOT NULL OR receipt.result IS NULL THEN
      RAISE EXCEPTION 'Khoá thu đã dùng hoặc giao dịch đã huỷ.' USING ERRCODE='23505';
    END IF;
    RETURN receipt.result;
  END IF;
  PERFORM app_private.check_contract_debt_v1(contract);
  SELECT jsonb_agg(jsonb_build_array(i.id,i.total_amount,coalesce(i.paid_amount,0))
    ORDER BY i.billing_month,i.created_at,i.id),sum(i.total_amount-coalesce(i.paid_amount,0))
    INTO actual,due FROM public.invoices i WHERE i.contract_id=contract AND i.organization_id=org AND i.deleted_at IS NULL
    AND i.status IN ('APPROVED','OVERDUE','PARTIAL_PAID') AND i.total_amount>coalesce(i.paid_amount,0);
  IF EXISTS (SELECT FROM public.invoices i WHERE i.contract_id=contract AND i.deleted_at IS NULL
    AND i.status IN ('APPROVED','PARTIAL_PAID','OVERDUE') AND (i.organization_id<>org OR i.building_id<>anchor.building_id))
    OR actual IS NULL OR actual->0->>0<>anchor.id::text OR expected IS DISTINCT FROM coalesce(anchor.paid_amount,0)
    OR (plan IS NOT NULL AND plan IS DISTINCT FROM actual) THEN
    RAISE EXCEPTION 'Công nợ đã đổi. Mở Thu theo hợp đồng để kiểm tra hoá đơn cũ nhất.' USING ERRCODE='PT409';
  END IF;
  SELECT sum((t->>'gross_amount')::numeric),coalesce(sum((t->>'gross_amount')::numeric)
    FILTER(WHERE t->>'payment_method'='TM'),0),bool_or(t?'requested_change_amount'),
    coalesce(sum((t->>'requested_change_amount')::numeric),0)
    INTO gross,cash,explicit_change,change FROM jsonb_array_elements(tenders) t;
  IF plan IS NULL AND jsonb_array_length(actual)>1 AND gross>anchor.total_amount-expected THEN
    RAISE EXCEPTION 'Còn nhiều hoá đơn. Dùng Thu theo hợp đồng để phân bổ từ kỳ cũ nhất.' USING ERRCODE='PT409';
  END IF;
  FOR line IN SELECT value FROM jsonb_array_elements(tenders) LOOP
    IF jsonb_typeof(line->'gross_amount') IS DISTINCT FROM 'number'
       OR (line->>'gross_amount')::numeric<=0 OR round((line->>'gross_amount')::numeric,2)<>(line->>'gross_amount')::numeric
       OR (explicit_change AND ((line->>'payment_method'='TM' AND
         (jsonb_typeof(line->'requested_change_amount') IS DISTINCT FROM 'number'
          OR (line->>'requested_change_amount')::numeric NOT BETWEEN 0 AND (line->>'gross_amount')::numeric
          OR round((line->>'requested_change_amount')::numeric,2)<>(line->>'requested_change_amount')::numeric))
         OR (line->>'payment_method'<>'TM' AND line?'requested_change_amount'))) THEN
      RAISE EXCEPTION 'Số tiền hoặc tiền thối không hợp lệ' USING ERRCODE='22023';
    END IF;
  END LOOP;
  IF action='REFUND' AND NOT explicit_change THEN change:=greatest(gross-due,0); END IF;
  retained:=gross-change;
  IF action IS NULL OR action NOT IN ('CREDIT','REFUND','REJECT') OR change>cash OR retained<=0
    OR (explicit_change AND action<>'REFUND') OR (retained>due AND action<>'CREDIT') THEN
    RAISE EXCEPTION 'Kiểm tra tiền nhận, tiền thối và khoản giữ hộ.' USING ERRCODE='22023';
  END IF;
  IF bank IS NOT NULL AND EXISTS (SELECT FROM app_private.contract_receipts r
    WHERE r.organization_id=org AND r.id IS DISTINCT FROM receipt.id AND r.bank_ref=bank AND r.reversed_at IS NULL) THEN
    RAISE EXCEPTION 'Mã giao dịch đã ghi hoặc đang chờ đối chiếu.' USING ERRCODE='23505';
  END IF;
  IF EXISTS (SELECT FROM app_private.contract_receipts r WHERE r.contract_id=contract
      AND r.id IS DISTINCT FROM receipt.id AND r.received_on=day_received AND r.gross=collect_contract_v1.gross AND r.reversed_at IS NULL)
     OR EXISTS (SELECT FROM public.invoice_payment_collections c WHERE c.contract_id=contract
       AND c.collection_date=day_received AND c.gross_amount=gross AND c.status='ACTIVE'
       AND NOT EXISTS (SELECT FROM app_private.receipt_parts x WHERE x.collection_id=c.id)) THEN
    IF (tenders->0->'duplicate_confirmed') IS DISTINCT FROM 'true'::jsonb THEN
      RAISE EXCEPTION 'Trùng hợp đồng, ngày và số tiền. Xác minh giao dịch khác trước khi thu.' USING ERRCODE='PT409';
    END IF;
  END IF;
  IF receipt.id IS NULL THEN
    locked:=app_private.profit_month_locked_v1(anchor.building_id,months[1]);
    FOR inv IN SELECT x.value->>0 AS id,(x.value->>1)::numeric-(x.value->>2)::numeric AS balance
        FROM jsonb_array_elements(actual) WITH ORDINALITY x ORDER BY ordinality LOOP
      origin:=app_private.ie_invoice_month_v1(inv.id::uuid);
      months:=array_append(months,origin);
      locked:=locked OR app_private.recognition_month_v1(anchor.building_id,origin,day_received) IS NULL;
      taken:=taken+inv.balance;
      EXIT WHEN taken>=retained;
    END LOOP;
    taken:=0;
    INSERT INTO app_private.contract_receipts(organization_id,contract_id,actor_id,request_key,request_hash,
    received_on,gross,bank_ref,writing_xid)
    VALUES (org,contract,actor,request_key,payload,day_received,gross,bank,pg_current_xact_id()) RETURNING * INTO receipt;
    IF locked THEN
      -- Chưa ghi phiếu nhưng vẫn kiểm sổ theo người thu. V5 kiểm lại khi xác nhận ghi.
      FOR line IN SELECT value FROM jsonb_array_elements(tenders) LOOP
        SELECT m.id INTO membership FROM public.organization_memberships m
          WHERE m.organization_id=org AND m.user_id=actor AND m.status='ACTIVE';
        book:=nullif(line->>'account_id','')::uuid;
        IF membership IS NULL OR book IS NULL OR NOT EXISTS (SELECT FROM public.accounts a
             WHERE a.organization_id=org AND a.id=book AND a.deleted_at IS NULL AND NOT a.is_virtual)
           OR NOT EXISTS (SELECT FROM app_private.authorize_tenant_action_v3(actor,org,'thu_tien.collect',
              anchor.building_id,book) WHERE allowed)
           OR NOT coalesce(app_private.ie_has_cashbook_possession_v1(org,book,membership),false) THEN
          RAISE EXCEPTION 'Kiểm tra quyền nhận tiền vào sổ được chọn.' USING ERRCODE='42501';
        END IF;
        PERFORM app_private.assert_receiving_cashbook_v1(org,anchor.building_id,
          (line->>'payment_method')::public.payment_method::text,membership,book);
      END LOOP;
      result:=jsonb_build_object('pending_review_id',receipt.id);
      UPDATE app_private.contract_receipts SET result=collect_contract_v1.result,writing_xid=NULL,
        review_request=jsonb_build_object('invoice',anchor.id,'tenders',tenders,'action',action,'rounding',rounding,
            'notes',notes,'image',image_url,'expected',expected,'snapshot',actual),
        review_building=anchor.building_id,review_months=months WHERE id=receipt.id;
      RETURN result;
    END IF;
  ELSE
    IF receipt.review_request->'snapshot' IS DISTINCT FROM actual THEN
      RAISE EXCEPTION 'Dư nợ đã đổi từ khi tiếp nhận hồ sơ.' USING ERRCODE='PT409';
    END IF;
    UPDATE app_private.contract_receipts SET writing_xid=pg_current_xact_id() WHERE id=receipt.id;
  END IF;
  FOR inv IN SELECT x.value->>0 AS id,(x.value->>1)::numeric-(x.value->>2)::numeric AS balance,
      (x.value->>2)::numeric AS paid FROM jsonb_array_elements(actual) WITH ORDINALITY x ORDER BY ordinality LOOP
    seq:=seq+1;
    last_part:=taken+inv.balance>=retained OR seq=jsonb_array_length(actual);
    net:=CASE WHEN last_part THEN retained-taken ELSE inv.balance END;
    child_args:=app_private.slice_tenders_v1(tenders,taken,taken+net,change,explicit_change);
    part_key:=CASE WHEN seq=1 THEN request_key ELSE 'part-'||receipt.id||'-'||seq END;
    child:=public.record_invoice_collection_v5(inv.id::uuid,day_received,child_args,action,
      rounding AND last_part AND seq=jsonb_array_length(actual),notes,image_url,inv.paid,part_key);
    INSERT INTO app_private.receipt_parts VALUES ((child->>'collection_id')::uuid,receipt.id,seq);
    total_gross:=total_gross+(child->>'gross_amount')::numeric;
    total_change:=total_change+(child->>'change_amount')::numeric;
    taken:=taken+(child->>'applied_amount')::numeric;
    parts:=parts||jsonb_build_array(child-'invoice'-'tenders');
    methods:=methods||(child->'tenders');
    IF seq=1 THEN result:=child; END IF;
    EXIT WHEN last_part;
  END LOOP;
  IF taken IS DISTINCT FROM least(retained,due) OR total_gross IS DISTINCT FROM gross OR total_change IS DISTINCT FROM change
     OR (child->>'credit_amount')::numeric IS DISTINCT FROM greatest(retained-due,0) THEN
    RAISE EXCEPTION 'Tổng phân bổ không khớp lần thu.' USING ERRCODE='55000';
  END IF;
  result:=result||jsonb_build_object('receipt_id',receipt.id,'parts',parts,'tenders',methods,
    'applied_amount',taken,'gross_amount',gross,'change_amount',change,'credit_amount',child->'credit_amount',
    'credit_lot_id',child->'credit_lot_id','rounding_amount',child->'rounding_amount',
    'remaining_contract',greatest(0,due-taken-(child->>'rounding_amount')::numeric));
  UPDATE app_private.contract_receipts SET result=collect_contract_v1.result,approved_xid=NULL,writing_xid=NULL WHERE id=receipt.id;
  RETURN result;
END $$;

-- Khoá theo hợp đồng trước mọi khoá hoá đơn. Khoá ghi con chỉ tồn tại trong giao dịch này.

DO $edit$
DECLARE body text:=pg_get_functiondef('public.record_invoice_collection_v5'::regproc); fragment text; replacement text;
BEGIN
  replacement:=$new$PERFORM 1 FROM public.contracts c WHERE c.id=(SELECT i.contract_id FROM public.invoices i
    WHERE i.id=p_invoice_id AND i.deleted_at IS NULL) FOR UPDATE;
  SELECT * INTO v_invoice
  FROM public.invoices
  WHERE id = p_invoice_id AND deleted_at IS NULL
  FOR UPDATE;$new$;
  IF strpos(body,replacement)=0 THEN
    fragment:=$old$SELECT * INTO v_invoice
  FROM public.invoices
  WHERE id = p_invoice_id AND deleted_at IS NULL
  FOR UPDATE;$old$;
    IF strpos(body,fragment)=0 THEN RAISE EXCEPTION 'Sai phiên bản record_invoice_collection_v5 #94'; END IF;
    body:=replace(body,fragment,replacement);
  END IF;
  replacement:=$new$IF v_invoice.contract_id IS NOT NULL AND NOT EXISTS (
    SELECT FROM app_private.contract_receipts r WHERE r.writing_xid=pg_current_xact_id()
      AND (r.actor_id=v_actor OR r.review_owner=v_actor) AND r.contract_id=v_invoice.contract_id
  ) AND (EXISTS (SELECT FROM app_private.contract_receipts r WHERE r.organization_id=v_org
      AND r.actor_id=v_actor AND r.request_key=v_key)
    OR NOT EXISTS (SELECT FROM app_private.canonical_write_operations op WHERE op.organization_id=v_org
      AND op.operation='invoice.collection.v5' AND op.subject_scope=p_invoice_id::text AND op.actor_id=v_actor
      AND op.idempotency_key=v_key AND op.completed_at IS NOT NULL)) THEN
    RETURN app_private.collect_contract_v1(v_invoice,p_collection_date,p_tenders,
      upper(coalesce(p_overpay_action,'REJECT')),p_allow_rounding,p_notes,p_receipt_image_url,p_expected_paid_amount,v_key);
  END IF;
  v_hash := md5(jsonb_build_object($new$;
  IF strpos(body,replacement)=0 THEN
    fragment:=$old$v_hash := md5(jsonb_build_object($old$;
    IF strpos(body,fragment)=0 THEN RAISE EXCEPTION 'Sai phiên bản record_invoice_collection_v5 #143'; END IF;
    body:=replace(body,fragment,replacement);
  END IF;
  EXECUTE body;
END $edit$;

-- Huỷ cả nhóm theo phân bổ gốc. Mỗi phần vẫn đi qua kiểm tra V5 và khoá riêng.

DO $edit$
DECLARE body text:=pg_get_functiondef('public.reverse_invoice_collection_v5'::regproc); fragment text; replacement text;
BEGIN
  replacement:=$new$PERFORM 1 FROM app_private.contract_receipts r JOIN app_private.receipt_parts x ON x.receipt_id=r.id
    WHERE x.collection_id=p_collection_id FOR UPDATE OF r;
  SELECT * INTO v_collection
  FROM public.invoice_payment_collections
  WHERE id = p_collection_id
  FOR UPDATE;$new$;
  IF strpos(body,replacement)=0 THEN
    fragment:=$old$SELECT * INTO v_collection
  FROM public.invoice_payment_collections
  WHERE id = p_collection_id
  FOR UPDATE;$old$;
    IF strpos(body,fragment)=0 THEN RAISE EXCEPTION 'Sai phiên bản reverse_invoice_collection_v5 #49'; END IF;
    body:=replace(body,fragment,replacement);
  END IF;
  replacement:=$new$DECLARE group_id uuid; sibling uuid;
  BEGIN
    UPDATE app_private.contract_receipts r SET reversing_xid=pg_current_xact_id()
      FROM app_private.receipt_parts p WHERE p.collection_id=p_collection_id AND p.receipt_id=r.id
        AND r.reversing_xid IS NULL AND r.reversed_at IS NULL RETURNING r.id INTO group_id;
    IF group_id IS NOT NULL THEN
      FOR sibling IN SELECT x.collection_id FROM app_private.receipt_parts x
        WHERE x.receipt_id=group_id AND x.collection_id<>p_collection_id ORDER BY x.seq DESC
      LOOP
        PERFORM public.reverse_invoice_collection_v5(sibling,p_reversal_date,p_reason,
          'undo-part-'||group_id||'-'||sibling);
      END LOOP;
      UPDATE app_private.contract_receipts SET reversed_at=clock_timestamp(),reversing_xid=NULL WHERE id=group_id;
    END IF;
  END;
  SELECT * INTO v_credit_lot
  FROM public.customer_credit_lots lot
  WHERE lot.source_collection_id = p_collection_id
  FOR UPDATE;$new$;
  IF strpos(body,replacement)=0 THEN
    fragment:=$old$SELECT * INTO v_credit_lot
  FROM public.customer_credit_lots lot
  WHERE lot.source_collection_id = p_collection_id
  FOR UPDATE;$old$;
    IF strpos(body,fragment)=0 THEN RAISE EXCEPTION 'Sai phiên bản reverse_invoice_collection_v5 #176'; END IF;
    body:=replace(body,fragment,replacement);
  END IF;
  EXECUTE body;
END $edit$;

DO $edit$
DECLARE body text:=pg_get_functiondef('public.change_collection_tender_method_v1'::regproc); fragment text; replacement text;
BEGIN
  replacement:=$new$IF EXISTS (SELECT FROM app_private.receipt_parts x JOIN app_private.receipt_parts y
    ON x.receipt_id=y.receipt_id AND x.collection_id<>y.collection_id WHERE x.collection_id=v_collection_id) THEN
    RAISE EXCEPTION 'Không đổi sổ riêng một phần. Kiểm tra và huỷ cả đợt nếu cần.' USING ERRCODE='PT409';
  END IF;
  IF v_collection.status IS DISTINCT FROM 'ACTIVE' THEN$new$;
  IF strpos(body,replacement)=0 THEN
    fragment:=$old$IF v_collection.status IS DISTINCT FROM 'ACTIVE' THEN$old$;
    IF strpos(body,fragment)=0 THEN RAISE EXCEPTION 'Sai phiên bản change_collection_tender_method_v1 #79'; END IF;
    body:=replace(body,fragment,replacement);
  END IF;
  EXECUTE body;
END $edit$;

-- Một phép kiểm cho cả hai màn. Nhóm chỉ cho huỷ nếu mọi phần đều huỷ được.
CREATE OR REPLACE FUNCTION app_private.receipt_block_v1(p_id uuid) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,app_private AS $$
DECLARE c record; block text;
BEGIN
  FOR c IN SELECT x.*,i.paid_amount FROM public.invoice_payment_collections x
    JOIN public.invoices i ON i.id=x.invoice_id
    WHERE x.id=p_id OR x.id IN (SELECT y.collection_id FROM app_private.receipt_parts p
      JOIN app_private.receipt_parts y USING(receipt_id) WHERE p.collection_id=p_id)
    ORDER BY x.id
  LOOP
    IF c.status<>'ACTIVE' THEN RETURN 'ALREADY_REVERSED'; END IF;
    IF abs(coalesce(c.paid_amount,0)-app_private.invoice_carried_debt_v1(c.invoice_id)
       -c.expected_paid_amount-c.applied_amount)>=0.01 THEN RETURN 'NOT_LIFO'; END IF;
    IF EXISTS (SELECT FROM public.customer_credit_lots l WHERE l.source_collection_id=c.id
      AND l.remaining_amount<>l.amount) THEN RETURN 'CREDIT_USED'; END IF;
    FOR block IN SELECT app_private.period_block_code_v1(t.voucher_id)
      FROM public.invoice_payment_tenders t WHERE t.collection_id=c.id AND t.voucher_id IS NOT NULL ORDER BY t.id
    LOOP
      IF block IS NOT NULL THEN RETURN block; END IF;
    END LOOP;
  END LOOP;
  RETURN NULL;
END $$;

DO $edit$
DECLARE body text:=pg_get_functiondef('public.can_reverse_collection_v1'::regproc); fragment text; replacement text;
BEGIN
  replacement:=$new$v_worst := app_private.receipt_block_v1(v_id);$new$;
  IF strpos(body,replacement)=0 THEN
    fragment:=$old$IF abs(COALESCE(v_inv.paid_amount, 0)
           - (v_coll.expected_paid_amount + v_coll.applied_amount)) >= 0.01 THEN
      collection_id := v_id; mode := 'BLOCKED'; reason_code := 'NOT_LIFO';
      RETURN NEXT; CONTINUE;
    END IF;

    -- Credit đã tiêu một phần thì writer từ chối.
    SELECT * INTO v_lot FROM public.customer_credit_lots l WHERE l.source_collection_id = v_id;
    IF v_lot.id IS NOT NULL AND v_lot.remaining_amount <> v_lot.amount THEN
      collection_id := v_id; mode := 'BLOCKED'; reason_code := 'CREDIT_USED';
      RETURN NEXT; CONTINUE;
    END IF;

    -- KHOÁ KỲ: áp dụng cho CẢ HAI chế độ (xem mục 1).
    v_worst := NULL;
    FOR v_block IN
      SELECT app_private.period_block_code_v1(t.voucher_id)
      FROM public.invoice_payment_tenders t
      WHERE t.collection_id = v_id AND t.voucher_id IS NOT NULL
    LOOP
      IF v_block IS NOT NULL THEN v_worst := v_block; EXIT; END IF;
    END LOOP;$old$;
    IF strpos(body,fragment)=0 THEN RAISE EXCEPTION 'Sai phiên bản can_reverse_collection_v1 #59'; END IF;
    body:=replace(body,fragment,replacement);
  END IF;
  EXECUTE body;
END $edit$;

DO $edit$
DECLARE body text:=pg_get_functiondef('public.can_cancel_income_voucher_v1'::regproc); fragment text; replacement text;
BEGIN
  replacement:=$new$v_block:=app_private.receipt_block_v1(v_coll.id);
          reason_code:=CASE v_block WHEN 'NOT_LIFO' THEN 'LIFO_ORDER'
            WHEN 'CREDIT_USED' THEN 'CREDIT_SPENT' ELSE v_block END;
          eligible:=v_block IS NULL;
          IF reason_code='LIFO_ORDER' THEN
            SELECT ie.code INTO blocking_voucher_code FROM public.invoice_payment_collections c2
              JOIN public.invoice_payment_tenders t2 ON t2.collection_id=c2.id
              JOIN public.income_expenses ie ON ie.id=t2.voucher_id
              WHERE c2.invoice_id=v_coll.invoice_id AND c2.status='ACTIVE' AND c2.id<>v_coll.id
              ORDER BY c2.collection_date DESC,c2.created_at DESC,ie.code DESC LIMIT 1;
          END IF;$new$;
  IF strpos(body,replacement)=0 THEN
    fragment:=$old$SELECT * INTO v_inv FROM public.invoices WHERE invoices.id = v_coll.invoice_id;
            IF abs(COALESCE(v_inv.paid_amount, 0)
                   - (v_coll.expected_paid_amount + v_coll.applied_amount)) >= 0.01 THEN
              reason_code := 'LIFO_ORDER';
              SELECT ie.code INTO v_code
              FROM public.invoice_payment_collections c2
              JOIN public.invoice_payment_tenders t2 ON t2.collection_id = c2.id
              JOIN public.income_expenses ie ON ie.id = t2.voucher_id
              WHERE c2.invoice_id = v_coll.invoice_id AND c2.status = 'ACTIVE'
                AND c2.id <> v_coll.id
              ORDER BY c2.collection_date DESC, c2.created_at DESC, ie.code DESC
              LIMIT 1;
              blocking_voucher_code := v_code;
            ELSE
              SELECT * INTO v_lot FROM public.customer_credit_lots
               WHERE source_collection_id = v_coll.id;
              IF FOUND AND v_lot.remaining_amount <> v_lot.amount THEN
                reason_code := 'CREDIT_SPENT';
              ELSE
                eligible := true;
              END IF;
            END IF;$old$;
    IF strpos(body,fragment)=0 THEN RAISE EXCEPTION 'Sai phiên bản can_cancel_income_voucher_v1 #57'; END IF;
    body:=replace(body,fragment,replacement);
  END IF;
  replacement:=$new$ELSIF v.system_source LIKE 'termination.%' AND v.system_source NOT LIKE 'termination.forfeit_%' THEN
          v_mode:='MANUAL'; reason_code:='INVOICE_NO_PAYMENT';
        ELSIF EXISTS (SELECT 1 FROM app_private.termination_forfeit_authorizations f$new$;
  IF strpos(body,replacement)=0 THEN
    fragment:=$old$ELSIF EXISTS (SELECT 1 FROM app_private.termination_forfeit_authorizations f$old$;
    IF strpos(body,fragment)=0 THEN RAISE EXCEPTION 'Sai phiên bản can_cancel_income_voucher_v1 #80'; END IF;
    body:=replace(body,fragment,replacement);
  END IF;
  EXECUTE body;
END $edit$;

DO $edit$
DECLARE body text:=pg_get_functiondef('public.cancel_income_voucher_v1'::regproc); fragment text; replacement text;
BEGIN
  replacement:=$new$IF abs(COALESCE(v_inv.paid_amount, 0) - app_private.invoice_carried_debt_v1(v_inv.id)
           - (v_coll.expected_paid_amount + v_coll.applied_amount)) >= 0.01 THEN$new$;
  IF strpos(body,replacement)=0 THEN
    fragment:=$old$IF abs(COALESCE(v_inv.paid_amount, 0)
           - (v_coll.expected_paid_amount + v_coll.applied_amount)) >= 0.01 THEN$old$;
    IF strpos(body,fragment)=0 THEN RAISE EXCEPTION 'Sai phiên bản cancel_income_voucher_v1 #108'; END IF;
    body:=replace(body,fragment,replacement);
  END IF;
  replacement:=$new$IF v.system_source LIKE 'termination.%' AND v.system_source NOT LIKE 'termination.forfeit_%' THEN
    RAISE EXCEPTION 'Không huỷ rời phiếu thanh lý. Đối chiếu toàn bộ hồ sơ thanh lý.' USING ERRCODE='PT409';
  END IF;
  PERFORM app_private.assert_period_open_for_edit_v1(p_voucher, 'huỷ');$new$;
  IF strpos(body,replacement)=0 THEN
    fragment:=$old$PERFORM app_private.assert_period_open_for_edit_v1(p_voucher, 'huỷ');$old$;
    IF strpos(body,fragment)=0 THEN RAISE EXCEPTION 'Sai phiên bản cancel_income_voucher_v1 #81'; END IF;
    body:=replace(body,fragment,replacement);
  END IF;
  EXECUTE body;
END $edit$;

DO $edit$
DECLARE body text:=pg_get_functiondef('public.create_income_expense_v1'::regproc); fragment text; replacement text;
BEGIN
  replacement:=$new$IF v_expected_type='income' AND v_type_normalized_name='thu tien hoa don' THEN
      RAISE EXCEPTION 'Dùng Thu theo hợp đồng để gạch nợ hoá đơn.' USING ERRCODE='PT409';
    END IF;
    IF coalesce(v_type_system_only, false) THEN$new$;
  IF strpos(body,replacement)=0 THEN
    fragment:=$old$IF coalesce(v_type_system_only, false) THEN$old$;
    IF strpos(body,fragment)=0 THEN RAISE EXCEPTION 'Sai phiên bản create_income_expense_v1 #892'; END IF;
    body:=replace(body,fragment,replacement);
  END IF;
  EXECUTE body;
END $edit$;

DO $edit$
DECLARE body text:=pg_get_functiondef('public.ie_compat_insert_v2'::regproc); fragment text; replacement text;
BEGIN
  replacement:=$new$AND NOT coalesce(t.system_only, false)
      AND NOT (lower(t.type)='income' AND public.nrm_vn(t.name)='thu tien hoa don')$new$;
  IF strpos(body,replacement)=0 THEN
    fragment:=$old$AND NOT coalesce(t.system_only, false)$old$;
    IF strpos(body,fragment)=0 THEN RAISE EXCEPTION 'Sai phiên bản ie_compat_insert_v2 #159'; END IF;
    body:=replace(body,fragment,replacement);
  END IF;
  replacement:=$new$WHERE (coalesce(t.system_only,false) AND lower(btrim(t.type))='expense')
       OR (lower(t.type)='income' AND public.nrm_vn(t.name)='thu tien hoa don')$new$;
  IF strpos(body,replacement)=0 THEN
    fragment:=$old$WHERE coalesce(t.system_only, false)
       AND lower(btrim(t.type)) = 'expense'$old$;
    IF strpos(body,fragment)=0 THEN RAISE EXCEPTION 'Sai phiên bản ie_compat_insert_v2 #333'; END IF;
    body:=replace(body,fragment,replacement);
  END IF;
  EXECUTE body;
END $edit$;

-- Mốc đầu bất biến, kể cả kỳ cũ chưa có revision chi tiết.
CREATE TABLE IF NOT EXISTS app_private.first_profit_close (
  building_id uuid NOT NULL, period_month date NOT NULL, closed_at timestamptz NOT NULL,
  PRIMARY KEY(building_id,period_month)
);
INSERT INTO app_private.first_profit_close
SELECT building_id,period_month,min(moment) FROM (
  SELECT building_id,period_month,created_at AS moment FROM public.profit_close_revisions
  WHERE operation IN ('CLOSE','RECLOSE','UNLOCK') OR previous_snapshot->'profit_monthly'->>'locked_at' IS NOT NULL
  UNION ALL SELECT building_id,period_month,locked_at FROM public.profit_monthly WHERE locked_at IS NOT NULL
) old_closes GROUP BY building_id,period_month ON CONFLICT DO NOTHING;
CREATE OR REPLACE FUNCTION app_private.mark_profit_close_v1() RETURNS trigger LANGUAGE plpgsql
SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  IF NEW.locked_at IS NOT NULL THEN
    INSERT INTO app_private.first_profit_close VALUES(NEW.building_id,NEW.period_month,NEW.locked_at)
      ON CONFLICT DO NOTHING;
  END IF;
  RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER first_profit_close AFTER INSERT OR UPDATE OF locked_at ON public.profit_monthly
  FOR EACH ROW EXECUTE FUNCTION app_private.mark_profit_close_v1();

CREATE OR REPLACE FUNCTION app_private.recognition_month_v1(b uuid, origin date, received date)
RETURNS date LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE m date:=date_trunc('month',received)::date;
BEGIN
  IF b IS NULL OR origin IS NULL OR m IS NULL THEN
    RAISE EXCEPTION 'Thiếu toà hoặc kỳ ghi nhận.' USING ERRCODE='PT409';
  END IF;
  IF NOT EXISTS (SELECT FROM app_private.first_profit_close f WHERE f.building_id=b AND f.period_month=origin)
    THEN RETURN origin; END IF;
  IF NOT EXISTS (SELECT FROM app_private.first_profit_close f WHERE f.building_id=b AND f.period_month=m)
    THEN RETURN m; END IF;
  RETURN NULL;
END $$;

ALTER TABLE public.income_expenses ADD COLUMN IF NOT EXISTS profit_recognition_month date,
  ADD COLUMN IF NOT EXISTS has_profit_parts boolean NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS ie_recognition_building ON public.income_expenses (building_id,profit_recognition_month)
  WHERE profit_recognition_month IS NOT NULL AND deleted_at IS NULL;
CREATE OR REPLACE FUNCTION app_private.stamp_invoice_month_v1() RETURNS trigger LANGUAGE plpgsql
SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE origin date;
BEGIN
  IF TG_OP='UPDATE' THEN
    IF NEW.profit_recognition_month IS DISTINCT FROM OLD.profit_recognition_month OR NEW.has_profit_parts IS DISTINCT FROM OLD.has_profit_parts THEN
      RAISE EXCEPTION 'Không đổi kỳ lợi nhuận đã ghi.' USING ERRCODE='PT409';
    END IF;
    IF OLD.profit_recognition_month IS NOT NULL THEN
      IF (NEW.invoice_id,NEW.building_id,NEW.voucher_date) IS DISTINCT FROM
         (OLD.invoice_id,OLD.building_id,OLD.voucher_date) THEN
        RAISE EXCEPTION 'Không đổi nguồn phiếu đã phân bổ.' USING ERRCODE='PT409';
      END IF;
      RETURN NEW;
    END IF;
    IF OLD.approval_status='APPROVED' THEN RETURN NEW; END IF;
  ELSE
    NEW.profit_recognition_month:=NULL;
    NEW.has_profit_parts:=coalesce(NEW.system_source IN ('termination.revenue','termination.rent_refund_revenue','termination.extra_receipt'),false);
  END IF;
  IF NOT NEW.has_profit_parts AND NEW.invoice_id IS NOT NULL AND NEW.approval_status='APPROVED' AND NEW.deleted_at IS NULL THEN
    origin:=app_private.ie_invoice_month_v1(NEW.invoice_id);
    NEW.profit_recognition_month:=app_private.recognition_month_v1(NEW.building_id,origin,NEW.voucher_date);
    IF NEW.profit_recognition_month IS NULL AND EXISTS(SELECT FROM app_private.contract_receipts r
        WHERE r.approved_xid=pg_current_xact_id() AND r.writing_xid=r.approved_xid AND r.review_building=NEW.building_id
          AND r.contract_id=NEW.contract_id AND r.received_on=NEW.voucher_date) THEN
      NEW.profit_recognition_month:=date_trunc('month',NEW.voucher_date)::date;
      PERFORM app_private.assert_profit_month_open_v2(NEW.building_id,NEW.voucher_date,'ghi nhận theo hồ sơ đã duyệt');
    END IF;
    IF NEW.profit_recognition_month IS NULL THEN
      RAISE EXCEPTION 'Hai kỳ đã chốt. Đối chiếu với chủ kỳ trước khi ghi.' USING ERRCODE='PT409';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER a01_stamp_invoice_month BEFORE INSERT OR UPDATE ON public.income_expenses
  FOR EACH ROW EXECUTE FUNCTION app_private.stamp_invoice_month_v1();

-- Các phần phi tiền mặt, và phần thu thêm khi thanh lý có thể trả nhiều tháng.
-- Không sinh phiếu thu mới. Mỗi dòng chỉ thuộc một kỳ. Khoá ngoại giữ đường truy nguồn.
CREATE TABLE IF NOT EXISTS app_private.settlement_debts (
  settlement_id uuid NOT NULL, payment_id uuid PRIMARY KEY REFERENCES public.payments(id),
  invoice_id uuid NOT NULL REFERENCES public.invoices(id), pos numeric NOT NULL, amount numeric NOT NULL CHECK(amount>0),
  UNIQUE(settlement_id,pos)
);
CREATE TABLE IF NOT EXISTS app_private.profit_parts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), settlement_id uuid,
  voucher_id uuid NOT NULL REFERENCES public.income_expenses(id),
  application_id uuid REFERENCES public.customer_credit_applications(id),
  invoice_id uuid REFERENCES public.invoices(id),
  building_id uuid NOT NULL, period_month date NOT NULL,
  amount numeric NOT NULL CHECK(amount>0), label text NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS profit_part_credit ON app_private.profit_parts(application_id,invoice_id)
  NULLS NOT DISTINCT WHERE application_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS profit_part_voucher ON app_private.profit_parts(voucher_id,invoice_id)
  WHERE application_id IS NULL;
CREATE INDEX IF NOT EXISTS profit_part_period ON app_private.profit_parts(building_id,period_month);
REVOKE ALL ON app_private.first_profit_close,app_private.profit_parts,app_private.settlement_debts
  FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION app_private.assign_profit_parts_v1(settle uuid, voucher uuid, application uuid, inv uuid,
  paid_on date, start_at numeric, value_paid numeric, description text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE b uuid; m date; x record; assigned numeric:=0;
BEGIN
  IF value_paid=0 THEN RETURN; END IF;
  SELECT building_id INTO STRICT b FROM public.income_expenses WHERE id=voucher;
  FOR x IN
    SELECT d.invoice_id,least(d.pos+d.amount,start_at+value_paid)-greatest(d.pos,start_at) AS portion
      FROM app_private.settlement_debts d WHERE d.settlement_id=settle AND d.pos<start_at+value_paid
        AND d.pos+d.amount>start_at
    UNION ALL SELECT inv,value_paid WHERE settle IS NULL
  LOOP
    IF x.invoice_id IS NOT NULL AND NOT EXISTS(SELECT FROM public.invoices i WHERE i.id=x.invoice_id
       AND i.building_id=b AND i.deleted_at IS NULL) THEN
      RAISE EXCEPTION 'Cấn trừ khác toà hoặc mất liên kết nguồn.' USING ERRCODE='PT409';
    END IF;
    m:=app_private.recognition_month_v1(b,CASE WHEN x.invoice_id IS NULL THEN date_trunc('month',paid_on)::date
      ELSE app_private.ie_invoice_month_v1(x.invoice_id) END,paid_on);
    IF m IS NULL THEN RAISE EXCEPTION 'Kỳ ghi nhận đã chốt. Cần chủ kỳ đối chiếu.' USING ERRCODE='PT409'; END IF;
    IF settle IS NOT NULL AND EXISTS(SELECT FROM public.invoice_items it
        WHERE it.invoice_id=x.invoice_id AND it.accounting_class IN ('NON_PNL','DEPOSIT')) THEN
      RAISE EXCEPTION 'Cần tách cọc hoặc khoản ngoài KQKD trước khi cấn thanh lý.' USING ERRCODE='PT409';
    END IF;
    INSERT INTO app_private.profit_parts(settlement_id,voucher_id,application_id,invoice_id,building_id,period_month,amount,label)
      VALUES(settle,voucher,application,x.invoice_id,b,m,x.portion,description);
    assigned:=assigned+x.portion;
  END LOOP;
  IF assigned IS DISTINCT FROM value_paid THEN RAISE EXCEPTION 'Phân bổ quyết toán không cân.' USING ERRCODE='PT409'; END IF;
END $$;

CREATE OR REPLACE FUNCTION app_private.credit_profit_v1(application uuid, settle uuid, paid_on date,
  start_at numeric, value_paid numeric) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE src uuid; inv uuid; eligible numeric; original numeric; payment_kind text;
BEGIN
  SELECT a.invoice_id,l.amount,a.application_kind,
    (array_agg(x.voucher_id ORDER BY x.voucher_id))[1],sum(x.amount)
    INTO inv,original,payment_kind,src,eligible
    FROM public.customer_credit_applications a JOIN public.customer_credit_lots l ON l.id=a.credit_lot_id
    JOIN public.invoice_payment_collections c ON c.id=l.source_collection_id AND c.status='ACTIVE'
    JOIN public.invoice_payment_allocations x ON x.collection_id=c.id AND x.accounting_class='CUSTOMER_CREDIT'
    JOIN public.income_expenses v ON v.id=x.voucher_id AND v.deleted_at IS NULL AND v.approval_status='APPROVED'
    JOIN public.income_expense_items it ON it.id=x.income_expense_item_id AND it.accounting_class='CUSTOMER_CREDIT'
    WHERE a.id=application AND a.reversed_at IS NULL AND v.business_result_accounting IS DISTINCT FROM true
      AND a.organization_id=v.organization_id GROUP BY a.invoice_id,l.amount,a.application_kind;
  IF src IS NULL OR original IS DISTINCT FROM eligible THEN
    RAISE EXCEPTION 'Chưa xác định được kỳ ghi nhận của tiền dư. Cần đối chiếu lô gốc.' USING ERRCODE='PT409';
  END IF;
  IF payment_kind='INVOICE_DISCOUNT' AND (inv IS NULL OR EXISTS (SELECT FROM public.invoice_items it
    WHERE it.invoice_id=inv AND it.accounting_class IN ('NON_PNL','DEPOSIT'))) THEN
    RAISE EXCEPTION 'Cần tách cọc và khoản ngoài KQKD trước khi cấn tiền dư.' USING ERRCODE='PT409';
  END IF;
  PERFORM app_private.assign_profit_parts_v1(settle,src,application,inv,paid_on,start_at,value_paid,
    CASE WHEN payment_kind='FORFEIT' THEN 'Tiền dư giữ lại khi bỏ cọc' ELSE 'Cấn tiền dư đã giữ hộ' END);
END $$;

CREATE OR REPLACE FUNCTION app_private.credit_recognition_v1() RETURNS trigger LANGUAGE plpgsql
SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  IF TG_OP='UPDATE' THEN
    IF NEW.reversed_at IS DISTINCT FROM OLD.reversed_at AND EXISTS (
      SELECT FROM app_private.profit_parts x WHERE x.application_id=NEW.id AND
        (x.settlement_id IS NOT NULL OR app_private.profit_month_locked_v1(x.building_id,x.period_month))) THEN
      RAISE EXCEPTION 'Khoản cấn đã quyết toán hoặc đã chốt. Đối chiếu hồ sơ trước khi đảo.' USING ERRCODE='PT409';
    END IF;
  ELSIF NEW.application_kind='INVOICE_DISCOUNT' THEN
    PERFORM app_private.credit_profit_v1(NEW.id,NULL,public.org_today_v1(NEW.organization_id),0,NEW.amount);
  END IF;
  RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER credit_recognition AFTER INSERT OR UPDATE OF reversed_at ON public.customer_credit_applications
  FOR EACH ROW EXECUTE FUNCTION app_private.credit_recognition_v1();


-- Phần tiền dư chỉ được tính khi hoá đơn đã duyệt. Khoá nguồn chốt đã gồm invoices và các khoản cấn.
CREATE OR REPLACE FUNCTION app_private.protect_credit_period_v1() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  IF TG_TABLE_NAME='profit_monthly' THEN
    IF NEW.locked_at IS NOT NULL AND EXISTS (
      SELECT FROM app_private.profit_parts x
      JOIN public.customer_credit_applications a ON a.id=x.application_id
      LEFT JOIN public.invoices i ON i.id=a.invoice_id
      WHERE x.building_id=NEW.building_id AND x.period_month=NEW.period_month
        AND a.application_kind='INVOICE_DISCOUNT' AND a.reversed_at IS NULL
        AND (i.id IS NULL OR i.deleted_at IS NOT NULL OR i.status NOT IN ('APPROVED','PAID','PARTIAL_PAID','OVERDUE'))
    ) THEN
      RAISE EXCEPTION 'Còn tiền dư cấn trên hoá đơn chưa duyệt. Duyệt hoặc huỷ hoá đơn trước khi chốt.' USING ERRCODE='PT409';
    END IF;
  ELSIF (OLD.deleted_at IS NULL AND OLD.status IN ('APPROVED','PAID','PARTIAL_PAID','OVERDUE'))
     IS DISTINCT FROM (NEW.deleted_at IS NULL AND NEW.status IN ('APPROVED','PAID','PARTIAL_PAID','OVERDUE'))
     AND EXISTS (SELECT FROM app_private.profit_parts x JOIN public.customer_credit_applications a ON a.id=x.application_id
       WHERE x.invoice_id=OLD.id AND a.application_kind='INVOICE_DISCOUNT' AND a.reversed_at IS NULL
         AND app_private.profit_month_locked_v1(x.building_id,x.period_month)) THEN
    RAISE EXCEPTION 'Khoản cấn trên hoá đơn đã chốt. Mở kỳ trước khi đổi trạng thái.' USING ERRCODE='PT409';
  END IF;
  RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER protect_credit_at_close BEFORE INSERT OR UPDATE OF locked_at ON public.profit_monthly
  FOR EACH ROW EXECUTE FUNCTION app_private.protect_credit_period_v1();
CREATE OR REPLACE TRIGGER protect_credit_on_invoice AFTER UPDATE ON public.invoices
  FOR EACH ROW EXECUTE FUNCTION app_private.protect_credit_period_v1();
REVOKE ALL ON FUNCTION app_private.protect_credit_period_v1() FROM PUBLIC,anon,authenticated;

-- API đọc chung, giữ quyền xem phiếu của người gọi khi truy cập qua PostgREST.
CREATE OR REPLACE FUNCTION public.profit_non_cash_parts_v1(p_start date, p_end date, p_buildings uuid[])
RETURNS TABLE(part_id uuid,voucher_id uuid,invoice_id uuid,building_id uuid,month date,amount numeric,
  label text,replaces_voucher boolean,room_id uuid,voucher_date date,code text,building_name text,room_name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT x.id,v.id,x.invoice_id,b.id,x.period_month,x.amount,x.label,x.application_id IS NULL,
    v.room_id,v.voucher_date,v.code::text,b.name::text,r.name::text
  FROM app_private.profit_parts x
    JOIN public.income_expenses v ON v.id=x.voucher_id
    JOIN public.buildings b ON b.id=x.building_id AND b.id=v.building_id AND b.deleted_at IS NULL
    LEFT JOIN public.rooms r ON r.id=v.room_id
    LEFT JOIN public.customer_credit_applications a ON a.id=x.application_id
    LEFT JOIN public.invoices i ON i.id=a.invoice_id
  WHERE (p_buildings IS NULL OR b.id=ANY(p_buildings)) AND public.can_access_building(b.id)
    AND x.period_month BETWEEN p_start AND p_end AND v.deleted_at IS NULL AND v.approval_status='APPROVED'
    AND (x.application_id IS NOT NULL OR v.business_result_accounting IS DISTINCT FROM false)
    AND a.reversed_at IS NULL AND (a.invoice_id IS NULL OR (i.deleted_at IS NULL
      AND i.status IN ('APPROVED','PAID','PARTIAL_PAID','OVERDUE')))
$$;
REVOKE ALL ON FUNCTION public.profit_non_cash_parts_v1(date,date,uuid[]) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.profit_non_cash_parts_v1(date,date,uuid[]) TO authenticated;

DO $edit$
DECLARE body text:=pg_get_functiondef('public.terminate_contract_move_out_impl'::regproc); fragment text; replacement text;
BEGIN
  replacement:=$new$v_type_ret  uuid;
  v_settlement uuid:=gen_random_uuid();
  v_payment uuid;
  v_pos numeric:=0;$new$;
  IF strpos(body,replacement)=0 THEN
    fragment:=$old$v_type_ret  uuid;$old$;
    IF strpos(body,fragment)=0 THEN RAISE EXCEPTION 'Sai phiên bản terminate_contract_move_out_impl #49'; END IF;
    body:=replace(body,fragment,replacement);
  END IF;
  replacement:=$new$PERFORM app_private.check_contract_debt_v1(p_contract_id);
  IF v_debt IS DISTINCT FROM COALESCE(p_outstanding_debt,0) THEN$new$;
  IF strpos(body,replacement)=0 THEN
    fragment:=$old$IF v_debt IS DISTINCT FROM COALESCE(p_outstanding_debt,0) THEN$old$;
    IF strpos(body,fragment)=0 THEN RAISE EXCEPTION 'Sai phiên bản terminate_contract_move_out_impl #135'; END IF;
    body:=replace(body,fragment,replacement);
  END IF;
  replacement:=$new$'Quyết toán khi thanh lý ' || to_char(p_move_out_date,'DD/MM/YYYY')) RETURNING id INTO v_payment;
      INSERT INTO app_private.settlement_debts VALUES(v_settlement,v_payment,rec.id,v_pos,v_pay);
      v_pos:=v_pos+v_pay;$new$;
  IF strpos(body,replacement)=0 THEN
    fragment:=$old$'Quyết toán khi thanh lý ' || to_char(p_move_out_date,'DD/MM/YYYY'));$old$;
    IF strpos(body,fragment)=0 THEN RAISE EXCEPTION 'Sai phiên bản terminate_contract_move_out_impl #216'; END IF;
    body:=replace(body,fragment,replacement);
  END IF;
  replacement:=$new$VALUES (v_voucher, v_type_ret, 'Cọc giữ lại theo thoả thuận', 1, LEAST(v_retained, v_applied_dep), p_move_out_date, p_move_out_date);
    END IF;
    PERFORM app_private.assign_profit_parts_v1(v_settlement,v_voucher,NULL,NULL,p_move_out_date,
      0,v_applied_dep,'Cấn cọc khi thanh lý');$new$;
  IF strpos(body,replacement)=0 THEN
    fragment:=$old$VALUES (v_voucher, v_type_ret, 'Cọc giữ lại theo thoả thuận', 1, LEAST(v_retained, v_applied_dep), p_move_out_date, p_move_out_date);
    END IF;$old$;
    IF strpos(body,fragment)=0 THEN RAISE EXCEPTION 'Sai phiên bản terminate_contract_move_out_impl #249'; END IF;
    body:=replace(body,fragment,replacement);
  END IF;
  replacement:=$new$VALUES (v_voucher, v_type_inc, 'Doanh thu thanh lý (khoản hoàn cấn nợ)', 1, v_owed_applied, p_move_out_date, p_move_out_date);
    PERFORM app_private.assign_profit_parts_v1(v_settlement,v_voucher,NULL,NULL,p_move_out_date,
      v_applied_dep+v_excess-v_refund_exc,v_owed_applied,'Hoàn tiền thuê cấn nợ');$new$;
  IF strpos(body,replacement)=0 THEN
    fragment:=$old$VALUES (v_voucher, v_type_inc, 'Doanh thu thanh lý (khoản hoàn cấn nợ)', 1, v_owed_applied, p_move_out_date, p_move_out_date);$old$;
    IF strpos(body,fragment)=0 THEN RAISE EXCEPTION 'Sai phiên bản terminate_contract_move_out_impl #277'; END IF;
    body:=replace(body,fragment,replacement);
  END IF;
  replacement:=$new$INSERT INTO income_expense_items (income_expense_id, income_expense_type_id, description, quantity, unit_price, start_date, end_date, accounting_class)
      VALUES (v_refund_voucher, v_type_excr, 'Hoàn tiền thừa khi thanh lý', 1, v_refund_exc, p_move_out_date, p_move_out_date, 'CUSTOMER_CREDIT');$new$;
  IF strpos(body,replacement)=0 THEN
    fragment:=$old$INSERT INTO income_expense_items (income_expense_id, income_expense_type_id, description, quantity, unit_price, start_date, end_date)
      VALUES (v_refund_voucher, v_type_excr, 'Hoàn tiền thừa khi thanh lý', 1, v_refund_exc, p_move_out_date, p_move_out_date);$old$;
    IF strpos(body,fragment)=0 THEN RAISE EXCEPTION 'Sai phiên bản terminate_contract_move_out_impl #298'; END IF;
    body:=replace(body,fragment,replacement);
  END IF;
  replacement:=$new$VALUES (v_voucher, v_type_inc, 'Khách trả thêm khi thanh lý', 1, -v_S, p_move_out_date, p_move_out_date);
    PERFORM app_private.assign_profit_parts_v1(v_settlement,v_voucher,NULL,NULL,p_move_out_date,
      v_applied,-v_S,'Khách trả thêm khi thanh lý');$new$;
  IF strpos(body,replacement)=0 THEN
    fragment:=$old$VALUES (v_voucher, v_type_inc, 'Khách trả thêm khi thanh lý', 1, -v_S, p_move_out_date, p_move_out_date);$old$;
    IF strpos(body,fragment)=0 THEN RAISE EXCEPTION 'Sai phiên bản terminate_contract_move_out_impl #320'; END IF;
    body:=replace(body,fragment,replacement);
  END IF;
  replacement:=$new$INSERT INTO contract_terminations (
    id, user_id, contract_id, termination_date, actual_move_out_date, termination_type,$new$;
  IF strpos(body,replacement)=0 THEN
    fragment:=$old$INSERT INTO contract_terminations (
    user_id, contract_id, termination_date, actual_move_out_date, termination_type,$old$;
    IF strpos(body,fragment)=0 THEN RAISE EXCEPTION 'Sai phiên bản terminate_contract_move_out_impl #348'; END IF;
    body:=replace(body,fragment,replacement);
  END IF;
  replacement:=$new$v_settlement, v_contract.user_id, p_contract_id, p_move_out_date, p_move_out_date, 'NORMAL',$new$;
  IF strpos(body,replacement)=0 THEN
    fragment:=$old$v_contract.user_id, p_contract_id, p_move_out_date, p_move_out_date, 'NORMAL',$old$;
    IF strpos(body,fragment)=0 THEN RAISE EXCEPTION 'Sai phiên bản terminate_contract_move_out_impl #353'; END IF;
    body:=replace(body,fragment,replacement);
  END IF;
  replacement:=$new$'settlement_id',v_settlement, 'contract_id', p_contract_id, 'settlement_invoice_id', v_settle_inv,$new$;
  IF strpos(body,replacement)=0 THEN
    fragment:=$old$'contract_id', p_contract_id, 'settlement_invoice_id', v_settle_inv,$old$;
    IF strpos(body,fragment)=0 THEN RAISE EXCEPTION 'Sai phiên bản terminate_contract_move_out_impl #361'; END IF;
    body:=replace(body,fragment,replacement);
  END IF;
  EXECUTE body;
END $edit$;

DO $edit$
DECLARE body text:=pg_get_functiondef('public.terminate_contract_move_out_with_credit_v1'::regproc); fragment text; replacement text;
BEGIN
  replacement:=$new$ );
    DECLARE
      used numeric:=v_credit_amount-coalesce((v_termination->>'refund_excess')::numeric,0);
      cursor_amount numeric:=(v_termination->>'applied_deposit')::numeric;
      alloc jsonb; portion numeric;
    BEGIN
      FOR alloc IN SELECT value FROM jsonb_array_elements(v_credit->'applications') LOOP
        portion:=least(used,(alloc->>'amount')::numeric);
        PERFORM app_private.credit_profit_v1((alloc->>'application_id')::uuid,
          (v_termination->>'settlement_id')::uuid,p_move_out_date,cursor_amount,portion);
        used:=used-portion;
        cursor_amount:=cursor_amount+portion;
      END LOOP;
      IF used<>0 THEN RAISE EXCEPTION 'Cấn và hoàn tiền dư không khớp.' USING ERRCODE='PT409'; END IF;
    END;
  ELSE$new$;
  IF strpos(body,replacement)=0 THEN
    fragment:=$old$);
  ELSE$old$;
    IF strpos(body,fragment)=0 THEN RAISE EXCEPTION 'Sai phiên bản terminate_contract_move_out_with_credit_v1 #107'; END IF;
    body:=replace(body,fragment,replacement);
  END IF;
  EXECUTE body;
END $edit$;

DO $edit$
DECLARE body text:=pg_get_functiondef('public.terminate_contract_forfeit_impl'::regproc); fragment text; replacement text;
BEGIN
  replacement:=$new$PERFORM app_private.check_contract_debt_v1(p_contract_id,true);
  -- Cọc forfeit = cọc THỰC đã thu (nguồn sự thật: contracts.deposit_paid).
  -- [A9] Cọc đã thu > cọc theo hợp đồng ⇒ DỪNG, không đoán.$new$;
  IF strpos(body,replacement)=0 THEN
    fragment:=$old$-- Cọc forfeit = cọc THỰC đã thu (nguồn sự thật: contracts.deposit_paid).
  -- [A9] Cọc đã thu > cọc theo hợp đồng ⇒ DỪNG, không đoán.$old$;
    IF strpos(body,fragment)=0 THEN RAISE EXCEPTION 'Sai phiên bản terminate_contract_forfeit_impl #51'; END IF;
    body:=replace(body,fragment,replacement);
  END IF;
  replacement:=$new$EXCEPTION WHEN OTHERS THEN RAISE;$new$;
  IF strpos(body,replacement)=0 THEN
    fragment:=$old$EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'terminate_contract_forfeit_impl: audit insert failed for %: %', p_contract_id, SQLERRM;$old$;
    IF strpos(body,fragment)=0 THEN RAISE EXCEPTION 'Sai phiên bản terminate_contract_forfeit_impl #268'; END IF;
    body:=replace(body,fragment,replacement);
  END IF;
  EXECUTE body;
END $edit$;

DO $edit$
DECLARE body text:=pg_get_functiondef('public.terminate_contract_forfeit_with_credit_v1'::regproc); fragment text; replacement text;
BEGIN
  replacement:=$new$);
    PERFORM app_private.credit_profit_v1((x->>'application_id')::uuid,NULL,p_forfeit_date,0,(x->>'amount')::numeric)
      FROM jsonb_array_elements(v_credit->'applications') x;
  ELSIF v_credit_balance > 0 THEN$new$;
  IF strpos(body,replacement)=0 THEN
    fragment:=$old$);
  ELSIF v_credit_balance > 0 THEN$old$;
    IF strpos(body,fragment)=0 THEN RAISE EXCEPTION 'Sai phiên bản terminate_contract_forfeit_with_credit_v1 #78'; END IF;
    body:=replace(body,fragment,replacement);
  END IF;
  EXECUTE body;
END $edit$;

DO $edit$
DECLARE body text:=pg_get_functiondef('public.fa_accrual_allocations'::regproc); fragment text; replacement text;
BEGIN
  replacement:=$new$CASE WHEN voucher.profit_recognition_month IS NOT NULL THEN voucher.profit_recognition_month
          WHEN voucher.invoice_id IS NOT NULL AND invoice.billing_month ~ '^\d{4}-\d{2}$'
             THEN to_date(invoice.billing_month, 'YYYY-MM')
           END AS inv_month$new$;
  IF strpos(body,replacement)=0 THEN
    fragment:=$old$CASE
             WHEN voucher.invoice_id IS NOT NULL AND invoice.billing_month ~ '^\d{4}-\d{2}$'
             THEN to_date(invoice.billing_month, 'YYYY-MM')
           END AS inv_month$old$;
    IF strpos(body,fragment)=0 THEN RAISE EXCEPTION 'Sai phiên bản fa_accrual_allocations #22'; END IF;
    body:=replace(body,fragment,replacement);
  END IF;
  replacement:=$new$AND voucher.business_result_accounting IS DISTINCT FROM false
      AND NOT voucher.has_profit_parts$new$;
  IF strpos(body,replacement)=0 THEN
    fragment:=$old$AND voucher.business_result_accounting IS DISTINCT FROM false$old$;
    IF strpos(body,fragment)=0 THEN RAISE EXCEPTION 'Sai phiên bản fa_accrual_allocations #32'; END IF;
    body:=replace(body,fragment,replacement);
  END IF;
  replacement:=$new$UNION ALL SELECT * FROM no_item
    UNION ALL SELECT x.month,x.voucher_id,a.id,a.name,a.is_virtual,'INCOME'::text,NULL::uuid,x.label,NULL::text,x.amount
      FROM public.profit_non_cash_parts_v1((SELECT w_start FROM win),(SELECT w_end FROM win),p_building_ids) x
      JOIN allowed a ON a.id=x.building_id$new$;
  IF strpos(body,replacement)=0 THEN
    fragment:=$old$UNION ALL SELECT * FROM no_item$old$;
    IF strpos(body,fragment)=0 THEN RAISE EXCEPTION 'Sai phiên bản fa_accrual_allocations #122'; END IF;
    body:=replace(body,fragment,replacement);
  END IF;
  EXECUTE body;
END $edit$;

DO $edit$
DECLARE body text:=pg_get_functiondef('app_private.ie_profit_period_locked_month_v1'::regproc); fragment text; replacement text;
BEGIN
  replacement:=$new$v_hd := coalesce(p_row.profit_recognition_month,app_private.ie_invoice_month_v1(p_row.invoice_id));$new$;
  IF strpos(body,replacement)=0 THEN
    fragment:=$old$v_hd := app_private.ie_invoice_month_v1(p_row.invoice_id);$old$;
    IF strpos(body,fragment)=0 THEN RAISE EXCEPTION 'Sai phiên bản ie_profit_period_locked_month_v1 #26'; END IF;
    body:=replace(body,fragment,replacement);
  END IF;
  EXECUTE body;
END $edit$;

DO $edit$
DECLARE body text:=pg_get_functiondef('app_private.assert_period_open_for_edit_v1'::regproc); fragment text; replacement text;
BEGIN
  replacement:=$new$PERFORM app_private.assert_profit_month_open_v2(v_row.building_id, v_row.voucher_date, p_action);
  IF v_row.profit_recognition_month IS NOT NULL THEN
    PERFORM app_private.assert_profit_month_open_v2(v_row.building_id,v_row.profit_recognition_month,p_action);
  END IF;
  IF EXISTS (SELECT FROM app_private.profit_parts x WHERE x.voucher_id=p_voucher
    AND app_private.profit_month_locked_v1(x.building_id,x.period_month)) THEN
    RAISE EXCEPTION '[PROFIT_LOCKED] Có phần phân bổ đã chốt.' USING ERRCODE='P0001';
  END IF;$new$;
  IF strpos(body,replacement)=0 THEN
    fragment:=$old$PERFORM app_private.assert_profit_month_open_v2(v_row.building_id, v_row.voucher_date, p_action);$old$;
    IF strpos(body,fragment)=0 THEN RAISE EXCEPTION 'Sai phiên bản assert_period_open_for_edit_v1 #62'; END IF;
    body:=replace(body,fragment,replacement);
  END IF;
  EXECUTE body;
END $edit$;

DO $edit$
DECLARE body text:=pg_get_functiondef('app_private.guard_profit_month_lock_pending_v1'::regproc); fragment text; replacement text;
BEGIN
  replacement:=$new$AND ie.voucher_date < (date_trunc('month', NEW.period_month) + interval '1 month')::date)
         OR (ie.invoice_id IS NOT NULL AND coalesce(ie.profit_recognition_month,
           app_private.ie_invoice_month_v1(ie.invoice_id))=NEW.period_month)$new$;
  IF strpos(body,replacement)=0 THEN
    fragment:=$old$AND ie.voucher_date < (date_trunc('month', NEW.period_month) + interval '1 month')::date)$old$;
    IF strpos(body,fragment)=0 THEN RAISE EXCEPTION 'Sai phiên bản guard_profit_month_lock_pending_v1 #29'; END IF;
    body:=replace(body,fragment,replacement);
  END IF;
  EXECUTE body;
END $edit$;

DO $edit$
DECLARE body text:=pg_get_functiondef('app_private.profit_preview_before_house_pool_v1'::regproc); fragment text; replacement text;
BEGIN
  replacement:=$new$LOCK TABLE public.income_expense_items,
      app_private.contract_receipts, app_private.profit_parts, public.customer_credit_applications,
      public.invoice_payment_allocations,public.invoice_payment_collections,$new$;
  IF strpos(body,replacement)=0 THEN
    fragment:=$old$LOCK TABLE public.income_expense_items,$old$;
    IF strpos(body,fragment)=0 THEN RAISE EXCEPTION 'Sai phiên bản profit_preview_before_house_pool_v1 #39'; END IF;
    body:=replace(body,fragment,replacement);
  END IF;
  EXECUTE body;
END $edit$;

DO $edit$
DECLARE body text:=pg_get_functiondef('public.record_invoice_collection_v5'::regproc); fragment text; replacement text;
BEGIN
  replacement:=$new$AND NOT voucher.has_profit_parts
    AND (voucher.payment_id IS NULL OR source_payment.reversed_at IS NULL);
  SELECT v_revenue_covered + coalesce(sum(d.amount),0) INTO v_revenue_covered
    FROM app_private.settlement_debts d JOIN public.payments q ON q.id=d.payment_id
    WHERE d.invoice_id=p_invoice_id AND q.invoice_id=p_invoice_id AND q.reversed_at IS NULL
      AND q.payment_method='CT' AND q.amount=d.amount;$new$;
  IF strpos(body,replacement)=0 THEN
    fragment:=$old$AND (voucher.payment_id IS NULL OR source_payment.reversed_at IS NULL);$old$;
    IF strpos(body,fragment)=0 THEN RAISE EXCEPTION 'Sai phiên bản record_invoice_collection_v5 #407'; END IF;
    body:=replace(body,fragment,replacement);
  END IF;
  EXECUTE body;
END $edit$;

-- Hồ sơ chưa ghi sổ. Chỉ chủ kỳ được duyệt sau khi mở kỳ thực nhận, hoặc bác kèm lý do.
CREATE OR REPLACE FUNCTION public.contract_receipt_queue_v1(p_building uuid)
RETURNS TABLE(review_id uuid,received_on date,gross numeric,bank_ref text,room_name text,
  invoice_number text,can_decide boolean,evidence text,notes text,is_collector boolean,reviewed boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT r.id,r.received_on,r.gross,r.bank_ref,rm.name::text,i.invoice_number::text,
    public.authorize_v2('shareholder_profit.lock',r.organization_id,'ORGANIZATION',NULL),
    r.review_request->>'image',r.review_request->>'notes',r.actor_id=auth.uid(),r.review_owner IS NOT NULL
    FROM app_private.contract_receipts r
    JOIN public.invoices i ON i.id=(r.review_request->>'invoice')::uuid
    LEFT JOIN public.rooms rm ON rm.id=i.room_id
    WHERE r.review_building=p_building AND r.review_request IS NOT NULL AND r.decided_at IS NULL
      AND public.can_access_building(p_building)
      AND (r.actor_id=auth.uid() OR public.authorize_v2('shareholder_profit.lock',r.organization_id,'ORGANIZATION',NULL))
    ORDER BY r.received_on,r.id
$$;
CREATE OR REPLACE FUNCTION public.contract_receipt_decide_v1(p_review uuid,p_post boolean,p_reason text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE r app_private.contract_receipts; q jsonb; decision_time timestamptz:=clock_timestamp();
  actor uuid:=auth.uid(); manager boolean;
BEGIN
  SELECT * INTO r FROM app_private.contract_receipts WHERE id=p_review AND review_request IS NOT NULL;
  IF r.id IS NULL OR actor IS NULL OR public.can_access_building(r.review_building) IS NOT TRUE THEN
    RAISE EXCEPTION 'Không truy cập được hồ sơ.' USING ERRCODE='42501';
  END IF;
  PERFORM 1 FROM public.contracts WHERE id=r.contract_id FOR UPDATE;
  SELECT * INTO STRICT r FROM app_private.contract_receipts WHERE id=p_review FOR UPDATE;
  manager:=public.authorize_v2('shareholder_profit.lock',r.organization_id,'ORGANIZATION',NULL) IS TRUE;
  IF NOT manager AND NOT (actor=r.actor_id AND r.review_owner IS NOT NULL AND p_post IS TRUE) THEN
    RAISE EXCEPTION 'Cần quyền chốt kỳ hoặc xác nhận của người thu sau khi được duyệt.' USING ERRCODE='42501';
  END IF;
  IF r.decided_at IS NOT NULL OR p_post IS NULL OR coalesce(length(btrim(p_reason)),0) NOT BETWEEN 8 AND 1000 THEN
    RAISE EXCEPTION 'Hồ sơ đã xử lý hoặc thiếu lý do 8–1000 ký tự.' USING ERRCODE='PT409';
  END IF;
  IF NOT p_post THEN
    UPDATE app_private.contract_receipts SET decision=btrim(p_reason),review_owner=actor,
      decided_at=decision_time,reversed_at=decision_time WHERE id=r.id;
    RETURN jsonb_build_object('dismissed',true);
  END IF;
  PERFORM app_private.assert_profit_month_open_v2(r.review_building,r.received_on,'ghi nhận phiếu sau đối chiếu');
  IF r.review_owner IS NULL THEN
    UPDATE app_private.contract_receipts SET decision=btrim(p_reason),review_owner=actor,
      review_request=review_request||jsonb_build_object('reviewed_at',decision_time) WHERE id=r.id;
  END IF;
  IF actor<>r.actor_id THEN
    RETURN jsonb_build_object('awaiting_collector',true);
  END IF;
  UPDATE app_private.contract_receipts SET decided_at=decision_time,approved_xid=pg_current_xact_id(),
    review_request=review_request||jsonb_build_object('collector_confirmation',btrim(p_reason)) WHERE id=r.id;
  q:=r.review_request;
  RETURN public.record_invoice_collection_v5((q->>'invoice')::uuid,r.received_on,q->'tenders',q->>'action',
    (q->>'rounding')::boolean,q->>'notes',q->>'image',(q->>'expected')::numeric,'review-'||r.id);
END $$;
REVOKE ALL ON FUNCTION public.contract_receipt_queue_v1(uuid), public.contract_receipt_decide_v1(uuid,boolean,text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.contract_receipt_queue_v1(uuid), public.contract_receipt_decide_v1(uuid,boolean,text)
  TO authenticated;

DO $edit$
DECLARE body text:=pg_get_functiondef('app_private.guard_profit_month_lock_pending_v1'::regproc); fragment text; replacement text;
BEGIN
  replacement:=$new$IF EXISTS (SELECT FROM app_private.contract_receipts r WHERE r.review_building=NEW.building_id
    AND NEW.period_month=ANY(r.review_months) AND r.decided_at IS NULL) THEN
    RAISE EXCEPTION 'Còn giao dịch chờ đối chiếu ở Thu tiền. Xử lý trước khi chốt.' USING ERRCODE='PT409';
  END IF;
  IF EXISTS (
    SELECT FROM app_private.contract_receipts r JOIN app_private.receipt_parts xp ON xp.receipt_id=r.id
    JOIN public.invoice_payment_collections c ON c.id=xp.collection_id
    JOIN public.invoices i ON i.id=c.invoice_id
    LEFT JOIN LATERAL (
      SELECT sum(a.amount) AS allocated,bool_or(v.profit_recognition_month=NEW.period_month) AS touches,
        bool_or(v.id IS NULL OR v.deleted_at IS NOT NULL OR v.approval_status<>'APPROVED'
          OR v.profit_recognition_month IS NULL OR v.building_id<>i.building_id
          OR v.payment_collection_id IS DISTINCT FROM c.id OR it.accounting_class IS DISTINCT FROM a.accounting_class
          OR it.amount IS DISTINCT FROM a.amount) AS broken
      FROM public.invoice_payment_allocations a LEFT JOIN public.income_expenses v ON v.id=a.voucher_id
      LEFT JOIN public.income_expense_items it ON it.id=a.income_expense_item_id AND it.income_expense_id=v.id
      WHERE a.collection_id=c.id
    ) d ON true
    WHERE i.building_id=NEW.building_id AND
      (d.touches OR date_trunc('month',r.received_on)::date=NEW.period_month
        OR app_private.ie_invoice_month_v1(i.id)=NEW.period_month)
      AND ((c.status='ACTIVE') IS DISTINCT FROM (r.reversed_at IS NULL)
        OR (r.reversed_at IS NULL AND (d.broken OR d.allocated IS DISTINCT FROM c.retained_amount
          OR c.gross_amount<>c.retained_amount+c.change_amount
          OR r.gross IS DISTINCT FROM (SELECT sum(cc.gross_amount) FROM app_private.receipt_parts rp
            JOIN public.invoice_payment_collections cc ON cc.id=rp.collection_id WHERE rp.receipt_id=r.id))))
  ) THEN
    RAISE EXCEPTION 'Phân bổ lần thu lệch phiếu, dòng tiền hoặc trạng thái huỷ. Đối chiếu trước khi chốt.' USING ERRCODE='PT409';
  END IF;
  SELECT count(*),$new$;
  IF strpos(body,replacement)=0 THEN
    fragment:=$old$SELECT count(*),$old$;
    IF strpos(body,fragment)=0 THEN RAISE EXCEPTION 'Sai phiên bản guard_profit_month_lock_pending_v1 #19'; END IF;
    body:=replace(body,fragment,replacement);
  END IF;
  EXECUTE body;
END $edit$;

DO $edit$
DECLARE body text:=pg_get_functiondef('app_private.profit_preview_before_house_pool_v1'::regproc); fragment text; replacement text;
BEGIN
  replacement:=$new$'accrual_lines', l.value,
        'receipt_sources', (SELECT coalesce(jsonb_agg(s.doc ORDER BY s.doc::text),'[]'::jsonb)
          FROM (
            SELECT jsonb_build_array(v.building_id,v.id,v.profit_recognition_month,a.id,a.amount,
              a.accounting_class,c.id,c.status,v.approval_status,v.deleted_at) AS doc
            FROM public.income_expenses v JOIN public.invoice_payment_allocations a ON v.id=a.voucher_id
            JOIN public.invoice_payment_collections c ON c.id=a.collection_id
            WHERE v.building_id=ANY(p_building_ids) AND v.profit_recognition_month=p_period_month
            UNION ALL
            SELECT jsonb_build_array(x.building_id,x.id,x.invoice_id,x.voucher_id,x.application_id,
              x.period_month,x.amount,ca.reversed_at,v.approval_status,v.deleted_at)
            FROM app_private.profit_parts x JOIN public.income_expenses v ON v.id=x.voucher_id
            LEFT JOIN public.customer_credit_applications ca ON ca.id=x.application_id
            WHERE x.building_id=ANY(p_building_ids) AND x.period_month=p_period_month
            UNION ALL
            SELECT jsonb_build_array(v.building_id,v.id,v.shareholder_id,v.profit_manager_id,v.total_amount)
            FROM public.income_expenses v WHERE v.building_id=ANY(p_building_ids)
              AND v.voucher_date BETWEEN p_period_month AND v_period_end AND v.type='EXPENSE'
              AND (v.shareholder_id IS NOT NULL OR v.profit_manager_id IS NOT NULL)
              AND v.approval_status='APPROVED' AND v.deleted_at IS NULL
          ) s),$new$;
  IF strpos(body,replacement)=0 THEN
    fragment:=$old$'accrual_lines', l.value,$old$;
    IF strpos(body,fragment)=0 THEN RAISE EXCEPTION 'Sai phiên bản profit_preview_before_house_pool_v1 #492'; END IF;
    body:=replace(body,fragment,replacement);
  END IF;
  EXECUTE body;
END $edit$;

DO $edit$
DECLARE body text:=pg_get_functiondef('public._profit_write_close_v2_base'::regproc); fragment text; replacement text;
BEGIN
  replacement:=$new$'source_captured_at', v_preview->'source_captured_at',
      'receipt_sources', (SELECT coalesce(jsonb_agg(x),'[]'::jsonb)
        FROM jsonb_array_elements(v_preview->'source_snapshot'->'receipt_sources') x
        WHERE x->>0=v_building_id::text),$new$;
  IF strpos(body,replacement)=0 THEN
    fragment:=$old$'source_captured_at', v_preview->'source_captured_at',$old$;
    IF strpos(body,fragment)=0 THEN RAISE EXCEPTION 'Sai phiên bản _profit_write_close_v2_base #509'; END IF;
    body:=replace(body,fragment,replacement);
  END IF;
  EXECUTE body;
END $edit$;

-- So theo ID của phiên bản chốt gần nhất, kể cả khi đã mở khoá hoặc đặt lại.
CREATE OR REPLACE FUNCTION app_private.profit_changes_v1(doc jsonb) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  WITH pairs AS (
    SELECT b->>'building_id' AS bid,b,r.source_snapshot AS old_sources,
      r.shareholder_allocations AS old_shares,r.manager_allocations AS old_managers
    FROM jsonb_array_elements(doc->'buildings') b
    CROSS JOIN LATERAL (SELECT * FROM public.profit_close_revisions z
      WHERE z.building_id=(b->>'building_id')::uuid AND z.organization_id=(doc->>'organization_id')::uuid
      AND z.period_month=(doc->>'period_month')::date AND z.operation IN ('CLOSE','RECLOSE')
      ORDER BY z.revision_number DESC LIMIT 1) r
  ), raw AS (
    SELECT bid,src.previous,t.kind,coalesce(x->>'voucher_id',x->>'shareholder_id',x->>'manager_id') AS ref,
      coalesce(x->>'shareholder_name',x->>'manager_name',x->>'type_name',x->>'side') AS caption,
      (x->>'amount')::numeric AS value
    FROM pairs CROSS JOIN LATERAL (VALUES
      (true,old_sources->'accrual_lines',old_shares,old_managers),
      (false,doc->'source_snapshot'->'accrual_lines',b->'shareholder_allocations',b->'manager_allocations')
    ) src(previous,items,shares,managers)
    CROSS JOIN LATERAL (VALUES ('Cổ đông',shares),('Quản lý',managers),('Phiếu',items)) t(kind,items_json)
    CROSS JOIN LATERAL jsonb_array_elements(t.items_json) x
    WHERE kind<>'Phiếu' OR x->>'building_id'=bid
  ), diffs AS (
    SELECT bid,kind,ref,max(caption) AS caption,coalesce(sum(value) FILTER(WHERE previous),0) AS prior,
      coalesce(sum(value) FILTER(WHERE NOT previous),0) AS current_value FROM raw GROUP BY bid,kind,ref
  ), combined AS (
    SELECT * FROM diffs WHERE prior<>current_value
    UNION ALL
    SELECT bid,'Chi trong tháng',v.id::text,v.code,0,v.total_amount
    FROM pairs JOIN public.income_expenses v ON v.building_id=bid::uuid
    WHERE v.type='EXPENSE' AND (v.shareholder_id IS NOT NULL OR v.profit_manager_id IS NOT NULL)
      AND v.deleted_at IS NULL AND v.approval_status='APPROVED'
      AND date_trunc('month',v.voucher_date)::date=(doc->>'period_month')::date
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object('building_id',bid,'kind',kind,'ref',ref,
    'caption',coalesce(nullif(caption,''),kind),'prior',prior,'current_value',current_value)
    ORDER BY bid,kind,ref),'[]'::jsonb) FROM combined
$$;
REVOKE ALL ON FUNCTION app_private.profit_changes_v1(jsonb) FROM PUBLIC,anon,authenticated;

DO $edit$
DECLARE body text:=pg_get_functiondef('public.profit_close_preview_v2'::regproc); fragment text; replacement text;
BEGIN
  replacement:=$new$v_preview:=public._profit_enrich_unallocated_v3(v_preview, p_adjustments);
  RETURN v_preview||jsonb_build_object('changes',app_private.profit_changes_v1(v_preview));$new$;
  IF strpos(body,replacement)=0 THEN
    fragment:=$old$RETURN public._profit_enrich_unallocated_v3(v_preview, p_adjustments);$old$;
    IF strpos(body,fragment)=0 THEN RAISE EXCEPTION 'Sai phiên bản profit_close_preview_v2 #52'; END IF;
    body:=replace(body,fragment,replacement);
  END IF;
  EXECUTE body;
END $edit$;

-- Không được đảo một chân thanh lý rồi để nguyên phần CT hoặc mở lại hợp đồng còn bút toán.
CREATE TABLE IF NOT EXISTS app_private.termination_files (
  termination_id uuid PRIMARY KEY, contract_id uuid NOT NULL, voucher_ids uuid[] NOT NULL, created_at timestamptz NOT NULL
);
REVOKE ALL ON app_private.termination_files FROM PUBLIC,anon,authenticated;
CREATE INDEX IF NOT EXISTS termination_files_contract ON app_private.termination_files(contract_id);
CREATE OR REPLACE FUNCTION app_private.bind_termination_file_v1() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  INSERT INTO app_private.termination_files
    SELECT NEW.id,NEW.contract_id,coalesce(array_agg(v.id ORDER BY v.id),'{}'),clock_timestamp()
    FROM public.income_expenses v WHERE v.contract_id=NEW.contract_id AND v.system_source LIKE 'termination.%'
      AND v.xmin=pg_current_xact_id()::xid;
  RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER bind_termination_file AFTER INSERT ON public.contract_terminations
  FOR EACH ROW WHEN (NEW.status='COMPLETED') EXECUTE FUNCTION app_private.bind_termination_file_v1();

CREATE OR REPLACE FUNCTION app_private.guard_termination_file_v1() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  IF TG_TABLE_NAME='contracts' THEN
    IF NOT EXISTS (SELECT FROM app_private.termination_files WHERE contract_id=OLD.id) THEN RETURN NEW; END IF;
  ELSIF TG_TABLE_NAME='payments' THEN
    IF NOT EXISTS (SELECT FROM app_private.settlement_debts WHERE payment_id=OLD.id) THEN RETURN coalesce(NEW,OLD); END IF;
  ELSE
    IF NOT EXISTS (SELECT FROM app_private.termination_files f WHERE f.contract_id=OLD.contract_id
        AND OLD.id=ANY(f.voucher_ids)) THEN RETURN coalesce(NEW,OLD); END IF;
  END IF;
  RAISE EXCEPTION 'Phải đối chiếu và đảo toàn bộ hồ sơ thanh lý trước khi thay đổi.' USING ERRCODE='PT409';
END $$;
CREATE OR REPLACE TRIGGER guard_termination_contract BEFORE UPDATE OF status ON public.contracts
  FOR EACH ROW WHEN (OLD.status='TERMINATED' AND NEW.status<>'TERMINATED')
  EXECUTE FUNCTION app_private.guard_termination_file_v1();
CREATE OR REPLACE TRIGGER guard_termination_payment BEFORE UPDATE OF reversed_at,amount,invoice_id OR DELETE ON public.payments
  FOR EACH ROW WHEN (OLD.payment_method='CT') EXECUTE FUNCTION app_private.guard_termination_file_v1();
CREATE OR REPLACE TRIGGER guard_termination_voucher BEFORE UPDATE ON public.income_expenses
  FOR EACH ROW WHEN (OLD.system_source LIKE 'termination.%' AND OLD.system_source NOT LIKE 'termination.forfeit_%'
    AND (OLD.deleted_at IS DISTINCT FROM NEW.deleted_at OR OLD.total_amount IS DISTINCT FROM NEW.total_amount
      OR OLD.approval_status='APPROVED' AND NEW.approval_status<>'APPROVED'))
  EXECUTE FUNCTION app_private.guard_termination_file_v1();
REVOKE ALL ON FUNCTION app_private.bind_termination_file_v1(),app_private.guard_termination_file_v1()
  FROM PUBLIC,anon,authenticated;

-- Cùng một bản xem trước cho Thu chi và Thu tiền. Chỉ trả số liệu cho người có thể đảo lần thu.
CREATE OR REPLACE FUNCTION public.receipt_undo_preview_v1(p_collection uuid,p_voucher uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE target uuid:=p_collection; group_id uuid; preview jsonb;
BEGIN
  IF (p_collection IS NULL)=(p_voucher IS NULL) OR auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Chọn một lần thu hoặc một phiếu thu.' USING ERRCODE='22023';
  END IF;
  IF p_voucher IS NOT NULL THEN
    SELECT v.payment_collection_id INTO target FROM public.income_expenses v WHERE v.id=p_voucher
      AND EXISTS (SELECT FROM public.can_cancel_income_voucher_v1(ARRAY[v.id]) e WHERE e.eligible AND e.mode='COLLECTION');
  END IF;
  IF target IS NULL OR NOT EXISTS (SELECT FROM public.can_reverse_collection_v1(ARRAY[target]) e
      WHERE e.collection_id=target AND e.mode='IN_PLACE_CANCEL') THEN
    RAISE EXCEPTION 'Chưa xác minh được quyền huỷ hoặc trạng thái lần thu.' USING ERRCODE='42501';
  END IF;
  SELECT receipt_id INTO group_id FROM app_private.receipt_parts WHERE collection_id=target;
  SELECT jsonb_build_object('retained',sum(c.retained_amount),'invoices',jsonb_agg(
    jsonb_build_object('id',i.id,'number',coalesce(i.invoice_number::text,i.billing_month::text),
       'month',i.billing_month,'applied',c.applied_amount,'credit',c.credit_amount,'rounding',c.rounding_amount)
    ORDER BY x.seq))
  INTO preview FROM public.invoice_payment_collections c
    JOIN public.invoices i ON i.id=c.invoice_id AND i.organization_id=c.organization_id
    LEFT JOIN app_private.receipt_parts x ON x.collection_id=c.id
    WHERE (c.id=target OR x.receipt_id=group_id) AND c.status='ACTIVE'
      AND EXISTS (SELECT FROM public.can_reverse_collection_v1(ARRAY[c.id]) e WHERE e.mode='IN_PLACE_CANCEL');
  IF jsonb_array_length(preview->'invoices') IS DISTINCT FROM
    (SELECT greatest(count(*),1)::int FROM app_private.receipt_parts WHERE receipt_id=group_id) THEN
    RAISE EXCEPTION 'Thiếu dữ liệu các hoá đơn trong lần thu. Tải lại trước khi huỷ.' USING ERRCODE='PT409';
  END IF;
  RETURN preview;
END $$;
REVOKE ALL ON FUNCTION public.receipt_undo_preview_v1(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.receipt_undo_preview_v1(uuid,uuid) TO authenticated;


DO $permissions$
DECLARE f regprocedure;
BEGIN
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='app_private' AND p.proname=ANY(ARRAY[
      'guard_invoice_debt_v1','reopen_invoice_sources_v1','check_contract_debt_v1','slice_tenders_v1',
      'collect_contract_v1','receipt_block_v1','mark_profit_close_v1','recognition_month_v1',
      'stamp_invoice_month_v1','assign_profit_parts_v1','credit_profit_v1','credit_recognition_v1'])
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated',f);
  END LOOP;
END $permissions$;
NOTIFY pgrst, 'reload schema';
