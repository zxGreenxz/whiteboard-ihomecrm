-- =============================================================================
-- Mốc cọc theo toà và nợ Tâm (luật L7, chủ chốt 25/12/2026; dùng từ tối 31/12/2026).
--
-- LUẬT
--   Nợ Tâm của một toà = mốc (tổng cọc ban đầu) − cọc đang giữ của khách. Được phép âm: Tâm nợ lại công ty.
--   Số nợ tính lúc xem, không lập phiếu nào. Toà quản lý hộ hoặc nhà riêng thì chủ đánh dấu «Không tính».
--
-- CỌC ĐANG GIỮ — một hàm duy nhất: app_private.coc_dang_giu_v1(công ty), mỗi khoản một dòng, cộng lại là tổng của toà.
--   HOP_DONG       deposit_paid của hợp đồng ACTIVE / EXTENDED
--   HO_SO_TREO     deposit_paid của hợp đồng đã trả phòng mà hồ sơ quyết toán còn PENDING
--   GIU_CHO        phiếu cọc giữ chỗ đang giữ (cùng phép lọc với get_reservation_deposit_summary)
--   GIU_CHO_CHO_HOAN  phần cọc giữ chỗ phải hoàn mà chưa trả
--   HOAN_CHUA_CHI  phần CỌC của phiếu hoàn chưa chi (không lấy cả phiếu: phiếu có thể gồm tiền phòng thừa)
--   KHÔNG cộng deposit_paid của hợp đồng đã kết thúc: cột đó còn số dư cũ mà cọc đã hoàn hoặc đã thành doanh thu.
--
-- MỐC — app_private.moc_coc_toa chỉ thêm dòng: dòng mới nhất của toà là mốc hiện hành, các dòng trước là lịch sử.
--   Số mốc thật do chủ nhập trên màn Quản lý cọc, không ghi trong tệp này.
--
-- AI DÙNG ĐƯỢC: chủ công ty và super admin (cùng phép xét với sổ nhận tiền và cam kết chi). Đọc đủ mọi toà của công ty,
--   không theo phạm vi toà của người xem: thiếu một toà là tổng nợ sai mà không ai biết.
--
-- LÙI LẠI: DROP ba hàm public.moc_coc_*; bảng mốc để nguyên. Không đụng hàm, bảng hay phiếu nào đang có.
-- Chạy được hai lượt liền nhau.
-- =============================================================================

BEGIN;

SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS app_private.moc_coc_toa (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES public.organizations (id) ON DELETE RESTRICT,
  building_id     uuid NOT NULL REFERENCES public.buildings (id) ON DELETE CASCADE,
  -- false: toà không tính nợ Tâm
  tinh            boolean NOT NULL,
  so_tien         numeric(15,2) CHECK (so_tien >= 0),
  ngay_moc        date,
  ghi_chu         text CHECK (length(ghi_chu) <= 500),
  nguoi_dat       uuid NOT NULL,
  luc             timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT moc_coc_toa_du_so CHECK (CASE WHEN tinh THEN num_nonnulls(so_tien, ngay_moc) = 2 ELSE num_nonnulls(so_tien, ngay_moc) = 0 END)
);
CREATE INDEX IF NOT EXISTS moc_coc_toa_moi_nhat ON app_private.moc_coc_toa (organization_id, building_id, id DESC);
CREATE INDEX IF NOT EXISTS moc_coc_toa_toa ON app_private.moc_coc_toa (building_id);
DROP TRIGGER IF EXISTS trg_autofill_org_strict ON app_private.moc_coc_toa;
CREATE TRIGGER trg_autofill_org_strict
  BEFORE INSERT ON app_private.moc_coc_toa
  FOR EACH ROW EXECUTE FUNCTION app_private.autofill_org_strict();
ALTER TABLE app_private.moc_coc_toa ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE app_private.moc_coc_toa FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON TABLE app_private.moc_coc_toa IS
  'Mốc cọc ban đầu theo toà, chỉ thêm dòng: dòng mới nhất là mốc hiện hành. Nợ Tâm = mốc − cọc đang giữ (app_private.coc_dang_giu_v1).';

