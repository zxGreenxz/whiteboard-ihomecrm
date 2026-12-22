-- =============================================================================
-- bao_cao_loi_nhuan_doc_gop — gom các lượt đọc lúc mở Báo cáo Lợi Nhuận (chủ yêu cầu 23/12/2026)
-- =============================================================================
-- VÌ SAO
--   Đo trên TEST 23/12/2026 (chủ công ty, tháng 12, mọi toà): mở màn gửi 59 lệnh. Số chính là 9 lệnh nối đuôi (~2,1 giây) dù máy chủ
--   chỉ cần ~0,45 giây; tách tiền hoá đơn mất hơn 5 giây vì mỗi dòng chạy lại toàn bộ RLS của phiếu và hoá đơn.
--
-- LÀM GÌ
--   Năm hàm ĐỌC mới trả DỮ LIỆU THÔ trong một lệnh. Mọi hàm là INVOKER nên RLS của người gọi áp dụng như khi đọc bảng. Luật tính (phân bổ
--   kỳ, chờ duyệt, KQKD theo dòng, ghi chú phòng, đối chiếu hoa hồng) vẫn ở web, không chép sang SQL.
--   1. profit_report_month_rows_v1      phiếu của tháng + hạng mục. Chi tiết vẫn qua read_income_expense_details_v1 nên hạng mục bị RLS che
--                                       vẫn bị báo thiếu, không thành "phiếu không có hạng mục".
--   2. profit_report_invoices_v1        hoá đơn của tháng (hoặc theo id) cho tên, còn thiếu, hoá đơn tháng đầu, kỳ tiền phòng.
--   3. profit_report_verification_v1    sáu lượt của thanh kiểm chứng, gọi đúng các hàm thống kê đang dùng.
--   4. profit_report_rooms_v1           phòng, hợp đồng, hoá đơn kỳ, thanh lý, chuyển phòng cho ghi chú phòng.
--   5. profit_commission_checks_read_v1 hợp đồng, phiếu, theo dõi, bút toán cho đối chiếu hoa hồng.
--   Tách tiền hoá đơn: hai hàm nhiều-dòng giữ luật (income_vouchers_splittable_v1, invoice_amount_columns_v1); hai hàm một-dòng mà gói quyết
--   toán và dự kiến đang gọi nay gọi lại chúng; invoice_amount_parts_v1 đọc cả danh sách một lượt. Kết quả từng dòng không đổi.
--
-- ĐƯỜNG LÙI
--   Web cũ không gọi năm hàm mới. Lùi phần tách tiền: CREATE OR REPLACE ba hàm bằng thân trong 20261025165112.
-- =============================================================================

BEGIN;

SET LOCAL lock_timeout = '15s';

