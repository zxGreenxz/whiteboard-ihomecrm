-- =============================================================================
-- THU CHI ĐỢT 2: CHỮ TRẠNG THÁI PHIẾU, THƯỞNG/TRỪ LƯƠNG, SỐ «ĐÃ TRẢ» CỦA KỲ LƯƠNG
--
-- VÌ SAO
--   1. Phiếu chi chỉ còn Chưa chi / Đã chi, phiếu thu Chờ thu / Đã thu, nhưng chuông, ghi chú phiếu hoàn khách
--      và bản xem trước của trợ lý còn nói «chờ duyệt», «đã duyệt».
--   2. Bảng lương ghi khoản Thưởng/Trừ thẳng vào bảng, mà quyền ghi chỉ mở cho quản trị và người đứng tên bảng
--      lương: nick «Chủ công ty» khác bị chặn. Cũng luật đó («user_id là chính mình») lại cho bất kỳ nhân viên nào
--      của công ty tự ghi khoản thưởng cho mình qua API.
--   3. salary_monthly.paid cộng trừ theo dấu duyệt, không xem tiền đã ra sổ hay chưa: phiếu ứng, phiếu đã hoàn tác
--      hoặc đã xoá vẫn có thể được tính; chốt lương thì chép đè số trình duyệt gửi lên.
--   4. Trả lương không so với số còn phải trả: hai người bấm trả cùng lúc là trả hai lần.
--
-- LÀM GÌ
--   1. Đổi chữ ở 8 hàm và nhãn 6 thao tác của trợ lý. Không đổi luật nào.
--   2. Thưởng/Trừ: quản trị và Chủ công ty (cùng luật với app_private.salary_amount_editor_ok_v1). Dòng lương tháng:
--      Chủ công ty tạo được dòng nháp trống; sửa, khoá vẫn qua hàm máy chủ. Cấu hình lương: người đứng tên phải có
--      quyền lương của công ty đó.
--   3. «Đã trả» = tổng phiếu lương ĐÃ CHI (đã duyệt và đã vào sổ, chưa xoá, không phải phiếu ứng) của đúng nhân viên
--      và kỳ: cộng khi phiếu vào «đã chi», trừ khi phiếu rời «đã chi». Chốt lương không đụng số này.
--   4. Trả lương, sau khi khoá bảng lương: kỳ đã chốt thì không quá thực nhận − đã trả, đúng số màn Lương đang hiện; màn Lương gửi kèm
--      «đã trả» nó đang thấy, số đó đổi rồi thì từ chối.
--
-- AN TOÀN CHẠY LẠI: vá có ghim md5 trước và sau, thân lạ thì dừng; ALTER POLICY và CREATE OR REPLACE.
-- KHÔNG sửa dòng dữ liệu tiền nào.
-- =============================================================================

BEGIN;

SET LOCAL lock_timeout = '15s';