-- ---------------------------------------------------------------------------
-- Cọc đang giữ: mỗi khoản một dòng.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_private.coc_dang_giu_v1(p_org uuid)
RETURNS TABLE (building_id uuid, loai text, contract_id uuid, voucher_id uuid, so_tien numeric)
LANGUAGE sql
STABLE
SET search_path TO ''
AS $fn$
  WITH hd AS (
    -- Hợp đồng mà cọc còn nằm trên cột deposit_paid. Mỗi hợp đồng đúng một dòng.
    SELECT c.id, r.building_id, COALESCE(c.deposit_paid, 0) AS coc,
           CASE WHEN c.status::text IN ('ACTIVE', 'EXTENDED') THEN 'HOP_DONG' ELSE 'HO_SO_TREO' END AS loai
      FROM public.contracts c
      JOIN public.rooms r ON r.id = c.room_id
     WHERE c.organization_id = p_org AND c.deleted_at IS NULL
       AND (c.status::text IN ('ACTIVE', 'EXTENDED')
            OR EXISTS (SELECT 1 FROM public.contract_exit_cases e WHERE e.contract_id = c.id AND e.state = 'PENDING'))
  ),
  khoan AS (
    SELECT hd.building_id, hd.loai, hd.id AS contract_id, NULL::uuid AS voucher_id, hd.coc AS so_tien FROM hd
    UNION ALL
    -- Phiếu đã gắn hợp đồng (trực tiếp hoặc qua contract_deposit_links) thì tiền đã nằm trong deposit_paid.
    SELECT ie.building_id, 'GIU_CHO', NULL, ie.id, COALESCE(NULLIF(d.coc, 0), ie.total_amount)
      FROM public.income_expenses ie
     CROSS JOIN LATERAL (
       SELECT count(*) AS n, sum(it.amount) AS coc
         FROM public.income_expense_items it
         JOIN public.income_expense_types t ON t.id = it.income_expense_type_id AND t.is_deposit
        WHERE it.income_expense_id = ie.id) d
     WHERE ie.organization_id = p_org AND ie.deleted_at IS NULL AND ie.contract_id IS NULL
       AND ie.type::text = 'INCOME' AND ie.approval_status::text = 'APPROVED'
       AND ie.posting_status::text IS DISTINCT FROM 'REVERSED'
       AND d.n > 0
       AND NOT EXISTS (SELECT 1 FROM public.contract_deposit_links l WHERE l.income_expense_id = ie.id)
       AND NOT EXISTS (SELECT 1 FROM public.deposit_management_exclusions x WHERE x.voucher_id = ie.id AND x.organization_id = ie.organization_id)
       AND NOT EXISTS (SELECT 1 FROM public.reservation_deposit_settlements s WHERE s.source_voucher_id = ie.id)
    UNION ALL
    SELECT s.building_id, 'GIU_CHO_CHO_HOAN', NULL, s.source_voucher_id,
           s.refund_amount - app_private.reservation_settlement_refunded_v1(s.id)
      FROM public.reservation_deposit_settlements s
     WHERE s.organization_id = p_org AND s.refund_amount > 0
    UNION ALL
    -- Phiếu đã duyệt là deposit_paid đã trừ rồi, nên chưa chi thì cộng lại. Phiếu chưa duyệt chỉ cộng khi hợp đồng không
    -- còn ở nhánh đầu, vì lúc đó deposit_paid vẫn còn nguyên và đã được đếm.
    SELECT ie.building_id, 'HOAN_CHUA_CHI', ie.contract_id, ie.id, d.coc
      FROM public.income_expenses ie
     CROSS JOIN LATERAL (
       SELECT sum(COALESCE(it.amount, it.unit_price * it.quantity)) AS coc
         FROM public.income_expense_items it
        WHERE it.income_expense_id = ie.id AND it.accounting_class::text = 'DEPOSIT') d
     WHERE ie.organization_id = p_org AND ie.deleted_at IS NULL AND ie.contract_id IS NOT NULL
       AND ie.type::text = 'EXPENSE' AND ie.posting_mode::text IS DISTINCT FROM 'NON_CASH'
       AND ie.posting_status::text NOT IN ('POSTED', 'NOT_APPLICABLE')
       AND (ie.approval_status::text = 'APPROVED'
            OR (ie.approval_status::text = 'UNAPPROVED' AND NOT EXISTS (SELECT 1 FROM hd WHERE hd.id = ie.contract_id)))
  )
  SELECT k.building_id, k.loai, k.contract_id, k.voucher_id, k.so_tien FROM khoan k WHERE k.so_tien > 0