-- 1. Phiếu của tháng ----------------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.profit_report_month_rows_v1(
  p_month                text,
  p_building_ids         uuid[]  DEFAULT NULL,
  p_room_ids             uuid[]  DEFAULT NULL,
  p_type                 text    DEFAULT NULL,
  p_approval             text    DEFAULT NULL,
  p_business_result_only boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path TO ''
AS $fn$
DECLARE
  v_from date;
  v_to   date;
  v_ung  jsonb;
  v_so   integer;
  v_lo   record;
  v_rows jsonb := '[]'::jsonb;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'profit_report_denied' USING ERRCODE = '42501';
  END IF;
  IF p_month IS NULL OR p_month !~ '^\d{4}-(0[1-9]|1[0-2])$' THEN
    RAISE EXCEPTION 'profit_report_month_invalid' USING ERRCODE = '22023';
  END IF;
  v_from := pg_catalog.to_date(p_month, 'YYYY-MM');
  v_to   := (v_from + interval '1 month' - interval '1 day')::date;

  -- Phiếu gắn hoá đơn xếp theo tháng của HOÁ ĐƠN. Phiếu khác: có hạng mục mà kỳ chạm tháng, hoặc ngày phiếu trong tháng.
  -- nhanh: INVOICE | PERIOD | DATED (DATED = chỉ vì ngày phiếu, web chỉ dùng khi phiếu không có hạng mục nào).
  WITH ung AS (
    SELECT v.id, v.organization_id,
           CASE WHEN v.invoice_id IS NOT NULL THEN 'INVOICE' WHEN k.co_ky OR k.khong_ky THEN 'PERIOD' ELSE 'DATED' END AS nhanh,
           (SELECT r.name FROM public.rooms r WHERE r.id = v.room_id) AS phong
      FROM public.income_expenses v
     CROSS JOIN LATERAL (
       SELECT v.invoice_id IS NULL AND EXISTS (
                SELECT 1 FROM public.income_expense_items i
                 WHERE i.income_expense_id = v.id AND i.start_date <= v_to AND i.end_date >= v_from) AS co_ky,
              v.invoice_id IS NULL AND v.voucher_date BETWEEN v_from AND v_to AND EXISTS (
                SELECT 1 FROM public.income_expense_items i
                 WHERE i.income_expense_id = v.id AND i.start_date IS NULL AND i.end_date IS NULL) AS khong_ky
     ) k
     WHERE v.deleted_at IS NULL
       AND (COALESCE(pg_catalog.cardinality(p_building_ids), 0) = 0 OR v.building_id = ANY (p_building_ids))
       AND (COALESCE(pg_catalog.cardinality(p_room_ids), 0) = 0 OR v.room_id = ANY (p_room_ids))
       AND (p_type IS NULL OR v.type = p_type)
       AND (p_approval IS NULL
            OR (p_approval = 'ALL_ACTIVE' AND v.approval_status IN ('APPROVED', 'UNAPPROVED'))
            OR v.approval_status = p_approval)
       AND (NOT COALESCE(p_business_result_only, false) OR v.business_result_accounting IS DISTINCT FROM false)
       AND CASE WHEN v.invoice_id IS NOT NULL
                THEN EXISTS (SELECT 1 FROM public.invoices n WHERE n.id = v.invoice_id AND n.billing_month = p_month)
                ELSE v.voucher_date BETWEEN v_from AND v_to OR k.co_ky END
  )
  SELECT COALESCE(pg_catalog.jsonb_object_agg(u.id, pg_catalog.jsonb_build_object('o', u.organization_id, 'n', u.nhanh, 'p', u.phong)), '{}'::jsonb),
         pg_catalog.count(*)::integer
    INTO v_ung, v_so
    FROM ung u;

  -- read_income_expense_details_v1 nhận tối đa 200 phiếu của một công ty mỗi lần.
  FOR v_lo IN
    SELECT x.org, pg_catalog.array_agg(x.id) AS ids
      FROM (SELECT (e.value->>'o')::uuid AS org, e.key::uuid AS id,
                   (pg_catalog.row_number() OVER (PARTITION BY e.value->>'o' ORDER BY e.key) - 1) / 200 AS lo
              FROM pg_catalog.jsonb_each(v_ung) e) x
     GROUP BY x.org, x.lo
  LOOP
    SELECT v_rows || COALESCE(pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'branch', v_ung->(d.value->'header'->>'id')->>'n',
               'room_name', v_ung->(d.value->'header'->>'id')->>'p',
               'building_name', d.value->'building_name',
               'expected_item_count', d.value->'expected_item_count',
               'items_complete', d.value->'items_complete',
               'issues', d.value->'issues',
               'id', d.value->'header'->'id',
               'organization_id', d.value->'header'->'organization_id',
               'code', d.value->'header'->'code',
               'name', d.value->'header'->'name',
               'type', d.value->'header'->'type',
               'voucher_date', d.value->'header'->'voucher_date',
               'approval_status', d.value->'header'->'approval_status',
               'business_result_accounting', d.value->'header'->'business_result_accounting',
               'building_id', d.value->'header'->'building_id',
               'room_id', d.value->'header'->'room_id',
               'invoice_id', d.value->'header'->'invoice_id',
               'total_amount', d.value->'header'->'total_amount',
               'items', (SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                                  'id', i.value->'id',
                                  'income_expense_type_id', i.value->'income_expense_type_id',
                                  'type_name', i.value->'type_name',
                                  'category', i.value->'category',
                                  'is_deposit', i.value->'is_deposit',
                                  'accounting_class', i.value->'accounting_class',
                                  'amount', i.value->'amount',
                                  'quantity', i.value->'quantity',
                                  'unit_price', i.value->'unit_price',
                                  'start_date', i.value->'start_date',
                                  'end_date', i.value->'end_date') ORDER BY i.ord), '[]'::jsonb)
                           FROM pg_catalog.jsonb_array_elements(d.value->'items') WITH ORDINALITY AS i(value, ord))
             )), '[]'::jsonb)
      INTO v_rows
      FROM pg_catalog.jsonb_array_elements(public.read_income_expense_details_v1(v_lo.org, v_lo.ids)->'rows') AS d(value);
  END LOOP;

  -- expected: số phiếu phải có. Web so lại, thiếu một phiếu cũng báo lỗi thay vì cộng thiếu tiền.
  RETURN pg_catalog.jsonb_build_object('month', p_month, 'expected', v_so, 'rows', v_rows);
