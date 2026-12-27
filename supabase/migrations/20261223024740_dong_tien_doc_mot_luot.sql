-- Báo cáo Dòng tiền: đọc sổ một lượt, hỏi quyền theo toà.
--
-- VÌ SAO: production mất hơn 4 giây cho mỗi lệnh, màn gọi hai lệnh cùng đi qua hàm này (cashbook_cash_flow_v1 và …_profit_payout_v1).
--   Bản cũ đếm dòng sổ và tìm bút toán đảo lại từ đầu cho từng bút toán (hơn 5.000 lần), và hỏi quyền xem toà cho từng dòng.
--   Tệ hơn, gọi tới lần thứ sáu trên cùng một kết nối thì Postgres đổi sang kế hoạch chung và mất 24 tới 34 giây (đo TEST 23/12/2026).
-- LÀM GÌ: cùng số dòng, cùng số tiền, cùng luật quyền.
--   · đếm dòng sổ và gom bút toán đã bị đảo một lượt cho cả công ty;
--   · hỏi quyền mỗi toà một lần. KHÔNG thay bằng accessible_building_ids(): hàm đó bỏ toà đã xoá mềm, làm thiếu dòng;
--   · luôn lập kế hoạch theo đúng tham số (plan_cache_mode), nên không còn lần thứ sáu bị kẹt.
-- ĐÃ SO trên TEST: 34 bộ lọc × 4 người dùng (có nick 14 trên 20 toà, có người bị cấm một toà) giống từng dòng; hai RPC trả JSON giống hệt.
-- LÙI LẠI: CREATE OR REPLACE bằng thân ở 20261115145954 (thân cũ không có SET plan_cache_mode nên cài đặt mất theo).
-- CHẠY LẠI: vô hại.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- Chặn nếu thân đang chạy khác bản đã rà: có người vá xen giữa thì dừng, không đè.
DO $truoc$
DECLARE v_than text;
BEGIN
  SELECT md5(replace(p.prosrc, chr(13), '')) INTO v_than FROM pg_catalog.pg_proc p WHERE p.oid = to_regprocedure('app_private.cash_flow_external_voucher_rows_v1(uuid,date,date,uuid[])');
  IF v_than IS NULL OR v_than NOT IN ('64e5adf3dc088a797695ead6edff179b', '9ea7ece7e8f3e762ba5b58e5eadb3fdb') THEN
    RAISE EXCEPTION 'app_private.cash_flow_external_voucher_rows_v1(uuid,date,date,uuid[]) KHÁC thân đã rà (%)', COALESCE(v_than, 'không có hàm') USING ERRCODE = '55000';
  END IF;
END
$truoc$;

