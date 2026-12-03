-- Chỉ gọi từ những dòng phiếu đã được sổ quỹ của người xem chọn.
CREATE OR REPLACE FUNCTION app_private.house_pool_voucher_labels_v1(p_org uuid, p_voucher uuid)
RETURNS jsonb LANGUAGE sql STABLE SET search_path TO pg_catalog AS $$
  SELECT jsonb_build_object('name', CASE WHEN access.readable THEN v.name ELSE 'Phiếu chi hạn chế' END,
    'categories', CASE WHEN access.readable THEN (
    SELECT string_agg(DISTINCT t.name, ', ' ORDER BY t.name)
    FROM public.income_expense_items i
    JOIN public.income_expense_types t ON t.id = i.income_expense_type_id AND t.organization_id = v.organization_id
    WHERE i.income_expense_id = v.id AND i.organization_id = v.organization_id)
    ELSE 'Hạng mục hạn chế' END)
  FROM public.income_expenses v
  CROSS JOIN LATERAL (SELECT app_private.ie_supplement_can_read_v1(v.id) IS TRUE AS readable) access
  WHERE v.organization_id = p_org AND v.id = p_voucher
$$;
REVOKE ALL ON FUNCTION app_private.house_pool_voucher_labels_v1(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;

-- Phần chi toàn quỹ theo tháng. Một phiếu có thể vừa liên kết quỹ góp vừa được
-- tham chiếu bởi chứng từ ghi giảm nguồn. Mỗi phiếu chỉ được tính một lần.
CREATE OR REPLACE FUNCTION app_private.house_pool_expense_months_v1(p_org uuid)
RETURNS jsonb LANGUAGE sql STABLE SET search_path TO pg_catalog AS $$
  WITH pool_rows AS (
    SELECT b.voucher_id, b.voucher_date, b.total_amount AS amount, b.state = 'PAID' AS posted
    FROM app_private.house_pool_batch_status b WHERE b.organization_id = p_org
    UNION ALL
    SELECT e.voucher_id, e.voucher_date, e.amount, e.live
    FROM app_private.house_pool_expense_status e WHERE e.organization_id = p_org
      AND NOT EXISTS (SELECT FROM app_private.house_pool_returns b WHERE b.organization_id = p_org AND b.voucher_id = e.voucher_id)
  ), paid AS (
    SELECT voucher_date, amount FROM pool_rows WHERE posted
    UNION ALL
    SELECT v.voucher_date, v.total_amount FROM public.income_expenses v
    WHERE v.organization_id = p_org AND v.type = 'EXPENSE' AND v.deleted_at IS NULL
      AND v.approval_status = 'APPROVED' AND v.posting_status = 'POSTED'
      AND NOT EXISTS (SELECT FROM pool_rows p WHERE p.voucher_id = v.id)
      AND EXISTS (SELECT FROM app_private.shared_fund_entries s WHERE s.organization_id = p_org
        AND s.kind = 'DEBIT' AND s.amount = v.total_amount
        AND (btrim(s.reference) = v.id::text OR lower(btrim(s.reference)) = lower(v.code)))
  ), months AS (
    SELECT date_trunc('month', voucher_date)::date AS period, sum(amount) AS amount FROM paid GROUP BY 1
  )
  SELECT coalesce(jsonb_agg(to_jsonb(months) ORDER BY period), '[]'::jsonb) FROM months
$$;
REVOKE ALL ON FUNCTION app_private.house_pool_expense_months_v1(uuid) FROM PUBLIC,anon,authenticated,service_role;

-- Giữ cả số mở sổ và các bút toán điều chỉnh có dấu khi chốt lại, mở khoá.
CREATE OR REPLACE FUNCTION app_private.house_pool_my_contributions_v1(p_org uuid, p_holder uuid)
RETURNS jsonb LANGUAGE sql STABLE SET search_path TO pg_catalog AS $$
  WITH entries AS (
    SELECT e.id::text, e.period_month AS period, b.name AS reference, e.reason, e.amount_each AS amount, e.id AS seq
    FROM app_private.house_pool_contributions e
    JOIN app_private.house_pool_rules r ON r.id = e.rule_id
    JOIN public.buildings b ON b.id = r.building_id AND b.organization_id = r.organization_id
    WHERE r.organization_id = p_org AND p_holder IN (r.first_shareholder, r.second_shareholder)
    UNION ALL
    SELECT s.id::text, s.effective_date, s.reference, 'OPENING', o.amount_each, 0
    FROM app_private.house_pool_openings o
    JOIN app_private.shared_fund_entries s ON s.id = o.source_id AND s.organization_id = o.organization_id
    WHERE o.organization_id = p_org AND p_holder IN (o.first_shareholder, o.second_shareholder)
  )
  SELECT coalesce(jsonb_agg(to_jsonb(entries) - 'seq' ORDER BY period DESC, seq DESC), '[]'::jsonb) FROM entries
$$;
REVOKE ALL ON FUNCTION app_private.house_pool_my_contributions_v1(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;

-- Bổ sung trường vào đúng tập dòng của các hàm đang phục vụ báo cáo. Giữ mọi
-- kiểm quyền và phần tính tiền hiện hành; dừng nếu định nghĩa đã đổi.
DO $migration$
DECLARE change record; definition text; replacement text;
BEGIN
  FOR change IN SELECT * FROM (VALUES
    ('public.shareholder_profit_my_position_v1(uuid)',
     $a$RETURN doc || jsonb_build_object('house_pool',own_position$a$,
     $b$IF own_position IS NOT NULL THEN
      own_position := own_position || jsonb_build_object(
        'total_available', (SELECT sum(p.available) FROM app_private.house_pool_positions_v1(p_organization_id) p),
        'expense_months', app_private.house_pool_expense_months_v1(p_organization_id),
        'contributions', app_private.house_pool_my_contributions_v1(p_organization_id,(doc->'shareholder'->>'id')::uuid));
    END IF;
    $b$, true),
    ('public.shareholder_profit_my_position_v1(uuid)',
     $a$'amount',s.amount,'live',e.live)$a$,
     $b$ || app_private.house_pool_voucher_labels_v1(e.organization_id,e.voucher_id)$b$, false),
    ('public.shareholder_profit_my_position_v1(uuid)',
     $a$'code',v.code,'state',b.state,'amount',l.amount)$a$,
     $b$ || app_private.house_pool_voucher_labels_v1(b.organization_id,b.voucher_id)$b$, false),
    ('public.house_pool_state_v1(uuid,integer)',
     $a$'amount',e.amount,'live',e.live)$a$,
     $b$ || app_private.house_pool_voucher_labels_v1(e.organization_id,e.voucher_id)$b$, false),
    ('app_private.house_pool_state_before_expenses_v1(uuid,integer)',
     $a$'voucher_id',b.voucher_id,'code',v.code,$a$,
     $b$'name',app_private.house_pool_voucher_labels_v1(b.organization_id,b.voucher_id)->>'name',
     'categories',app_private.house_pool_voucher_labels_v1(b.organization_id,b.voucher_id)->>'categories',$b$, false),
    ('public.shared_fund_state_v1(uuid)',
     $a$'name',v.name,'account',a.name,$a$,
     $b$'categories',app_private.house_pool_voucher_labels_v1(v.organization_id,v.id)->>'categories',$b$, false),
    ('app_private.profit_ledger_doc_shareholder_v1(uuid,uuid)',
     $a$'voucher_code', x.voucher_code,$a$,
     $b$'voucher_name', CASE WHEN x.kind='PAYOUT' THEN
        (SELECT v.name FROM public.income_expenses v WHERE v.organization_id=p_org AND v.id=x.voucher_id
          AND app_private.ie_supplement_can_read_v1(v.id)) END,$b$, false),
    ('public.shareholder_profit_my_ledger_v1(uuid)',
     $a$'voucher_code', el -> 'voucher_code',$a$,
     $b$'voucher_name', el -> 'voucher_name',$b$, false)
  ) patches(signature, anchor, addition, prepend)
  LOOP
    definition := pg_get_functiondef(change.signature::regprocedure);
    replacement := CASE WHEN change.prepend THEN change.addition || change.anchor ELSE change.anchor || change.addition END;
    IF strpos(definition,replacement) > 0 THEN CONTINUE; END IF;
    IF length(definition) - length(replace(definition,change.anchor,'')) <> length(change.anchor) THEN
      RAISE EXCEPTION 'Cần đối chiếu định nghĩa %', change.signature;
    END IF;
    EXECUTE replace(definition,change.anchor,replacement);
  END LOOP;
END $migration$;