END
$fn$;

-- 2. Hoá đơn của các dòng thu -------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.profit_report_invoices_v1(
  p_organization_id uuid   DEFAULT NULL,
  p_month           text   DEFAULT NULL,
  p_invoice_ids     uuid[] DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path TO ''
AS $fn$
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'profit_report_denied' USING ERRCODE = '42501';
  END IF;
  -- Đúng một cách gọi: cả tháng của một công ty, hoặc danh sách id.
  IF (p_invoice_ids IS NULL) = (p_month IS NULL)
     OR (p_month IS NOT NULL AND (p_organization_id IS NULL OR p_month !~ '^\d{4}-(0[1-9]|1[0-2])$'))
     OR pg_catalog.cardinality(p_invoice_ids) > 5000 THEN
    RAISE EXCEPTION 'profit_report_invoices_invalid' USING ERRCODE = '22023';
  END IF;
  RETURN (
    WITH hd AS (
      SELECT n.id, n.contract_id, n.total_amount, n.paid_amount, n.remaining_amount, n.kind, n.billing_month, n.notes, n.issue_date
        FROM public.invoices n
       WHERE n.deleted_at IS NULL
         AND CASE WHEN p_month IS NOT NULL
                  THEN n.billing_month = p_month AND n.organization_id = p_organization_id
                  ELSE n.id = ANY (p_invoice_ids) END
    ),
    muc AS (
      SELECT i.invoice_id, pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'type', i.type, 'description', i.description, 'from_date', i.from_date, 'to_date', i.to_date, 'amount', i.amount)) AS ds
        FROM public.invoice_items i
       WHERE i.invoice_id IN (SELECT hd.id FROM hd)
       GROUP BY i.invoice_id
    )
    SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
             'id', hd.id, 'total_amount', hd.total_amount, 'paid_amount', hd.paid_amount, 'remaining_amount', hd.remaining_amount,
             'kind', hd.kind, 'billing_month', hd.billing_month, 'notes', hd.notes, 'issue_date', hd.issue_date,
             'contract', CASE WHEN c.id IS NOT NULL THEN pg_catalog.jsonb_build_object(
               'id', c.id, 'start_billing_date', c.start_billing_date, 'total_deposit', c.total_deposit, 'deposit_paid', c.deposit_paid) END,
             'invoice_items', COALESCE(muc.ds, '[]'::jsonb)) ORDER BY hd.id), '[]'::jsonb)
      FROM hd
      LEFT JOIN public.contracts c ON c.id = hd.contract_id
      LEFT JOIN muc ON muc.invoice_id = hd.id
  );
END
$fn$;

