-- =============================================================================
-- NGƯNG DÙNG SỔ QUỸ (25/12/2026): giữ nguyên lịch sử, không cho tiền ra vào nữa.
--
-- VÌ SAO
--   Từ 01/01/2027 chủ ngưng bốn sổ. Đang chỉ có «Lưu trữ», mà sổ còn phiếu thì không lưu trữ được; để nguyên thì
--   người thu, người chi vẫn chọn nhầm sổ cũ.
--
-- LÀM GÌ
--   1. Cột accounts.stopped_at. Chủ công ty bấm Ngưng dùng / Mở lại qua set_cashbook_stopped_v1.
--   2. Chặn ở bảng: sổ đã ngưng không nhận bút toán mới (ghi lẫn đảo), không gắn vào phiếu, phiên bàn giao, đề nghị chốt,
--      hay cấu hình sổ nhận tiền; số dư đầu, ngày khoá, lưu trữ cũng không đổi được. Xem và tra cứu vẫn như cũ.
--   3. Hoàn tác, Huỷ một phiếu cũ đã vào sổ đó: nút mờ, nói rõ «mở lại sổ rồi làm». Phiếu Chưa chi còn ghi tên sổ cũ thì
--      vẫn chi được từ sổ khác, vẫn huỷ được.
--   4. Danh sách chọn sổ khi thu, chi, cài sổ nhận tiền không còn sổ đã ngưng. Hàm tự chọn sổ khi người bấm không chọn cũng bỏ qua nó.
--
-- NGƯNG ĐƯỢC KHI: đã chốt sổ tới khoản cuối; không còn là sổ nhận tiền của toà nào, cũng không phải sổ tiền mặt của ai.
--   Còn số dư, còn phiếu chưa vào sổ, còn phiên bàn giao chờ, còn là sổ mặc định của ô phí cố định thì chỉ báo, không chặn (web chưa có
--   chỗ đổi sổ mặc định của ô phí, chặn là chủ không ngưng được).
--
-- THỨ TỰ: sau 20261225063443 (thu, hoàn hoá đơn): md5 của thu_chi_xet_huy_v1 ghim theo thân của migration đó.
-- AN TOÀN CHẠY LẠI: cột IF NOT EXISTS, hàm OR REPLACE, trigger gỡ rồi tạo lại, hàm cũ vá có ghim md5 trước và sau, thân lạ thì dừng.
-- LÙI: mở lại hết các sổ đã ngưng là mọi thứ chạy như trước, không phải gỡ hàm.
-- =============================================================================
BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';

ALTER TABLE public.accounts ADD COLUMN IF NOT EXISTS stopped_at timestamptz;
COMMENT ON COLUMN public.accounts.stopped_at IS
  'Lúc ngưng dùng sổ. Có giá trị thì sổ chỉ còn để xem: không bút toán, phiếu hay cấu hình nhận tiền nào ghi vào nữa. Chỉ đổi qua set_cashbook_stopped_v1.';

-- Nguyên công thức số dư đang chạy, thêm một cột ở cuối.
CREATE OR REPLACE VIEW public.accounts_with_balance WITH (security_invoker = true) AS
SELECT id, user_id, name, bank_name, account_number, is_default, created_at, updated_at, deleted_at, code, description,
       bank_account_holder, initial_amount, initial_date, lock_date, branch, is_virtual,
       initial_amount + COALESCE((
         SELECT sum(l.signed_amount)
           FROM public.income_expense_posting_lines l
           JOIN public.income_expense_postings p ON p.id = l.posting_id
          WHERE l.account_id = a.id AND l.organization_id = a.organization_id
            AND p.event_kind = ANY (ARRAY['POSTING'::text, 'REVERSAL'::text])), 0::numeric) AS current_amount,
       stopped_at
  FROM public.accounts a
 WHERE deleted_at IS NULL;