-- ---------------------------------------------------------------------------
-- 1. CHỮ
-- ---------------------------------------------------------------------------
-- Vá thân hàm đang chạy: ghim md5 trước và sau. Thân đã là bản mới thì bỏ qua, thân lạ thì DỪNG, không đè.
DO $va_than_ham$
DECLARE
  r record; v_oid oid; v_md5 text; v_def text; i int;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    -- Chuông: luôn nói theo trạng thái phiếu, không còn «chờ bạn duyệt».
    ('app_private.notify_ie_pending_refresh_v1(uuid,uuid)', 'dfd26750c0a5592b3a022d1feb32db29', '6e529cfb6817a554d88081ffaeb4019c', ARRAY[
ARRAY[$v0a$  v_mot    boolean := app_private.thu_chi_mot_duong_v1(p_org);  -- 25/12/2026
$v0a$,
$v0b$$v0b$],
ARRAY[$v1a$case when not v_mot then 'Phiếu chờ bạn duyệt' when v_thu > 0 then$v1a$,
$v1b$case when v_thu > 0 then$v1b$],
ARRAY[$v2a$case when not v_mot then ' phiếu đang chờ bạn duyệt · tổng ' when v_thu > 0 then$v2a$,
$v2b$case when v_thu > 0 then$v2b$]
    ]),
    -- Thông báo kết quả phiếu: chi / ghi nhận / huỷ. Phiếu thu nói Chờ thu.
    ('app_private.notify_ie_lifecycle_v1()', '7d68092fa667847dfe829d9d47ff8a49', 'ba60ea01bb6164392640f0eeece82cb2', ARRAY[
ARRAY[$v0a$case when v_mot then 'Phiếu đã chi' else 'Phiếu đã được duyệt' end$v0a$,
$v0b$case when v_mot then 'Phiếu đã chi' else 'Phiếu đã ghi nhận' end$v0b$],
ARRAY[$v1a$case when v_mot then ' chi.' else ' duyệt.' end$v1a$,
$v1b$case when v_mot then ' chi.' else ' ghi nhận.' end$v1b$],
ARRAY[$v2a$case when not v_mot then 'Phiếu bị huỷ khi đang chờ duyệt'
                        when OLD.approval_status = 'APPROVED' then 'Phiếu đã chi bị huỷ' else 'Phiếu chưa chi bị huỷ' end$v2a$,
$v2b$case when OLD.approval_status = 'APPROVED' then 'Phiếu đã chi bị huỷ'
                        when NEW.type = 'EXPENSE' then 'Phiếu chưa chi bị huỷ' else 'Phiếu chờ thu bị huỷ' end$v2b$],
ARRAY[$v3a$'Không cần duyệt nữa'$v3a$,
$v3b$case when NEW.type = 'EXPENSE' then 'Phiếu chưa chi bị huỷ' else 'Phiếu chờ thu bị huỷ' end$v3b$],
ARRAY[$v4a$' huỷ, bạn không cần duyệt.'$v4a$,
$v4b$' huỷ, bạn không cần xử lý nữa.'$v4b$],
ARRAY[$v5a$' phiếu chờ duyệt vừa bị '$v5a$,
$v5b$' phiếu đang chờ vừa bị '$v5b$]
    ]),
    -- Ghi chú phiếu hoàn khách khi thanh lý: ghi chú nằm lại sau khi chi nên không ghi trạng thái.
    ('public.terminate_contract_move_out_impl(uuid,date,numeric,numeric,numeric,numeric,text,jsonb,text,uuid,jsonb)', '210353e9a442eaa6d8b2eb3cb612cc8b', '30220cd020f595cbfbae58a504158f4b', ARRAY[
ARRAY[$v0a$Phiếu chi hoàn khách (tiền thật). CHỌN SỔ QUỸ chi tiền (Sửa phiếu) rồi mới duyệt được.$v0a$,
$v0b$Phiếu chi hoàn khách (tiền thật). Người giữ sổ bấm Chi, chọn sổ và thêm ảnh.$v0b$],
ARRAY[$v1a$(phiếu chi chờ duyệt — chọn sổ quỹ khi duyệt)$v1a$,
$v1b$(phiếu chi, chọn sổ khi bấm Chi)$v1b$]
    ]),
    -- Ô phí đã có phiếu: hàm đếm cả phiếu chưa chi nên bỏ chữ «được duyệt».
    ('public.preview_special_fees_v1(text,uuid[])', '594f53efbe338f7995109806457c3b9c', '8f0706155af6b3ef83ab45721bea8f85', ARRAY[
ARRAY[$v0a$'Kỳ này đã có phiếu chi được duyệt'$v0a$,
$v0b$'Kỳ này đã có phiếu chi'$v0b$]
    ]),
    -- Trợ lý: phiếu giữ chỗ là phiếu thu, trạng thái Chờ thu.
    ('public.copilot_preview_reservation_deposit_v1(uuid,jsonb)', '109aae4a1190a821101d85cd5ffa70e6', 'b4e7cae08806e87b85b6f762dfc50c8e', ARRAY[
ARRAY[$v0a$'Chờ duyệt (PENDING_APPROVAL) — chưa vào sổ quỹ'$v0a$,
$v0b$'Chờ thu, chưa vào sổ quỹ'$v0b$]
    ]),
    -- Trợ lý: phiếu chi lương sinh ở Chưa chi.
    ('public.copilot_preview_salary_chi_luong_v1(uuid,jsonb)', '82e14928465373c81f777f56507d4e0f', '2b48e31204ba128f038cc7928702e3a2', ARRAY[
ARRAY[$v0a$'Se tao phieu chi luong UNAPPROVED va NOP vao hang cho duyet (khong tu duyet, khong tu chi tien). KHONG ho tro can tru tien phong qua Copilot — lam tren giao dien thuong neu can.'$v0a$,
$v0b$'Tạo phiếu chi lương ở Chưa chi, tiền chưa ra khỏi sổ quỹ. Không trừ tiền phòng ở đây, cần thì làm ở trang Lương.'$v0b$]
    ]),
    -- Trợ lý: phiếu hoàn cọc sinh ở Chưa chi.
    ('public.copilot_preview_termination_hoan_coc_v1(uuid,jsonb)', '85108e4e40ea4597a7f59e171447eef7', '4618aa190f6451efc4545a15817f8d5e', ARRAY[
ARRAY[$v0a$'Se sinh phieu chi hoan coc o trang thai CHO DUYET — tien chi ra khoi ket khi co nguoi duyet'$v0a$,
$v0b$'Tạo phiếu chi hoàn cọc ở Chưa chi, tiền chỉ ra khỏi sổ khi người giữ sổ bấm Chi'$v0b$]
    ]),
    -- Trợ lý: phiếu chi mới ở Chưa chi, phiếu thu mới ở Chờ thu.
    ('public.copilot_preview_income_expense_legacy_v1(uuid,jsonb)', '3539fa9762fba216eedc35da3a616ef8', 'ea530c2c8a07c49dae2819b931e13670', ARRAY[
ARRAY[$v0a$'trang_thai', 'CHO DUYET'$v0a$,
$v0b$'trang_thai', CASE WHEN v_loai = 'THU' THEN 'Chờ thu' ELSE 'Chưa chi' END$v0b$]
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

-- Nhãn thao tác của trợ lý, khớp src/copilot/plan/actionCatalog.ts. Phiếu chi không đi các thao tác duyệt / vào sổ nữa
-- (app_private.copilot_chan_phieu_chi_v1) nên nhãn chỉ còn phiếu thu.
UPDATE app_private.copilot_action_registry r
   SET label_vi = n.nhan
  FROM (VALUES
    ('income_expense.duyet',        'Duyệt phiếu thu'),
    ('income_expense.duyet_vao_so', 'Duyệt và vào sổ phiếu thu'),
    ('income_expense.vao_so',       'Vào sổ phiếu thu đã duyệt'),
    ('income_expense.nop_ho_so',    'Nộp phiếu thu vào hộp chờ duyệt'),
    ('reservation_deposit.create',  'Tạo phiếu giữ chỗ chờ thu'),
    ('salary.chi_luong',            'Lập phiếu chi lương (Chưa chi)')
  ) AS n(ma, nhan)
 WHERE r.action_id = n.ma AND r.label_vi IS DISTINCT FROM n.nhan;

-- ---------------------------------------------------------------------------
-- 2. THƯỞNG / TRỪ LƯƠNG: AI ĐƯỢC GHI
-- ---------------------------------------------------------------------------
-- Luật cũ cho ghi khi user_id là chính mình: nhân viên thường tự thêm được khoản thưởng cho dòng lương của mình, còn
-- Chủ công ty không đứng tên bảng lương thì bị chặn. Luật mới xét vai ở đúng công ty của dòng.
ALTER POLICY sa_owner_all ON public.salary_adjustments
  USING ((SELECT public.is_super_admin()) OR organization_id IN (SELECT app_private.my_company_owner_org_ids_v1()))
  WITH CHECK ((SELECT public.is_super_admin()) OR organization_id IN (SELECT app_private.my_company_owner_org_ids_v1()));

ALTER POLICY sm_owner_all ON public.salary_monthly
  USING ((SELECT public.is_super_admin()) OR (auth.uid() = user_id AND organization_id IN (SELECT app_private.my_company_owner_org_ids_v1())))
  WITH CHECK ((SELECT public.is_super_admin()) OR (auth.uid() = user_id AND organization_id IN (SELECT app_private.my_company_owner_org_ids_v1())));

-- Khoản thưởng đầu tiên của tháng cần một dòng lương nháp để treo vào. Chỉ tạo được dòng trống: số lương, khoá tháng và
-- «đã trả» vẫn do hàm máy chủ ghi.
DROP POLICY IF EXISTS salary_monthly_company_owner_insert_draft ON public.salary_monthly;
CREATE POLICY salary_monthly_company_owner_insert_draft ON public.salary_monthly FOR INSERT TO authenticated
  WITH CHECK (organization_id IN (SELECT app_private.my_company_owner_org_ids_v1())
              AND status = 'DRAFT' AND gross_total = 0 AND take_home = 0 AND paid = 0 AND payout_voucher_id IS NULL);

ALTER POLICY msc_owner_all ON public.manager_salary_config
  USING ((SELECT public.is_super_admin()) OR (auth.uid() = user_id AND public.salary_is_admin_v1(organization_id)))
  WITH CHECK ((SELECT public.is_super_admin()) OR (auth.uid() = user_id AND public.salary_is_admin_v1(organization_id)));

-- ---------------------------------------------------------------------------
-- 3. «ĐÃ TRẢ» CỦA KỲ LƯƠNG = TỔNG PHIẾU LƯƠNG ĐÃ CHI
-- ---------------------------------------------------------------------------
DO $ghim$
DECLARE v_md5 text;
BEGIN
  SELECT md5(replace(p.prosrc, chr(13), '')) INTO v_md5 FROM pg_catalog.pg_proc p
   WHERE p.oid = pg_catalog.to_regprocedure('app_private.accrue_salary_paid_on_approve()');
  IF v_md5 IS NULL OR v_md5 NOT IN ('0bba9b5ecad60380d4f9aca4aec5c9bc', '15ecf5862e01be2ef1f80309122284ac') THEN
    RAISE EXCEPTION 'Thân accrue_salary_paid_on_approve không phải bản đã rà (đang có %), không đè', v_md5 USING ERRCODE = '55000';
  END IF;
END
$ghim$;

-- Trigger a70_salary_paid_accrual giữ nguyên. Bản cũ cộng khi duyệt và trừ khi bỏ duyệt; bản này cộng khi phiếu trả lương VÀO
-- «đã chi», trừ khi RA khỏi «đã chi». Không tính lại từ đầu: phiếu lương cũ không còn dấu kỳ chắc chắn, tính lại là mất số cũ.
CREATE OR REPLACE FUNCTION app_private.accrue_salary_paid_on_approve()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $function$
DECLARE
  -- Phiếu ứng, thu hộ, hoa hồng mang salary_role riêng, không phải phiếu trả lương.
  v_truoc boolean := COALESCE(OLD.approval_status = 'APPROVED' AND OLD.posting_status = 'POSTED', false)
                     AND OLD.deleted_at IS NULL AND OLD.salary_role IS NULL;
  v_nay   boolean := COALESCE(NEW.approval_status = 'APPROVED' AND NEW.posting_status = 'POSTED', false)
                     AND NEW.deleted_at IS NULL AND NEW.salary_role IS NULL;
  v_tien  numeric;
BEGIN
  IF NEW.salary_staff_id IS NULL OR v_truoc = v_nay THEN RETURN NEW; END IF;
  -- Phiếu trừ tiền phòng có hai dòng: chỉ dòng «Tiền thực nhận» là tiền trả nhân viên. Phiếu cũ không có dòng đó thì lấy cả phiếu.
  SELECT COALESCE((SELECT sum(it.amount) FROM public.income_expense_items it
                    WHERE it.income_expense_id = NEW.id AND it.description LIKE 'Tiền thực nhận%'), NEW.total_amount, 0)
    INTO v_tien;
  UPDATE public.salary_monthly sm
     SET paid = greatest(COALESCE(sm.paid, 0) + CASE WHEN v_nay THEN v_tien ELSE -v_tien END, 0),
         payout_voucher_id = CASE WHEN v_nay THEN COALESCE(sm.payout_voucher_id, NEW.id) ELSE sm.payout_voucher_id END
   WHERE sm.id = app_private.thu_chi_ky_luong_v1(NEW.id);
  RETURN NEW;
END
$function$;

-- Vá thân hàm đang chạy: ghim md5 trước và sau. Thân đã là bản mới thì bỏ qua, thân lạ thì DỪNG, không đè.
DO $va_than_ham$
DECLARE
  r record; v_oid oid; v_md5 text; v_def text; i int;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    -- Chốt lương không chép số «đã trả» của trình duyệt: số đó do trigger tính, trình duyệt có thể đang giữ số cũ.
    ('public.lock_salary_month_v1(date,jsonb,text)', 'f9294014117c693b7c4075b6db617d8b', '0bec847a9e09096347e71da183aa6624', ARRAY[
ARRAY[$v0a$      coalesce((v_mgr->>'paid')::numeric, 0),
$v0a$,
$v0b$      0,  -- đã trả: tính từ phiếu lương đã chi, không nhận số trình duyệt gửi
$v0b$],
ARRAY[$v1a$      paid              = excluded.paid,   -- TODO-REVIEW R7
$v1a$,
$v1b$$v1b$]
    ]),
    -- Trả lương không vượt số còn phải trả.
    ('public.thu_chi_tra_luong_v1(jsonb)', 'ff0ad5a06236fd7a47bac3f7782e3354', '43eaa0adecf15f48d54aa02921920b42', ARRAY[
ARRAY[$v0a$  v_treo  text;
$v0a$,
$v0b$  v_treo  text;
  v_thay  numeric := NULLIF(input->>'expectedPaid', '')::numeric;  -- «đã trả» của kỳ mà người bấm đang thấy
  v_bang  public.salary_monthly;
$v0b$],
ARRAY[$v1a$  v_chi := app_private.thu_chi_chi_loi_v1(jsonb_build_object($v1a$,
$v1b$  -- salary_payout_v1 đã khoá công ty và dòng lương, nên hai người trả cùng lúc thì người sau đọc được số người trước vừa trả. Phiếu đã chi
  -- là gửi lại một lần trả đã xong: không xét. Cùng công thức với màn Lương: còn phải trả = thực nhận đã chốt − đã trả; thực nhận đã trừ
  -- tiền ứng và tiền phòng. Kỳ chưa chốt thì số thực nhận do màn Lương tính, máy chủ không có, nên chỉ đòi «đã trả» chưa đổi.
  IF EXISTS (SELECT 1 FROM public.income_expenses e WHERE e.id = v_phieu AND app_private.thu_chi_trang_thai_v1(e) = 'CHUA_CHI') THEN
    SELECT * INTO v_bang FROM public.salary_monthly sm WHERE sm.staff_id = v_nv AND sm.period_month = date_trunc('month', v_ky)::date;
    IF COALESCE(v_bang.paid, 0) <> COALESCE(v_thay, CASE WHEN v_bang.status = 'LOCKED' THEN v_bang.paid END, 0) THEN
      RAISE EXCEPTION 'Lương tháng % của người này vừa đổi: đã trả %. Tải lại bảng lương rồi trả phần còn lại.',
        to_char(v_ky, 'MM/YYYY'), app_private.thu_chi_tien_v1(COALESCE(v_bang.paid, 0)) USING ERRCODE = 'PT409';
    END IF;
    IF v_bang.status = 'LOCKED' AND v_tien > round(COALESCE(v_bang.take_home, 0) - COALESCE(v_bang.paid, 0)) THEN
      RAISE EXCEPTION '%', CASE WHEN round(COALESCE(v_bang.take_home, 0) - COALESCE(v_bang.paid, 0)) > 0
        THEN format('Lương tháng %s của người này chỉ còn phải trả %s.', to_char(v_ky, 'MM/YYYY'),
                    app_private.thu_chi_tien_v1(round(v_bang.take_home - COALESCE(v_bang.paid, 0))))
        ELSE format('Lương tháng %s của người này đã trả đủ.', to_char(v_ky, 'MM/YYYY')) END USING ERRCODE = '55000';
    END IF;
  END IF;
  v_chi := app_private.thu_chi_chi_loi_v1(jsonb_build_object($v1b$]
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
-- TỰ KIỂM
-- ---------------------------------------------------------------------------
DO $tu_kiem$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_policies p
              WHERE p.schemaname = 'public' AND p.policyname IN ('sa_owner_all', 'sm_owner_all')
                AND (p.with_check IS NULL OR p.with_check !~ 'my_company_owner_org_ids_v1')) THEN
    RAISE EXCEPTION 'Luật ghi lương chưa xét vai Chủ công ty' USING ERRCODE = '55000';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger t
                  WHERE t.tgrelid = 'public.income_expenses'::regclass AND t.tgname = 'a70_salary_paid_accrual' AND t.tgenabled <> 'D'
                    AND t.tgfoid = 'app_private.accrue_salary_paid_on_approve()'::regprocedure) THEN
    RAISE EXCEPTION 'Thiếu trigger tính số đã trả của kỳ lương' USING ERRCODE = '55000';
  END IF;
END
$tu_kiem$;

COMMIT;