-- 3. Thanh kiểm chứng ---------------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.profit_report_verification_v1(
  p_month            text,
  p_internal_sources text[],
  p_building_ids     uuid[]  DEFAULT NULL,
  p_type             text    DEFAULT NULL,
  p_pnl_only         boolean DEFAULT true,
  p_accrual          boolean DEFAULT true
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path TO ''
AS $fn$
DECLARE
  v_from date;
  v_to   date;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'profit_report_denied' USING ERRCODE = '42501';
  END IF;
  IF p_month IS NULL OR p_month !~ '^\d{4}-(0[1-9]|1[0-2])$' THEN
    RAISE EXCEPTION 'profit_report_month_invalid' USING ERRCODE = '22023';
  END IF;
  v_from := pg_catalog.to_date(p_month, 'YYYY-MM');
  v_to   := (v_from + interval '1 month' - interval '1 day')::date;
  RETURN pg_catalog.jsonb_build_object(
    'draft', (SELECT pg_catalog.to_jsonb(s) FROM public.get_income_expense_layer_stats(p_building_ids => p_building_ids, p_type => p_type,
                p_start_date => v_from, p_end_date => v_to, p_internal_sources => p_internal_sources, p_approval => 'UNAPPROVED') s),
    'approved', (SELECT pg_catalog.to_jsonb(s) FROM public.get_income_expense_layer_stats(p_building_ids => p_building_ids, p_type => p_type,
                p_start_date => v_from, p_end_date => v_to, p_internal_sources => p_internal_sources, p_approval => 'APPROVED') s),
    'kqkd', CASE WHEN p_pnl_only THEN
              (SELECT pg_catalog.to_jsonb(s) FROM public.get_income_expense_layer_stats(p_building_ids => p_building_ids, p_type => p_type,
                p_start_date => v_from, p_end_date => v_to, p_internal_sources => p_internal_sources, p_approval => 'APPROVED', p_kqkd_only => true) s) END,
    'cancelled', (SELECT pg_catalog.to_jsonb(s) FROM public.get_income_expense_layer_stats(p_building_ids => p_building_ids, p_type => p_type,
                p_start_date => v_from, p_end_date => v_to, p_internal_sources => p_internal_sources, p_approval => 'CANCELLED', p_kqkd_only => true) s),
    'engine', CASE WHEN p_pnl_only AND p_accrual THEN
              (SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(f)), '[]'::jsonb)
                 FROM public.fa_monthly_pnl_accrual(v_from, v_to, p_building_ids) f) END,
    'invoice', (SELECT pg_catalog.to_jsonb(h) FROM public.get_invoice_statistics_v2(p_billing_month => p_month, p_building_ids => p_building_ids) h LIMIT 1)
  );
END
$fn$;

-- 4. Ghi chú phòng ------------------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.profit_report_rooms_v1(p_month_end date, p_building_ids uuid[] DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path TO ''
AS $fn$
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'profit_report_denied' USING ERRCODE = '42501';
  END IF;
  IF p_month_end IS NULL THEN
    RAISE EXCEPTION 'profit_report_month_invalid' USING ERRCODE = '22023';
  END IF;
  RETURN (
    WITH phong AS (
      SELECT r.id, r.name, r.status, r.building_id, b.name AS building_name
        FROM public.rooms r
        LEFT JOIN public.buildings b ON b.id = r.building_id
       WHERE r.deleted_at IS NULL
         AND (COALESCE(pg_catalog.cardinality(p_building_ids), 0) = 0 OR r.building_id = ANY (p_building_ids))
    ),
    hd AS (
      SELECT c.id, c.room_id, c.status, c.start_date, c.start_billing_date, c.end_date, c.actual_end_date, c.contract_number
        FROM public.contracts c
       WHERE c.deleted_at IS NULL AND c.room_id IN (SELECT phong.id FROM phong)
    )
    SELECT pg_catalog.jsonb_build_object(
      'rooms', (SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(p) ORDER BY p.id), '[]'::jsonb) FROM phong p),
      'contracts', (SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(h) ORDER BY h.id), '[]'::jsonb) FROM hd h),
      'invoices', (SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(x) ORDER BY x.id), '[]'::jsonb)
                     FROM (SELECT n.id, n.contract_id, n.status, n.kind, n.total_amount, n.paid_amount, n.remaining_amount, public.is_overdue(n) AS is_overdue
                             FROM public.invoices n
                            WHERE n.billing_month = pg_catalog.to_char(p_month_end, 'YYYY-MM') AND n.deleted_at IS NULL AND n.status <> 'CANCELLED'
                              AND n.contract_id IN (SELECT hd.id FROM hd)) x),
      -- Dư cũng được: hàm dựng ghi chú tự lọc theo hợp đồng và phòng cần.
      'terminations', (SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(x)), '[]'::jsonb)
                         FROM (SELECT t.contract_id, t.termination_type, t.termination_date, t.actual_move_out_date, t.status
                                 FROM public.contract_terminations t
                                WHERE t.contract_id IN (SELECT hd.id FROM hd WHERE hd.status <> 'ACTIVE')) x),
      'transfers', (SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(x)), '[]'::jsonb)
                      FROM (SELECT t.old_room_id, t.transfer_type, t.transfer_date, t.status
                              FROM public.contract_transfers t
                             WHERE t.old_room_id IN (SELECT phong.id FROM phong) AND t.status IN ('APPROVED', 'COMPLETED')) x)
    )
  );