-- ---------------------------------------------------------------------------
-- 1. MỘT CÂU HỎI, MỘT CÂU TRẢ LỜI: sổ nào trong đây đã ngưng
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_private.thu_chi_so_ngung_v1(p_accounts uuid[])
 RETURNS text
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  SELECT format('Sổ «%s» đã ngưng dùng. Mở lại sổ rồi làm.', a.name)
    FROM public.accounts a
   WHERE a.id = ANY (p_accounts) AND a.stopped_at IS NOT NULL
   ORDER BY a.name
   LIMIT 1;
$function$;

-- Hoàn tác, Huỷ đảo đúng các dòng tiền còn hiệu lực của phiếu, nên hỏi theo các dòng đó chứ không theo tên sổ trên phiếu.
CREATE OR REPLACE FUNCTION app_private.thu_chi_phieu_so_ngung_v1(p_vouchers uuid[])
 RETURNS text
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $function$
  SELECT app_private.thu_chi_so_ngung_v1(array_agg(l.account_id))
    FROM public.income_expense_postings p
    JOIN public.income_expense_posting_lines l ON l.posting_id = p.id
   WHERE p.voucher_id = ANY (p_vouchers) AND p.event_kind = 'POSTING'
     AND NOT EXISTS (SELECT 1 FROM public.income_expense_postings r WHERE r.voucher_id = p.voucher_id AND r.reversal_of_id = p.id);
$function$;

-- ---------------------------------------------------------------------------
-- 2. CHẶN Ở BẢNG
-- ---------------------------------------------------------------------------
-- Tham số trigger là tên các cột chứa sổ. Chỉ xét sổ MỚI gắn vào: phiếu cũ còn ghi tên sổ đã ngưng vẫn sửa ghi chú, chi từ
-- sổ khác hay huỷ được.
CREATE OR REPLACE FUNCTION app_private.guard_stopped_book_v1()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $function$
DECLARE
  v_moi jsonb := to_jsonb(NEW);
  v_cu  jsonb := CASE WHEN TG_OP = 'UPDATE' THEN to_jsonb(OLD) ELSE '{}'::jsonb END;
  v_so  uuid[];
  v_loi text;
BEGIN
  SELECT array_agg((v_moi->>c)::uuid) INTO v_so
    FROM unnest(TG_ARGV) c WHERE v_moi->>c IS NOT NULL AND v_moi->>c IS DISTINCT FROM v_cu->>c;
  IF v_so IS NULL THEN RETURN NEW; END IF;
  -- Khoá rồi mới đọc, để không lọt khoản nào đang ghi dở lúc chủ bấm Ngưng (bên kia giữ FOR UPDATE).
  PERFORM 1 FROM public.accounts a WHERE a.id = ANY (v_so) ORDER BY a.id FOR KEY SHARE;
  v_loi := app_private.thu_chi_so_ngung_v1(v_so);
  IF v_loi IS NOT NULL THEN RAISE EXCEPTION '%', v_loi USING ERRCODE = '55000'; END IF;
  RETURN NEW;
END
$function$;

CREATE OR REPLACE FUNCTION app_private.guard_stopped_book_row_v1()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $function$
BEGIN
  RAISE EXCEPTION 'Sổ «%» đã ngưng dùng. Mở lại sổ rồi làm.', OLD.name USING ERRCODE = '55000';
END
$function$;

DROP TRIGGER IF EXISTS guard_stopped_book ON public.income_expense_posting_lines;
CREATE TRIGGER guard_stopped_book BEFORE INSERT ON public.income_expense_posting_lines
  FOR EACH ROW EXECUTE FUNCTION app_private.guard_stopped_book_v1('account_id');
DROP TRIGGER IF EXISTS guard_stopped_book ON public.income_expenses;
CREATE TRIGGER guard_stopped_book BEFORE INSERT OR UPDATE OF account_id, change_account_id, rounding_account_id ON public.income_expenses
  FOR EACH ROW EXECUTE FUNCTION app_private.guard_stopped_book_v1('account_id', 'change_account_id', 'rounding_account_id');