CREATE OR REPLACE FUNCTION app_private.cash_flow_external_voucher_rows_v1(p_organization_id uuid, p_start date, p_end date, p_building_ids uuid[] DEFAULT NULL::uuid[])
 RETURNS TABLE(day date, building_id uuid, signed_amount numeric, income_expense_id uuid, profit_kind text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app_private'
 SET plan_cache_mode TO 'force_custom_plan'
AS $fn$
DECLARE
  v_scope jsonb;
  v_can_restricted boolean;
  v_demo_users uuid[];
  r record;
BEGIN
  IF auth.uid() IS NULL OR p_organization_id IS NULL
    OR NOT COALESCE(p_organization_id = ANY(public.my_org_ids()), false) THEN
    RAISE EXCEPTION 'cash_flow_denied' USING ERRCODE = '42501';
  END IF;
  IF p_start IS NULL OR p_end IS NULL OR p_start > p_end OR p_end - p_start > 1096 THEN
    RAISE EXCEPTION 'cash_flow_invalid' USING ERRCODE = '22023';
  END IF;
  v_scope := public.finance_my_scope_v1(p_organization_id, 'reports_finance.cash_flow');
  IF v_scope->'allowed' IS DISTINCT FROM 'true'::jsonb THEN
    RAISE EXCEPTION 'cash_flow_denied' USING ERRCODE = '42501';
  END IF;
  v_can_restricted := COALESCE(public.can_view_restricted_ie(), false);
  v_demo_users := public.demo_user_ids();

  FOR r IN
    WITH line_counts AS MATERIALIZED (
      SELECT l.posting_id, count(*) AS n FROM public.income_expense_posting_lines l
       WHERE l.organization_id = p_organization_id GROUP BY l.posting_id
    ), toa_doc_duoc AS MATERIALIZED (
      SELECT x.id FROM public.buildings x WHERE x.organization_id = p_organization_id AND public.can_access_building(x.id)
    ), da_dao AS MATERIALIZED (
      -- Bút toán đã bị đảo: gom một lượt. Không giới hạn ngày/sổ/toà, y như điều kiện gốc.
      SELECT reversal.reversal_of_id AS id FROM public.income_expense_postings reversal
       WHERE reversal.organization_id = p_organization_id AND reversal.event_kind = 'REVERSAL' AND reversal.reversal_of_id IS NOT NULL
    )
    SELECT p.posted_on, ie.building_id, pl.signed_amount, pl.line_kind,
      p.voucher_amount_snapshot, items.internal_amount, items.external_amount,
      lc.n AS line_count,
      ie.id AS ie_id,
      CASE
        WHEN ie.system_source IN ('profit.ledger_payout', 'profit.distribution')
          OR ie.shareholder_id IS NOT NULL OR items.shareholder_item THEN 'SHAREHOLDER'
        WHEN ie.system_source IN ('profit.manager_salary', 'salary.manager')
          OR ie.profit_manager_id IS NOT NULL OR items.manager_item THEN 'MANAGER'
      END AS ie_profit_kind
    FROM public.income_expense_postings p
    JOIN public.organizations org ON org.id = p.organization_id AND NOT org.is_demo
    JOIN public.income_expense_posting_lines pl
      ON pl.posting_id = p.id AND pl.organization_id = p.organization_id
    JOIN public.accounts a ON a.id = pl.account_id AND a.organization_id = p.organization_id
      AND a.deleted_at IS NULL AND NOT COALESCE(a.is_virtual, false)
      AND NOT COALESCE(a.user_id = ANY(v_demo_users), false)
    JOIN line_counts lc ON lc.posting_id = p.id
    LEFT JOIN public.income_expenses ie
      ON ie.id = p.voucher_id AND ie.organization_id = p.organization_id
    LEFT JOIN public.buildings b ON b.id = ie.building_id AND b.organization_id = p.organization_id
    LEFT JOIN LATERAL (
      SELECT COALESCE(sum(item.amount) FILTER (WHERE item.is_transfer), 0) AS internal_amount,
        COALESCE(sum(item.amount) FILTER (WHERE NOT item.is_transfer), 0) AS external_amount,
        COALESCE(bool_or(item.is_shareholder_profit), false) AS shareholder_item,
        COALESCE(bool_or(item.is_manager_salary), false) AS manager_item
      FROM (
        SELECT COALESCE(i.amount, i.quantity * i.unit_price, 0) AS amount,
          COALESCE(t.rule_key = 'noi_bo' OR canonical.rule_key = 'noi_bo', false)
          OR public.nrm_vn(t.name) IN ('ban giao tien mat', 'nhan ban giao tien mat', 'chuyen tien noi bo', 'nhan tien noi bo')
          OR public.nrm_vn(canonical.name) IN ('ban giao tien mat', 'nhan ban giao tien mat', 'chuyen tien noi bo', 'nhan tien noi bo') AS is_transfer,
          COALESCE(t.rule_key = 'chia_loi_nhuan' OR canonical.rule_key = 'chia_loi_nhuan', false) AS is_shareholder_profit,
          COALESCE(t.rule_key = 'luong_dieu_hanh' OR canonical.rule_key = 'luong_dieu_hanh', false) AS is_manager_salary
        FROM public.income_expense_items i
        JOIN public.income_expense_types t ON t.id = i.income_expense_type_id
          AND t.organization_id = p.organization_id
        LEFT JOIN public.income_expense_types canonical ON canonical.id = t.merged_into_id
          AND canonical.organization_id = p.organization_id
        WHERE i.income_expense_id = ie.id
          AND (i.organization_id = p.organization_id OR i.organization_id IS NULL)
      ) item
    ) items ON true
    WHERE p.organization_id = p_organization_id
      -- Dấu hiệu demo/sandbox chính thức, kể cả dữ liệu thử trong org thật.
      -- DEFINER phải giữ các restriction này của accounts/buildings/income_expenses.
      AND NOT COALESCE(p.organization_id = ANY(public.sandbox_org_ids()), false)
      AND NOT COALESCE(ie.user_id = ANY(v_demo_users), false)
      AND NOT COALESCE(b.user_id = ANY(v_demo_users), false)
      AND p.event_kind = 'POSTING'
      AND p.posted_on BETWEEN p_start AND p_end
      AND (p.voucher_id IS NULL OR ie.id IS NOT NULL)
      AND pl.account_id IN (SELECT visible.cashbook_id FROM app_private.ie_visible_cashbook_ids_v1() visible)
      AND (b.id IS NOT NULL AND b.id IN (SELECT t.id FROM toa_doc_duoc t)
          AND (v_scope->'orgWide' = 'true'::jsonb OR v_scope->'buildingIds' ? b.id::text)
        OR ie.building_id IS NULL AND v_scope->'orgWide' = 'true'::jsonb)
      AND (p_building_ids IS NULL OR ie.building_id = ANY(p_building_ids))
      AND (NOT COALESCE(ie.has_restricted_item, false) OR ie.user_id = auth.uid() OR v_can_restricted)
      -- handover_id nằm trên phiếu thu gốc: phải GIỮ phiếu đó. Chỉ loại phiếu chuyển.
      AND ie.handover_transfer_id IS NULL
      AND COALESCE(ie.system_source, '') <> 'handover.transfer'
      -- Không giới hạn ngày/sổ/toà của dòng đảo: đổi kỳ hoặc che dòng đối ứng
      -- không được làm sống lại khoản đã huỷ. Không ghép bằng số tiền/ngày/tên.
      AND p.id NOT IN (SELECT d.id FROM da_dao d)
      -- Chế độ cũ tạo phiếu chi đối ứng thay vì chỉ một event REVERSAL.
      -- Phiếu hoàn cọc/hoàn tiền thật không có liên kết này, vẫn được giữ.
      AND ie.reversal_of_income_expense_id IS NULL
      AND NOT EXISTS (
        SELECT 1 FROM public.income_expenses counter
        JOIN public.income_expense_postings counter_posting
          ON counter_posting.voucher_id = counter.id AND counter_posting.organization_id = counter.organization_id
          AND counter_posting.event_kind = 'POSTING'
        WHERE counter.organization_id = p.organization_id AND counter.reversal_of_income_expense_id = ie.id
          AND NOT EXISTS (
            SELECT 1 FROM public.income_expense_postings counter_reversal
            WHERE counter_reversal.organization_id = counter_posting.organization_id
              AND counter_reversal.reversal_of_id = counter_posting.id AND counter_reversal.event_kind = 'REVERSAL'
          )
      )
  LOOP
    IF r.internal_amount > 0 THEN
      IF r.external_amount = 0 THEN CONTINUE; END IF;
      -- Dòng posting không nối từng item. Chỉ tách phiếu trộn khi phép khớp
      -- là chính xác: một MAIN, không thối/làm tròn, tổng item khớp snapshot.
      -- Không suy tỷ lệ hay loại luôn cả phần thu/chi thật của phiếu trộn.
      IF r.line_count <> 1 OR r.line_kind IS DISTINCT FROM 'MAIN'
        OR abs(r.signed_amount) <> r.internal_amount + r.external_amount
        OR r.voucher_amount_snapshot IS DISTINCT FROM r.internal_amount + r.external_amount THEN
        RAISE EXCEPTION 'cash_flow_mixed_transfer_items: Cần tách hạng mục chuyển tiền nội bộ khỏi phiếu thu/chi có nhiều dòng tiền.'
          USING ERRCODE = '22023';
      END IF;
      signed_amount := sign(r.signed_amount) * r.external_amount;
    ELSE
      signed_amount := r.signed_amount;
    END IF;
    day := r.posted_on;
    building_id := r.building_id;
    income_expense_id := r.ie_id;
    profit_kind := r.ie_profit_kind;
    RETURN NEXT;
  END LOOP;
END
$fn$;

-- Nghiệm thu: đúng thân, đúng chủ, đúng quyền gọi. CREATE OR REPLACE giữ chủ, quyền và chú thích cũ.
DO $sau$
DECLARE r record;
BEGIN
  SELECT md5(replace(p.prosrc, chr(13), '')) AS than, p.prosecdef, p.provolatile, p.proconfig, pg_catalog.pg_get_userbyid(p.proowner) AS chu,
         pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') AS web_goi, pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') AS khach_goi
    INTO r FROM pg_catalog.pg_proc p WHERE p.oid = to_regprocedure('app_private.cash_flow_external_voucher_rows_v1(uuid,date,date,uuid[])');
  IF r.than IS DISTINCT FROM '9ea7ece7e8f3e762ba5b58e5eadb3fdb' OR NOT r.prosecdef OR r.provolatile <> 's' OR r.chu <> 'postgres'
     OR r.web_goi IS DISTINCT FROM false OR r.khach_goi
     OR NOT ('plan_cache_mode=force_custom_plan' = ANY (r.proconfig)) THEN
    RAISE EXCEPTION 'Nghiệm thu app_private.cash_flow_external_voucher_rows_v1(uuid,date,date,uuid[]) không đạt: %', r USING ERRCODE = '55000';
  END IF;
END
$sau$;
COMMIT;