END
$fn$;

-- 5. Đối chiếu hoa hồng -------------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.profit_commission_checks_read_v1(
  p_organization_id uuid,
  p_building_ids    uuid[],
  p_month           text,
  p_room_id         uuid DEFAULT NULL,
  p_contract_id     uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path TO ''
AS $fn$
DECLARE
  v_from        date;
  v_quyen       jsonb;
  v_hop_dong    jsonb;
  v_ids         uuid[];
  v_phong       uuid[];
  v_phieu       jsonb;
  v_theo_doi    jsonb := '[]'::jsonb;
  v_ma_but_toan uuid[];
  v_but_toan    jsonb;
  v_i           integer;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'profit_report_denied' USING ERRCODE = '42501';
  END IF;
  IF p_organization_id IS NULL OR COALESCE(pg_catalog.cardinality(p_building_ids), 0) = 0
     OR p_month IS NULL OR p_month !~ '^\d{4}-(0[1-9]|1[0-2])$' THEN
    RAISE EXCEPTION 'profit_commission_checks_invalid' USING ERRCODE = '22023';
  END IF;
  v_from  := pg_catalog.to_date(p_month, 'YYYY-MM');
  v_quyen := public.get_my_permissions_v2(p_organization_id);

  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'id', c.id, 'organization_id', c.organization_id, 'contract_number', c.contract_number, 'start_date', c.start_date,
           'signed_date', c.signed_date, 'status', c.status, 'room_id', c.room_id,
           'room', pg_catalog.jsonb_build_object('id', r.id, 'name', r.name, 'building_id', r.building_id,
             'building', CASE WHEN b.id IS NOT NULL THEN pg_catalog.jsonb_build_object('name', b.name) END)) ORDER BY c.start_date, c.id), '[]'::jsonb),
         COALESCE(pg_catalog.array_agg(c.id ORDER BY c.start_date, c.id), '{}'::uuid[]),
         COALESCE(pg_catalog.array_agg(DISTINCT c.room_id), '{}'::uuid[])
    INTO v_hop_dong, v_ids, v_phong
    FROM public.contracts c
    JOIN public.rooms r ON r.id = c.room_id
    LEFT JOIN public.buildings b ON b.id = r.building_id
   WHERE c.organization_id = p_organization_id
     AND r.building_id = ANY (p_building_ids)
     AND c.deleted_at IS NULL
     AND c.status <> 'DRAFT'
     AND (p_room_id IS NULL OR c.room_id = p_room_id)
     AND CASE WHEN p_contract_id IS NOT NULL THEN c.id = p_contract_id
              ELSE c.start_date BETWEEN v_from AND (v_from + interval '1 month' - interval '1 day')::date END;

  -- Phiếu gắn đúng hợp đồng (mọi kỳ) và phiếu của các phòng đó chưa gắn hợp đồng nào (web tách riêng, không đoán theo tên phòng).
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'id', v.id, 'organization_id', v.organization_id, 'code', v.code, 'contract_id', v.contract_id, 'room_id', v.room_id,
           'building_id', v.building_id, 'type', v.type, 'deleted_at', v.deleted_at, 'total_amount', v.total_amount, 'voucher_date', v.voucher_date,
           'commission_kind', v.commission_kind, 'system_source', v.system_source, 'approval_status', v.approval_status,
           'posting_status', v.posting_status, 'active_posting_id_v2', v.active_posting_id_v2,
           'business_result_accounting', v.business_result_accounting, 'invoice_id', v.invoice_id,
           'invoice', (SELECT pg_catalog.jsonb_build_object('billing_month', n.billing_month) FROM public.invoices n WHERE n.id = v.invoice_id),
           'items', (SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                              'id', i.id, 'start_date', i.start_date, 'end_date', i.end_date, 'accounting_class', i.accounting_class,
                              'income_expense_type_id', i.income_expense_type_id,
                              'expense_type', CASE WHEN t.id IS NOT NULL THEN
                                pg_catalog.jsonb_build_object('name', t.name, 'category', t.category, 'is_deposit', t.is_deposit) END)), '[]'::jsonb)
                       FROM public.income_expense_items i
                       LEFT JOIN public.income_expense_types t ON t.id = i.income_expense_type_id
                      WHERE i.income_expense_id = v.id)) ORDER BY v.id), '[]'::jsonb)
    INTO v_phieu
    FROM public.income_expenses v
   WHERE v.organization_id = p_organization_id
     AND v.type = 'EXPENSE'
     AND v.deleted_at IS NULL
     AND v.approval_status <> 'CANCELLED'
     AND (v.contract_id = ANY (v_ids) OR (v.contract_id IS NULL AND v.room_id = ANY (v_phong)));

  FOR v_i IN 1 .. pg_catalog.cardinality(v_ids) BY 50 LOOP
    v_theo_doi := v_theo_doi || pg_catalog.jsonb_build_array(public.list_contract_commission_followups_v2(
      p_organization_id => p_organization_id, p_contract_ids => v_ids[v_i : v_i + 49], p_kind => 'broker', p_limit => 100, p_offset => 0,
      p_unresolved_only => false));
  END LOOP;

  -- Mảng id để tra theo khoá chính: RLS của bút toán tính theo từng dòng, quét cả bảng mất hơn 1 giây.
  SELECT pg_catalog.array_agg((x.value->>'active_posting_id_v2')::uuid) INTO v_ma_but_toan
    FROM pg_catalog.jsonb_array_elements(v_phieu) x
   WHERE x.value->>'posting_status' = 'POSTED' AND x.value->>'contract_id' IS NOT NULL AND x.value->>'active_posting_id_v2' IS NOT NULL;
  -- Không đọc được bút toán thì ngày chi "chưa rõ" (NULL), không làm mất phiếu.
  BEGIN
    SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id', g.id, 'posted_on', g.posted_on)), '[]'::jsonb)
      INTO v_but_toan
      FROM public.income_expense_postings g
     WHERE g.organization_id = p_organization_id
       AND g.id = ANY (v_ma_but_toan);
  EXCEPTION WHEN insufficient_privilege THEN
    v_but_toan := NULL;
  END;

  RETURN pg_catalog.jsonb_build_object(
    'permissions', pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
      '__superadmin', v_quyen->'__superadmin',
      'contracts', pg_catalog.jsonb_build_object('view', v_quyen->'contracts'->'view'),
      'buildings', pg_catalog.jsonb_build_object('view', v_quyen->'buildings'->'view'),
      'income_expenses', pg_catalog.jsonb_build_object('view', v_quyen->'income_expenses'->'view'))),
    'restricted', public.can_view_restricted_ie(),
    'contracts', v_hop_dong,
    'vouchers', v_phieu,
    'followups', v_theo_doi,
    'postings', v_but_toan);
