-- 25/12/2026 — Thu chi, đợt 2: sửa phiếu đã vào sổ quỹ trong một bước, giữ lịch sử.
--
-- Trước đây muốn sửa một phiếu đã chi phải Hoàn tác, sửa phiếu chờ rồi Chi lại: ba thao tác, ba lần tải lại, và giữa chừng
-- sổ quỹ sai số. Nay một cửa public.thu_chi_sua_v1 nhận mọi lần sửa phiếu:
--   · phiếu chưa vào sổ: chuyển cho revise_pending_income_expense_v1 như cũ;
--   · chỉ thêm ảnh: chuyển cho annotate_income_expense_v1 như cũ;
--   · phiếu đã vào sổ: phần không phải tiền ghi thẳng lên phiếu, sổ quỹ không đổi. Đổi số tiền, sổ quỹ hoặc ngày thì trong
--     cùng giao dịch ghi bút toán ngược cho lần cũ rồi ghi bút toán mới. Bút toán cũ không bị sửa.
-- Mỗi lần sửa để lại một dòng income_expense_revisions kind EDIT_POSTED có ảnh chụp trước và sau, người sửa, lý do.
-- Hàm xét app_private.thu_chi_xet_sua_v1 dùng chung cho nút trên màn hình (thu_chi_thao_tac_v1) và lúc ghi.
BEGIN;
SET LOCAL lock_timeout = '15s';

-- ---------------------------------------------------------------------------
-- 1. HAI DANH SÁCH GIÁ TRỊ CHO PHÉP
-- ---------------------------------------------------------------------------
ALTER TABLE app_private.ie_flex_writer_xids DROP CONSTRAINT IF EXISTS ie_flex_writer_xids_scope_chk;
ALTER TABLE app_private.ie_flex_writer_xids ADD CONSTRAINT ie_flex_writer_xids_scope_chk
  CHECK (scope IN ('ANNOTATE', 'FLEX_EDIT', 'LINK_CONTRACT', 'SALE_BONUS_DEPOSIT', 'CASHBOOK_MOVE', 'HANDOVER',
                   'STOP_RECURRING', 'REVISE', 'COLLECT_GPS', 'COMMISSION_TO_SALARY', 'SUA_DA_GHI'));
ALTER TABLE public.income_expense_revisions DROP CONSTRAINT IF EXISTS income_expense_revisions_kind_check;
ALTER TABLE public.income_expense_revisions ADD CONSTRAINT income_expense_revisions_kind_check
  CHECK (kind IN ('EDIT_PENDING', 'COLLECTION_METHOD', 'EDIT_POSTED'));

-- ---------------------------------------------------------------------------
-- 2. HAI ĐOẠN DÙNG CHUNG CỦA CHI, HOÀN TÁC VÀ SỬA
-- ---------------------------------------------------------------------------
-- Bút toán ngược: soi gương từng dòng của bút toán gốc. Bút toán gốc không bao giờ bị sửa.
CREATE OR REPLACE FUNCTION app_private.thu_chi_ghi_dao_v1(
  p_goc public.income_expense_postings, p_ngay date, p_mid uuid, p_uid uuid, p_ly_do text, p_key text)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $function$
DECLARE
  v_dao uuid := gen_random_uuid();
BEGIN
  INSERT INTO public.income_expense_postings (
    id, organization_id, voucher_id, posting_subject_kind, posting_subject_id,
    direction, account_id, gross_amount, voucher_amount_snapshot, amount_basis,
    net_cash_effect, posted_on, posted_by_membership_id, posted_by_user_id,
    approval_version, event_kind, idempotency_key, source_kind, posting_generation,
    reversal_of_id, reversal_reason, created_at)
  VALUES (
    v_dao, p_goc.organization_id, p_goc.voucher_id, p_goc.posting_subject_kind, p_goc.posting_subject_id,
    p_goc.direction, p_goc.account_id, p_goc.gross_amount, p_goc.voucher_amount_snapshot, p_goc.amount_basis,
    -p_goc.net_cash_effect, p_ngay, p_mid, p_uid,
    p_goc.approval_version, 'REVERSAL', p_key || ':reversal', 'MANUAL', p_goc.posting_generation,
    p_goc.id, p_ly_do, now());
  INSERT INTO public.income_expense_posting_lines (id, organization_id, posting_id, account_id, line_kind, signed_amount, created_at)
  SELECT gen_random_uuid(), l.organization_id, v_dao, l.account_id, 'REVERSAL', -l.signed_amount, now()
    FROM public.income_expense_posting_lines l
   WHERE l.posting_id = p_goc.id;
  RETURN v_dao;
END
$function$;
REVOKE ALL ON FUNCTION app_private.thu_chi_ghi_dao_v1(public.income_expense_postings, date, uuid, uuid, text, text) FROM PUBLIC, anon, authenticated, service_role;

-- Sổ quỹ ghi vào được: sổ thật của công ty, người bấm đang giữ (p_mien_giu: chủ công ty sửa phiếu), chưa chốt tới ngày ghi.
CREATE OR REPLACE FUNCTION app_private.thu_chi_kiem_so_v1(p_org uuid, p_so uuid, p_ngay date, p_uid uuid, p_mien_giu boolean DEFAULT false)
RETURNS public.accounts
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $function$
DECLARE
  v_so_quy public.accounts;