$fn$;
REVOKE ALL ON FUNCTION app_private.coc_dang_giu_v1(uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION app_private.moc_coc_nguoi_dung_v1(p_org uuid)
RETURNS uuid
LANGUAGE plpgsql
STABLE
SET search_path TO ''
AS $fn$
DECLARE
  v_actor uuid := app_private.current_uid_v1();
BEGIN
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'Bạn chưa đăng nhập.' USING ERRCODE = '42501';
  END IF;
  IF p_org IS NULL THEN
    RAISE EXCEPTION 'Chưa chọn công ty.' USING ERRCODE = '22023';
  END IF;
  IF NOT COALESCE(public.is_super_admin(), false)
     AND NOT COALESCE(app_private.ie_actor_is_company_owner_v1(p_org, v_actor), false) THEN
    RAISE EXCEPTION 'Chỉ chủ công ty xem và đặt được mốc cọc.' USING ERRCODE = '42501';
  END IF;
  RETURN v_actor;
END
$fn$;
REVOKE ALL ON FUNCTION app_private.moc_coc_nguoi_dung_v1(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Bảng Toà · Mốc · Đang giữ · Nợ Tâm. Tổng chỉ cộng toà có mốc và có tính.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.moc_coc_bang_v1(p_organization_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $fn$
BEGIN
  PERFORM app_private.moc_coc_nguoi_dung_v1(p_organization_id);
  RETURN (
    WITH giu AS (
      SELECT g.building_id, sum(g.so_tien) AS tien FROM app_private.coc_dang_giu_v1(p_organization_id) g GROUP BY 1
    ),
    moc AS (
      SELECT DISTINCT ON (m.building_id) m.* FROM app_private.moc_coc_toa m
       WHERE m.organization_id = p_organization_id ORDER BY m.building_id, m.id DESC
    ),
    toa AS (
      SELECT b.id, b.name, m.tinh, m.so_tien AS moc, m.ngay_moc, m.ghi_chu, COALESCE(g.tien, 0) AS dang_giu
        FROM public.buildings b
        LEFT JOIN giu g ON g.building_id = b.id
        LEFT JOIN moc m ON m.building_id = b.id
       WHERE b.organization_id = p_organization_id
         AND (g.building_id IS NOT NULL OR (m.id IS NOT NULL AND b.deleted_at IS NULL))
    )
    SELECT jsonb_build_object(
      'rows', COALESCE(jsonb_agg(jsonb_build_object(
        'buildingId', t.id, 'buildingName', t.name, 'tracked', t.tinh, 'baseline', t.moc, 'baselineDate', t.ngay_moc,
        'note', t.ghi_chu, 'held', t.dang_giu, 'debt', t.moc - t.dang_giu) ORDER BY t.name, t.id), '[]'::jsonb),
      'total', jsonb_build_object(
        'baseline', COALESCE(sum(t.moc), 0),
        'held', COALESCE(sum(t.dang_giu) FILTER (WHERE t.tinh), 0),
        'debt', COALESCE(sum(t.moc - t.dang_giu), 0)))
      FROM toa t);
END
$fn$;
REVOKE ALL ON FUNCTION public.moc_coc_bang_v1(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.moc_coc_bang_v1(uuid) TO authenticated;

-- ---------------------------------------------------------------------------
-- Một toà: từng khoản hợp thành số đang giữ, và các lần đặt mốc.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.moc_coc_chi_tiet_v1(p_organization_id uuid, p_building_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $fn$
BEGIN
  PERFORM app_private.moc_coc_nguoi_dung_v1(p_organization_id);
  RETURN jsonb_build_object(
    'items', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'kind', g.loai, 'contractId', g.contract_id, 'voucherId', g.voucher_id, 'amount', g.so_tien,
               'code', COALESCE(ie.code, c.contract_number), 'room', r.name,
               'person', COALESCE(kh.full_name, ie.payer_name, ie.name))
             ORDER BY g.loai DESC, r.name, g.contract_id, g.voucher_id)
        FROM app_private.coc_dang_giu_v1(p_organization_id) g
        LEFT JOIN public.contracts c ON c.id = g.contract_id
        LEFT JOIN public.income_expenses ie ON ie.id = g.voucher_id
        LEFT JOIN public.rooms r ON r.id = COALESCE(c.room_id, ie.room_id)
        LEFT JOIN LATERAL (
          SELECT cu.full_name
            FROM public.contract_customers cc
            JOIN public.customers cu ON cu.id = cc.customer_id
           WHERE cc.contract_id = g.contract_id
           ORDER BY cc.is_representative DESC NULLS LAST, cc.id
           LIMIT 1) kh ON true
       WHERE g.building_id = p_building_id), '[]'::jsonb),
    'history', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'id', m.id, 'tracked', m.tinh, 'baseline', m.so_tien, 'baselineDate', m.ngay_moc, 'note', m.ghi_chu,
               'by', NULLIF(btrim(pr.full_name), ''), 'at', m.luc)
             ORDER BY m.id DESC)
        FROM app_private.moc_coc_toa m
        LEFT JOIN public.profiles pr ON pr.id = m.nguoi_dat
       WHERE m.organization_id = p_organization_id AND m.building_id = p_building_id), '[]'::jsonb));