END
$fn$;

-- 6. Tách tiền hoá đơn: luật nằm ở hàm nhiều dòng, hàm một dòng gọi lại ----------------------------------------------------------------------
-- Mỗi phiếu đọc được một dòng. Phiếu không đọc được / đã xoá thì không có dòng.
CREATE OR REPLACE FUNCTION public.income_vouchers_splittable_v1(p_voucher_ids uuid[])
RETURNS TABLE (voucher_id uuid, invoice_id uuid, splittable boolean)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path TO ''
AS $fn$
  SELECT v.id, v.invoice_id,
         v.type::text = 'INCOME'
     AND v.invoice_id IS NOT NULL
     AND v.business_result_accounting IS DISTINCT FROM false
     AND NOT COALESCE(v.has_restricted_item, false)
     AND COALESCE(v.system_source, '') NOT LIKE 'termination.%'
     AND (SELECT count(DISTINCT i.income_expense_type_id)
            FROM public.income_expense_items i
           WHERE i.income_expense_id = v.id
             AND (v.business_result_accounting IS TRUE OR i.accounting_class = 'PNL')) = 1
    FROM public.income_expenses v
   WHERE v.id = ANY (p_voucher_ids)
     AND v.deleted_at IS NULL;
$fn$;

CREATE OR REPLACE FUNCTION public.income_voucher_splittable_v1(p_voucher_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path TO ''
AS $fn$
  SELECT s.splittable FROM public.income_vouchers_splittable_v1(ARRAY[p_voucher_id]) s;
$fn$;

-- Tổng từng cột của hoá đơn. cot NULL = dòng không phải doanh thu (cọc, NON_PNL). Dòng DISCOUNT chỉ là chi tiết của discount_amount
-- (không nằm trong subtotal) nên bỏ, kẻo trừ giảm trừ hai lần.
CREATE OR REPLACE FUNCTION public.invoice_amount_columns_v1(p_invoice_ids uuid[])
RETURNS TABLE (invoice_id uuid, total_amount numeric, non_revenue numeric, discount_amount numeric, previous_debt numeric,
               rent numeric, electric numeric, water numeric, service numeric, other numeric)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path TO ''
AS $fn$
  SELECT inv.id, inv.total_amount,
         sum(d.tien) FILTER (WHERE d.invoice_id IS NOT NULL AND d.cot IS NULL), inv.discount_amount, inv.previous_debt,
         sum(d.tien) FILTER (WHERE d.cot = 'RENT'),
         sum(d.tien) FILTER (WHERE d.cot = 'ELECTRIC'),
         sum(d.tien) FILTER (WHERE d.cot = 'WATER'),
         sum(d.tien) FILTER (WHERE d.cot = 'SERVICE'),
         sum(d.tien) FILTER (WHERE d.cot = 'OTHER')
    FROM public.invoices inv
    LEFT JOIN (
      SELECT ii.invoice_id,
             CASE WHEN ii.accounting_class = 'REVENUE'
                  THEN public.invoice_item_column_v1(ii.type::text, s.name, ii.description)
             END AS cot,
             COALESCE(ii.amount, 0) AS tien
        FROM public.invoice_items ii
        LEFT JOIN public.services s ON s.id = ii.service_id
       WHERE ii.invoice_id = ANY (p_invoice_ids)
         AND ii.type::text <> 'DISCOUNT'
    ) d ON d.invoice_id = inv.id
   WHERE inv.id = ANY (p_invoice_ids)
     AND inv.deleted_at IS NULL
   GROUP BY inv.id, inv.total_amount, inv.discount_amount, inv.previous_debt;
$fn$;

CREATE OR REPLACE FUNCTION public.invoice_amount_parts_for_v1(p_invoice_id uuid, p_amount numeric)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path TO ''
AS $fn$
  SELECT public.invoice_amount_split_v1(p_amount, c.total_amount, c.non_revenue, c.discount_amount, c.previous_debt,
           c.rent, c.electric, c.water, c.service, c.other)
    FROM public.invoice_amount_columns_v1(ARRAY[p_invoice_id]) c;
$fn$;

CREATE OR REPLACE FUNCTION public.invoice_amount_parts_v1(p_rows jsonb)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path TO ''
AS $fn$
DECLARE
  v_phieu   uuid[];
  v_hoa_don uuid[];
BEGIN
  IF current_user <> 'authenticated' OR auth.uid() IS NULL THEN
    RAISE EXCEPTION 'invoice_amount_parts_denied' USING ERRCODE = '42501';
  END IF;
  IF p_rows IS NULL OR pg_catalog.jsonb_typeof(p_rows) <> 'array' OR pg_catalog.jsonb_array_length(p_rows) > 3000
     OR EXISTS (SELECT 1 FROM pg_catalog.jsonb_array_elements(p_rows) AS e(v)
                 WHERE pg_catalog.jsonb_typeof(e.v->'voucher_ids') IS DISTINCT FROM 'array'
                    OR pg_catalog.jsonb_array_length(e.v->'voucher_ids') > 200) THEN
    RAISE EXCEPTION 'invoice_amount_parts_invalid' USING ERRCODE = '22023';
  END IF;
  SELECT pg_catalog.array_agg(DISTINCT p.id::uuid) INTO v_phieu
    FROM pg_catalog.jsonb_array_elements(p_rows) AS e(v)
   CROSS JOIN LATERAL pg_catalog.jsonb_array_elements_text(e.v->'voucher_ids') AS p(id);
  SELECT pg_catalog.array_agg(DISTINCT (e.v->>'invoice_id')::uuid) INTO v_hoa_don
    FROM pg_catalog.jsonb_array_elements(p_rows) AS e(v);
  RETURN COALESCE((
    WITH r AS MATERIALIZED (
      SELECT e.ord, e.v->>'key' AS k, (e.v->>'invoice_id')::uuid AS hoa_don, (e.v->>'amount')::numeric AS so_tien,
             ARRAY(SELECT p.id::uuid FROM pg_catalog.jsonb_array_elements_text(e.v->'voucher_ids') AS p(id)) AS phieu
        FROM pg_catalog.jsonb_array_elements(p_rows) WITH ORDINALITY AS e(v, ord)
    ),
    -- Mỗi phiếu và mỗi hoá đơn chỉ đọc MỘT lượt cho cả danh sách, RLS không chạy lại theo từng dòng.
    ph AS MATERIALIZED (SELECT * FROM public.income_vouchers_splittable_v1(v_phieu)),
    hd AS MATERIALIZED (SELECT * FROM public.invoice_amount_columns_v1(v_hoa_don))
    SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('key', r.k) || x.phan ORDER BY r.ord)
      FROM r
      JOIN hd ON hd.invoice_id = r.hoa_don
     CROSS JOIN LATERAL (SELECT public.invoice_amount_split_v1(r.so_tien, hd.total_amount, hd.non_revenue, hd.discount_amount, hd.previous_debt,
                                  hd.rent, hd.electric, hd.water, hd.service, hd.other) AS phan) x
     WHERE x.phan IS NOT NULL
       AND pg_catalog.cardinality(r.phieu) > 0
       -- mọi phiếu của dòng thuộc đúng hoá đơn này và qua điều kiện tách (như gói quyết toán)
       AND NOT EXISTS (
         SELECT 1
           FROM pg_catalog.unnest(r.phieu) AS p(id)
           LEFT JOIN ph ON ph.voucher_id = p.id
          WHERE NOT COALESCE(ph.splittable AND ph.invoice_id = r.hoa_don, false))
  ), '[]'::jsonb);