DROP TRIGGER IF EXISTS guard_stopped_book ON public.cash_handovers;
CREATE TRIGGER guard_stopped_book BEFORE INSERT OR UPDATE OF from_account_id, to_account_id ON public.cash_handovers
  FOR EACH ROW EXECUTE FUNCTION app_private.guard_stopped_book_v1('from_account_id', 'to_account_id');
DROP TRIGGER IF EXISTS guard_stopped_book ON public.buildings;
CREATE TRIGGER guard_stopped_book BEFORE INSERT OR UPDATE OF default_account_id_tk, default_account_id_tt ON public.buildings
  FOR EACH ROW EXECUTE FUNCTION app_private.guard_stopped_book_v1('default_account_id_tk', 'default_account_id_tt');
DROP TRIGGER IF EXISTS guard_stopped_book ON app_private.building_receiving_cashbooks;
CREATE TRIGGER guard_stopped_book BEFORE INSERT OR UPDATE OF account_id ON app_private.building_receiving_cashbooks
  FOR EACH ROW EXECUTE FUNCTION app_private.guard_stopped_book_v1('account_id');
DROP TRIGGER IF EXISTS guard_stopped_book ON app_private.personal_cash_books;
CREATE TRIGGER guard_stopped_book BEFORE INSERT OR UPDATE OF account_id ON app_private.personal_cash_books
  FOR EACH ROW EXECUTE FUNCTION app_private.guard_stopped_book_v1('account_id');
DROP TRIGGER IF EXISTS guard_stopped_book ON app_private.cashbook_closure_requests;
CREATE TRIGGER guard_stopped_book BEFORE INSERT ON app_private.cashbook_closure_requests
  FOR EACH ROW EXECUTE FUNCTION app_private.guard_stopped_book_v1('cashbook_id');
-- Sổ đã ngưng thì số dư đầu, ngày khoá (chốt, mở khoá), lưu trữ, loại sổ, người phụ trách đều đứng yên. Tên sổ vẫn đổi được.
DROP TRIGGER IF EXISTS guard_stopped_book ON public.accounts;
CREATE TRIGGER guard_stopped_book BEFORE UPDATE ON public.accounts
  FOR EACH ROW
  WHEN (OLD.stopped_at IS NOT NULL AND
        (NEW.initial_amount, NEW.initial_date, NEW.lock_date, NEW.deleted_at, NEW.is_virtual, NEW.organization_id, NEW.user_id)
        IS DISTINCT FROM (OLD.initial_amount, OLD.initial_date, OLD.lock_date, OLD.deleted_at, OLD.is_virtual, OLD.organization_id, OLD.user_id))
  EXECUTE FUNCTION app_private.guard_stopped_book_row_v1();

