-- Cùng nguồn với các thẻ công nợ. Không cộng cả khoản gốc lẫn phần đã chuyển.
DO $patch$
DECLARE
  fn regprocedure := 'public.terminate_contract_move_out_impl'::regproc::oid::regprocedure;
  body text := replace(pg_get_functiondef(fn), chr(13), '');
  original text;
  revised text;
BEGIN
  IF md5(body) = '13abc3de0a3bc140e36de8f4f9b06bf0' THEN RETURN; END IF;
  IF md5(body) <> 'efe738b069153b409c101cc41d42694d' THEN
    RAISE EXCEPTION 'Hàm % khác phiên bản đã đối chiếu', fn USING ERRCODE = '55000';
  END IF;
  FOR original, revised IN SELECT * FROM (VALUES
    ($old$  v_collectible_ids uuid[];$old$, $new$  v_collectible_ids uuid[];
  v_debt_by_invoice jsonb;
  v_applied_to_invoices numeric := 0;
  v_after numeric;$new$),
    ($old$    SELECT COALESCE(array_agg(i.id) FILTER (WHERE i.collectible AND i.due > 0), '{}'::uuid[]),
           COALESCE(sum(i.due) FILTER (WHERE i.collectible AND i.due > 0), 0)
      INTO v_collectible_ids, v_debt
$old$, $new$    SELECT COALESCE(array_agg(i.id) FILTER (WHERE i.collectible AND i.due > 0), '{}'::uuid[])
      INTO v_collectible_ids
$new$),
    ($old$  IF v_debt IS DISTINCT FROM COALESCE(p_outstanding_debt,0) THEN$old$, $new$  -- Không tự diễn giải nguồn thiếu, sai kỳ hay khoản đã trả thẳng sau khi kéo.
  IF EXISTS (
    SELECT 1 FROM public.invoices i
     WHERE i.id = ANY(v_collectible_ids)
       AND (coalesce(i.previous_debt,0) <> 0 OR coalesce(i.previous_debt_sources,'[]'::jsonb) <> '[]'::jsonb)
       AND app_private.invoice_component_basis_v1(i.id)->>'anomaly_code' = 'PREVIOUS_DEBT_SOURCES_DO_NOT_RECONCILE'
  ) THEN
    RAISE EXCEPTION 'Công nợ chuyển kỳ thiếu hoặc lệch nguồn. Đối chiếu hoá đơn trước khi quyết toán.' USING ERRCODE = 'PT409';
  END IF;
  -- Hai chứng từ cùng thời điểm tạo cũng không tạo cạnh trong hàm nợ thực.
  IF EXISTS (
    WITH links AS (
      SELECT c.id AS carrier, c.created_at AS pulled_at, c.previous_debt,
             x.id, x.created_at, x.remaining_amount,
             (src->>'amount')::numeric AS amount
        FROM public.invoices c
        CROSS JOIN LATERAL jsonb_array_elements(c.previous_debt_sources) src
        LEFT JOIN public.invoices x ON x.id = ANY(v_collectible_ids)
          AND x.organization_id = c.organization_id AND x.id::text = lower(src->>'id')
       WHERE c.id = ANY(v_collectible_ids) AND src->>'type' = 'invoice'
    ), checked AS (
      SELECT l.*, sum(amount) OVER (PARTITION BY id) AS transferred,
             sum(amount) OVER (PARTITION BY carrier) AS inherited
        FROM links l
    )
    SELECT 1 FROM checked WHERE id IS NULL OR (created_at < pulled_at) IS NOT TRUE
        OR (amount > 0) IS NOT TRUE OR (transferred <= remaining_amount) IS NOT TRUE
        OR (inherited <= previous_debt) IS NOT TRUE
  ) THEN
    RAISE EXCEPTION 'Công nợ chuyển kỳ không khớp nguồn. Đối chiếu hoá đơn trước khi quyết toán.' USING ERRCODE = 'PT409';
  END IF;

  -- Một lần tính cho toàn bộ tập đã khoá. Ghi CT vào hoá đơn gánh:
  -- khi gánh PAID, settle_previous_debt_sources tự tính lại hoá đơn gốc.
  SELECT coalesce(sum(o.effective_outstanding),0),
         coalesce(jsonb_object_agg(o.invoice_id, o.effective_outstanding_at_carrier), '{}'::jsonb)
    INTO v_debt, v_debt_by_invoice
    FROM public.invoice_effective_outstanding_v1(v_collectible_ids) o;
  IF (SELECT count(*) FROM jsonb_object_keys(v_debt_by_invoice)) <> cardinality(v_collectible_ids)
     OR v_debt IS DISTINCT FROM (SELECT coalesce(sum(value::numeric),0) FROM jsonb_each_text(v_debt_by_invoice)) THEN
    RAISE EXCEPTION 'Chưa thể phân bổ đủ công nợ khi quyết toán.' USING ERRCODE = 'PT409';
  END IF;
  IF v_debt IS DISTINCT FROM COALESCE(p_outstanding_debt,0) THEN$new$),
    ($old$    SELECT id, COALESCE(total_amount,0) - COALESCE(paid_amount,0) AS remaining FROM public.invoices
     WHERE (id = ANY(v_collectible_ids) OR id = v_settle_inv)
       AND COALESCE(total_amount,0) - COALESCE(paid_amount,0) > 0
     ORDER BY billing_month, created_at, id
$old$, $new$    SELECT id, CASE WHEN id = v_settle_inv THEN total_amount - coalesce(paid_amount,0)
                    ELSE (v_debt_by_invoice->>id::text)::numeric END AS remaining
      FROM public.invoices
     WHERE id = ANY(v_collectible_ids) OR id = v_settle_inv
     ORDER BY billing_month, created_at, id
$new$),
    ($old$    IF v_pay > 0 THEN
      INSERT INTO payments$old$, $new$    IF v_pay > 0 THEN
      v_applied_to_invoices := v_applied_to_invoices + v_pay;
      INSERT INTO payments$new$),
    ($old$  -- 3. CẶP BÚT TOÁN NỘI BỘ$old$, $new$  -- Nếu trigger tất toán hoặc chuỗi chuyển kỳ không khớp, huỷ cả giao dịch.
  IF v_settle_inv IS NOT NULL THEN
    v_collectible_ids := array_append(v_collectible_ids, v_settle_inv);
  END IF;
  SELECT coalesce(sum(greatest(o.effective_outstanding,0)),0) INTO v_after
    FROM public.invoice_effective_outstanding_v1(v_collectible_ids) o;
  IF v_applied_to_invoices IS DISTINCT FROM
        (CASE WHEN p_shortfall_mode = 'DEBT' THEN v_applied ELSE v_charges END)
     OR v_after IS DISTINCT FROM v_charges - v_applied_to_invoices THEN
    RAISE EXCEPTION 'Công nợ sau cấn trừ không khớp. Hãy đối chiếu lại các kỳ.' USING ERRCODE = 'PT409';
  END IF;

  -- 3. CẶP BÚT TOÁN NỘI BỘ$new$)
  ) edits
  LOOP
    IF array_length(string_to_array(body,original),1) <> 2 THEN
      RAISE EXCEPTION 'Sai điểm nối %', fn USING ERRCODE = '55000';
    END IF;
    body := replace(body,original,revised);
  END LOOP;
  EXECUTE body;
  IF md5(pg_get_functiondef(fn)) <> '13abc3de0a3bc140e36de8f4f9b06bf0' THEN
    RAISE EXCEPTION 'Sai kết quả cập nhật %', fn USING ERRCODE = '55000';
  END IF;
END
$patch$;