END
$fn$;

-- Quyền: chỉ người đã đăng nhập. Mọi hàm là INVOKER nên cấp chạy không mở thêm dòng nào.
DO $quyen$
DECLARE v_ham text;
BEGIN
  FOREACH v_ham IN ARRAY ARRAY[
    'public.profit_report_month_rows_v1(text,uuid[],uuid[],text,text,boolean)',
    'public.profit_report_invoices_v1(uuid,text,uuid[])',
    'public.profit_report_verification_v1(text,text[],uuid[],text,boolean,boolean)',
    'public.profit_report_rooms_v1(date,uuid[])',
    'public.profit_commission_checks_read_v1(uuid,uuid[],text,uuid,uuid)',
    'public.income_vouchers_splittable_v1(uuid[])',
    'public.invoice_amount_columns_v1(uuid[])',
    'public.income_voucher_splittable_v1(uuid)',
    'public.invoice_amount_parts_for_v1(uuid,numeric)',
    'public.invoice_amount_parts_v1(jsonb)'] LOOP
    EXECUTE pg_catalog.format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, service_role', v_ham::regprocedure);
    EXECUTE pg_catalog.format('GRANT EXECUTE ON FUNCTION %s TO authenticated', v_ham::regprocedure);
  END LOOP;
END
$quyen$;

-- Tự kiểm: hàm nào thành DEFINER hoặc mở cho khách thì lùi cả migration.
DO $kiem$
DECLARE v_sai text;
BEGIN
  SELECT pg_catalog.string_agg(p.proname, ', ') INTO v_sai
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace AND n.nspname = 'public'
   WHERE p.proname IN ('profit_report_month_rows_v1', 'profit_report_invoices_v1', 'profit_report_verification_v1', 'profit_report_rooms_v1',
                       'profit_commission_checks_read_v1', 'income_vouchers_splittable_v1', 'invoice_amount_columns_v1',
                       'income_voucher_splittable_v1', 'invoice_amount_parts_for_v1', 'invoice_amount_parts_v1')
     AND (p.prosecdef OR p.provolatile = 'v' OR pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE')
          OR NOT pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE'));
  IF v_sai IS NOT NULL THEN
    RAISE EXCEPTION 'Hàm đọc báo cáo lợi nhuận sai quyền: %', v_sai USING ERRCODE = '55000';
  END IF;
END
$kiem$;

COMMIT;