END
$fn$;
REVOKE ALL ON FUNCTION public.moc_coc_chi_tiet_v1(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.moc_coc_chi_tiet_v1(uuid, uuid) TO authenticated;

-- ---------------------------------------------------------------------------
-- Đặt mốc. p_tracked = false: toà không tính nợ Tâm. p_amount bỏ trống: lấy số đang giữ lúc này, ngày hôm nay.
-- Gửi lại đúng nội dung đang có thì không thêm dòng.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.moc_coc_dat_v1(
  p_organization_id uuid, p_building_id uuid, p_tracked boolean,
  p_amount numeric DEFAULT NULL, p_as_of date DEFAULT NULL, p_note text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path TO ''
AS $fn$
DECLARE
  v_actor   uuid;
  v_hom_nay date := (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date;
  v_tien    numeric(15,2);
  v_ngay    date;
  v_ghi_chu text := NULLIF(btrim(p_note), '');
  v_cu      app_private.moc_coc_toa;
BEGIN
  PERFORM app_private.lock_org_for_decision_v1(p_organization_id);
  v_actor := app_private.moc_coc_nguoi_dung_v1(p_organization_id);
  IF NOT EXISTS (SELECT 1 FROM public.buildings b
                  WHERE b.id = p_building_id AND b.organization_id = p_organization_id AND b.deleted_at IS NULL) THEN
    RAISE EXCEPTION 'Không tìm thấy toà này trong công ty.' USING ERRCODE = 'P0002';
  END IF;
  IF p_tracked IS NULL THEN
    RAISE EXCEPTION 'Chưa chọn tính hay không tính nợ Tâm.' USING ERRCODE = '22023';
  END IF;
  IF length(v_ghi_chu) > 500 THEN
    RAISE EXCEPTION 'Ghi chú tối đa 500 ký tự.' USING ERRCODE = '22023';
  END IF;
  IF p_tracked AND p_amount IS NULL THEN
    SELECT COALESCE(sum(g.so_tien), 0) INTO v_tien
      FROM app_private.coc_dang_giu_v1(p_organization_id) g WHERE g.building_id = p_building_id;
    v_ngay := v_hom_nay;
  ELSIF p_tracked THEN
    IF p_amount < 0 OR p_amount <> round(p_amount) THEN
      RAISE EXCEPTION 'Số mốc phải là số tiền từ 0 trở lên.' USING ERRCODE = '22023';
    END IF;
    v_tien := p_amount;
    v_ngay := COALESCE(p_as_of, v_hom_nay);
    IF v_ngay > v_hom_nay THEN
      RAISE EXCEPTION 'Ngày lấy mốc không được sau hôm nay.' USING ERRCODE = '22023';
    END IF;
  END IF;

  SELECT m.* INTO v_cu FROM app_private.moc_coc_toa m
   WHERE m.organization_id = p_organization_id AND m.building_id = p_building_id ORDER BY m.id DESC LIMIT 1;
  IF v_cu.id IS NULL OR (v_cu.tinh, v_cu.so_tien, v_cu.ngay_moc, v_cu.ghi_chu) IS DISTINCT FROM (p_tracked, v_tien, v_ngay, v_ghi_chu) THEN
    INSERT INTO app_private.moc_coc_toa (organization_id, building_id, tinh, so_tien, ngay_moc, ghi_chu, nguoi_dat)
    VALUES (p_organization_id, p_building_id, p_tracked, v_tien, v_ngay, v_ghi_chu, v_actor);
  END IF;
  RETURN jsonb_build_object('buildingId', p_building_id, 'tracked', p_tracked, 'baseline', v_tien, 'baselineDate', v_ngay);
END
$fn$;
REVOKE ALL ON FUNCTION public.moc_coc_dat_v1(uuid, uuid, boolean, numeric, date, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.moc_coc_dat_v1(uuid, uuid, boolean, numeric, date, text) TO authenticated;

-- ---------------------------------------------------------------------------
-- Tự kiểm trên dữ liệu đang có.
-- ---------------------------------------------------------------------------
DO $kiem$
DECLARE
  v_org uuid;
BEGIN
  FOR v_org IN SELECT o.id FROM public.organizations o LOOP
    -- Không khoản nào bị đếm hai lần.
    IF EXISTS (SELECT 1 FROM app_private.coc_dang_giu_v1(v_org) g
                GROUP BY g.contract_id, g.voucher_id HAVING count(*) > 1) THEN
      RAISE EXCEPTION 'moc_coc_va_no_tam: công ty % có khoản cọc bị đếm hai lần', v_org;
    END IF;
    -- Phần hợp đồng đang ở phải bằng đúng tổng deposit_paid (một câu lệnh để hai số cùng một thời điểm).
    IF (SELECT COALESCE(sum(c.deposit_paid), 0)
          FROM public.contracts c JOIN public.rooms r ON r.id = c.room_id
         WHERE c.organization_id = v_org AND c.deleted_at IS NULL AND c.status::text IN ('ACTIVE', 'EXTENDED') AND c.deposit_paid > 0)
       <> (SELECT COALESCE(sum(g.so_tien), 0) FROM app_private.coc_dang_giu_v1(v_org) g WHERE g.loai = 'HOP_DONG') THEN
      RAISE EXCEPTION 'moc_coc_va_no_tam: công ty % lệch cọc hợp đồng', v_org;
    END IF;
  END LOOP;
  IF has_table_privilege('authenticated', 'app_private.moc_coc_toa', 'SELECT')
     OR has_function_privilege('anon', 'public.moc_coc_bang_v1(uuid)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.moc_coc_chi_tiet_v1(uuid, uuid)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.moc_coc_dat_v1(uuid, uuid, boolean, numeric, date, text)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.moc_coc_bang_v1(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'moc_coc_va_no_tam: quyền của bảng hoặc hàm chưa đúng';
  END IF;
END
$kiem$;

COMMIT;