-- ---------------------------------------------------------------------------
-- 3. HÀM ĐANG CHẠY: chỗ chọn sổ bỏ sổ đã ngưng, ba hàm xét nút biết sổ đã ngưng
-- ---------------------------------------------------------------------------
-- Vá thân hàm đang chạy: ghim md5 trước và sau. Thân đã là bản mới thì bỏ qua, thân lạ thì DỪNG, không đè.
DO $va_than_ham$
DECLARE
  -- Thân do migration sau trong cùng đợt để lại: chạy lại tệp này thì giữ nguyên, không đè.
  c_ban_sau CONSTANT text[] := ARRAY[
    '1c500bdd29d8d9aeba85eee0614cd6fb', 'a25aa0a0fb056eda87653e4f4d18bf37'];
  r record; v_oid oid; v_md5 text; v_def text; i int;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    -- Danh sách sổ để chi: bỏ sổ đã ngưng.
    ('public.list_cashbooks_for_expense_v2()', 'a6853bd1aa28905c58579e678f61233a', '59cc0d8f691f913608deffafdb4270b6', ARRAY[
ARRAY[$v0a$    AND a.deleted_at IS NULL;$v0a$,
$v0b$    AND a.deleted_at IS NULL AND a.stopped_at IS NULL;$v0b$]
    ]),
    -- Danh sách sổ để thu: bỏ sổ đã ngưng.
    ('public.list_cashbooks_for_income_v2()', 'c58ca06820fbe0ae1021b0f64ceed8f6', '1d1616c1c9c52130b377b67dd13df873', ARRAY[
ARRAY[$v0a$    AND a.deleted_at IS NULL;$v0a$,
$v0b$    AND a.deleted_at IS NULL AND a.stopped_at IS NULL;$v0b$]
    ]),
    -- Sổ nhận tiền của toà: bỏ sổ đã ngưng.
    ('app_private.receiving_cashbook_ids_v1(uuid,uuid,text,uuid)', '8edc7436d0fd9fc6cb1690891a611af9', '9c9f800f817641b198c11484051e2831', ARRAY[
ARRAY[$v0a$                            AND a.deleted_at IS NULL
$v0a$,
$v0b$                            AND a.deleted_at IS NULL AND a.stopped_at IS NULL
$v0b$]
    ]),
    -- Màn cài sổ nhận tiền: không mời chọn sổ đã ngưng.
    ('public.list_receiving_cashbook_settings_v1(uuid)', '2dad24c1172ed4602be159a21fa75366', '1d7f777557fcbfe83c15137178a7c05d', ARRAY[
ARRAY[$v0a$       WHERE a.organization_id = p_organization_id AND a.deleted_at IS NULL
         AND NOT COALESCE(a.is_virtual, false)$v0a$,
$v0b$       WHERE a.organization_id = p_organization_id AND a.deleted_at IS NULL AND a.stopped_at IS NULL
         AND NOT COALESCE(a.is_virtual, false)$v0b$]
    ]),
    -- Hồ sơ trả phòng tự chọn sổ khi toà chưa cài sổ nhận: né sổ đã ngưng.
    ('public._termination_pick_account(uuid,uuid)', '4cf4bfe6e1e951ae1e4cec50ea405c7f', '1ba4a49facae68c8109c420ecaf41919', ARRAY[
ARRAY[$v0a$      WHERE a.user_id = p_user_id
        AND a.deleted_at IS NULL
$v0a$,
$v0b$      WHERE a.user_id = p_user_id
        AND a.deleted_at IS NULL AND a.stopped_at IS NULL
$v0b$]
    ]),
    -- Phiếu lương, chia lợi nhuận phải chi từ một sổ đã định: sổ đó ngưng thì nút Chi mờ kèm lý do.
    ('app_private.thu_chi_xet_chi_v1(income_expenses,jsonb)', '10bcbb8d3a9965036cd902a703609663', 'c4b4b84a8729f2b353ae169912f84813', ARRAY[
ARRAY[$v0a$    v_so := app_private.thu_chi_so_bat_buoc_v1(p_ie.id);
$v0a$,
$v0b$    v_so := app_private.thu_chi_so_bat_buoc_v1(p_ie.id);
    v_ly_do := app_private.thu_chi_so_ngung_v1(ARRAY[v_so]);
$v0b$]
    ]),
    -- Hoàn tác đưa tiền về sổ đã ngưng: chặn, nói rõ phải mở lại sổ. Đặt trước câu «đã chốt» vì mở khoá kỳ cũng phải mở lại sổ trước.
    ('app_private.thu_chi_xet_hoan_tac_v1(income_expenses,jsonb)', 'f4af76f74d1ca04ff151bc0de855d6da', '71aa2b6dd9b263f7110ffd392e1ddddc', ARRAY[
ARRAY[$v0a$  -- Công tắc tắt thì trigger khoá sổ còn so theo ngày phiếu, nên xét cả hai ngày.
$v0a$,
$v0b$  ELSIF app_private.thu_chi_phieu_so_ngung_v1(ARRAY[p_ie.id]) IS NOT NULL THEN
    v_ly_do := app_private.thu_chi_phieu_so_ngung_v1(ARRAY[p_ie.id]);
  -- Công tắc tắt thì trigger khoá sổ còn so theo ngày phiếu, nên xét cả hai ngày.
$v0b$]
    ]),
    -- Huỷ đảo tiền ở sổ đã ngưng (phiếu này, phiếu đi kèm, hay phiên bàn giao): chặn, nói rõ phải mở lại sổ.
    ('app_private.thu_chi_xet_huy_v1(income_expenses,jsonb)', '51d90fd8a27c7e0f7f623ee4bbb1bd78', 'dc912a86c31148fe00de4e9f4a5fa91f', ARRAY[
ARRAY[$v0a$    ELSIF v_phien.cancel_requested_by IS NOT NULL THEN
$v0a$,
$v0b$    ELSIF app_private.thu_chi_so_ngung_v1(ARRAY[v_phien.from_account_id, v_phien.to_account_id]) IS NOT NULL THEN
      v_ly_do := app_private.thu_chi_so_ngung_v1(ARRAY[v_phien.from_account_id, v_phien.to_account_id]);
    ELSIF v_phien.cancel_requested_by IS NOT NULL THEN
$v0b$],
ARRAY[$v1a$    v_ly_do := app_private.thu_chi_khoa_ky_v1(p_ie, 'huỷ');
  END IF;
  RETURN$v1a$,
$v1b$    v_ly_do := app_private.thu_chi_khoa_ky_v1(p_ie, 'huỷ');
  END IF;
  -- Sau cùng, để câu này thay cho câu «đã chốt»: sổ ngưng thì mở lại sổ mới mở khoá kỳ được.
  IF v_ly_do IS NULL OR v_ma <> '42501' THEN
    SELECT COALESCE(app_private.thu_chi_phieu_so_ngung_v1(ARRAY[p_ie.id] || array_agg((k->>'voucherId')::uuid)), v_ly_do) INTO v_ly_do
      FROM jsonb_array_elements(v_kem) k;
    v_ma := '55000';
  END IF;
  RETURN$v1b$]
    ]),
    -- Từ đây xuống: hàm tự chọn sổ khi người bấm không chọn thì bỏ qua sổ đã ngưng. Riêng create_contract_v2 để nguyên: web luôn gửi sổ, lấy
    -- từ danh sách đã bỏ sổ ngưng; còn lọt thì guard_stopped_book báo rõ tên sổ. Thân production của nó khác thân dựng từ repo, vá ở đây là
    -- dựng lại từ repo sẽ dừng.
    -- Đóng phí cố định: sổ mặc định của ô phí đã ngưng thì phiếu nằm ở Chưa chi như ô chưa có sổ mặc định; lần sau người bấm chọn sổ khác thì
    -- ô phí nhớ sổ mới.
    ('public.pay_period_fee(uuid,text,numeric,text,text,date,text,text,uuid,jsonb,boolean)', '3d27098dee143c5b33a2785bf4265910', 'b3441ecda8131cfd91baa76e78c3fd08', ARRAY[
ARRAY[$v0a$(SELECT fa.default_account_id FROM building_fee_accounts fa
                   WHERE fa$v0a$,
$v0b$(SELECT fa.default_account_id FROM building_fee_accounts fa
                   JOIN accounts a ON a.id = fa.default_account_id AND a.stopped_at IS NULL
                   WHERE fa$v0b$],
ARRAY[$v1a$ON a.id = fa.default_account_id AND a.deleted_at IS NULL
$v1a$,
$v1b$ON a.id = fa.default_account_id AND a.deleted_at IS NULL AND a.stopped_at IS NULL
$v1b$],
ARRAY[$v2a$AND deleted_at IS NULL AND btrim(name) LIKE '%Thu'$v2a$,
$v2b$AND deleted_at IS NULL AND stopped_at IS NULL AND btrim(name) LIKE '%Thu'$v2b$],
ARRAY[$v3a$COALESCE(building_fee_accounts.default_account_id, EXCLUDED.default_account_id)$v3a$,
$v3b$COALESCE((SELECT a.id FROM accounts a WHERE a.id = building_fee_accounts.default_account_id AND a.stopped_at IS NULL),
                                  EXCLUDED.default_account_id, building_fee_accounts.default_account_id)$v3b$]
    ]),
    -- Đóng điện nước lúc công tắc tắt.
    ('public.pay_utility_bill(uuid,text,numeric,text,date,text,text,uuid,jsonb,uuid)', '808d8e1bdb5656049f4bd7feaf0a462a', '31ca5334e7c0195168e85269296f8387', ARRAY[
ARRAY[$v0a$AND deleted_at IS NULL AND btrim(name) LIKE '%Thu'$v0a$,
$v0b$AND deleted_at IS NULL AND stopped_at IS NULL AND btrim(name) LIKE '%Thu'$v0b$]
    ]),
    -- Xác nhận nhận bàn giao.
    ('public.confirm_cash_handover(uuid,uuid)', '83c51cc70e4bee298b805a5c1b232c64', '27f25d5b3c6ca5227d9a8f4acb4cb1ef', ARRAY[
ARRAY[$v0a$AND deleted_at IS NULL AND btrim(name) LIKE '%Thu'$v0a$,
$v0b$AND deleted_at IS NULL AND stopped_at IS NULL AND btrim(name) LIKE '%Thu'$v0b$]
    ]),
    -- Trả phòng: sổ «…Thu» của người bấm.
    ('public._collector_thu_account(uuid)', '3a8e55994c744dd935bf6efb2f272343', 'f5358a596a59479a9b6b129c792453f5', ARRAY[
ARRAY[$v0a$AND a.deleted_at IS NULL
$v0a$,
$v0b$AND a.deleted_at IS NULL AND a.stopped_at IS NULL
$v0b$]
    ])
  ) AS t(ham, md5_cu, md5_moi, cap) LOOP
    v_oid := pg_catalog.to_regprocedure(r.ham);
    IF v_oid IS NULL THEN RAISE EXCEPTION 'Thiếu hàm %', r.ham USING ERRCODE = '55000'; END IF;
    SELECT md5(replace(p.prosrc, chr(13), '')) INTO v_md5 FROM pg_catalog.pg_proc p WHERE p.oid = v_oid;
    CONTINUE WHEN v_md5 = r.md5_moi OR v_md5 = ANY (c_ban_sau);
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
-- 4. NGƯNG DÙNG / MỞ LẠI
-- ---------------------------------------------------------------------------
-- p_check_only: chỉ xem ngưng được chưa, dùng để hiện danh sách trước khi bấm. Bấm lại khi sổ đã ở đúng trạng thái thì
-- không đổi gì (changed = false).
CREATE OR REPLACE FUNCTION public.set_cashbook_stopped_v1(p_cashbook_id uuid, p_stopped boolean, p_check_only boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_so    public.accounts;
  v_chan  text[] := '{}';
  v_bao   text[] := '{}';
  v_ten   text;
  v_cuoi  date;
  v_tien  numeric;
  v_n     bigint;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'Chưa đăng nhập' USING ERRCODE = '42501'; END IF;
  IF p_cashbook_id IS NULL OR p_stopped IS NULL THEN RAISE EXCEPTION 'Thiếu sổ quỹ' USING ERRCODE = '22023'; END IF;
  SELECT * INTO v_so FROM public.accounts a WHERE a.id = p_cashbook_id AND a.deleted_at IS NULL;
  -- Người không phải chủ nhận cùng một câu, dù sổ có hay không.
  IF v_so.id IS NULL OR NOT (COALESCE(public.is_super_admin(), false)
                             OR app_private.ie_actor_is_company_owner_v1(v_so.organization_id, v_actor)) THEN
    RAISE EXCEPTION 'Chỉ chủ công ty ngưng dùng hay mở lại sổ được.' USING ERRCODE = '42501';
  END IF;
  IF COALESCE(v_so.is_virtual, false) THEN
    RAISE EXCEPTION 'Sổ «%» do phần mềm tự dùng, không ngưng được.', v_so.name USING ERRCODE = '55000';
  END IF;
  IF NOT COALESCE(p_check_only, false) THEN
    PERFORM app_private.lock_org_for_decision_v1(v_so.organization_id);
    SELECT * INTO v_so FROM public.accounts a WHERE a.id = p_cashbook_id FOR UPDATE;
  END IF;

  IF p_stopped AND v_so.stopped_at IS NULL THEN
    SELECT string_agg(b.name, ', ' ORDER BY b.name) INTO v_ten
      FROM public.buildings b
     WHERE b.organization_id = v_so.organization_id AND b.deleted_at IS NULL
       AND (v_so.id IN (b.default_account_id_tk, b.default_account_id_tt)
            OR EXISTS (SELECT 1 FROM app_private.building_receiving_cashbooks r WHERE r.building_id = b.id AND r.account_id = v_so.id));
    IF v_ten IS NOT NULL THEN v_chan := v_chan || format('Đang là sổ nhận tiền của toà %s. Đổi sổ nhận ở các toà đó trước.', v_ten); END IF;
    SELECT string_agg(COALESCE(app_private.ie_actor_display_name_v1(m.user_id), 'một người'), ', ') INTO v_ten
      FROM app_private.personal_cash_books p JOIN public.organization_memberships m ON m.id = p.membership_id
     WHERE p.account_id = v_so.id AND p.valid_to IS NULL;
    IF v_ten IS NOT NULL THEN v_chan := v_chan || format('Đang là sổ tiền mặt của %s. Đổi sổ tiền mặt của người đó trước.', v_ten); END IF;
    SELECT max(p.posted_on) INTO v_cuoi
      FROM public.income_expense_posting_lines l JOIN public.income_expense_postings p ON p.id = l.posting_id
     WHERE l.account_id = v_so.id;
    IF v_cuoi > COALESCE(app_private.cashbook_closed_through_v1(v_so.id), '-infinity'::date) THEN
      v_chan := v_chan || format('Chưa chốt sổ tới khoản cuối ngày %s. Chốt sổ rồi mới ngưng.', to_char(v_cuoi, 'DD/MM/YYYY'));
    END IF;

    v_tien := app_private.cashbook_balance_as_of_v1(v_so.id, 'infinity'::date);
    IF v_tien <> 0 THEN v_bao := v_bao || format('Sổ còn %s, ngưng rồi thì không chuyển đi được.', app_private.thu_chi_tien_v1(v_tien)); END IF;
    SELECT count(*) INTO v_n FROM public.income_expenses e
     WHERE e.account_id = v_so.id AND e.deleted_at IS NULL AND e.approval_status = 'UNAPPROVED';
    IF v_n > 0 THEN v_bao := v_bao || format('Còn %s phiếu chưa vào sổ đang ghi tên sổ này, tới lúc chi hoặc thu phải chọn sổ khác.', v_n); END IF;
    SELECT string_agg(h.code, ', ' ORDER BY h.code) INTO v_ten FROM public.cash_handovers h
     WHERE h.status = 'PENDING' AND v_so.id IN (h.from_account_id, h.to_account_id);
    IF v_ten IS NOT NULL THEN v_bao := v_bao || format('Còn phiên bàn giao %s chờ xác nhận, ngưng rồi thì không xác nhận được.', v_ten); END IF;
    SELECT string_agg(DISTINCT b.name, ', ' ORDER BY b.name) INTO v_ten
      FROM public.building_fee_accounts f JOIN public.buildings b ON b.id = f.building_id AND b.deleted_at IS NULL
     WHERE f.default_account_id = v_so.id AND f.deleted_at IS NULL;
    IF v_ten IS NOT NULL THEN v_bao := v_bao || format('Đang là sổ mặc định để đóng phí cố định của toà %s. Ngưng rồi thì lúc đóng phải chọn sổ khác.', v_ten); END IF;
  END IF;

  IF COALESCE(p_check_only, false) OR p_stopped = (v_so.stopped_at IS NOT NULL) THEN
    RETURN jsonb_build_object('changed', false, 'stopped', v_so.stopped_at IS NOT NULL, 'blockers', to_jsonb(v_chan), 'warnings', to_jsonb(v_bao));
  END IF;
  IF cardinality(v_chan) > 0 THEN
    RAISE EXCEPTION '%', array_to_string(v_chan, ' ') USING ERRCODE = '55000';
  END IF;

  UPDATE public.accounts SET stopped_at = CASE WHEN p_stopped THEN clock_timestamp() END, updated_at = clock_timestamp() WHERE id = v_so.id;
  PERFORM app_private.append_authz_audit_v1(v_so.organization_id, CASE WHEN p_stopped THEN 'cashbook.stopped' ELSE 'cashbook.reopened' END,
    'cashbook', v_so.id, jsonb_build_object('stoppedAt', v_so.stopped_at), jsonb_build_object('stopped', p_stopped, 'warnings', to_jsonb(v_bao)), NULL);
  RETURN jsonb_build_object('changed', true, 'stopped', p_stopped, 'blockers', '[]'::jsonb, 'warnings', to_jsonb(v_bao));
END
$function$;

REVOKE ALL ON FUNCTION public.set_cashbook_stopped_v1(uuid, boolean, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_cashbook_stopped_v1(uuid, boolean, boolean) TO authenticated;
REVOKE ALL ON FUNCTION app_private.thu_chi_so_ngung_v1(uuid[]) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION app_private.thu_chi_phieu_so_ngung_v1(uuid[]) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION app_private.guard_stopped_book_v1() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION app_private.guard_stopped_book_row_v1() FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 5. TỰ KIỂM TRƯỚC KHI KẾT THÚC: thiếu một thứ thì cả migration quay lui
-- ---------------------------------------------------------------------------
DO $kiem_sau$
DECLARE
  v_thieu text := '';
BEGIN
  IF NOT has_function_privilege('authenticated', 'public.set_cashbook_stopped_v1(uuid,boolean,boolean)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.set_cashbook_stopped_v1(uuid,boolean,boolean)', 'EXECUTE') THEN
    v_thieu := v_thieu || ' quyền gọi set_cashbook_stopped_v1';
  END IF;
  -- Trình duyệt không được tự đổi stopped_at: đường duy nhất là hàm trên.
  IF has_column_privilege('authenticated', 'public.accounts', 'stopped_at', 'UPDATE') THEN
    v_thieu := v_thieu || ' accounts.stopped_at đang mở cho trình duyệt sửa thẳng';
  END IF;
  IF (SELECT count(*) FROM pg_catalog.pg_trigger t
       WHERE t.tgname = 'guard_stopped_book' AND t.tgenabled = 'O'
         AND t.tgrelid IN ('public.accounts'::regclass, 'public.income_expenses'::regclass, 'public.income_expense_posting_lines'::regclass,
                           'public.cash_handovers'::regclass, 'public.buildings'::regclass, 'app_private.building_receiving_cashbooks'::regclass,
                           'app_private.personal_cash_books'::regclass, 'app_private.cashbook_closure_requests'::regclass)) <> 8 THEN
    v_thieu := v_thieu || ' trigger guard_stopped_book';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class c WHERE c.oid = 'public.accounts_with_balance'::regclass
                  AND c.reloptions @> ARRAY['security_invoker=true']) THEN
    v_thieu := v_thieu || ' view số dư phải chạy theo quyền người xem';
  END IF;
  IF v_thieu <> '' THEN RAISE EXCEPTION 'Chưa đủ:%', v_thieu USING ERRCODE = '55000'; END IF;
END
$kiem_sau$;

COMMIT;
