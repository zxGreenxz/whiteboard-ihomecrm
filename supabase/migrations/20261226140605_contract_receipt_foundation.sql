-- Thu nợ trên hoá đơn gốc theo từng hợp đồng. Công tắc mặc định tắt.
INSERT INTO app_private.server_feature_flags(feature_key,domain,risk_class,mode,reason)
VALUES('thu_tien.no_o_to_cu.v1','invoice','MONEY','OFF','Thu theo hợp đồng, giữ nợ ở hoá đơn gốc')
ON CONFLICT (feature_key) DO NOTHING;

CREATE OR REPLACE FUNCTION app_private.collect_by_contract_enabled_v1(p_org uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,app_private AS $flag$
  SELECT p_org IS NOT NULL AND coalesce(
    app_private.evaluate_feature_route('thu_tien.no_o_to_cu.v1',p_org)='CANONICAL',false)
$flag$;

CREATE OR REPLACE FUNCTION public.get_contract_collection_flags_v1()
RETURNS TABLE(organization_id uuid, enabled boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,app_private,public AS $public$
  SELECT m.organization_id,app_private.collect_by_contract_enabled_v1(m.organization_id)
    FROM public.organization_memberships m WHERE m.user_id=auth.uid() AND m.status='ACTIVE'
$public$;
REVOKE ALL ON FUNCTION public.get_contract_collection_flags_v1() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.get_contract_collection_flags_v1() TO authenticated;

-- V5 trừ tiền phòng trước, cọc sau, cuối cùng mới tới các dòng ngoài kết quả kinh doanh.
CREATE OR REPLACE FUNCTION app_private.invoice_deposit_outstanding_v1(p_id uuid,p_remaining numeric)
RETURNS numeric LANGUAGE sql STABLE SET search_path=pg_catalog AS $deposit$
  WITH items AS (
    SELECT coalesce(sum(t.amount) FILTER (WHERE t.accounting_class='DEPOSIT'
         OR (t.type='OTHER' AND lower(btrim(t.description))='tiền cọc')),0) dep,
           coalesce(sum(t.amount) FILTER (WHERE t.accounting_class='NON_PNL'),0) internal
      FROM public.invoice_items t WHERE t.invoice_id=p_id
  ), sources AS (
    SELECT coalesce(sum((s->>'amount')::numeric),0) dep
      FROM public.invoices i CROSS JOIN LATERAL jsonb_array_elements(
      CASE WHEN jsonb_typeof(i.previous_debt_sources)='array' THEN i.previous_debt_sources ELSE '[]'::jsonb END) s
     WHERE i.id=p_id AND s->>'type'='deposit'
  )
  SELECT greatest(0,least(items.dep+sources.dep,p_remaining-items.internal)) FROM items,sources
$deposit$;

-- Đọc đủ các tờ một lần. Chỉ thu phần còn lại trên tờ đang gánh nợ.
CREATE OR REPLACE FUNCTION app_private.contract_collectible_v1(p_org uuid,p_contract uuid)
RETURNS TABLE(invoice_id uuid,building_id uuid,billing_month text,created_at timestamptz,
              total_amount numeric,paid_amount numeric,outstanding numeric,deposit_remaining numeric)
LANGUAGE sql STABLE SET search_path=pg_catalog AS $debts$
  WITH eligible AS MATERIALIZED (
    SELECT i.id,i.building_id,i.billing_month,i.created_at,i.total_amount,coalesce(i.paid_amount,0) paid
      FROM public.invoices i
     WHERE i.organization_id=p_org AND i.contract_id=p_contract AND i.deleted_at IS NULL
       AND i.status IN ('APPROVED','OVERDUE','PARTIAL_PAID') AND i.total_amount>0
       AND NOT EXISTS (SELECT FROM app_private.invoice_loss_requests l
         WHERE l.organization_id=i.organization_id AND l.invoice_id=i.id AND l.status='APPROVED')
  )
  SELECT i.id,i.building_id,i.billing_month,i.created_at,i.total_amount,i.paid,x.effective_outstanding_at_carrier,
         app_private.invoice_deposit_outstanding_v1(i.id,x.effective_outstanding_at_carrier)
    FROM eligible i
    JOIN public.invoice_effective_outstanding_v1(ARRAY(SELECT q.id FROM eligible q)) x ON x.invoice_id=i.id
   WHERE x.effective_outstanding_at_carrier>0
   ORDER BY i.billing_month,i.created_at,i.id
$debts$;

-- Giữ nguồn cũ khi chỉ sửa nội dung. Phép gỡ nợ được bớt nguồn và giảm nợ.
CREATE OR REPLACE FUNCTION app_private.guard_invoice_debt_v1() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $guard$
DECLARE prev numeric:=0; sources jsonb:='[]';
BEGIN
  IF NOT app_private.collect_by_contract_enabled_v1(NEW.organization_id) THEN RETURN NEW; END IF;
  IF TG_OP='UPDATE' THEN
    prev:=coalesce(OLD.previous_debt,0);
    sources:=coalesce(OLD.previous_debt_sources,'[]'::jsonb);
  END IF;
  IF coalesce(NEW.previous_debt,0)>prev OR EXISTS(
    SELECT FROM jsonb_array_elements(NEW.previous_debt_sources) n WHERE NOT EXISTS (
      SELECT FROM jsonb_array_elements(sources) o
       WHERE n->>'type'=o->>'type' AND n->>'id'=o->>'id'
    )
  ) THEN
    RAISE EXCEPTION 'Trang đang mở là bản cũ. Tải lại trang rồi lập lại hoá đơn.'
      USING ERRCODE='PT409', HINT='job_rule:invoice_old_debt';
  END IF;
  RETURN NEW;
END
$guard$;
DROP TRIGGER IF EXISTS guard_invoice_debt ON public.invoices;
CREATE TRIGGER guard_invoice_debt BEFORE INSERT OR UPDATE OF previous_debt,previous_debt_sources
  ON public.invoices FOR EACH ROW EXECUTE FUNCTION app_private.guard_invoice_debt_v1();

-- Trang thu, hoá đơn, bản in và bot dùng cùng danh sách, lấy trọn một lô hợp đồng.
-- Kế hoạch hiện có chạy bằng quyền người gọi. Không mở quyền đọc schema nội bộ.
CREATE OR REPLACE FUNCTION public.contract_collection_debts_v1(p_contract_ids uuid[])
RETURNS TABLE(contract_id uuid,invoice_id uuid,billing_month text,total_amount numeric,paid_amount numeric,
              outstanding numeric,deposit_remaining numeric)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $plan$
  WITH allowed AS MATERIALIZED (
    SELECT c.id,c.organization_id FROM public.contracts c
      WHERE c.id=ANY(p_contract_ids) AND auth.uid() IS NOT NULL
        AND app_private.collect_by_contract_enabled_v1(c.organization_id)
        AND EXISTS (SELECT FROM public.organization_memberships m WHERE m.user_id=auth.uid()
                    AND m.organization_id=c.organization_id AND m.status='ACTIVE')
  )
  SELECT c.id,d.invoice_id,d.billing_month,d.total_amount,d.paid_amount,d.outstanding,d.deposit_remaining
    FROM allowed c CROSS JOIN LATERAL app_private.contract_collectible_v1(c.organization_id,c.id) d
   WHERE public.can_do_on_building('thu_tien','view',d.building_id)
      OR public.can_do_on_building('invoices','view',d.building_id)
   ORDER BY c.id,d.billing_month,d.created_at,d.invoice_id
$plan$;
REVOKE ALL ON FUNCTION public.contract_collection_debts_v1(uuid[]) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.contract_collection_debts_v1(uuid[]) TO authenticated;

CREATE TABLE IF NOT EXISTS app_private.contract_receipts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL, contract_id uuid NOT NULL, actor_id uuid NOT NULL,
  request_key text NOT NULL, request_hash text NOT NULL, received_on date NOT NULL,
  gross numeric NOT NULL CHECK (gross > 0), bank_ref text,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  writing_xid xid8, reversing_xid xid8, result jsonb, reversed_at timestamptz,
  UNIQUE (organization_id, actor_id, request_key)
);
CREATE UNIQUE INDEX IF NOT EXISTS contract_receipt_reference ON app_private.contract_receipts(organization_id,bank_ref)
  WHERE bank_ref IS NOT NULL AND reversed_at IS NULL;
CREATE INDEX IF NOT EXISTS contract_receipt_duplicate ON app_private.contract_receipts(contract_id,received_on,gross)
  WHERE reversed_at IS NULL;
CREATE INDEX IF NOT EXISTS contract_receipt_latest ON app_private.contract_receipts(contract_id,created_at)
  WHERE reversed_at IS NULL;
CREATE TABLE IF NOT EXISTS app_private.receipt_parts (
  collection_id uuid PRIMARY KEY REFERENCES public.invoice_payment_collections(id),
  receipt_id uuid NOT NULL REFERENCES app_private.contract_receipts(id),
  seq int NOT NULL, UNIQUE(receipt_id,seq)
);
REVOKE ALL ON app_private.contract_receipts, app_private.receipt_parts FROM PUBLIC, anon, authenticated;
ALTER TABLE app_private.contract_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_private.receipt_parts ENABLE ROW LEVEL SECURITY;

-- Thử lại sau mất mạng phải tra bằng tờ đã bấm, kể cả khi toàn bộ tiền vào tháng trước.
CREATE OR REPLACE FUNCTION app_private.contract_payment_duplicate_v1(
  p_org uuid,p_contract uuid,p_day date,p_gross numeric)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog AS $duplicate$
  SELECT EXISTS (SELECT FROM app_private.contract_receipts r WHERE r.organization_id=p_org AND r.contract_id=p_contract
          AND r.received_on=p_day AND r.gross=p_gross AND r.reversed_at IS NULL)
      OR EXISTS (SELECT FROM public.invoice_payment_collections c WHERE c.organization_id=p_org AND c.contract_id=p_contract
          AND c.collection_date=p_day AND c.gross_amount=p_gross AND c.status='ACTIVE'
          AND NOT EXISTS (SELECT FROM app_private.receipt_parts x WHERE x.collection_id=c.id))
$duplicate$;
REVOKE ALL ON FUNCTION app_private.contract_payment_duplicate_v1(uuid,uuid,date,numeric) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.contract_receipt_status_v1(
  p_invoice_id uuid,p_request_key text DEFAULT NULL,p_day date DEFAULT NULL,p_amount numeric DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $status$
DECLARE i public.invoices; a uuid:=auth.uid();
BEGIN
  SELECT * INTO i FROM public.invoices WHERE id=p_invoice_id AND deleted_at IS NULL;
  IF NOT FOUND OR i.contract_id IS NULL OR a IS NULL OR NOT EXISTS (
      SELECT FROM public.organization_memberships m WHERE m.organization_id=i.organization_id AND m.user_id=a AND m.status='ACTIVE'
    ) OR NOT coalesce(public.can_do_on_building('thu_tien','collect',i.building_id),false) THEN RETURN NULL; END IF;
  IF p_request_key IS NOT NULL THEN
    RETURN (SELECT jsonb_build_object('id',r.result->'collection_id','invoice_id',i.id,'organization_id',i.organization_id,
      'actor_id',a,'idempotency_key',p_request_key,'applied_amount',r.result->'applied_amount',
      'receipt_id',r.id,'parts',(
        SELECT jsonb_agg(jsonb_build_object(
          'invoice_id',p->'invoice_id','collection_id',p->'collection_id',
          'amount',(p->>'gross_amount')::numeric-(p->>'change_amount')::numeric,
          'voucher_ids',coalesce((
            SELECT jsonb_agg(t.voucher_id ORDER BY t.line_index)
            FROM public.invoice_payment_tenders t
            WHERE t.organization_id=r.organization_id AND t.collection_id=(p->>'collection_id')::uuid
              AND t.voucher_id IS NOT NULL
          ),'[]'::jsonb)
        ) ORDER BY seq)
        FROM jsonb_array_elements(r.result->'parts') WITH ORDINALITY x(p,seq)
      ),
      'status',CASE WHEN r.reversed_at IS NULL THEN 'ACTIVE' ELSE 'REVERSED' END)
      FROM app_private.contract_receipts r WHERE r.contract_id=i.contract_id AND r.organization_id=i.organization_id
        AND r.actor_id=a AND r.request_key=p_request_key AND r.result->>'invoice_id'=i.id::text);
  END IF;
  RETURN jsonb_build_object('duplicate',app_private.contract_payment_duplicate_v1(i.organization_id,i.contract_id,p_day,p_amount));
END
$status$;
REVOKE ALL ON FUNCTION public.contract_receipt_status_v1(uuid,text,date,numeric) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.contract_receipt_status_v1(uuid,text,date,numeric) TO authenticated;

-- Khi bỏ tất toán hoặc khôi phục, chạy lại hàm dẫn xuất cho chính các nguồn cũ.
CREATE OR REPLACE FUNCTION app_private.reopen_invoice_sources_v1() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE src uuid;
BEGIN
  IF coalesce(OLD.previous_debt,0)<=0 THEN RETURN NEW; END IF;
  IF NOT app_private.collect_by_contract_enabled_v1(OLD.organization_id)
     AND NOT EXISTS (SELECT FROM app_private.contract_receipts r
       WHERE r.contract_id=OLD.contract_id AND r.organization_id=OLD.organization_id
         AND (r.reversing_xid=pg_current_xact_id_if_assigned() OR r.writing_xid=pg_current_xact_id_if_assigned())) THEN
    RETURN NEW;
  END IF;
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
  deposit_due numeric; valid_building boolean;
  seq int:=0; inv record; last_part boolean; total_gross numeric:=0; total_change numeric:=0;
BEGIN
  SELECT * INTO receipt FROM app_private.contract_receipts r
    WHERE r.organization_id=org AND r.actor_id=actor
      AND r.request_key=collect_contract_v1.request_key FOR UPDATE;
  IF FOUND THEN
    IF receipt.request_hash<>payload OR receipt.reversed_at IS NOT NULL OR receipt.result IS NULL THEN
      RAISE EXCEPTION 'Khoá thu đã dùng hoặc giao dịch đã huỷ.' USING ERRCODE='23505';
    END IF;
    RETURN receipt.result;
  END IF;
  -- V5 đã khoá hợp đồng. Kế hoạch gồm cả số dư trên tờ đang gánh nợ.
  SELECT jsonb_agg(jsonb_build_array(i.invoice_id,i.total_amount,i.paid_amount,i.outstanding)
            ORDER BY i.billing_month,i.created_at,i.invoice_id),
         sum(i.outstanding),sum(i.deposit_remaining),bool_and(i.building_id=anchor.building_id)
    INTO actual,due,deposit_due,valid_building FROM app_private.contract_collectible_v1(org,contract) i;
  IF actual IS NULL OR NOT coalesce(valid_building,false)
    OR anchor.status NOT IN ('APPROVED','PARTIAL_PAID','OVERDUE')
    OR anchor.total_amount<=coalesce(anchor.paid_amount,0)
    OR expected IS DISTINCT FROM coalesce(anchor.paid_amount,0)
    OR (plan IS NOT NULL AND plan IS DISTINCT FROM actual) THEN
    RAISE EXCEPTION 'Công nợ vừa đổi, tải lại.' USING ERRCODE='PT409', HINT='job_rule:contract_balance_changed';
  END IF;
  SELECT sum((t->>'gross_amount')::numeric),coalesce(sum((t->>'gross_amount')::numeric)
    FILTER(WHERE t->>'payment_method'='TM'),0),bool_or(t?'requested_change_amount'),
    coalesce(sum((t->>'requested_change_amount')::numeric),0)
    INTO gross,cash,explicit_change,change FROM jsonb_array_elements(tenders) t;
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
  IF plan IS NOT NULL AND app_private.contract_payment_duplicate_v1(org,contract,day_received,gross) THEN
    IF (tenders->0->'duplicate_confirmed') IS DISTINCT FROM 'true'::jsonb THEN
      RAISE EXCEPTION 'Trùng hợp đồng, ngày và số tiền. Xác minh giao dịch khác trước khi thu.'
        USING ERRCODE='PT409', HINT='job_rule:contract_payment_duplicate';
    END IF;
  END IF;
  INSERT INTO app_private.contract_receipts(organization_id,contract_id,actor_id,request_key,request_hash,
  received_on,gross,bank_ref,writing_xid)
  VALUES (org,contract,actor,request_key,payload,day_received,gross,bank,pg_current_xact_id()) RETURNING * INTO receipt;
  FOR inv IN SELECT x.value->>0 AS id,(x.value->>3)::numeric AS balance,
      (x.value->>2)::numeric AS paid FROM jsonb_array_elements(actual) WITH ORDINALITY x ORDER BY ordinality LOOP
    seq:=seq+1;
    last_part:=taken+inv.balance>=retained OR seq=jsonb_array_length(actual);
    net:=CASE WHEN last_part THEN retained-taken ELSE inv.balance END;
    child_args:=app_private.slice_tenders_v1(tenders,taken,taken+net,change,explicit_change);
    part_key:=CASE WHEN seq=1 THEN request_key ELSE 'part-'||receipt.id||'-'||seq END;
    child:=public.record_invoice_collection_v5(inv.id::uuid,day_received,child_args,action,
      rounding AND deposit_due=0 AND last_part AND seq=jsonb_array_length(actual),notes,image_url,inv.paid,part_key);
    INSERT INTO app_private.receipt_parts VALUES ((child->>'collection_id')::uuid,receipt.id,seq);
    total_gross:=total_gross+(child->>'gross_amount')::numeric;
    total_change:=total_change+(child->>'change_amount')::numeric;
    taken:=taken+(child->>'applied_amount')::numeric;
    parts:=parts||jsonb_build_array((child-'invoice'-'tenders')||jsonb_build_object(
      'billing_month',child->'invoice'->>'billing_month',
      'remaining_amount',greatest(0,inv.balance-(child->>'applied_amount')::numeric-(child->>'rounding_amount')::numeric)));
    methods:=methods||(child->'tenders');
    IF seq=1 THEN result:=child; END IF;
    EXIT WHEN last_part;
  END LOOP;
  IF taken IS DISTINCT FROM least(retained,due) OR total_gross IS DISTINCT FROM gross OR total_change IS DISTINCT FROM change
     OR (child->>'credit_amount')::numeric IS DISTINCT FROM greatest(retained-due,0) THEN
    RAISE EXCEPTION 'Tổng phân bổ không khớp lần thu.' USING ERRCODE='55000';
  END IF;
  SELECT to_jsonb(i) INTO line FROM public.invoices i WHERE i.id=anchor.id;
  result:=result||jsonb_build_object('invoice',line,'invoice_id',anchor.id,'receipt_id',receipt.id,'parts',parts,'tenders',methods,
    'applied_amount',taken,'gross_amount',gross,'change_amount',change,'credit_amount',child->'credit_amount',
    'credit_lot_id',child->'credit_lot_id','rounding_amount',child->'rounding_amount',
    'remaining_contract',greatest(0,due-taken-(child->>'rounding_amount')::numeric));
  UPDATE app_private.contract_receipts SET result=collect_contract_v1.result,writing_xid=NULL WHERE id=receipt.id;
  RETURN result;
END $$;

-- Cả hai màn phải nêu cùng lý do khi chỉ một phần của lần thu không huỷ được.
CREATE OR REPLACE FUNCTION app_private.receipt_block_v1(p_id uuid,
  OUT block_code text, OUT voucher_code text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,app_private AS $$
DECLARE c record; a uuid:=auth.uid();
BEGIN
  IF a IS NULL THEN block_code:='NOT_COLLECTOR'; RETURN; END IF;
  SELECT ie.code INTO voucher_code FROM app_private.receipt_parts p
    JOIN app_private.contract_receipts r ON r.id=p.receipt_id
    JOIN app_private.contract_receipts newer ON newer.contract_id=r.contract_id AND newer.organization_id=r.organization_id
      AND newer.reversed_at IS NULL AND newer.created_at>r.created_at
    JOIN app_private.receipt_parts part ON part.receipt_id=newer.id
    JOIN public.invoice_payment_tenders t ON t.collection_id=part.collection_id
    JOIN public.income_expenses ie ON ie.id=t.voucher_id
   WHERE p.collection_id=p_id ORDER BY newer.created_at DESC,part.seq LIMIT 1;
  IF FOUND THEN block_code:='NOT_LIFO'; RETURN; END IF;
  FOR c IN SELECT x.*,i.paid_amount FROM public.invoice_payment_collections x
    JOIN public.invoices i ON i.id=x.invoice_id
    WHERE x.id=p_id OR x.id IN (SELECT y.collection_id FROM app_private.receipt_parts p
      JOIN app_private.receipt_parts y USING(receipt_id) WHERE p.collection_id=p_id)
    ORDER BY x.id
  LOOP
    IF c.status<>'ACTIVE' THEN block_code:='ALREADY_REVERSED'; RETURN; END IF;
    IF NOT public.is_super_admin() AND NOT app_private.is_org_owner_v1(c.organization_id,a)
       AND NOT app_private.thu_chi_la_nguoi_thu_v1(c.id)
       AND EXISTS (SELECT FROM public.invoice_payment_tenders t JOIN public.income_expenses src ON src.id=t.voucher_id
         WHERE t.collection_id=c.id AND src.user_id IS DISTINCT FROM a) THEN
      block_code:='NOT_COLLECTOR'; RETURN;
    END IF;
    IF abs(coalesce(c.paid_amount,0)-app_private.invoice_carried_debt_v1(c.invoice_id)
       -c.expected_paid_amount-c.applied_amount)>=0.01 THEN
      block_code:='NOT_LIFO';
      SELECT ie.code INTO voucher_code FROM public.invoice_payment_collections c2
        JOIN public.invoice_payment_tenders t ON t.collection_id=c2.id
        JOIN public.income_expenses ie ON ie.id=t.voucher_id
       WHERE c2.invoice_id=c.invoice_id AND c2.status='ACTIVE' AND c2.id<>c.id
       ORDER BY c2.created_at DESC,ie.code DESC LIMIT 1;
      RETURN;
    END IF;
    IF EXISTS (SELECT FROM public.customer_credit_lots l WHERE l.source_collection_id=c.id
      AND l.remaining_amount<>l.amount) THEN block_code:='CREDIT_USED'; RETURN; END IF;
    voucher_code:=app_private.invoice_refund_conflict_v1(ARRAY(SELECT p.id FROM public.payments p WHERE p.collection_id=c.id));
    IF voucher_code IS NOT NULL THEN block_code:='REFUND_ALIVE'; RETURN; END IF;
    FOR block_code IN SELECT coalesce(app_private.forfeit_deposit_block_v1(t.voucher_id),
                                      app_private.period_block_code_v1(t.voucher_id))
      FROM public.invoice_payment_tenders t WHERE t.collection_id=c.id AND t.voucher_id IS NOT NULL ORDER BY t.id
    LOOP
      IF block_code IS NOT NULL THEN RETURN; END IF;
    END LOOP;
  END LOOP;
END $$;

REVOKE ALL ON FUNCTION
 app_private.collect_by_contract_enabled_v1(uuid),
 app_private.invoice_deposit_outstanding_v1(uuid,numeric),
 app_private.contract_collectible_v1(uuid,uuid),
 app_private.guard_invoice_debt_v1(),
 app_private.reopen_invoice_sources_v1(),
 app_private.slice_tenders_v1(jsonb,numeric,numeric,numeric,boolean),
 app_private.collect_contract_v1(public.invoices,date,jsonb,text,boolean,text,text,numeric,text),
 app_private.receipt_block_v1(uuid)
FROM PUBLIC,anon,authenticated,service_role;

DO $va_than_ham$
DECLARE
  r record;
  fn oid;
  body_hash text;
  ddl text;
  i integer;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('app_private.assert_previous_debt_sources_v1(uuid,uuid,uuid,jsonb)', '51cac4ee30861389c21b972492185fb8', '8dc21ee774aca6e35848d09c3b7525de', ARRAY[
ARRAY[$v0a$    IF v_src.raw_amount::numeric - v_con_lai >= 0.01 THEN$v0a$,
$v0b$    -- Bảo vệ cả khi công tắc thu theo hợp đồng chưa bật. Chỉ từ chối nguồn mới.
    IF app_private.invoice_deposit_outstanding_v1(v_nguon.id,v_con_lai)>0
       AND NOT EXISTS (
         SELECT FROM public.invoices carrier
         CROSS JOIN LATERAL jsonb_array_elements(carrier.previous_debt_sources) old_source
          WHERE carrier.id=p_carrier_invoice_id AND carrier.organization_id=p_organization_id
            AND carrier.contract_id=p_contract_id AND old_source->>'type'='invoice'
            AND old_source->>'id'=v_nguon.id::text
       ) THEN
      RAISE EXCEPTION 'Hoá đơn % còn thiếu tiền cọc. Tải lại trang, bỏ nợ cũ của tờ đó rồi thu ở chính tờ đó.',
        coalesce(v_nguon.invoice_number,v_nguon.billing_month) USING ERRCODE='22023', HINT='job_rule:invoice_deposit_due';
    END IF;

    IF v_src.raw_amount::numeric - v_con_lai >= 0.01 THEN$v0b$]
    ]),
    ('public.record_invoice_collection_v5(uuid,date,jsonb,text,boolean,text,text,numeric,text)', '20b10d2000f059fdb64f0da8f11b24dd', '3b4efb3de1355954dba2090b50caea87', ARRAY[
ARRAY[$v0a$SELECT * INTO v_invoice
  FROM public.invoices
  WHERE id = p_invoice_id AND deleted_at IS NULL
  FOR UPDATE;$v0a$,
$v0b$IF app_private.collect_by_contract_enabled_v1(v_org) THEN
    PERFORM 1 FROM public.contracts c WHERE c.id=(SELECT i.contract_id FROM public.invoices i
    WHERE i.id=p_invoice_id AND i.deleted_at IS NULL) FOR UPDATE;
  END IF;
  SELECT * INTO v_invoice
  FROM public.invoices
  WHERE id = p_invoice_id AND deleted_at IS NULL
  FOR UPDATE;$v0b$],
ARRAY[$v1a$v_hash := md5(jsonb_build_object($v1a$,
$v1b$IF v_invoice.contract_id IS NOT NULL AND NOT EXISTS (
    SELECT FROM app_private.contract_receipts r WHERE r.writing_xid=pg_current_xact_id()
      AND r.actor_id=v_actor AND r.contract_id=v_invoice.contract_id
  ) AND (EXISTS (SELECT FROM app_private.contract_receipts r WHERE r.organization_id=v_org
      AND r.actor_id=v_actor AND r.request_key=v_key)
    OR (app_private.collect_by_contract_enabled_v1(v_org)
      AND NOT EXISTS (SELECT FROM app_private.canonical_write_operations op WHERE op.organization_id=v_org
      AND op.operation='invoice.collection.v5' AND op.subject_scope=p_invoice_id::text AND op.actor_id=v_actor
      AND op.idempotency_key=v_key AND op.completed_at IS NOT NULL))) THEN
    RETURN app_private.collect_contract_v1(v_invoice,p_collection_date,p_tenders,
      upper(coalesce(p_overpay_action,'REJECT')),p_allow_rounding,p_notes,p_receipt_image_url,p_expected_paid_amount,v_key);
  END IF;
  v_hash := md5(jsonb_build_object($v1b$]
    ]),
    ('public.reverse_invoice_collection_v5(uuid,date,text,text)', 'c4b61598ffa67bf2a09bd8cdad1e2d52', 'df2c75b641d6fd0afbadd02b480ee33b', ARRAY[
ARRAY[$v0a$SELECT * INTO v_collection
  FROM public.invoice_payment_collections
  WHERE id = p_collection_id
  FOR UPDATE;$v0a$,
$v0b$PERFORM 1 FROM public.contracts c JOIN app_private.contract_receipts r ON c.id=r.contract_id
    JOIN app_private.receipt_parts x ON x.receipt_id=r.id
    WHERE x.collection_id=p_collection_id FOR UPDATE OF c;
  PERFORM 1 FROM app_private.contract_receipts r JOIN app_private.receipt_parts x ON x.receipt_id=r.id
    WHERE x.collection_id=p_collection_id FOR UPDATE OF r;
  SELECT * INTO v_collection
  FROM public.invoice_payment_collections
  WHERE id = p_collection_id
  FOR UPDATE;$v0b$],
ARRAY[$v1a$SELECT * INTO v_credit_lot
  FROM public.customer_credit_lots lot
  WHERE lot.source_collection_id = p_collection_id
  FOR UPDATE;$v1a$,
$v1b$DECLARE group_id uuid; sibling uuid; blocked record;
  BEGIN
    UPDATE app_private.contract_receipts r SET reversing_xid=pg_current_xact_id()
      FROM app_private.receipt_parts p WHERE p.collection_id=p_collection_id AND p.receipt_id=r.id
        AND r.reversing_xid IS NULL AND r.reversed_at IS NULL RETURNING r.id INTO group_id;
    IF group_id IS NOT NULL THEN
      SELECT * INTO blocked FROM app_private.receipt_block_v1(p_collection_id);
      IF blocked.block_code='NOT_LIFO' THEN
        RAISE EXCEPTION 'Huỷ lần thu mới hơn % trước.',coalesce(blocked.voucher_code,'')
          USING ERRCODE='PT409', HINT='job_rule:contract_receipt_order';
      END IF;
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
  FOR UPDATE;$v1b$]
    ]),
    ('public.change_collection_tender_method_v1(uuid,text,uuid,text,text)', 'c66182da1efc9d53ae99f92d27ffae7d', '75bf3f28b05a90ae6102cc7edef61887', ARRAY[
ARRAY[$v0a$IF v_collection.status IS DISTINCT FROM 'ACTIVE' THEN$v0a$,
$v0b$IF EXISTS (SELECT FROM app_private.receipt_parts x JOIN app_private.receipt_parts y
    ON x.receipt_id=y.receipt_id AND x.collection_id<>y.collection_id WHERE x.collection_id=v_collection_id) THEN
    RAISE EXCEPTION 'Không đổi sổ riêng một phần. Kiểm tra và huỷ cả đợt nếu cần.'
      USING ERRCODE='PT409', HINT='job_rule:contract_receipt_method';
  END IF;
  IF v_collection.status IS DISTINCT FROM 'ACTIVE' THEN$v0b$]
    ]),
    ('public.can_reverse_collection_v1(uuid[])', '602cec0c46dcd9c3e8243ed6fa4733f5', 'c24dcb3349d59655d1511de1797b68c9', ARRAY[
ARRAY[$v0a$    -- LIFO: phải hoàn tác khoản thu MỚI NHẤT trước.$v0a$,
$v0b$    IF app_private.collect_by_contract_enabled_v1(v_org)
       OR EXISTS (SELECT FROM app_private.receipt_parts p WHERE p.collection_id=v_id) THEN
      SELECT b.block_code INTO v_worst FROM app_private.receipt_block_v1(v_id) b;
      collection_id:=v_id; reason_code:=v_worst;
      mode:=CASE WHEN v_worst IS NULL THEN 'IN_PLACE_CANCEL' ELSE 'BLOCKED' END;
      RETURN NEXT; CONTINUE;
    END IF;
    -- LIFO: phải hoàn tác khoản thu MỚI NHẤT trước.$v0b$]
    ]),
    ('public.can_cancel_income_voucher_v1(uuid[])', '4aca3e2140a369694f5621eba9242170', '49e7ba02941e5e2498ef8df318d9433f', ARRAY[
ARRAY[$v0a$          IF NOT FOUND OR v_coll.status <> 'ACTIVE' THEN
            reason_code := 'ALREADY_CANCELLED';
          ELSE$v0a$,
$v0b$          IF NOT FOUND OR v_coll.status <> 'ACTIVE' THEN
            reason_code := 'ALREADY_CANCELLED';
          ELSIF app_private.collect_by_contract_enabled_v1(v.organization_id)
             OR EXISTS (SELECT FROM app_private.receipt_parts p WHERE p.collection_id=v_coll.id) THEN
            SELECT b.block_code,b.voucher_code INTO v_block,blocking_voucher_code
              FROM app_private.receipt_block_v1(v_coll.id) b;
            reason_code:=CASE v_block WHEN 'CREDIT_USED' THEN 'CREDIT_SPENT'
              WHEN 'NOT_LIFO' THEN 'LIFO_ORDER' WHEN 'NOT_COLLECTOR' THEN 'NOT_OWNER' ELSE v_block END;
            eligible:=reason_code IS NULL;
          ELSE$v0b$]
    ]),
    ('public.cancel_income_voucher_v1(uuid,text)', 'c80930dbcea30177682d201107d33f35', '77617f4dee3873d38efc1cfc2f07ddf1', ARRAY[
ARRAY[$v0a$    IF abs(COALESCE(v_inv.paid_amount, 0)
           - (v_coll.expected_paid_amount + v_coll.applied_amount)) >= 0.01 THEN$v0a$,
$v0b$    -- V5 trừ nợ đã gánh trước khi xét thứ tự. Giữ kiểm cũ chỉ cho phiếu lẻ lúc tắt.
    IF NOT app_private.collect_by_contract_enabled_v1(v.organization_id)
       AND NOT EXISTS (SELECT FROM app_private.receipt_parts p WHERE p.collection_id=v_coll.id)
       AND abs(COALESCE(v_inv.paid_amount, 0)
           - (v_coll.expected_paid_amount + v_coll.applied_amount)) >= 0.01 THEN$v0b$]
    ]),
    ('app_private.thu_chi_khoa_de_huy_v1(uuid)', 'f0b670ca8790049992bc99bae2452a1d', 'a0c9178a0f8bc900237bedca8136fcc2', ARRAY[
ARRAY[$v0a$    PERFORM 1 FROM public.invoice_payment_collections c WHERE c.id = v_ie.payment_collection_id FOR UPDATE;$v0a$,
$v0b$    -- Cùng thứ tự với V5 và ghi nhận không thu hồi, kể cả khi đã tắt thu theo hợp đồng.
    PERFORM 1 FROM public.contracts c
      JOIN app_private.contract_receipts r ON r.contract_id=c.id AND r.organization_id=c.organization_id
      JOIN app_private.receipt_parts p ON p.receipt_id=r.id
     WHERE p.collection_id=v_ie.payment_collection_id AND c.organization_id=v_ie.organization_id FOR UPDATE OF c;
    PERFORM 1 FROM public.invoice_payment_collections c WHERE c.id = v_ie.payment_collection_id FOR UPDATE;$v0b$]
    ]),
    ('app_private.thu_chi_xet_huy_v1(income_expenses,jsonb)', '52b6b3ea4ad61a80b282367aca876122', '9a65f1d83249279b00892cf8aee70412', ARRAY[
ARRAY[$v0a$         WHERE t.collection_id = p_ie.payment_collection_id AND e.payment_collection_id = p_ie.payment_collection_id AND e.id <> p_ie.id$v0a$,
$v0b$         WHERE t.collection_id = ANY (ARRAY(
           SELECT p_ie.payment_collection_id
           UNION
           SELECT y.collection_id FROM app_private.receipt_parts x JOIN app_private.receipt_parts y USING(receipt_id)
            WHERE x.collection_id=p_ie.payment_collection_id
         )) AND e.payment_collection_id=t.collection_id AND e.id<>p_ie.id AND e.organization_id=p_ie.organization_id$v0b$],
ARRAY[$v1a$        SELECT c.applied_amount, c.credit_amount INTO r FROM public.invoice_payment_collections c WHERE c.id = p_ie.payment_collection_id;$v1a$,
$v1b$        SELECT sum(c.applied_amount) applied_amount,sum(c.credit_amount) credit_amount,
               string_agg('tháng '||to_char(to_date(i.billing_month,'YYYY-MM'),'MM/YYYY'),', ' ORDER BY y.seq) months
          INTO r FROM app_private.receipt_parts x JOIN app_private.receipt_parts y USING(receipt_id)
          JOIN public.invoice_payment_collections c ON c.id=y.collection_id AND c.organization_id=p_ie.organization_id
          JOIN public.invoices i ON i.id=c.invoice_id
         WHERE x.collection_id=p_ie.payment_collection_id HAVING count(*)>1;
        IF FOUND THEN
          v_ef:=array_prepend(format('Huỷ là huỷ cả lần thu này, gồm %s.',r.months),v_ef);
        ELSE
          SELECT c.applied_amount, c.credit_amount INTO r FROM public.invoice_payment_collections c WHERE c.id = p_ie.payment_collection_id;
        END IF;$v1b$],
ARRAY[$v2a$        IF jsonb_array_length(v_kem) > 0 THEN$v2a$,
$v2b$        IF EXISTS (SELECT FROM app_private.receipt_parts x WHERE x.collection_id=p_ie.payment_collection_id) THEN
          -- Thay dòng của riêng phiếu đang bấm bằng số thực vào từng sổ, kể cả tiền thối.
          SELECT coalesce(array_agg(
                   CASE WHEN s.tien<0 THEN format('Trả lại %s vào sổ «%s».',app_private.thu_chi_tien_v1(-s.tien),s.name)
                     ELSE format('Trừ %s khỏi sổ «%s».',app_private.thu_chi_tien_v1(s.tien),s.name) END
                   ORDER BY s.name,s.account_id),v_ef) INTO v_ef
            FROM (
              SELECT l.account_id,a.name,sum(l.signed_amount) tien
                FROM (SELECT p_ie.id id UNION ALL
                      SELECT (k->>'voucherId')::uuid FROM jsonb_array_elements(v_kem) k) e
                CROSS JOIN LATERAL app_private.thu_chi_but_toan_song_v1(e.id) g
                JOIN public.income_expense_posting_lines l ON l.posting_id=g.id AND l.organization_id=p_ie.organization_id
                JOIN public.accounts a ON a.id=l.account_id AND a.organization_id=p_ie.organization_id
               GROUP BY l.account_id,a.name
            ) s;
        END IF;
        IF jsonb_array_length(v_kem) > 0 THEN$v2b$]
    ]),
    ('public.invoice_collection_plan_core_v1(jsonb)', '8ed265a3227b46b13098dfd53eb9ed76', '024b1d837b3ed57a3015b71d4e839fc5', ARRAY[
ARRAY[$v0a$  v_rounding_blocked text;$v0a$,
$v0b$  v_rounding_blocked text;
  v_parts jsonb; v_part jsonb; v_cash_left numeric; v_part_taken numeric;$v0b$],
ARRAY[$v1a$    v_rounding:=CASE WHEN v_allow AND v_shortage>0 AND v_shortage<v_th THEN v_shortage ELSE 0 END;$v1a$,
$v1b$    -- Chưa thu tới tờ cuối thì V5 chưa thể làm tròn số lẻ của tờ đó.
    IF jsonb_typeof(p_input->'contractPlan')='array' AND
       v_shortage>=coalesce((p_input->'contractPlan'->-1->>'outstanding')::numeric,0) THEN
      v_allow:=false;
    END IF;
    v_rounding:=CASE WHEN v_allow AND v_shortage>0 AND v_shortage<v_th THEN v_shortage ELSE 0 END;$v1b$],
ARRAY[$v2a$  RETURN jsonb_strip_nulls(jsonb_build_object('ok',cardinality(v_blockers)=0,$v2a$,
$v2b$  IF cardinality(v_blockers)=0 AND jsonb_typeof(p_input->'contractPlan')='array' THEN
    v_parts:='[]'::jsonb; v_cash_left:=v_applied;
    FOR v_part IN SELECT value FROM jsonb_array_elements(p_input->'contractPlan') LOOP
      EXIT WHEN v_cash_left<=0;
      v_part_taken:=least(v_cash_left,(v_part->>'outstanding')::numeric);
      v_parts:=v_parts||jsonb_build_array(jsonb_build_object('invoice_id',v_part->'invoice_id',
        'billing_month',v_part->'billing_month','applied_amount',v_part_taken,
        'remaining_amount',greatest(0,(v_part->>'outstanding')::numeric-v_part_taken-
          CASE WHEN v_part=p_input->'contractPlan'->-1 THEN v_rounding ELSE 0 END)));
      v_cash_left:=v_cash_left-v_part_taken;
    END LOOP;
  END IF;
  RETURN jsonb_strip_nulls(jsonb_build_object('parts',v_parts,'ok',cardinality(v_blockers)=0,$v2b$]
    ]),
    ('public.invoice_collection_plan_v1(uuid,jsonb,jsonb)', '871f69a93e9b1ed650f6c7786f19331d', 'b401ecd020711ac07da61fadad14da53', ARRAY[
ARRAY[$v0a$  v_paid_after numeric; v_left_after numeric;$v0a$,
$v0b$  v_paid_after numeric; v_left_after numeric;
  v_contract_plan jsonb;$v0b$],
ARRAY[$v1a$  v_receiving:=public.get_receiving_cashbooks_v1$v1a$,
$v1b$  IF i.contract_id IS NOT NULL AND EXISTS (SELECT FROM public.get_contract_collection_flags_v1() f
      WHERE f.organization_id=i.organization_id AND f.enabled) THEN
    SELECT coalesce(jsonb_agg(to_jsonb(d)-'ord' ORDER BY d.ord),'[]'::jsonb),
      coalesce(sum(d.outstanding),0),coalesce(sum(d.deposit_remaining),0)
      INTO v_contract_plan,v_remaining,v_deposit
      FROM public.contract_collection_debts_v1(ARRAY[i.contract_id]) WITH ORDINALITY
           d(contract_id,invoice_id,billing_month,total_amount,paid_amount,outstanding,deposit_remaining,ord);
  END IF;
  v_receiving:=public.get_receiving_cashbooks_v1$v1b$],
ARRAY[$v2a$'remaining',v_remaining,'lines',p_lines$v2a$,
$v2b$'remaining',v_remaining,'contractPlan',v_contract_plan,'lines',p_lines$v2b$],
ARRAY[$v3a$    v_left_after:=GREATEST(COALESCE(i.total_amount,0)-v_paid_after-(v_core->>'rounding')::numeric,0);$v3a$,
$v3b$    v_left_after:=GREATEST(v_remaining-(v_core->>'applied')::numeric-(v_core->>'rounding')::numeric,0);
    IF v_contract_plan IS NOT NULL THEN
      v_paid_after:=coalesce(i.paid_amount,0)+coalesce((
        SELECT (x->>'applied_amount')::numeric FROM jsonb_array_elements(v_core->'parts') x
         WHERE x->>'invoice_id'=i.id::text),0);
    END IF;$v3b$],
ARRAY[$v4a$'effectiveOutstanding',COALESCE(v_eff.effective_outstanding,v_remaining)$v4a$,
$v4b$'effectiveOutstanding',CASE WHEN v_contract_plan IS NULL THEN COALESCE(v_eff.effective_outstanding,v_remaining)
        ELSE coalesce((SELECT (x->>'outstanding')::numeric FROM jsonb_array_elements(v_contract_plan) x
                         WHERE x->>'invoice_id'=i.id::text),0) END$v4b$],
ARRAY[$v5a$'invoiceId',i.id,'organizationId',i.organization_id$v5a$,
$v5b$'contractCollection',CASE WHEN v_contract_plan IS NOT NULL THEN true END,
    'invoiceId',i.id,'organizationId',i.organization_id$v5b$],
ARRAY[$v6a$IF COALESCE(v_eff.carried_out_amount,0)>0 THEN$v6a$,
$v6b$IF v_contract_plan IS NULL AND COALESCE(v_eff.carried_out_amount,0)>0 THEN$v6b$]
    ]),
    ('public.get_public_latest_invoice_by_contract(uuid)', '25c17937cef1171444cad1eb9cd4332f', '31fa48dfcadc583f41ecebdbaacf60e1', ARRAY[
ARRAY[$v0a$  WHERE i.id = v_invoice_id;

  RETURN v_result;$v0a$,
$v0b$  WHERE i.id = v_invoice_id;

  IF EXISTS (SELECT FROM public.invoices i WHERE i.id=v_invoice_id
       AND app_private.collect_by_contract_enabled_v1(i.organization_id)) THEN
    SELECT v_result||jsonb_build_object(
       'prior_debts',coalesce(jsonb_agg(jsonb_build_object('billing_month',d.billing_month,
          'outstanding',d.due,'deposit_remaining',d.dep) ORDER BY d.billing_month),'[]'::jsonb),
       'prior_outstanding',coalesce(sum(d.due),0),'prior_deposit_remaining',coalesce(sum(d.dep),0))
      INTO v_result FROM (
        SELECT x.billing_month,sum(x.outstanding) due,sum(x.deposit_remaining) dep
          FROM public.invoices i CROSS JOIN LATERAL app_private.contract_collectible_v1(i.organization_id,i.contract_id) x
         WHERE i.id=v_invoice_id AND x.billing_month<i.billing_month GROUP BY x.billing_month
      ) d;
  END IF;
  RETURN v_result;$v0b$]
    ]),
    ('app_private.hermes_invoice_action_step_v1(jsonb,text,text,uuid,jsonb,jsonb,text,jsonb)', '7c2cdc78435ba4559da0de45828a61ed', '32e2fa9c359ae8e39608123ac3d7d473', ARRAY[
ARRAY[$v0a$  PERFORM 1 FROM public.invoices i WHERE i.id IN (SELECT (x->>'invoiceId')::uuid FROM jsonb_array_elements(v_resolved->'items') x)$v0a$,
$v0b$  IF EXISTS (SELECT FROM public.get_contract_collection_flags_v1() f
              WHERE f.organization_id=v_org AND f.enabled) THEN
    PERFORM 1 FROM public.contracts c WHERE c.organization_id=v_org AND c.id IN (
      SELECT i.contract_id FROM public.invoices i JOIN jsonb_array_elements(v_resolved->'items') item
        ON i.id=(item->>'invoiceId')::uuid WHERE i.organization_id=v_org
    ) ORDER BY c.id FOR UPDATE NOWAIT;
  END IF;
  PERFORM 1 FROM public.invoices i WHERE i.id IN (SELECT (x->>'invoiceId')::uuid FROM jsonb_array_elements(v_resolved->'items') x)$v0b$],
ARRAY[$v1a$p->'rounding',p->'returned') ORDER BY$v1a$,
$v1b$p->'rounding',p->'returned')
        || CASE WHEN p?'parts' THEN jsonb_build_array(p->'parts',p->'remaining') ELSE '[]'::jsonb END ORDER BY$v1b$],
ARRAY[$v2a$        v_runs:=v_runs||jsonb_build_array(jsonb_build_object('n',(v_plan->>'n')::int,'applied',v_run->'applied_amount','credit',v_run->'credit_amount',$v2a$,
$v2b$        IF (v_run?'parts') IS DISTINCT FROM (v_plan?'parts')
          OR jsonb_array_length(v_run->'parts') IS DISTINCT FROM jsonb_array_length(v_plan->'parts')
          OR EXISTS (SELECT FROM jsonb_array_elements(v_plan->'parts') WITH ORDINALITY x(part,seq)
               WHERE ((v_run->'parts'->(x.seq::int-1)) @> x.part) IS DISTINCT FROM true)
          OR v_run?'parts' AND (v_run->>'remaining_contract')::numeric IS DISTINCT FROM (v_plan#>>'{after,remaining}')::numeric THEN
          RAISE EXCEPTION 'hermes_invoice_postcondition' USING ERRCODE='HS001'; END IF;
        v_runs:=v_runs||jsonb_build_array(jsonb_build_object('n',(v_plan->>'n')::int,'applied',v_run->'applied_amount','credit',v_run->'credit_amount',$v2b$],
ARRAY[$v3a$      v_sum_applied:=v_sum_applied+(v_run->>'applied_amount')::numeric;$v3a$,
$v3b$      IF (v_run?'parts') IS DISTINCT FROM (v_plan?'parts')
        OR jsonb_array_length(v_run->'parts') IS DISTINCT FROM jsonb_array_length(v_plan->'parts')
        OR EXISTS (SELECT FROM jsonb_array_elements(v_plan->'parts') WITH ORDINALITY x(part,seq)
             WHERE ((v_run->'parts'->(x.seq::int-1)) @> x.part) IS DISTINCT FROM true)
        OR v_run?'parts' AND (v_run->>'remaining_contract')::numeric IS DISTINCT FROM (v_plan#>>'{after,remaining}')::numeric THEN
        RAISE EXCEPTION 'hermes_invoice_postcondition' USING ERRCODE='HS001'; END IF;
      v_sum_applied:=v_sum_applied+(v_run->>'applied_amount')::numeric;$v3b$],
ARRAY[$v4a$'status',v_run->'invoice'->>'status','paid',v_run->'invoice'->'paid_amount',
          'remaining',v_run->'invoice'->'remaining_amount'$v4a$,
$v4b$'status',CASE WHEN v_run?'parts' THEN v_plan#>>'{after,status}' ELSE v_run->'invoice'->>'status' END,
          'paid',v_run->'invoice'->'paid_amount','remaining',coalesce(v_run->'remaining_contract',v_run->'invoice'->'remaining_amount')$v4b$],
ARRAY[$v5a$      v_items:=v_items||jsonb_build_array(jsonb_strip_nulls(jsonb_build_object('room',v_plan->>'roomName','month',to_char(to_date(v_plan->>'billingMonth','YYYY-MM'),'MM/YYYY'),$v5a$,
$v5b$      IF v_choice IS NULL AND v_plan?'parts' THEN
        v_line:=format('Phòng %s, thu theo hợp đồng. %s. Còn nợ %s.%s%s%s',
          v_plan->>'roomName',(SELECT string_agg(format('%s nhận %s',p->>'billing_month',
             app_private.hermes_vnd_text_v1((p->>'applied_amount')::numeric)),', ' ORDER BY ord)
           FROM jsonb_array_elements(v_plan->'parts') WITH ORDINALITY x(p,ord)),app_private.hermes_vnd_text_v1(v_left),
          CASE WHEN (v_plan->>'credit')::numeric>0 THEN ' Giữ dư '||app_private.hermes_vnd_text_v1((v_plan->>'credit')::numeric) ELSE '' END,
          CASE WHEN (v_plan->>'returned')::numeric>0 THEN ' Tự trả khách '||app_private.hermes_vnd_text_v1((v_plan->>'returned')::numeric) ELSE '' END,
          CASE WHEN (v_plan->>'rounding')::numeric>0 THEN ' Làm tròn '||app_private.hermes_vnd_text_v1((v_plan->>'rounding')::numeric) ELSE '' END);
      END IF;
      v_items:=v_items||jsonb_build_array(jsonb_strip_nulls(jsonb_build_object('room',v_plan->>'roomName','month',to_char(to_date(v_plan->>'billingMonth','YYYY-MM'),'MM/YYYY'),$v5b$],
ARRAY[$v6a$      v_items:=v_items||jsonb_build_array(jsonb_strip_nulls(jsonb_build_object('invoiceNumber',v_plan->>'invoiceNumber','room',v_plan->>'roomName',$v6a$,
$v6b$      IF v_run?'parts' THEN
        v_items:=v_items||jsonb_build_array(jsonb_strip_nulls(jsonb_build_object(
          'invoiceNumber',v_plan->>'invoiceNumber','room',v_plan->>'roomName','building',v_resolved->>'buildingName',
          'month',to_char(to_date(v_plan->>'billingMonth','YYYY-MM'),'MM/YYYY'),
          'applied',(v_run->>'applied_amount')::numeric::bigint::text,
          'credit',nullif((v_run->>'credit_amount')::numeric,0)::bigint::text,
          'rounding',nullif((v_run->>'rounding_amount')::numeric,0)::bigint::text,
          'remainingAfter',(v_run->>'remaining_contract')::numeric::bigint::text,'statusAfter',v_plan#>>'{after,status}',
          'text',format('Đã thu %s bằng %s cho phòng %s. %s. Còn nợ %s.%s%s%s',
            app_private.hermes_vnd_text_v1((v_run->>'gross_amount')::numeric),v_method_text,v_plan->>'roomName',
            (SELECT string_agg(format('%s nhận %s',p->>'billing_month',
             app_private.hermes_vnd_text_v1((p->>'applied_amount')::numeric)),', ' ORDER BY ord)
           FROM jsonb_array_elements(v_plan->'parts') WITH ORDINALITY x(p,ord)),app_private.hermes_vnd_text_v1((v_run->>'remaining_contract')::numeric),
            CASE WHEN (v_run->>'credit_amount')::numeric>0 THEN ' Giữ dư '||app_private.hermes_vnd_text_v1((v_run->>'credit_amount')::numeric) ELSE '' END,
            CASE WHEN (v_plan->>'returned')::numeric>0 THEN ' Tự trả khách '||app_private.hermes_vnd_text_v1((v_plan->>'returned')::numeric) ELSE '' END,
            CASE WHEN (v_run->>'rounding_amount')::numeric>0 THEN ' Làm tròn '||app_private.hermes_vnd_text_v1((v_run->>'rounding_amount')::numeric) ELSE '' END))));
        CONTINUE;
      END IF;
      v_items:=v_items||jsonb_build_array(jsonb_strip_nulls(jsonb_build_object('invoiceNumber',v_plan->>'invoiceNumber','room',v_plan->>'roomName',$v6b$],
ARRAY[$v7a$WHEN (v_plan->>'carriedOut')::numeric>0 THEN 'debt_carried'$v7a$,
$v7b$WHEN NOT (v_plan?'contractCollection') AND (v_plan->>'carriedOut')::numeric>0 THEN 'debt_carried'$v7b$],
ARRAY[$v8a$CASE WHEN jsonb_array_length(v_plans)=1 THEN 'hoá đơn '||COALESCE(v_plans->0->>'invoiceNumber','') ELSE jsonb_array_length(v_plans)||' hoá đơn' END$v8a$,
$v8b$CASE WHEN EXISTS(SELECT FROM jsonb_array_elements(v_plans) y WHERE y?'contractCollection') THEN
                     format('%s phòng theo phân bổ từng tháng',jsonb_array_length(v_plans))
                   WHEN jsonb_array_length(v_plans)=1 THEN 'hoá đơn '||COALESCE(v_plans->0->>'invoiceNumber','')
                   ELSE jsonb_array_length(v_plans)||' hoá đơn' END$v8b$]
    ]),
    ('app_private.hermes_invoice_action_step_v2(jsonb,text,text,uuid,jsonb,jsonb,text,jsonb)', '8394f1909849f3af773c56fe32e2f5eb', 'bd8626b43466807a088954ab0dd3825b', ARRAY[
ARRAY[$v0a$  PERFORM 1 FROM public.invoices i WHERE i.id IN (SELECT (x->>'invoiceId')::uuid FROM jsonb_array_elements(v_resolved->'items') x)$v0a$,
$v0b$  IF EXISTS (SELECT FROM public.get_contract_collection_flags_v1() f
              WHERE f.organization_id=v_org AND f.enabled) THEN
    PERFORM 1 FROM public.contracts c WHERE c.organization_id=v_org AND c.id IN (
      SELECT i.contract_id FROM public.invoices i JOIN jsonb_array_elements(v_resolved->'items') item
        ON i.id=(item->>'invoiceId')::uuid WHERE i.organization_id=v_org
    ) ORDER BY c.id FOR UPDATE NOWAIT;
  END IF;
  PERFORM 1 FROM public.invoices i WHERE i.id IN (SELECT (x->>'invoiceId')::uuid FROM jsonb_array_elements(v_resolved->'items') x)$v0b$],
ARRAY[$v1a$p->'rounding',p->'returned') ORDER BY$v1a$,
$v1b$p->'rounding',p->'returned')
        || CASE WHEN p?'parts' THEN jsonb_build_array(p->'parts',p->'remaining') ELSE '[]'::jsonb END ORDER BY$v1b$],
ARRAY[$v2a$        v_runs:=v_runs||jsonb_build_array(jsonb_build_object('n',(v_plan->>'n')::int,'applied',v_run->'applied_amount','credit',v_run->'credit_amount',$v2a$,
$v2b$        IF (v_run?'parts') IS DISTINCT FROM (v_plan?'parts')
          OR jsonb_array_length(v_run->'parts') IS DISTINCT FROM jsonb_array_length(v_plan->'parts')
          OR EXISTS (SELECT FROM jsonb_array_elements(v_plan->'parts') WITH ORDINALITY x(part,seq)
               WHERE ((v_run->'parts'->(x.seq::int-1)) @> x.part) IS DISTINCT FROM true)
          OR v_run?'parts' AND (v_run->>'remaining_contract')::numeric IS DISTINCT FROM (v_plan#>>'{after,remaining}')::numeric THEN
          RAISE EXCEPTION 'hermes_invoice_postcondition' USING ERRCODE='HS001'; END IF;
        v_runs:=v_runs||jsonb_build_array(jsonb_build_object('n',(v_plan->>'n')::int,'applied',v_run->'applied_amount','credit',v_run->'credit_amount',$v2b$],
ARRAY[$v3a$      v_sum_applied:=v_sum_applied+(v_run->>'applied_amount')::numeric;$v3a$,
$v3b$      IF (v_run?'parts') IS DISTINCT FROM (v_plan?'parts')
        OR jsonb_array_length(v_run->'parts') IS DISTINCT FROM jsonb_array_length(v_plan->'parts')
        OR EXISTS (SELECT FROM jsonb_array_elements(v_plan->'parts') WITH ORDINALITY x(part,seq)
             WHERE ((v_run->'parts'->(x.seq::int-1)) @> x.part) IS DISTINCT FROM true)
        OR v_run?'parts' AND (v_run->>'remaining_contract')::numeric IS DISTINCT FROM (v_plan#>>'{after,remaining}')::numeric THEN
        RAISE EXCEPTION 'hermes_invoice_postcondition' USING ERRCODE='HS001'; END IF;
      v_sum_applied:=v_sum_applied+(v_run->>'applied_amount')::numeric;$v3b$],
ARRAY[$v4a$'status',v_run->'invoice'->>'status','paid',v_run->'invoice'->'paid_amount',
          'remaining',v_run->'invoice'->'remaining_amount'$v4a$,
$v4b$'status',CASE WHEN v_run?'parts' THEN v_plan#>>'{after,status}' ELSE v_run->'invoice'->>'status' END,
          'paid',v_run->'invoice'->'paid_amount','remaining',coalesce(v_run->'remaining_contract',v_run->'invoice'->'remaining_amount')$v4b$],
ARRAY[$v5a$      v_items:=v_items||jsonb_build_array(jsonb_strip_nulls(jsonb_build_object('room',v_plan->>'roomName','month',to_char(to_date(v_plan->>'billingMonth','YYYY-MM'),'MM/YYYY'),$v5a$,
$v5b$      IF v_choice IS NULL AND v_plan?'parts' THEN
        v_line:=format('Phòng %s, thu theo hợp đồng. %s. Còn nợ %s.%s%s%s',
          v_plan->>'roomName',(SELECT string_agg(format('%s nhận %s',p->>'billing_month',
             app_private.hermes_vnd_text_v1((p->>'applied_amount')::numeric)),', ' ORDER BY ord)
           FROM jsonb_array_elements(v_plan->'parts') WITH ORDINALITY x(p,ord)),app_private.hermes_vnd_text_v1(v_left),
          CASE WHEN (v_plan->>'credit')::numeric>0 THEN ' Giữ dư '||app_private.hermes_vnd_text_v1((v_plan->>'credit')::numeric) ELSE '' END,
          CASE WHEN (v_plan->>'returned')::numeric>0 THEN ' Tự trả khách '||app_private.hermes_vnd_text_v1((v_plan->>'returned')::numeric) ELSE '' END,
          CASE WHEN (v_plan->>'rounding')::numeric>0 THEN ' Làm tròn '||app_private.hermes_vnd_text_v1((v_plan->>'rounding')::numeric) ELSE '' END);
      END IF;
      v_items:=v_items||jsonb_build_array(jsonb_strip_nulls(jsonb_build_object('room',v_plan->>'roomName','month',to_char(to_date(v_plan->>'billingMonth','YYYY-MM'),'MM/YYYY'),$v5b$],
ARRAY[$v6a$      v_items:=v_items||jsonb_build_array(jsonb_strip_nulls(jsonb_build_object('invoiceNumber',v_plan->>'invoiceNumber','room',v_plan->>'roomName',$v6a$,
$v6b$      IF v_run?'parts' THEN
        v_items:=v_items||jsonb_build_array(jsonb_strip_nulls(jsonb_build_object(
          'invoiceNumber',v_plan->>'invoiceNumber','room',v_plan->>'roomName','building',v_resolved->>'buildingName',
          'month',to_char(to_date(v_plan->>'billingMonth','YYYY-MM'),'MM/YYYY'),
          'applied',(v_run->>'applied_amount')::numeric::bigint::text,
          'credit',nullif((v_run->>'credit_amount')::numeric,0)::bigint::text,
          'rounding',nullif((v_run->>'rounding_amount')::numeric,0)::bigint::text,
          'remainingAfter',(v_run->>'remaining_contract')::numeric::bigint::text,'statusAfter',v_plan#>>'{after,status}',
          'text',format('Đã thu %s bằng %s cho phòng %s. %s. Còn nợ %s.%s%s%s',
            app_private.hermes_vnd_text_v1((v_run->>'gross_amount')::numeric),v_method_text,v_plan->>'roomName',
            (SELECT string_agg(format('%s nhận %s',p->>'billing_month',
             app_private.hermes_vnd_text_v1((p->>'applied_amount')::numeric)),', ' ORDER BY ord)
           FROM jsonb_array_elements(v_plan->'parts') WITH ORDINALITY x(p,ord)),app_private.hermes_vnd_text_v1((v_run->>'remaining_contract')::numeric),
            CASE WHEN (v_run->>'credit_amount')::numeric>0 THEN ' Giữ dư '||app_private.hermes_vnd_text_v1((v_run->>'credit_amount')::numeric) ELSE '' END,
            CASE WHEN (v_plan->>'returned')::numeric>0 THEN ' Tự trả khách '||app_private.hermes_vnd_text_v1((v_plan->>'returned')::numeric) ELSE '' END,
            CASE WHEN (v_run->>'rounding_amount')::numeric>0 THEN ' Làm tròn '||app_private.hermes_vnd_text_v1((v_run->>'rounding_amount')::numeric) ELSE '' END))));
        CONTINUE;
      END IF;
      v_items:=v_items||jsonb_build_array(jsonb_strip_nulls(jsonb_build_object('invoiceNumber',v_plan->>'invoiceNumber','room',v_plan->>'roomName',$v6b$],
ARRAY[$v7a$WHEN (v_plan->>'carriedOut')::numeric>0 THEN 'debt_carried'$v7a$,
$v7b$WHEN NOT (v_plan?'contractCollection') AND (v_plan->>'carriedOut')::numeric>0 THEN 'debt_carried'$v7b$],
ARRAY[$v8a$CASE WHEN jsonb_array_length(v_plans)=1 THEN 'hoá đơn '||COALESCE(v_plans->0->>'invoiceNumber','') ELSE jsonb_array_length(v_plans)||' hoá đơn' END$v8a$,
$v8b$CASE WHEN EXISTS(SELECT FROM jsonb_array_elements(v_plans) y WHERE y?'contractCollection') THEN
                     format('%s phòng theo phân bổ từng tháng',jsonb_array_length(v_plans))
                   WHEN jsonb_array_length(v_plans)=1 THEN 'hoá đơn '||COALESCE(v_plans->0->>'invoiceNumber','')
                   ELSE jsonb_array_length(v_plans)||' hoá đơn' END$v8b$]
    ]),
    ('app_private.hermes_invoice_action_step_v3(jsonb,text,text,uuid,jsonb,jsonb,text,jsonb)', 'c106786943309e524b6038d6be09c6e6', 'c39e750e5d0f52c51694a9e85a82e912', ARRAY[
ARRAY[$v0a$  PERFORM 1 FROM public.invoices i WHERE i.id IN (SELECT (x->>'invoiceId')::uuid FROM jsonb_array_elements(v_resolved->'items') x)$v0a$,
$v0b$  IF EXISTS (SELECT FROM public.get_contract_collection_flags_v1() f
              WHERE f.organization_id=v_org AND f.enabled) THEN
    PERFORM 1 FROM public.contracts c WHERE c.organization_id=v_org AND c.id IN (
      SELECT i.contract_id FROM public.invoices i JOIN jsonb_array_elements(v_resolved->'items') item
        ON i.id=(item->>'invoiceId')::uuid WHERE i.organization_id=v_org
    ) ORDER BY c.id FOR UPDATE NOWAIT;
  END IF;
  PERFORM 1 FROM public.invoices i WHERE i.id IN (SELECT (x->>'invoiceId')::uuid FROM jsonb_array_elements(v_resolved->'items') x)$v0b$],
ARRAY[$v1a$p->'rounding',p->'returned') ORDER BY$v1a$,
$v1b$p->'rounding',p->'returned')
        || CASE WHEN p?'parts' THEN jsonb_build_array(p->'parts',p->'remaining') ELSE '[]'::jsonb END ORDER BY$v1b$],
ARRAY[$v2a$        v_runs:=v_runs||jsonb_build_array(jsonb_build_object('n',(v_plan->>'n')::int,'applied',v_run->'applied_amount','credit',v_run->'credit_amount',$v2a$,
$v2b$        IF (v_run?'parts') IS DISTINCT FROM (v_plan?'parts')
          OR jsonb_array_length(v_run->'parts') IS DISTINCT FROM jsonb_array_length(v_plan->'parts')
          OR EXISTS (SELECT FROM jsonb_array_elements(v_plan->'parts') WITH ORDINALITY x(part,seq)
               WHERE ((v_run->'parts'->(x.seq::int-1)) @> x.part) IS DISTINCT FROM true)
          OR v_run?'parts' AND (v_run->>'remaining_contract')::numeric IS DISTINCT FROM (v_plan#>>'{after,remaining}')::numeric THEN
          RAISE EXCEPTION 'hermes_invoice_postcondition' USING ERRCODE='HS001'; END IF;
        v_runs:=v_runs||jsonb_build_array(jsonb_build_object('n',(v_plan->>'n')::int,'applied',v_run->'applied_amount','credit',v_run->'credit_amount',$v2b$],
ARRAY[$v3a$      v_sum_applied:=v_sum_applied+(v_run->>'applied_amount')::numeric;$v3a$,
$v3b$      IF (v_run?'parts') IS DISTINCT FROM (v_plan?'parts')
        OR jsonb_array_length(v_run->'parts') IS DISTINCT FROM jsonb_array_length(v_plan->'parts')
        OR EXISTS (SELECT FROM jsonb_array_elements(v_plan->'parts') WITH ORDINALITY x(part,seq)
             WHERE ((v_run->'parts'->(x.seq::int-1)) @> x.part) IS DISTINCT FROM true)
        OR v_run?'parts' AND (v_run->>'remaining_contract')::numeric IS DISTINCT FROM (v_plan#>>'{after,remaining}')::numeric THEN
        RAISE EXCEPTION 'hermes_invoice_postcondition' USING ERRCODE='HS001'; END IF;
      v_sum_applied:=v_sum_applied+(v_run->>'applied_amount')::numeric;$v3b$],
ARRAY[$v4a$'status',v_run->'invoice'->>'status','paid',v_run->'invoice'->'paid_amount',
          'remaining',v_run->'invoice'->'remaining_amount'$v4a$,
$v4b$'status',CASE WHEN v_run?'parts' THEN v_plan#>>'{after,status}' ELSE v_run->'invoice'->>'status' END,
          'paid',v_run->'invoice'->'paid_amount','remaining',coalesce(v_run->'remaining_contract',v_run->'invoice'->'remaining_amount')$v4b$],
ARRAY[$v5a$      v_items:=v_items||jsonb_build_array(jsonb_strip_nulls(jsonb_build_object('room',v_plan->>'roomName','month',to_char(to_date(v_plan->>'billingMonth','YYYY-MM'),'MM/YYYY'),$v5a$,
$v5b$      IF v_choice IS NULL AND v_plan?'parts' THEN
        v_line:=format('Phòng %s, thu theo hợp đồng. %s. Còn nợ %s.%s%s%s',
          v_plan->>'roomName',(SELECT string_agg(format('%s nhận %s',p->>'billing_month',
             app_private.hermes_vnd_text_v1((p->>'applied_amount')::numeric)),', ' ORDER BY ord)
           FROM jsonb_array_elements(v_plan->'parts') WITH ORDINALITY x(p,ord)),app_private.hermes_vnd_text_v1(v_left),
          CASE WHEN (v_plan->>'credit')::numeric>0 THEN ' Giữ dư '||app_private.hermes_vnd_text_v1((v_plan->>'credit')::numeric) ELSE '' END,
          CASE WHEN (v_plan->>'returned')::numeric>0 THEN ' Tự trả khách '||app_private.hermes_vnd_text_v1((v_plan->>'returned')::numeric) ELSE '' END,
          CASE WHEN (v_plan->>'rounding')::numeric>0 THEN ' Làm tròn '||app_private.hermes_vnd_text_v1((v_plan->>'rounding')::numeric) ELSE '' END);
      END IF;
      v_items:=v_items||jsonb_build_array(jsonb_strip_nulls(jsonb_build_object('room',v_plan->>'roomName','month',to_char(to_date(v_plan->>'billingMonth','YYYY-MM'),'MM/YYYY'),$v5b$],
ARRAY[$v6a$      v_items:=v_items||jsonb_build_array(jsonb_strip_nulls(jsonb_build_object('invoiceNumber',v_plan->>'invoiceNumber','room',v_plan->>'roomName',$v6a$,
$v6b$      IF v_run?'parts' THEN
        v_items:=v_items||jsonb_build_array(jsonb_strip_nulls(jsonb_build_object(
          'invoiceNumber',v_plan->>'invoiceNumber','room',v_plan->>'roomName','building',v_resolved->>'buildingName',
          'month',to_char(to_date(v_plan->>'billingMonth','YYYY-MM'),'MM/YYYY'),
          'applied',(v_run->>'applied_amount')::numeric::bigint::text,
          'credit',nullif((v_run->>'credit_amount')::numeric,0)::bigint::text,
          'rounding',nullif((v_run->>'rounding_amount')::numeric,0)::bigint::text,
          'remainingAfter',(v_run->>'remaining_contract')::numeric::bigint::text,'statusAfter',v_plan#>>'{after,status}',
          'text',format('Đã thu %s bằng %s cho phòng %s. %s. Còn nợ %s.%s%s%s',
            app_private.hermes_vnd_text_v1((v_run->>'gross_amount')::numeric),v_method_text,v_plan->>'roomName',
            (SELECT string_agg(format('%s nhận %s',p->>'billing_month',
             app_private.hermes_vnd_text_v1((p->>'applied_amount')::numeric)),', ' ORDER BY ord)
           FROM jsonb_array_elements(v_plan->'parts') WITH ORDINALITY x(p,ord)),app_private.hermes_vnd_text_v1((v_run->>'remaining_contract')::numeric),
            CASE WHEN (v_run->>'credit_amount')::numeric>0 THEN ' Giữ dư '||app_private.hermes_vnd_text_v1((v_run->>'credit_amount')::numeric) ELSE '' END,
            CASE WHEN (v_plan->>'returned')::numeric>0 THEN ' Tự trả khách '||app_private.hermes_vnd_text_v1((v_plan->>'returned')::numeric) ELSE '' END,
            CASE WHEN (v_run->>'rounding_amount')::numeric>0 THEN ' Làm tròn '||app_private.hermes_vnd_text_v1((v_run->>'rounding_amount')::numeric) ELSE '' END))));
        CONTINUE;
      END IF;
      v_items:=v_items||jsonb_build_array(jsonb_strip_nulls(jsonb_build_object('invoiceNumber',v_plan->>'invoiceNumber','room',v_plan->>'roomName',$v6b$],
ARRAY[$v7a$WHEN (v_plan->>'carriedOut')::numeric>0 THEN 'debt_carried'$v7a$,
$v7b$WHEN NOT (v_plan?'contractCollection') AND (v_plan->>'carriedOut')::numeric>0 THEN 'debt_carried'$v7b$],
ARRAY[$v8a$CASE WHEN jsonb_array_length(v_plans)=1 THEN 'hoá đơn '||COALESCE(v_plans->0->>'invoiceNumber','') ELSE jsonb_array_length(v_plans)||' hoá đơn' END$v8a$,
$v8b$CASE WHEN EXISTS(SELECT FROM jsonb_array_elements(v_plans) y WHERE y?'contractCollection') THEN
                     format('%s phòng theo phân bổ từng tháng',jsonb_array_length(v_plans))
                   WHEN jsonb_array_length(v_plans)=1 THEN 'hoá đơn '||COALESCE(v_plans->0->>'invoiceNumber','')
                   ELSE jsonb_array_length(v_plans)||' hoá đơn' END$v8b$]
    ])
  ) AS t(signature, before_hash, after_hash, edits) LOOP
    fn := pg_catalog.to_regprocedure(r.signature);
    SELECT md5(replace(p.prosrc, chr(13), '')) INTO body_hash FROM pg_catalog.pg_proc p WHERE p.oid = fn;
    CONTINUE WHEN body_hash = r.after_hash;
    IF body_hash IS DISTINCT FROM r.before_hash THEN
      RAISE EXCEPTION 'Thiếu hàm hoặc thân hàm đã đổi: %', r.signature USING ERRCODE = '55000';
    END IF;

    ddl := replace(pg_catalog.pg_get_functiondef(fn), chr(13), '');
    FOR i IN 1 .. array_length(r.edits, 1) LOOP
      IF (length(ddl) - length(replace(ddl, r.edits[i][1], ''))) / length(r.edits[i][1]) <> 1 THEN
        RAISE EXCEPTION 'Đoạn neo % của % không xuất hiện đúng một lần', i, r.signature USING ERRCODE = '55000';
      END IF;
      ddl := replace(ddl, r.edits[i][1], r.edits[i][2]);
    END LOOP;
    EXECUTE ddl;

    SELECT md5(replace(p.prosrc, chr(13), '')) INTO body_hash FROM pg_catalog.pg_proc p WHERE p.oid = fn;
    IF body_hash IS DISTINCT FROM r.after_hash THEN
      RAISE EXCEPTION 'Thân hàm sau khi vá không khớp: %', r.signature USING ERRCODE = '55000';
    END IF;
  END LOOP;
END
$va_than_ham$;