BEGIN
  SELECT * INTO v_so_quy FROM public.accounts a
   WHERE a.id = p_so AND a.organization_id = p_org AND a.deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Sổ quỹ không còn dùng được. Chọn sổ khác.' USING ERRCODE = '42501';
  END IF;
  IF v_so_quy.is_virtual THEN
    RAISE EXCEPTION 'Sổ «%» là sổ nội bộ, không có tiền thật để chi. Chọn sổ khác.', v_so_quy.name USING ERRCODE = '42501';
  END IF;
  IF NOT COALESCE(p_mien_giu, false) AND NOT app_private.thu_chi_giu_so_v1(p_org, p_so, p_uid) THEN
    RAISE EXCEPTION 'Bạn không giữ sổ «%» nên không ghi được vào sổ này.', v_so_quy.name USING ERRCODE = '42501';
  END IF;
  IF p_ngay > (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date THEN
    RAISE EXCEPTION 'Ngày chi % còn ở tương lai. Chọn hôm nay hoặc ngày trước đó.', to_char(p_ngay, 'DD/MM/YYYY') USING ERRCODE = '22023';
  END IF;
  IF p_ngay < (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date - 366 THEN
    RAISE EXCEPTION 'Ngày chi cách đây hơn một năm. Xem lại ngày.' USING ERRCODE = '22023';
  END IF;
  IF NOT app_private.finance_v2_is_cashbook_period_open(p_org, p_so, p_ngay) THEN
    RAISE EXCEPTION 'Sổ «%» đã chốt tới ngày %. Chọn ngày chi sau ngày đó hoặc sổ khác.',
      v_so_quy.name, to_char(app_private.cashbook_closed_through_v1(p_so), 'DD/MM/YYYY') USING ERRCODE = '55000';
  END IF;
  RETURN v_so_quy;
END
$function$;
REVOKE ALL ON FUNCTION app_private.thu_chi_kiem_so_v1(uuid, uuid, date, uuid, boolean) FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3. AI SỬA ĐƯỢC GÌ
-- ---------------------------------------------------------------------------
-- Hồ sơ người bấm kèm quyền sửa thu chi theo từng toà.
CREATE OR REPLACE FUNCTION app_private.thu_chi_ho_so_sua_v1(p_org uuid, p_buildings uuid[])
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $function$
DECLARE
  v_nguoi jsonb := app_private.thu_chi_ho_so_nguoi_v1(p_org, p_buildings);
  v_b     uuid;
  v_o     text[];
BEGIN
  FOR v_b IN SELECT DISTINCT b.id FROM unnest(p_buildings) b(id) LOOP
    v_o := ARRAY['quyen', COALESCE(v_b::text, '-')];
    v_nguoi := jsonb_set(v_nguoi, v_o, (v_nguoi #> v_o) || (
      SELECT jsonb_object_agg(k.loai, CASE WHEN v_b IS NULL
               THEN COALESCE((SELECT s.org_wide FROM app_private.authorized_scope_v3(k.khoa, p_org) s), false)
               ELSE COALESCE(app_private.can_v3(k.khoa, v_b, NULL), false) END)
        FROM (VALUES ('sua', 'income_expenses.edit'), ('sua_nhap', 'income_expenses.edit_draft')) k(loai, khoa)));
  END LOOP;
  RETURN v_nguoi;
END
$function$;
REVOKE ALL ON FUNCTION app_private.thu_chi_ho_so_sua_v1(uuid, uuid[]) FROM PUBLIC, anon, authenticated, service_role;

-- Phiếu lập từ hồ sơ nào. NULL là phiếu lập tay: số tiền do người lập quyết định. Phiếu có hồ sơ gốc thì số tiền ở hồ sơ đó.
CREATE OR REPLACE FUNCTION app_private.thu_chi_goc_phieu_v1(p_ie public.income_expenses)
RETURNS text
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $function$
  SELECT CASE
    WHEN p_ie.salary_staff_id IS NOT NULL OR p_ie.system_source LIKE 'salary%' THEN 'bảng lương'
    WHEN p_ie.system_source LIKE 'profit.%' THEN 'bảng chia lợi nhuận'
    WHEN p_ie.shareholder_id IS NOT NULL OR p_ie.profit_manager_id IS NOT NULL THEN 'sổ cổ đông'
    WHEN p_ie.system_source LIKE 'handover.%' OR p_ie.handover_transfer_id IS NOT NULL THEN 'phiên bàn giao tiền'
    WHEN p_ie.system_source = 'contract.commission' OR p_ie.commission_kind IS NOT NULL THEN 'hoa hồng của hợp đồng'
    WHEN p_ie.system_source LIKE 'termination.%' OR p_ie.system_source LIKE 'exit%' THEN 'hồ sơ trả phòng'
    WHEN p_ie.utility_account_id IS NOT NULL OR p_ie.system_source LIKE 'utility%' THEN 'hoá đơn điện nước'
    WHEN p_ie.invoice_id IS NOT NULL OR p_ie.payment_id IS NOT NULL OR p_ie.payment_collection_id IS NOT NULL
      OR p_ie.system_source LIKE 'invoice.%' THEN 'hoá đơn của khách'
    WHEN p_ie.system_source LIKE '%deposit%' OR p_ie.system_source LIKE 'reservation.%' OR p_ie.system_source LIKE 'contract.create%'
      OR p_ie.system_source LIKE 'adjustment.%' OR public.ie_has_deposit_item(p_ie.id) THEN 'hồ sơ cọc'
    WHEN p_ie.system_source LIKE '%fee%' THEN 'phí theo kỳ'
    WHEN p_ie.system_source IS NOT NULL OR p_ie.reversal_of_income_expense_id IS NOT NULL
      OR app_private.ie_flow_system_owned_v2(p_ie.id) THEN 'hồ sơ gốc'
  END;
$function$;
REVOKE ALL ON FUNCTION app_private.thu_chi_goc_phieu_v1(public.income_expenses) FROM PUBLIC, anon, authenticated, service_role;

-- Xét việc Sửa. locked: nhóm bị khoá → câu lý do hiện cạnh ô. Nhóm vắng mặt là sửa được.
--   amount số tiền · cashbook sổ quỹ · date ngày chi/thu · items hạng mục · place toà, phòng · content tên, người nhận, ghi chú · images ảnh
CREATE OR REPLACE FUNCTION app_private.thu_chi_xet_sua_v1(p_ie public.income_expenses, p_nguoi jsonb, p_hoan_tac jsonb DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $function$
DECLARE
  v_mot   boolean := COALESCE((p_nguoi->>'mot_duong')::boolean, false);
  v_chu   boolean := COALESCE((p_nguoi->>'chu')::boolean, false) OR COALESCE((p_nguoi->>'super')::boolean, false);
  v_ai    uuid    := (p_nguoi->>'nguoi')::uuid;
  v_tt    text    := app_private.thu_chi_trang_thai_v1(p_ie);
  v_thu   boolean := p_ie.type <> 'EXPENSE';
  v_lap   boolean;
  v_sua   boolean := app_private.thu_chi_co_quyen_v1(p_nguoi, p_ie.building_id, 'sua');
  v_goc   public.income_expense_postings;
  v_nguon text;
  v_co_dinh boolean;      -- nội dung thuộc hồ sơ gốc, không sửa ở phiếu
  v_ten   text;
  v_ky    text;
  v_so    uuid;
  v_tien  text;           -- lý do khoá cả ba ô số tiền, sổ quỹ, ngày
  v_ma    text := '55000';
  v_noi   text;           -- lý do khoá phần không phải tiền
  v_noi_ma text := '55000';
  v_ly_do text;
  v_khoa  jsonb := '{}'::jsonb;
  v_ma_nhom jsonb := '{}'::jsonb;
  v_o     record;
BEGIN
  SELECT COALESCE(p_ie.maker_user_id, (SELECT o.maker_user_id FROM app_private.income_expense_flow_ownership o WHERE o.income_expense_id = p_ie.id),
                  p_ie.user_id) = v_ai INTO v_lap;
  IF v_tt = 'DA_HUY' THEN
    v_ly_do := 'Phiếu đã huỷ.';
  ELSIF COALESCE(p_ie.has_restricted_item, false) AND p_ie.user_id IS DISTINCT FROM v_ai
        AND NOT COALESCE((p_nguoi->>'han_che')::boolean, false) AND NOT COALESCE((p_nguoi->>'super')::boolean, false) THEN
    v_ly_do := 'Phiếu có hạng mục hạn chế, bạn không có quyền sửa.';
    v_ma := '42501';
  ELSIF p_ie.approval_status = 'UNAPPROVED' THEN
    -- Phiếu chưa vào sổ: luật và phần ghi nằm ở revise_pending_income_expense_v1, ở đây chỉ để nút sáng mờ đúng.
    IF app_private.ie_flow_system_owned_v2(p_ie.id) OR p_ie.reversal_of_income_expense_id IS NOT NULL
       OR p_ie.system_source NOT IN ('contract.commission', 'termination.refund')
       OR COALESCE(p_ie.invoice_id, p_ie.payment_id, p_ie.payment_collection_id, p_ie.utility_account_id, p_ie.salary_staff_id,
                   p_ie.shareholder_id, p_ie.profit_manager_id, p_ie.handover_id, p_ie.handover_transfer_id) IS NOT NULL THEN
      v_ly_do := format('Phiếu lập từ %s, sửa ở đó.', COALESCE(app_private.thu_chi_goc_phieu_v1(p_ie), 'hồ sơ khác'));
    ELSIF NOT COALESCE(v_lap, false) AND NOT v_sua AND NOT app_private.thu_chi_co_quyen_v1(p_nguoi, p_ie.building_id, 'sua_nhap') THEN
      v_ly_do := 'Người lập phiếu hoặc người có quyền sửa thu chi ở toà này mới sửa được.';
      v_ma := '42501';
    ELSE
      v_ly_do := app_private.thu_chi_khoa_ky_v1(p_ie, 'sửa');
    END IF;
    RETURN jsonb_build_object('allowed', v_ly_do IS NULL, 'reason', v_ly_do, 'ma', v_ma, 'locked', '{}'::jsonb, 'maNhom', '{}'::jsonb,
                              'needReason', false, 'postedOn', NULL, 'cashbookId', NULL);
  ELSIF v_tt = 'GHI_NHAN' THEN
    v_ly_do := 'Phiếu ghi nhận nội bộ, không có tiền ra vào. Sửa ở hồ sơ gốc.';
  ELSIF p_ie.posting_status IS DISTINCT FROM 'POSTED' THEN
    v_ly_do := CASE WHEN v_thu THEN 'Phiếu chưa vào sổ quỹ. Bấm Thu rồi sửa, hoặc Huỷ rồi lập lại.'
                    ELSE 'Phiếu chưa vào sổ quỹ. Bấm Chi rồi sửa, hoặc Huỷ rồi lập lại.' END;
  ELSE
    v_goc := app_private.thu_chi_but_toan_song_v1(p_ie.id);
    IF v_goc.id IS NULL OR v_goc.id IS DISTINCT FROM p_ie.active_posting_id_v2 THEN
      v_ly_do := 'Không thấy khoản này trong sổ quỹ nên chưa sửa được. Huỷ rồi lập lại.';
    END IF;
  END IF;
  IF v_ly_do IS NOT NULL THEN
    RETURN jsonb_build_object('allowed', false, 'reason', v_ly_do, 'ma', v_ma, 'locked', '{}'::jsonb, 'maNhom', '{}'::jsonb,
                              'needReason', false, 'postedOn', NULL, 'cashbookId', NULL);
  END IF;

  v_nguon := app_private.thu_chi_goc_phieu_v1(p_ie);
  v_co_dinh := v_nguon IS NOT NULL AND NOT COALESCE(p_ie.system_source IN ('contract.commission', 'termination.refund'), false);
  -- Xét khoá kỳ tốn nhất trong hàm này (danh sách hỏi 200 phiếu một lần), nên chỉ xét khi còn ô nào có thể mở.
  IF NOT (v_co_dinh AND v_thu) THEN v_ky := app_private.thu_chi_khoa_ky_v1(p_ie, 'sửa'); END IF;
  SELECT a.name INTO v_ten FROM public.accounts a WHERE a.id = v_goc.account_id;

  -- (a) Số tiền, sổ quỹ, ngày: ai hoàn tác được phiếu chi thì đổi được, vì đây đúng là hoàn tác rồi chi lại trong một bước.
  IF NOT v_thu THEN
    p_hoan_tac := COALESCE(p_hoan_tac, app_private.thu_chi_xet_hoan_tac_v1(p_ie, p_nguoi));
    IF NOT (p_hoan_tac->>'allowed')::boolean THEN
      v_ma := p_hoan_tac->>'ma';
      v_tien := CASE WHEN p_hoan_tac->>'reason' LIKE 'Bạn không có quyền hoàn tác%'
                     THEN 'Đổi số tiền, sổ quỹ, ngày của phiếu đã chi cần quyền hoàn tác ở toà này.'
                     ELSE replace(p_hoan_tac->>'reason', 'hoàn tác', 'sửa') END;
    END IF;
  ELSIF v_nguon = 'hoá đơn của khách' THEN
    v_tien := 'Tiền thu của hoá đơn. Đổi sổ thì dùng Đổi hình thức thu, sai số tiền hoặc ngày thì Huỷ rồi thu lại.';
  ELSIF v_nguon IS NOT NULL THEN
    v_tien := format('Phiếu thu lập từ %s. Ghi nhầm thì Huỷ rồi làm lại.', v_nguon);
  ELSIF app_private.thu_chi_la_can_cu_dau_ky_v1(p_ie)
     OR EXISTS (SELECT 1 FROM app_private.house_pool_expense_status h WHERE h.voucher_id = p_ie.id AND h.live)
     OR EXISTS (SELECT 1 FROM app_private.rent_support_source_aliases s WHERE s.organization_id = p_ie.organization_id AND s.alias_id = p_ie.id) THEN
    v_tien := 'Phiếu đang là căn cứ của hồ sơ khác nên không đổi số tiền, sổ quỹ, ngày.';
  ELSIF v_ky IS NOT NULL THEN
    v_tien := v_ky;
  ELSIF NOT ((p_nguoi->'so') ? v_goc.account_id::text) AND NOT (v_mot AND v_chu) THEN
    v_tien := format('Tiền vào sổ «%s». Người giữ sổ đó hoặc chủ công ty mới sửa được.', v_ten);
    v_ma := '42501';
  ELSIF NOT app_private.thu_chi_co_quyen_v1(p_nguoi, p_ie.building_id, 'dao')
        AND NOT (v_mot AND (v_chu OR v_goc.posted_by_user_id = v_ai)) THEN
    v_tien := CASE WHEN v_mot THEN 'Chỉ người đã ghi khoản thu này hoặc chủ công ty sửa được.'
                   ELSE 'Đổi số tiền, sổ quỹ, ngày của phiếu đã thu cần quyền hoàn tác ở toà này.' END;
    v_ma := '42501';
  END IF;
  -- Tiền thối, làm tròn nằm ở dòng bút toán riêng; ghi lại một dòng là mất chúng.
  IF v_tien IS NULL AND (v_goc.posting_subject_kind <> 'VOUCHER' OR v_goc.amount_basis <> 'VOUCHER_TOTAL'
       OR v_goc.gross_amount IS DISTINCT FROM p_ie.total_amount
       OR (SELECT count(*) FROM public.income_expense_posting_lines l WHERE l.posting_id = v_goc.id) <> 1) THEN
    v_tien := 'Khoản này có tiền thối hoặc làm tròn đi kèm nên không đổi được ở đây. Huỷ rồi lập lại.';
    v_ma := '55000';
  END IF;

  -- (b) Phần không phải tiền.
  IF v_co_dinh THEN
    v_noi := format('Phiếu lập từ %s, sửa ở đó.', v_nguon);
  ELSIF v_ky IS NOT NULL THEN
    v_noi := v_ky;
  ELSIF NOT (v_chu OR v_sua OR COALESCE(v_lap, false) OR v_tien IS NULL) THEN
    v_noi := 'Người lập phiếu, người giữ sổ hoặc người có quyền sửa thu chi ở toà này mới sửa được.';
    v_noi_ma := '42501';
  END IF;

  -- (c) Từng nhóm.
  FOR v_o IN
    SELECT * FROM (VALUES
      ('cashbook', v_tien, v_ma), ('date', v_tien, v_ma),
      ('amount', COALESCE(v_tien, 'Số tiền lấy từ ' || v_nguon || '. Muốn đổi thì Hoàn tác hoặc Huỷ rồi làm lại ở đó.', v_ky), v_ma),
      ('content', v_noi, v_noi_ma), ('items', v_noi, v_noi_ma), ('place', v_noi, v_noi_ma),
      ('images', CASE WHEN v_ky IS NOT NULL THEN v_ky
                      WHEN NOT (v_chu OR v_sua OR COALESCE(v_lap, false) OR (p_nguoi->'so') ? v_goc.account_id::text)
                      THEN 'Bạn không có quyền thêm ảnh cho phiếu này.' END,
                 CASE WHEN v_ky IS NOT NULL THEN '55000' ELSE '42501' END)) n(nhom, cau, ma)
     WHERE n.cau IS NOT NULL
  LOOP
    v_khoa := v_khoa || jsonb_build_object(v_o.nhom, v_o.cau);
    v_ma_nhom := v_ma_nhom || jsonb_build_object(v_o.nhom, v_o.ma);
  END LOOP;
  -- Lương trừ tiền phòng: tiền phòng vào đúng sổ đã trả lương, cùng ngày.
  IF v_tien IS NULL AND p_ie.salary_staff_id IS NOT NULL THEN
    v_so := app_private.thu_chi_so_bat_buoc_v1(p_ie.id);
    IF v_so IS NOT NULL THEN
      v_khoa := v_khoa || jsonb_build_object('cashbook', 'Lương này đã trừ tiền phòng vào cùng sổ, cùng ngày. Muốn đổi thì Hoàn tác rồi chi lại.',
                                             'date', 'Lương này đã trừ tiền phòng vào cùng sổ, cùng ngày. Muốn đổi thì Hoàn tác rồi chi lại.');
      v_ma_nhom := v_ma_nhom || '{"cashbook": "55000", "date": "55000"}'::jsonb;
    END IF;
  END IF;
  -- Hạng mục quyết định khoản này tính vào đâu trong lợi nhuận, nên người chỉ lập phiếu không đổi được sau khi đã vào sổ.
  IF NOT v_khoa ? 'items' AND NOT (v_chu OR v_sua OR v_tien IS NULL) THEN
    v_khoa := v_khoa || jsonb_build_object('items', 'Người giữ sổ hoặc người có quyền sửa thu chi ở toà này mới đổi được hạng mục.',
                                           'place', 'Người giữ sổ hoặc người có quyền sửa thu chi ở toà này mới đổi được toà, phòng.');
    v_ma_nhom := v_ma_nhom || '{"items": "42501", "place": "42501"}'::jsonb;
  END IF;
  IF NOT v_khoa ? 'items' AND v_nguon IS NOT NULL THEN
    v_khoa := v_khoa || jsonb_build_object('items', format('Hạng mục lấy từ %s.', v_nguon), 'place', format('Toà, phòng lấy từ %s.', v_nguon));
    v_ma_nhom := v_ma_nhom || '{"items": "55000", "place": "55000"}'::jsonb;
  END IF;
  IF NOT v_khoa ? 'place' AND p_ie.contract_id IS NOT NULL THEN
    v_khoa := v_khoa || jsonb_build_object('place', 'Phiếu gắn hợp đồng nên giữ nguyên toà, phòng.');
    v_ma_nhom := v_ma_nhom || '{"place": "55000"}'::jsonb;
  END IF;
  -- Công tắc tắt: phiếu còn phải duyệt, nên đổi số tiền đã duyệt cần quyền duyệt.
  IF NOT v_mot AND NOT v_khoa ? 'amount' AND NOT app_private.thu_chi_co_quyen_v1(p_nguoi, p_ie.building_id, 'duyet') THEN
    v_khoa := v_khoa || jsonb_build_object('amount', 'Đổi số tiền đã duyệt cần quyền duyệt ở toà này.');
    v_ma_nhom := v_ma_nhom || '{"amount": "42501"}'::jsonb;
  END IF;
  -- Còn mỗi ảnh thì không mở biểu mẫu sửa: đã có Bổ sung.
  IF v_khoa ?& ARRAY['amount', 'cashbook', 'date', 'content', 'items', 'place'] THEN
    v_ly_do := COALESCE(v_tien, v_noi);
    v_ma := CASE WHEN v_tien IS NOT NULL THEN v_ma ELSE v_noi_ma END;
  END IF;
  RETURN jsonb_build_object('allowed', v_ly_do IS NULL, 'reason', v_ly_do, 'ma', v_ma, 'locked', v_khoa, 'maNhom', v_ma_nhom,
    'needReason', v_ly_do IS NULL AND app_private.is_commission_voucher_v1(p_ie.id), 'postedOn', v_goc.posted_on, 'cashbookId', v_goc.account_id);
END
$function$;
REVOKE ALL ON FUNCTION app_private.thu_chi_xet_sua_v1(public.income_expenses, jsonb, jsonb) FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 4. KIỂM HẠNG MỤC MỚI
-- ---------------------------------------------------------------------------
-- Cùng luật với lúc sửa phiếu chưa chi. Hạng mục hạn chế và hạng mục chỉ hệ thống lập: giữ cái đang có, không thêm mới.
-- Trả {dong: [{t,d,q,p,s,e}…], tong, doi}. doi: có khác các dòng đang có không.
CREATE OR REPLACE FUNCTION app_private.thu_chi_hang_muc_v1(p_ie public.income_expenses, p_items jsonb)
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $function$
DECLARE
  v_o     jsonb;
  v_i     bigint;
  v_loai  public.income_expense_types;
  v_sl    numeric;
  v_gia   numeric;
  v_tu    date;
  v_den   date;
  v_mo_ta text;
  v_id    uuid;
  v_tong  numeric := 0;
  v_dong  jsonb := '[]'::jsonb;
  v_cu    jsonb;
  c_tran  constant numeric := 9999999999999.99;
BEGIN
  IF jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) NOT BETWEEN 1 AND 200 THEN
    RAISE EXCEPTION 'Phiếu phải có từ 1 đến 200 hạng mục.' USING ERRCODE = '22023';
  END IF;
  FOR v_o, v_i IN SELECT e.value, e.ordinality FROM jsonb_array_elements(p_items) WITH ORDINALITY e(value, ordinality) ORDER BY e.ordinality LOOP
    BEGIN
      v_id := NULLIF(v_o->>'income_expense_type_id', '')::uuid;
      v_sl := (v_o->>'quantity')::numeric;
      v_gia := round((v_o->>'unit_price')::numeric, 2);
      v_tu := NULLIF(v_o->>'start_date', '')::date;
      v_den := NULLIF(v_o->>'end_date', '')::date;
      v_mo_ta := NULLIF(btrim(v_o->>'description'), '');
    EXCEPTION WHEN invalid_text_representation OR invalid_datetime_format OR datetime_field_overflow OR numeric_value_out_of_range THEN
      RAISE EXCEPTION 'Hạng mục % có dữ liệu không hợp lệ.', v_i USING ERRCODE = '22023';
    END;
    IF v_id IS NULL THEN
      RAISE EXCEPTION 'Hạng mục % chưa chọn loại thu chi.', v_i USING ERRCODE = '22023';
    END IF;
    IF char_length(v_mo_ta) > 1000 THEN
      RAISE EXCEPTION 'Mô tả hạng mục % dài quá 1.000 ký tự.', v_i USING ERRCODE = '22023';
    END IF;
    IF v_sl IS NULL OR v_sl::text IN ('NaN', 'Infinity', '-Infinity') OR v_sl < 1 OR v_sl > 2147483647 OR v_sl <> trunc(v_sl) THEN
      RAISE EXCEPTION 'Số lượng hạng mục % phải là số nguyên từ 1 trở lên.', v_i USING ERRCODE = '22023';
    END IF;
    IF v_gia IS NULL OR v_gia::text IN ('NaN', 'Infinity', '-Infinity') OR v_gia < 0 OR v_sl * v_gia > c_tran THEN
      RAISE EXCEPTION 'Đơn giá hạng mục % không hợp lệ.', v_i USING ERRCODE = '22023';
    END IF;
    IF (v_tu IS NULL) <> (v_den IS NULL) OR v_tu < DATE '2000-01-01' OR v_den > DATE '2100-12-31' OR v_tu > v_den OR v_den - v_tu > 3660 THEN
      RAISE EXCEPTION 'Kỳ của hạng mục % không hợp lệ. Chọn đủ ngày bắt đầu và kết thúc, hoặc bỏ trống cả hai.', v_i USING ERRCODE = '22023';
    END IF;
    SELECT * INTO v_loai FROM public.income_expense_types t
     WHERE t.id = v_id AND t.organization_id = p_ie.organization_id AND lower(t.type) = lower(p_ie.type);
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Loại của hạng mục % không dùng được cho phiếu này.', v_i USING ERRCODE = '42501';
    END IF;
    IF (COALESCE(v_loai.system_only, false) OR COALESCE(v_loai.is_restricted, false))
       AND NOT EXISTS (SELECT 1 FROM public.income_expense_items it WHERE it.income_expense_id = p_ie.id AND it.income_expense_type_id = v_id) THEN
      RAISE EXCEPTION 'Không thêm được hạng mục «%» vào phiếu đã vào sổ.', v_loai.name USING ERRCODE = '42501';
    END IF;
    v_tong := v_tong + v_sl * v_gia;
    v_dong := v_dong || jsonb_build_array(jsonb_strip_nulls(jsonb_build_object('t', v_id, 'd', v_mo_ta, 'q', trunc(v_sl), 'p', v_gia, 's', v_tu, 'e', v_den)));
  END LOOP;
  IF v_tong <= 0 OR v_tong > c_tran THEN
    RAISE EXCEPTION 'Số tiền của phiếu phải lớn hơn 0đ. Không chi nữa thì Huỷ phiếu.' USING ERRCODE = '22023';
  END IF;
  SELECT COALESCE(jsonb_agg(jsonb_strip_nulls(jsonb_build_object('t', it.income_expense_type_id, 'd', NULLIF(btrim(it.description), ''),
           'q', it.quantity, 'p', it.unit_price, 's', it.start_date, 'e', it.end_date))), '[]'::jsonb) INTO v_cu
    FROM public.income_expense_items it WHERE it.income_expense_id = p_ie.id;
  RETURN jsonb_build_object('dong', v_dong, 'tong', v_tong, 'doi',
    -- So không kể thứ tự dòng.
    (SELECT jsonb_agg(x.value ORDER BY x.value) FROM jsonb_array_elements(v_dong) x) IS DISTINCT FROM
    (SELECT jsonb_agg(x.value ORDER BY x.value) FROM jsonb_array_elements(v_cu) x));
END
$function$;
REVOKE ALL ON FUNCTION app_private.thu_chi_hang_muc_v1(public.income_expenses, jsonb) FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 5. SỬA PHIẾU ĐÃ VÀO SỔ
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_private.thu_chi_sua_loi_v1(input jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $function$
DECLARE
  c_op      constant text := 'thu_chi.sua.v1';
  v_voucher uuid   := NULLIF(input->>'voucherId', '')::uuid;
  v_patch   jsonb  := CASE WHEN jsonb_typeof(input->'patch') = 'object' THEN input->'patch' ELSE '{}'::jsonb END;
  v_cho_duyet bigint := NULLIF(input->>'expectedApprovalVersion', '')::bigint;
  v_cho_so  bigint := NULLIF(input->>'expectedPostingVersion', '')::bigint;
  v_khoa    text;
  v_uid     uuid;
  v_mid     uuid;
  v_ie      public.income_expenses;   -- phiếu trước khi sửa
  v_moi     public.income_expenses;   -- phiếu sau khi sửa
  v_goc     public.income_expense_postings;
  v_op      app_private.canonical_write_operations;
  v_nguoi   jsonb;
  v_xet     jsonb;
  v_ten     text;
  v_viec    text;
  v_so      uuid;
  v_ngay    date;
  v_hm      jsonb;
  v_o       jsonb;
  v_dinh    jsonb := '[]'::jsonb;
  v_nhom    text[] := '{}';
  v_doi     text[] := '{}';
  v_ke      text[] := '{}';
  v_k       text;
  v_tien    boolean;
  v_ly_do   text;
  v_anh     uuid[];
  v_cu_dong uuid[];
  v_truoc   jsonb;
  v_sau     jsonb;
  v_ctx     uuid;
  v_dao     uuid;
  v_but_toan uuid;
  v_duyet   bigint;
  v_ghi     bigint;
  v_lan     integer;
  v_bao     jsonb := '[]'::jsonb;
  v_tra     jsonb;
BEGIN
  IF v_voucher IS NULL THEN
    RAISE EXCEPTION 'Thiếu mã phiếu.' USING ERRCODE = '22023';
  END IF;
  v_khoa := app_private.thu_chi_ma_lan_bam_v1(input->>'idempotencyKey');
  IF v_cho_duyet IS NULL OR v_cho_so IS NULL THEN
    RAISE EXCEPTION 'Thiếu phiên bản phiếu đang xem. Tải lại trang rồi sửa lại.' USING ERRCODE = '22023';
  END IF;
  FOR v_k IN SELECT jsonb_object_keys(v_patch) LOOP
    IF v_k <> ALL (ARRAY['name', 'payer_name', 'receive_bank_account', 'receive_bank_name', 'notes', 'building_id', 'room_id',
                         'account_id', 'voucher_date', 'attachments']) THEN
      RAISE EXCEPTION 'Phiếu đã vào sổ không đổi được loại phiếu, khách, hợp đồng, cách tính lợi nhuận và lịch lặp. Huỷ rồi lập lại.'
        USING ERRCODE = '22023', DETAIL = v_k;
    END IF;
  END LOOP;

  v_ie := app_private.thu_chi_khoa_phieu_v1(v_voucher);
  SELECT r.user_id, r.membership_id INTO v_uid, v_mid FROM app_private.thu_chi_nguoi_bam_v1(v_ie.organization_id) r;
  v_op := app_private.thu_chi_mo_lan_bam_v1(v_ie.organization_id, c_op, v_voucher, v_uid, v_mid, v_khoa, md5(input::text), true);
  v_ten := app_private.thu_chi_ten_phieu_v1(v_ie.code, v_ie.name);
  IF v_op.completed_at IS NOT NULL THEN
    -- Gửi lại một lần lưu đã xong mà sau đó phiếu lại đổi: nói thật, không trả lời «đã lưu» của lần cũ.
    IF (v_op.response_payload->>'approvalVersion')::bigint IS DISTINCT FROM v_ie.approval_version
       OR (v_op.response_payload->>'postingVersion')::bigint IS DISTINCT FROM v_ie.posting_version THEN
      RAISE EXCEPTION '%: Lần sửa này đã lưu, sau đó phiếu lại được đổi. Tải lại trang để xem phiếu.', v_ten USING ERRCODE = 'PT409';
    END IF;
    DELETE FROM app_private.ie_transition_authorization WHERE income_expense_id = v_voucher AND xid = pg_current_xact_id();
    RETURN v_op.response_payload || '{"replayed": true}'::jsonb;
  END IF;
  -- So phiên bản trước khi xét: phiếu vừa đổi thì nói vậy, đừng để người sửa đọc một lý do của phiếu họ chưa thấy.
  IF v_ie.approval_version <> v_cho_duyet OR v_ie.posting_version <> v_cho_so THEN
    RAISE EXCEPTION '%: Phiếu vừa có người đổi. Tải lại rồi sửa lại.', v_ten USING ERRCODE = 'PT409';
  END IF;
  IF EXISTS (SELECT 1 FROM public.income_expense_postings p WHERE p.organization_id = v_ie.organization_id
              AND p.idempotency_key IN (v_khoa || ':posting', v_khoa || ':reversal')) THEN
    RAISE EXCEPTION 'Lần bấm này đã dùng cho việc khác. Tải lại trang rồi bấm lại.' USING ERRCODE = '23505';
  END IF;

  -- Giá trị muốn có sau khi sửa.
  v_goc := app_private.thu_chi_but_toan_song_v1(v_voucher);
  v_moi := v_ie;
  v_so := v_goc.account_id;
  v_ngay := v_goc.posted_on;
  BEGIN
    IF v_patch ? 'name' THEN v_moi.name := btrim(COALESCE(v_patch->>'name', ''), E' \t\n\r' || chr(160) || chr(65279)); END IF;
    IF v_patch ? 'payer_name' THEN v_moi.payer_name := NULLIF(btrim(v_patch->>'payer_name'), ''); END IF;
    IF v_patch ? 'receive_bank_account' THEN v_moi.receive_bank_account := NULLIF(btrim(v_patch->>'receive_bank_account'), ''); END IF;
    IF v_patch ? 'receive_bank_name' THEN v_moi.receive_bank_name := NULLIF(btrim(v_patch->>'receive_bank_name'), ''); END IF;
    IF v_patch ? 'notes' THEN v_moi.notes := NULLIF(v_patch->>'notes', ''); END IF;
    IF v_patch ? 'building_id' THEN v_moi.building_id := NULLIF(v_patch->>'building_id', '')::uuid; END IF;
    IF v_patch ? 'room_id' THEN v_moi.room_id := NULLIF(v_patch->>'room_id', '')::uuid; END IF;
    IF v_patch ? 'account_id' THEN v_so := NULLIF(v_patch->>'account_id', '')::uuid; END IF;
    IF v_patch ? 'voucher_date' THEN v_ngay := NULLIF(v_patch->>'voucher_date', '')::date; END IF;
  EXCEPTION WHEN invalid_text_representation OR invalid_datetime_format OR datetime_field_overflow THEN
    RAISE EXCEPTION 'Dữ liệu sửa không hợp lệ. Tải lại trang rồi sửa lại.' USING ERRCODE = '22023';
  END;
  IF jsonb_typeof(input->'items') IS DISTINCT FROM 'null' AND input ? 'items' AND v_goc.id IS NOT NULL THEN
    v_hm := app_private.thu_chi_hang_muc_v1(v_ie, input->'items');
  END IF;
  -- Ảnh: danh sách gửi lên phải còn đủ ảnh cũ. Ảnh của phiếu đã vào sổ là chứng từ nên chỉ thêm, không gỡ.
  IF jsonb_typeof(v_patch->'attachments') = 'array' THEN
    IF NOT (v_patch->'attachments') @> COALESCE(v_ie.attachments, '[]'::jsonb) THEN
      RAISE EXCEPTION '%: Ảnh của phiếu đã vào sổ là chứng từ, chỉ thêm được, không gỡ.', v_ten USING ERRCODE = '55000';
    END IF;
    v_dinh := v_patch->'attachments';
  END IF;
  IF jsonb_typeof(input->'attachmentUrls') = 'array' THEN v_dinh := v_dinh || (input->'attachmentUrls'); END IF;
  SELECT COALESCE(jsonb_agg(DISTINCT u.value), '[]'::jsonb) INTO v_dinh
    FROM jsonb_array_elements(v_dinh) u(value) WHERE NOT COALESCE(v_ie.attachments, '[]'::jsonb) @> jsonb_build_array(u.value);

  -- Nhóm nào đổi thật.
  IF COALESCE((v_hm->>'doi')::boolean, false) THEN
    v_doi := v_doi || 'items'::text;
    v_nhom := v_nhom || 'items'::text;
    IF (v_hm->>'tong')::numeric IS DISTINCT FROM v_ie.total_amount THEN
      v_nhom := 'amount'::text || v_nhom;
      v_ke := v_ke || format('số tiền %s → %s', app_private.thu_chi_tien_v1(v_ie.total_amount), app_private.thu_chi_tien_v1((v_hm->>'tong')::numeric));
    ELSE
      v_ke := v_ke || 'hạng mục'::text;
    END IF;
  END IF;
  IF v_so IS DISTINCT FROM v_goc.account_id THEN
    v_doi := v_doi || 'account_id'::text;
    v_nhom := v_nhom || 'cashbook'::text;
    v_ke := v_ke || format('sổ quỹ «%s» → «%s»', (SELECT a.name FROM public.accounts a WHERE a.id = v_goc.account_id),
                           COALESCE((SELECT a.name FROM public.accounts a WHERE a.id = v_so AND a.organization_id = v_ie.organization_id), 'không rõ'));
  END IF;
  IF v_ngay IS DISTINCT FROM v_goc.posted_on THEN
    v_doi := v_doi || 'posted_on'::text;
    v_nhom := v_nhom || 'date'::text;
    v_ke := v_ke || format('%s %s → %s', CASE WHEN v_ie.type = 'EXPENSE' THEN 'ngày chi' ELSE 'ngày thu' END,
                           to_char(v_goc.posted_on, 'DD/MM/YYYY'), COALESCE(to_char(v_ngay, 'DD/MM/YYYY'), 'trống'));
  END IF;
  IF v_moi.building_id IS DISTINCT FROM v_ie.building_id THEN v_doi := v_doi || 'building_id'::text; END IF;
  IF v_moi.room_id IS DISTINCT FROM v_ie.room_id THEN v_doi := v_doi || 'room_id'::text; END IF;
  IF v_doi && ARRAY['building_id', 'room_id'] THEN v_nhom := v_nhom || 'place'::text; v_ke := v_ke || 'toà, phòng'::text; END IF;
  FOR v_k, v_o IN SELECT x.k, x.o FROM (VALUES
      ('name',                 jsonb_build_array(v_ie.name, v_moi.name, 'tên phiếu')),
      ('payer_name',           jsonb_build_array(v_ie.payer_name, v_moi.payer_name, 'người nhận')),
      ('receive_bank_account', jsonb_build_array(v_ie.receive_bank_account, v_moi.receive_bank_account, 'số tài khoản')),
      ('receive_bank_name',    jsonb_build_array(v_ie.receive_bank_name, v_moi.receive_bank_name, 'ngân hàng')),
      ('notes',                jsonb_build_array(v_ie.notes, v_moi.notes, 'ghi chú'))) x(k, o)
  LOOP
    CONTINUE WHEN v_o->0 IS NOT DISTINCT FROM v_o->1;
    v_doi := v_doi || v_k;
    IF NOT 'content' = ANY (v_nhom) THEN v_nhom := v_nhom || 'content'::text; END IF;
    v_ke := v_ke || (v_o->>2);
  END LOOP;
  IF v_dinh <> '[]'::jsonb THEN
    v_doi := v_doi || 'attachments'::text;
    v_nhom := v_nhom || 'images'::text;
    v_ke := v_ke || format('thêm %s ảnh', jsonb_array_length(v_dinh));
  END IF;

  -- Trạng thái, quyền, khoá sổ, khoá tháng: cùng luật với nút Sửa trên màn hình.
  v_nguoi := app_private.thu_chi_ho_so_sua_v1(v_ie.organization_id, ARRAY[v_ie.building_id, v_moi.building_id]);
  v_xet := app_private.thu_chi_xet_sua_v1(v_ie, v_nguoi);
  IF v_xet->'locked' = '{}'::jsonb AND NOT (v_xet->>'allowed')::boolean THEN
    RAISE EXCEPTION '%: %', v_ten, v_xet->>'reason' USING ERRCODE = v_xet->>'ma';
  END IF;
  FOREACH v_k IN ARRAY v_nhom LOOP
    IF v_xet->'locked' ? v_k THEN
      RAISE EXCEPTION '%: %', v_ten, v_xet #>> ARRAY['locked', v_k] USING ERRCODE = v_xet #>> ARRAY['maNhom', v_k];
    END IF;
  END LOOP;
  v_tien := v_nhom && ARRAY['amount', 'cashbook', 'date'];

  IF cardinality(v_nhom) = 0 THEN
    v_tra := jsonb_build_object('voucherId', v_voucher, 'changed', false, 'changedFields', '[]'::jsonb, 'revisionNo', NULL,
                                'approvalVersion', v_ie.approval_version, 'postingVersion', v_ie.posting_version,
                                'postingId', v_ie.active_posting_id_v2, 'reversalPostingId', NULL, 'warnings', '[]'::jsonb);
    PERFORM app_private.finance_v2_finish_canonical_op(v_ie.organization_id, c_op, v_voucher::text, v_uid, v_khoa, v_voucher,
      v_tra, 'POSTED', v_ie.review_version, v_ie.approval_version, v_ie.posting_version);
    DELETE FROM app_private.ie_transition_authorization WHERE income_expense_id = v_voucher AND xid = pg_current_xact_id();
    RETURN v_tra;
  END IF;

  -- Từng ô.
  IF v_moi.name = '' OR char_length(v_moi.name) > 500 THEN
    RAISE EXCEPTION 'Tên phiếu phải có từ 1 đến 500 ký tự.' USING ERRCODE = '22023';
  END IF;
  IF GREATEST(char_length(v_moi.payer_name), char_length(v_moi.receive_bank_account), char_length(v_moi.receive_bank_name)) > 255 THEN
    RAISE EXCEPTION 'Tên người nhận, số tài khoản và ngân hàng tối đa 255 ký tự.' USING ERRCODE = '22023';
  END IF;
  IF 'notes' = ANY (v_doi) THEN
    IF char_length(v_moi.notes) > 5000 THEN
      RAISE EXCEPTION 'Ghi chú tối đa 5.000 ký tự.' USING ERRCODE = '22023';
    END IF;
    IF NOT ((v_nguoi->>'chu')::boolean OR (v_nguoi->>'super')::boolean OR app_private.ie_notes_append_only_v1(v_ie.notes, v_moi.notes)) THEN
      RAISE EXCEPTION '%: Phiếu đã vào sổ, ghi chú chỉ viết thêm vào cuối, không xoá phần đã có.', v_ten USING ERRCODE = '55000';
    END IF;
    PERFORM app_private.assert_notes_markers_unchanged_v1(v_ie.notes, v_moi.notes);
  END IF;
  IF 'place' = ANY (v_nhom) THEN
    PERFORM 1 FROM public.buildings b WHERE b.id = v_moi.building_id AND b.organization_id = v_ie.organization_id AND b.deleted_at IS NULL;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Toà nhà không dùng được. Chọn toà khác.' USING ERRCODE = '42501';
    END IF;
    PERFORM 1 FROM public.rooms r WHERE r.id = v_moi.room_id AND r.building_id = v_moi.building_id AND r.organization_id = v_ie.organization_id AND r.deleted_at IS NULL;
    IF NOT FOUND AND v_moi.room_id IS NOT NULL THEN
      RAISE EXCEPTION 'Phòng không thuộc toà đã chọn.' USING ERRCODE = '42501';
    END IF;
    -- Chuyển sang toà khác là đưa khoản chi vào lợi nhuận toà đó: phải có quyền ở cả toà mới.
    IF v_moi.building_id IS DISTINCT FROM v_ie.building_id AND NOT (v_nguoi->>'chu')::boolean
       AND NOT app_private.thu_chi_co_quyen_v1(v_nguoi, v_moi.building_id, 'sua')
       AND NOT app_private.authorize_income_expense_on_building(v_uid, v_ie.organization_id, 'create', v_moi.building_id) THEN
      RAISE EXCEPTION 'Bạn không có quyền lập phiếu thu chi ở toà mới.' USING ERRCODE = '42501';
    END IF;
  END IF;
  IF v_tien THEN
    v_ly_do := app_private.thu_chi_ly_do_v1(input->>'reason', 'đổi số tiền, sổ quỹ hoặc ngày');
  ELSIF (v_xet->>'needReason')::boolean THEN
    v_ly_do := app_private.thu_chi_ly_do_v1(input->>'reason', 'sửa phiếu hoa hồng');
  ELSE
    v_ly_do := NULLIF(left(btrim(COALESCE(input->>'reason', '')), 1000), '');
  END IF;

  v_truoc := app_private.ie_revision_snapshot_v1(v_voucher) || jsonb_build_object('posted_on', v_goc.posted_on);
  v_ctx := app_private.begin_existing_commission_reason_v1(v_voucher, 'EDIT_PAID', v_ly_do);
  IF v_dinh <> '[]'::jsonb THEN PERFORM app_private.thu_chi_dinh_anh_v1(v_ie, v_dinh); END IF;

  v_ghi := v_ie.posting_version;
  v_duyet := v_ie.approval_version;
  -- Phiếu lập tay mà ngày phiếu đang trùng ngày chi (lập và chi cùng lúc) thì ngày phiếu đi theo. Phiếu có hồ sơ gốc thì
  -- ngày phiếu của hồ sơ đó; tháng đã chốt lợi nhuận thì ngày phiếu đứng yên.
  IF v_moi.voucher_date IS NOT DISTINCT FROM v_goc.posted_on AND v_ngay IS DISTINCT FROM v_goc.posted_on
     AND app_private.thu_chi_goc_phieu_v1(v_ie) IS NULL
     AND NOT app_private.profit_month_locked_v1(v_ie.building_id, v_ie.voucher_date)
     AND NOT app_private.profit_month_locked_v1(v_moi.building_id, v_ngay) THEN
    v_moi.voucher_date := v_ngay;
    v_doi := v_doi || 'voucher_date'::text;
  END IF;

  IF v_tien THEN
    SELECT * INTO v_goc FROM public.income_expense_postings p WHERE p.id = v_goc.id FOR UPDATE;
    -- Hai sổ khoá theo cùng một thứ tự để hai lần đổi sổ ngược chiều không chờ nhau.
    PERFORM 1 FROM public.accounts a WHERE a.id IN (v_goc.account_id, v_so) ORDER BY a.id FOR UPDATE;
    IF NOT app_private.finance_v2_is_cashbook_period_open(v_ie.organization_id, v_goc.account_id, v_goc.posted_on) THEN
      RAISE EXCEPTION '%: Ngày % nằm trong kỳ sổ đã chốt.', v_ten, to_char(v_goc.posted_on, 'DD/MM/YYYY') USING ERRCODE = '55000';
    END IF;
    IF v_so IS NULL OR v_ngay IS NULL THEN
      RAISE EXCEPTION 'Chọn đủ sổ quỹ và ngày.' USING ERRCODE = '22023';
    END IF;
    PERFORM app_private.thu_chi_kiem_so_v1(v_ie.organization_id, v_so, v_ngay, v_uid,
      (v_nguoi->>'mot_duong')::boolean AND ((v_nguoi->>'chu')::boolean OR (v_nguoi->>'super')::boolean));
    -- Bút toán ngược ghi đúng ngày của lần cũ, để số dư sổ ở mọi ngày đều đúng như thể đã ghi đúng từ đầu.
    v_dao := app_private.thu_chi_ghi_dao_v1(v_goc, v_goc.posted_on, v_mid, v_uid, v_ly_do, v_khoa);
  END IF;

  PERFORM app_private.begin_ie_flex_write_v1(v_voucher, 'SUA_DA_GHI');
  IF 'items' = ANY (v_nhom) THEN
    -- Thêm dòng mới trước rồi mới bỏ dòng cũ: phiếu không lúc nào còn 0đ. Mốc tạo tăng dần để giữ thứ tự người dùng nhập.
    SELECT array_agg(it.id) INTO v_cu_dong FROM public.income_expense_items it WHERE it.income_expense_id = v_voucher;
    FOR v_o IN SELECT e.value FROM jsonb_array_elements(v_hm->'dong') WITH ORDINALITY e(value, thu_tu) ORDER BY e.thu_tu LOOP
      INSERT INTO public.income_expense_items
        (income_expense_id, income_expense_type_id, description, quantity, unit_price, start_date, end_date, organization_id, created_at)
      VALUES (v_voucher, (v_o->>'t')::uuid, v_o->>'d', (v_o->>'q')::numeric, (v_o->>'p')::numeric,
              (v_o->>'s')::date, (v_o->>'e')::date, v_ie.organization_id, clock_timestamp());
    END LOOP;
    DELETE FROM public.income_expense_items it WHERE it.id = ANY (v_cu_dong);
  END IF;
  -- Chỉ đổi sổ, ngày chi hoặc thêm ảnh thì nội dung đã duyệt còn nguyên, không tăng phiên bản duyệt.
  IF NOT v_doi <@ ARRAY['account_id', 'posted_on', 'attachments'] THEN v_duyet := v_duyet + 1; END IF;
  IF v_tien THEN
    v_ghi := v_ghi + 1;
    v_anh := app_private.thu_chi_gom_anh_v1(v_voucher, '{}', v_uid);
    IF COALESCE(array_length(v_anh, 1), 0) = 0 THEN
      RAISE EXCEPTION '%: Phiếu chưa có ảnh. Thêm ít nhất một ảnh rồi lưu.', v_ten USING ERRCODE = '55000';
    END IF;
    SELECT ie.total_amount INTO v_moi.total_amount FROM public.income_expenses ie WHERE ie.id = v_voucher;
    v_moi.approval_version := v_duyet;
    v_but_toan := app_private.finance_v2_post_manual_voucher(v_moi, v_uid, v_mid, v_so, v_ngay, v_anh, v_khoa);
  END IF;
  -- Một lệnh ghi duy nhất lên đầu phiếu: phiếu đi thẳng từ bút toán cũ sang bút toán mới, không lúc nào ở trạng thái chưa vào sổ.
  UPDATE public.income_expenses ie
     SET name = v_moi.name, payer_name = v_moi.payer_name, receive_bank_account = v_moi.receive_bank_account,
         receive_bank_name = v_moi.receive_bank_name, notes = v_moi.notes,
         building_id = v_moi.building_id, room_id = v_moi.room_id, voucher_date = v_moi.voucher_date,
         account_id = CASE WHEN v_tien THEN v_so ELSE ie.account_id END,
         active_posting_id_v2 = COALESCE(v_but_toan, ie.active_posting_id_v2),
         posting_id = COALESCE(v_but_toan, ie.posting_id),
         posted_at_v2 = CASE WHEN v_tien THEN now() ELSE ie.posted_at_v2 END,
         posting_version = v_ghi, approval_version = v_duyet, updated_at = now()
   WHERE ie.id = v_voucher;
  PERFORM app_private.end_ie_flex_write_v1(v_voucher);
  DELETE FROM app_private.commission_reason_contexts WHERE context_id = v_ctx;

  -- Tự kiểm: phiếu và sổ quỹ phải nói cùng một số. Lệch thì quay lui cả lần sửa.
  SELECT * INTO v_moi FROM public.income_expenses ie WHERE ie.id = v_voucher;
  v_goc := app_private.thu_chi_but_toan_song_v1(v_voucher);
  IF v_goc.id IS DISTINCT FROM v_moi.active_posting_id_v2
     OR (v_nhom && ARRAY['amount', 'cashbook', 'date', 'items']
         AND (v_goc.gross_amount IS DISTINCT FROM v_moi.total_amount OR v_goc.account_id IS DISTINCT FROM v_moi.account_id
              OR (v_hm IS NOT NULL AND v_moi.total_amount IS DISTINCT FROM (v_hm->>'tong')::numeric))) THEN
    RAISE EXCEPTION '%: Phiếu và sổ quỹ lệch nhau sau khi sửa nên chưa lưu gì. Báo người quản trị.', v_ten USING ERRCODE = '55000';
  END IF;

  v_sau := app_private.ie_revision_snapshot_v1(v_voucher) || jsonb_build_object('posted_on', v_goc.posted_on);
  SELECT COALESCE(max(r.revision_no), 0) + 1 INTO v_lan FROM public.income_expense_revisions r WHERE r.income_expense_id = v_voucher;
  v_viec := COALESCE(app_private.ie_actor_display_name_v1(v_uid), 'Người dùng');
  INSERT INTO public.income_expense_revisions
    (organization_id, income_expense_id, revision_no, kind, actor_id, actor_name, reason, changed_fields, before_snapshot, after_snapshot, idempotency_key)
  VALUES (v_ie.organization_id, v_voucher, v_lan, 'EDIT_POSTED', v_uid, v_viec, v_ly_do, v_doi, v_truoc, v_sau, v_khoa);
  PERFORM app_private.append_income_expense_event_v1(v_ie.organization_id, v_voucher, 'REVISED', v_uid, v_viec, 'APPROVED', 'APPROVED',
    left(format('Sửa phiếu %s lần %s: %s', CASE WHEN v_ie.type = 'EXPENSE' THEN 'đã chi' ELSE 'đã thu' END, v_lan, array_to_string(v_ke, ', '))
         || COALESCE('. Lý do: ' || v_ly_do, ''), 1000));

  IF v_but_toan IS NOT NULL AND v_ie.type = 'EXPENSE' AND (v_nguoi->>'mot_duong')::boolean THEN
    IF 'amount' = ANY (v_nhom) THEN
      v_bao := app_private.thu_chi_ghi_canh_bao_v1(v_voucher, v_but_toan, v_uid);
    ELSE
      -- Số tiền không đổi: cảnh báo cũ đi theo bút toán mới, không báo lại chủ công ty lần nữa.
      INSERT INTO app_private.thu_chi_canh_bao (organization_id, voucher_id, posting_id, ma, noi_dung, so_tien, nguoi_chi, luc)
      SELECT c.organization_id, c.voucher_id, v_but_toan, c.ma, c.noi_dung, c.so_tien, c.nguoi_chi, c.luc
        FROM app_private.thu_chi_canh_bao c WHERE c.voucher_id = v_voucher AND c.posting_id = v_ie.active_posting_id_v2
      ON CONFLICT (posting_id, ma) DO NOTHING;
    END IF;
  END IF;

  v_tra := jsonb_build_object('voucherId', v_voucher, 'changed', true, 'changedFields', to_jsonb(v_doi), 'revisionNo', v_lan,
                              'approvalVersion', v_duyet, 'postingVersion', v_ghi, 'postingId', v_moi.active_posting_id_v2,
                              'reversalPostingId', v_dao, 'warnings', v_bao);
  PERFORM app_private.finance_v2_finish_canonical_op(v_ie.organization_id, c_op, v_voucher::text, v_uid, v_khoa, v_voucher,
    v_tra, 'POSTED', v_ie.review_version, v_duyet, v_ghi);
  PERFORM app_private.finance_v2_log_event(v_ie.organization_id, c_op, v_voucher, v_uid, v_khoa);
  DELETE FROM app_private.ie_transition_authorization WHERE income_expense_id = v_voucher AND xid = pg_current_xact_id();
  RETURN v_tra;
END
$function$;
REVOKE ALL ON FUNCTION app_private.thu_chi_sua_loi_v1(jsonb) FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 6. CỬA CHO WEB
-- ---------------------------------------------------------------------------
-- input {voucherId, patch, items, attachmentUrls, reason, idempotencyKey, expectedApprovalVersion, expectedPostingVersion}.
-- Với phiếu đã vào sổ, patch.account_id là sổ đã chi, patch.voucher_date là ngày chi hoặc ngày thu.
CREATE OR REPLACE FUNCTION public.thu_chi_sua_v1(input jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $function$
DECLARE
  v_voucher uuid := NULLIF(input->>'voucherId', '')::uuid;
  v_khoa    text;
  v_ie      public.income_expenses;
  v_co_sua  boolean := (jsonb_typeof(input->'patch') = 'object' AND input->'patch' <> '{}'::jsonb) OR jsonb_typeof(input->'items') = 'array';
  v_anh     jsonb := CASE WHEN jsonb_typeof(input->'attachmentUrls') = 'array' THEN input->'attachmentUrls' ELSE '[]'::jsonb END;
  v_patch   jsonb := COALESCE(NULLIF(input->'patch', 'null'::jsonb), '{}'::jsonb);
  v_ctx     uuid;
  v_kq      jsonb;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Bạn chưa đăng nhập.' USING ERRCODE = '42501';
  END IF;
  IF v_voucher IS NULL THEN
    RAISE EXCEPTION 'Thiếu mã phiếu.' USING ERRCODE = '22023';
  END IF;
  v_khoa := app_private.thu_chi_ma_lan_bam_v1(input->>'idempotencyKey');
  IF NOT COALESCE(v_co_sua, false) AND v_anh = '[]'::jsonb THEN
    RAISE EXCEPTION 'Chưa có gì để sửa.' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_ie FROM public.income_expenses ie
   WHERE ie.id = v_voucher AND ie.deleted_at IS NULL AND ie.organization_id = ANY (public.my_org_ids());
  IF NOT FOUND OR NOT COALESCE(app_private.ie_supplement_can_read_v1(v_voucher), false) THEN
    RAISE EXCEPTION 'Không tìm thấy phiếu.' USING ERRCODE = 'P0002';
  END IF;
  IF NOT COALESCE(v_co_sua, false) THEN
    -- Chỉ thêm ảnh: phiếu ở trạng thái nào cũng được, kể cả kỳ sổ đã chốt.
    v_ctx := app_private.begin_existing_commission_reason_v1(v_voucher, 'ANNOTATE', COALESCE(NULLIF(btrim(input->>'reason'), ''), 'Thêm ảnh chứng từ'));
    v_kq := public.annotate_income_expense_v1(v_voucher, p_add_attachments => v_anh, p_idempotency_key => v_khoa);
    DELETE FROM app_private.commission_reason_contexts WHERE context_id = v_ctx;
    RETURN jsonb_build_object('voucherId', v_voucher, 'changed', COALESCE((v_kq->>'changed')::boolean, false),
      'changedFields', CASE WHEN COALESCE((v_kq->>'changed')::boolean, false) THEN '["attachments"]'::jsonb ELSE '[]'::jsonb END, 'revisionNo', NULL,
      'approvalVersion', v_ie.approval_version, 'postingVersion', v_ie.posting_version, 'postingId', v_ie.active_posting_id_v2,
      'reversalPostingId', NULL, 'warnings', '[]'::jsonb) || CASE WHEN v_kq ? 'replayed' THEN '{"replayed": true}'::jsonb ELSE '{}'::jsonb END;
  END IF;
  IF v_ie.approval_status <> 'UNAPPROVED' THEN
    RETURN app_private.thu_chi_sua_loi_v1(input);
  END IF;
  -- Phiếu chưa vào sổ: hàm sửa phiếu chờ giữ nguyên luật và lịch sử của nó.
  IF v_anh <> '[]'::jsonb THEN
    v_patch := v_patch || jsonb_build_object('attachments',
      app_private.ie_attachments_union_v1(COALESCE(NULLIF(v_patch->'attachments', 'null'::jsonb), v_ie.attachments, '[]'::jsonb), v_anh));
  END IF;
  v_kq := public.revise_pending_income_expense_v1(v_voucher, NULLIF(input->>'expectedApprovalVersion', '')::bigint, v_patch,
            NULLIF(input->'items', 'null'::jsonb), input->>'reason', v_khoa);
  RETURN jsonb_build_object('voucherId', v_voucher, 'changed', v_kq->'changed', 'changedFields', v_kq->'changed_fields',
    'revisionNo', v_kq->'revision_no', 'approvalVersion', v_kq->'approval_version', 'postingVersion', v_ie.posting_version,
    'postingId', NULL, 'reversalPostingId', NULL, 'warnings', '[]'::jsonb)
    || CASE WHEN v_kq ? 'replayed' THEN '{"replayed": true}'::jsonb ELSE '{}'::jsonb END;
END
$function$;
REVOKE ALL ON FUNCTION public.thu_chi_sua_v1(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.thu_chi_sua_v1(jsonb) TO authenticated, service_role;
COMMENT ON FUNCTION public.thu_chi_sua_v1(jsonb) IS
  'Sửa phiếu thu chi ở mọi trạng thái trong một lần lưu. Phiếu đã vào sổ: đổi số tiền, sổ quỹ hoặc ngày thì ghi bút toán ngược và bút toán mới trong cùng giao dịch.';

-- ---------------------------------------------------------------------------
-- 7. VÁ CÁC HÀM ĐANG CHẠY
-- ---------------------------------------------------------------------------
-- Vá thân hàm đang chạy: ghim md5 trước và sau. Thân đã là bản mới thì bỏ qua, thân lạ thì DỪNG, không đè.
DO $va_than_ham$
DECLARE
  r record; v_oid oid; v_md5 text; v_def text; i int;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    -- Lõi Chi và lõi Hoàn tác dùng chung hai đoạn với lõi Sửa; luật và câu báo không đổi.
    ('app_private.thu_chi_chi_loi_v1(jsonb,text,boolean)', '74722caf09c96af7b1e414d37cb66135', '88e156867fb35becc595e6af78cc6ede', ARRAY[
ARRAY[$v0a$  SELECT * INTO v_so_quy FROM public.accounts a
   WHERE a.id = v_so AND a.organization_id = v_ie.organization_id AND a.deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Sổ quỹ không còn dùng được. Chọn sổ khác.' USING ERRCODE = '42501';
  END IF;
  IF v_so_quy.is_virtual THEN
    RAISE EXCEPTION 'Sổ «%» là sổ nội bộ, không có tiền thật để chi. Chọn sổ khác.', v_so_quy.name USING ERRCODE = '42501';
  END IF;
  IF NOT app_private.thu_chi_giu_so_v1(v_ie.organization_id, v_so, v_uid) THEN
    RAISE EXCEPTION 'Bạn không giữ sổ «%» nên không ghi được vào sổ này.', v_so_quy.name USING ERRCODE = '42501';
  END IF;
  IF v_ngay > (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date THEN
    RAISE EXCEPTION 'Ngày chi % còn ở tương lai. Chọn hôm nay hoặc ngày trước đó.', to_char(v_ngay, 'DD/MM/YYYY') USING ERRCODE = '22023';
  END IF;
  IF v_ngay < (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date - 366 THEN
    RAISE EXCEPTION 'Ngày chi cách đây hơn một năm. Xem lại ngày.' USING ERRCODE = '22023';
  END IF;
  IF NOT app_private.finance_v2_is_cashbook_period_open(v_ie.organization_id, v_so, v_ngay) THEN
    RAISE EXCEPTION 'Sổ «%» đã chốt tới ngày %. Chọn ngày chi sau ngày đó hoặc sổ khác.',
      v_so_quy.name, to_char(app_private.cashbook_closed_through_v1(v_so), 'DD/MM/YYYY') USING ERRCODE = '55000';
  END IF;
$v0a$,
$v0b$  v_so_quy := app_private.thu_chi_kiem_so_v1(v_ie.organization_id, v_so, v_ngay, v_uid);
$v0b$]
    ]),
    ('app_private.thu_chi_hoan_tac_loi_v1(uuid,text,text,bigint,date,uuid,text)', 'c77d34fae913d1b825b32008899144a4', '251f00282267cfe3b75ac6e6ef674b58', ARRAY[
ARRAY[$v0a$  v_dao   uuid := gen_random_uuid();$v0a$,
$v0b$  v_dao   uuid;$v0b$],
ARRAY[$v1a$  INSERT INTO public.income_expense_postings (
    id, organization_id, voucher_id, posting_subject_kind, posting_subject_id,
    direction, account_id, gross_amount, voucher_amount_snapshot, amount_basis,
    net_cash_effect, posted_on, posted_by_membership_id, posted_by_user_id,
    approval_version, event_kind, idempotency_key, source_kind, posting_generation,
    reversal_of_id, reversal_reason, created_at)
  VALUES (
    v_dao, v_goc.organization_id, v_goc.voucher_id, v_goc.posting_subject_kind, v_goc.posting_subject_id,
    v_goc.direction, v_goc.account_id, v_goc.gross_amount, v_goc.voucher_amount_snapshot, v_goc.amount_basis,
    -v_goc.net_cash_effect, v_ngay, v_mid, v_uid,
    v_goc.approval_version, 'REVERSAL', p_key || ':reversal', 'MANUAL', v_goc.posting_generation,
    v_goc.id, v_ly_do, now());
  INSERT INTO public.income_expense_posting_lines (id, organization_id, posting_id, account_id, line_kind, signed_amount, created_at)
  SELECT gen_random_uuid(), l.organization_id, v_dao, l.account_id, 'REVERSAL', -l.signed_amount, now()
    FROM public.income_expense_posting_lines l
   WHERE l.posting_id = v_goc.id;
$v1a$,
$v1b$  v_dao := app_private.thu_chi_ghi_dao_v1(v_goc, v_ngay, v_mid, v_uid, v_ly_do, p_key);
$v1b$]
    ]),
    -- Phiếu do luồng chuẩn giữ bị niêm phong nội dung; cửa SUA_DA_GHI mở niêm phong trong đúng giao dịch của lõi Sửa,
    -- phần kiểm từng cột nằm ở ie_revise_scope_delta_guard ngay dưới.
    ('app_private.is_income_expense_flow_owned(uuid)', '34e0496590c0c7a1d13ec67b1fe1611c', '448e55ade11c0d41c862ecef47bf2e5d', ARRAY[
ARRAY[$v0a$       and w.scope = 'REVISE'$v0a$,
$v0b$       and w.scope in ('REVISE', 'SUA_DA_GHI')$v0b$]
    ]),
    ('app_private.ie_revise_scope_delta_guard()', '2e9eeeadc8c51c2a9e357124cd87082b', 'c4cd7086f659a792eabe708212a76107', ARRAY[
ARRAY[$v0a$  v_virtual boolean := false;
BEGIN$v0a$,
$v0b$  v_virtual boolean := false;
BEGIN
  -- 25/12/2026: sửa phiếu ĐÃ VÀO SỔ (thu_chi_sua_v1). Phiếu đi thẳng từ bút toán này sang bút toán khác: trước và sau
  -- đều đã duyệt, đã vào sổ. Đổi sổ hoặc đổi bút toán thì bút toán mới phải là bút toán sống của chính phiếu, đúng sổ, đúng số tiền.
  IF EXISTS (
    SELECT 1 FROM app_private.ie_flex_writer_xids w
     WHERE w.income_expense_id = OLD.id
       AND w.transaction_id = pg_current_xact_id()
       AND w.backend_pid = pg_backend_pid()
       AND w.scope = 'SUA_DA_GHI'
  ) THEN
    v_cho_doi := ARRAY['name', 'building_id', 'room_id', 'payer_name', 'receive_bank_account', 'receive_bank_name', 'notes', 'voucher_date',
      'total_amount', 'kqkd_amount', 'counts_in_business_result', 'has_restricted_item', 'commission_kind',
      'approval_version', 'account_id', 'active_posting_id_v2', 'posting_id', 'posted_at_v2', 'posting_version', 'updated_at'];
    IF OLD.approval_status IS DISTINCT FROM 'APPROVED' OR OLD.posting_status IS DISTINCT FROM 'POSTED'
       OR OLD.deleted_at IS NOT NULL OR NEW.active_posting_id_v2 IS NULL
       OR (to_jsonb(OLD) - v_cho_doi) IS DISTINCT FROM (to_jsonb(NEW) - v_cho_doi) THEN
      RAISE EXCEPTION 'Cửa sửa phiếu đã vào sổ chỉ được đổi nội dung và bút toán của phiếu %', OLD.id
        USING ERRCODE = '55000';
    END IF;
    IF (NEW.active_posting_id_v2, NEW.account_id) IS DISTINCT FROM (OLD.active_posting_id_v2, OLD.account_id)
       AND NOT EXISTS (
         SELECT 1 FROM public.income_expense_postings p
          WHERE p.id = NEW.active_posting_id_v2 AND p.voucher_id = NEW.id AND p.event_kind = 'POSTING'
            AND p.account_id = NEW.account_id AND p.gross_amount = NEW.total_amount
            AND NOT EXISTS (SELECT 1 FROM public.income_expense_postings dao WHERE dao.reversal_of_id = p.id)) THEN
      RAISE EXCEPTION 'Cửa sửa phiếu đã vào sổ: bút toán mới không khớp phiếu %', OLD.id
        USING ERRCODE = '55000';
    END IF;
    RETURN NEW;
  END IF;$v0b$]
    ]),
    -- Nút Sửa đi cùng bộ nút.
    ('public.thu_chi_thao_tac_v1(uuid[])', 'e59384b69dd708a0a8ca6ce1a2c81f03', 'cc36dfe28e07b367aa068fc0c457d634', ARRAY[
ARRAY[$v0a$  v_huy   jsonb;
BEGIN$v0a$,
$v0b$  v_huy   jsonb;
  v_sua   jsonb;
BEGIN$v0b$],
ARRAY[$v1a$app_private.thu_chi_ho_so_nguoi_v1(v_org.organization_id, v_org.toa)$v1a$,
$v1b$app_private.thu_chi_ho_so_sua_v1(v_org.organization_id, v_org.toa)$v1b$],
ARRAY[$v2a$      v_huy := app_private.thu_chi_xet_huy_v1(v_ie, v_nguoi);
$v2a$,
$v2b$      v_huy := app_private.thu_chi_xet_huy_v1(v_ie, v_nguoi);
      v_sua := app_private.thu_chi_xet_sua_v1(v_ie, v_nguoi, v_ht);
$v2b$],
ARRAY[$v3a$        'warnings', COALESCE(($v3a$,
$v3b$        -- locked: nhóm ô bị khoá và câu lý do; postedOn, cashbookId: ngày và sổ đang nằm trong sổ quỹ.
        'edit', v_sua - ARRAY['ma', 'maNhom'],
        'warnings', COALESCE(($v3b$]
    ])
  ) AS t(ham, md5_cu, md5_moi, cap) LOOP
    v_oid := pg_catalog.to_regprocedure(r.ham);
    IF v_oid IS NULL THEN RAISE EXCEPTION 'Thiếu hàm %', r.ham USING ERRCODE = '55000'; END IF;
    SELECT md5(replace(p.prosrc, chr(13), '')) INTO v_md5 FROM pg_catalog.pg_proc p WHERE p.oid = v_oid;
    CONTINUE WHEN v_md5 = r.md5_moi;
    IF v_md5 <> r.md5_cu THEN
      RAISE EXCEPTION 'Thân % không phải bản đã rà (đang có %, chờ %) — lấy lại định nghĩa rồi rà lại, không đè', r.ham, v_md5, r.md5_cu USING ERRCODE = '55000';
    END IF;
    v_def := replace(pg_catalog.pg_get_functiondef(v_oid), chr(13), '');
    FOR i IN 1 .. array_length(r.cap, 1) LOOP
      IF (length(v_def) - length(replace(v_def, r.cap[i][1], ''))) / length(r.cap[i][1]) <> 1 THEN
        RAISE EXCEPTION 'Đoạn neo % của % không xuất hiện đúng một lần', i, r.ham USING ERRCODE = '55000';
      END IF;
      v_def := replace(v_def, r.cap[i][1], r.cap[i][2]);
    END LOOP;
    EXECUTE v_def;
    SELECT md5(replace(p.prosrc, chr(13), '')) INTO v_md5 FROM pg_catalog.pg_proc p WHERE p.oid = v_oid;
    IF v_md5 IS DISTINCT FROM r.md5_moi THEN
      RAISE EXCEPTION 'Sau khi vá, thân % không đúng bản mới (%)', r.ham, v_md5 USING ERRCODE = '55000';
    END IF;
  END LOOP;
END
$va_than_ham$;

-- ---------------------------------------------------------------------------
-- 8. TỰ KIỂM TRƯỚC KHI KẾT THÚC: thiếu một thứ thì cả migration quay lui
-- ---------------------------------------------------------------------------
DO $kiem_sau$
DECLARE
  v_thieu text := '';
BEGIN
  IF NOT has_function_privilege('authenticated', 'public.thu_chi_sua_v1(jsonb)', 'EXECUTE') THEN v_thieu := v_thieu || ' thu_chi_sua_v1 (web chưa gọi được)'; END IF;
  IF has_function_privilege('anon', 'public.thu_chi_sua_v1(jsonb)', 'EXECUTE') THEN v_thieu := v_thieu || ' thu_chi_sua_v1 (đang mở cho người chưa đăng nhập)'; END IF;
  -- Vá thân hàm không được làm mất quyền gọi của web.
  IF NOT has_function_privilege('authenticated', 'public.thu_chi_thao_tac_v1(uuid[])', 'EXECUTE') THEN v_thieu := v_thieu || ' thu_chi_thao_tac_v1 (web chưa gọi được)'; END IF;
  -- Hàm trong app_private là ruột của các RPC, không ai được gọi thẳng.
  SELECT v_thieu || COALESCE(string_agg(' ' || p.oid::regprocedure::text || ' (ruột đang mở)', ''), '') INTO v_thieu
    FROM pg_catalog.pg_proc p
   WHERE p.pronamespace = 'app_private'::regnamespace AND p.proname LIKE 'thu\_chi\_%'
     AND (has_function_privilege('authenticated', p.oid, 'EXECUTE') OR has_function_privilege('anon', p.oid, 'EXECUTE')
          OR has_function_privilege('service_role', p.oid, 'EXECUTE'));
  IF (SELECT count(*) FROM pg_catalog.pg_trigger t
       WHERE t.tgrelid = 'public.income_expenses'::regclass AND t.tgenabled = 'O'
         AND t.tgname IN ('a01_ie_revise_scope_delta', 'a00_ie_owned_payload_freeze')) <> 2 THEN
    v_thieu := v_thieu || ' trigger canh cột trên income_expenses';
  END IF;
  IF (SELECT count(*) FROM pg_catalog.pg_constraint c
       WHERE (c.conrelid = 'app_private.ie_flex_writer_xids'::regclass AND pg_catalog.pg_get_constraintdef(c.oid) LIKE '%SUA_DA_GHI%')
          OR (c.conrelid = 'public.income_expense_revisions'::regclass AND pg_catalog.pg_get_constraintdef(c.oid) LIKE '%EDIT_POSTED%')) <> 2 THEN
    v_thieu := v_thieu || ' danh sách giá trị cho phép';
  END IF;
  IF v_thieu <> '' THEN RAISE EXCEPTION 'Chưa đủ:%', v_thieu USING ERRCODE = '55000'; END IF;
END
$kiem_sau$;

COMMIT;
