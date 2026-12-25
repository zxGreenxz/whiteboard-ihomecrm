-- =============================================================================
-- CHUYỂN TIỀN GIỮA HAI SỔ QUỸ BẰNG MỘT LẦN BẤM (25/12/2026)
--
-- VÌ SAO
--   Chưa có đường chuyển quỹ. Đang phải lập một phiếu chi ở sổ đi và một phiếu thu ở sổ đến; quên một bên thì số dư sai, đủ
--   hai bên thì tổng thu và tổng chi cùng phồng lên.
--
-- LÀM GÌ
--   1. thu_chi_chuyen_so_v1: một lần bấm ghi hai phiếu (ra khỏi sổ đi, vào sổ đến) trong một giao dịch, cùng nguồn
--      'cashbook.transfer' và cùng correlation_id. Không tính vào lợi nhuận, như phiếu bàn giao tiền mặt.
--   2. Người giữ sổ đi chuyển được, vào sổ mà người đó giữ hoặc được biết (cùng luật ghi chi, ghi thu). Bấm lặp không ghi lại.
--   3. Hai phiếu luôn sống chết cùng nhau: huỷ một phiếu qua thu_chi_huy_v1 là huỷ cả lần chuyển; đường nào chỉ đổi một phiếu
--      thì bị chặn ở bảng lúc kết thúc giao dịch.
--   4. Báo cáo cộng thu, chi theo phiếu bỏ hai phiếu này ra. Sổ quỹ từng sổ vẫn thấy tiền vào, tiền ra.
--
-- THỨ TỰ: sau 20261225063443 (thu, hoàn hoá đơn), 20261225064701 (ngưng sổ) và 20261225065658 (chốt sổ cuối năm): md5 ghim theo thân của ba
--   migration đó.
-- AN TOÀN CHẠY LẠI: hàm OR REPLACE, chỉ mục IF NOT EXISTS, trigger gỡ rồi tạo lại, hàm cũ vá có ghim md5, thân lạ thì dừng.
-- LÙI: REVOKE EXECUTE thu_chi_chuyen_so_v1 khỏi authenticated là không chuyển thêm được; các lần đã chuyển vẫn huỷ được.
-- =============================================================================
BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';

-- ---------------------------------------------------------------------------
-- 1. HAI PHIẾU CỦA MỘT LẦN CHUYỂN
-- ---------------------------------------------------------------------------
CREATE UNIQUE INDEX IF NOT EXISTS income_expenses_chuyen_so_uq
  ON public.income_expenses (correlation_id, type) WHERE system_source = 'cashbook.transfer';

CREATE OR REPLACE FUNCTION app_private.thu_chi_ve_kia_chuyen_so_v1(p_ie public.income_expenses)
 RETURNS public.income_expenses
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  SELECT e.* FROM public.income_expenses e
   WHERE e.system_source = 'cashbook.transfer' AND e.correlation_id = p_ie.correlation_id
     AND e.organization_id = p_ie.organization_id AND e.type <> p_ie.type;
$function$;

-- Xét lúc kết thúc giao dịch, khi cả hai phiếu đã ghi xong: cùng số tiền, cùng đã vào sổ hoặc cùng đã huỷ.
CREATE OR REPLACE FUNCTION app_private.guard_cashbook_transfer_pair_v1()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
BEGIN
  IF NOT (SELECT count(*) = 2 AND count(DISTINCT e.type) = 2 AND count(DISTINCT e.total_amount) = 1 AND count(DISTINCT e.voucher_date) = 1
                 AND (bool_and(e.deleted_at IS NULL) OR bool_and(e.deleted_at IS NOT NULL))
                 AND (bool_and(e.approval_status = 'APPROVED' AND e.posting_status = 'POSTED') OR bool_and(e.approval_status = 'CANCELLED'))
            FROM public.income_expenses e
           WHERE e.system_source = 'cashbook.transfer' AND e.correlation_id = NEW.correlation_id) THEN
    RAISE EXCEPTION 'Tiền chuyển giữa hai sổ gồm hai phiếu đi cùng nhau, không đổi riêng một phiếu. Bấm Huỷ trên phiếu để huỷ cả lần chuyển.'
      USING ERRCODE = '55000';
  END IF;
  RETURN NULL;
END
$function$;

DROP TRIGGER IF EXISTS cashbook_transfer_pair ON public.income_expenses;
CREATE CONSTRAINT TRIGGER cashbook_transfer_pair AFTER INSERT OR UPDATE ON public.income_expenses
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW.system_source = 'cashbook.transfer')
  EXECUTE FUNCTION app_private.guard_cashbook_transfer_pair_v1();

-- Hạng mục «Chuyển tiền nội bộ» (chi) đã có sẵn; «Nhận tiền nội bộ» (thu) thì lập khi cần, không hiện ở phiếu nhập tay.
CREATE OR REPLACE FUNCTION app_private.thu_chi_hang_muc_noi_bo_v1(p_org uuid, p_type text, p_actor uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_ten text := CASE p_type WHEN 'expense' THEN 'Chuyển tiền nội bộ' ELSE 'Nhận tiền nội bộ' END;
  v_id  uuid;
BEGIN
  SELECT t.id INTO v_id FROM public.income_expense_types t
   WHERE t.organization_id = p_org AND lower(btrim(t.type)) = p_type
     AND (t.rule_key = 'noi_bo' OR public.normalize_income_expense_type_name(t.name) = public.normalize_income_expense_type_name(v_ten))
   ORDER BY t.rule_key NULLS LAST LIMIT 1;
  IF v_id IS NULL THEN
    INSERT INTO public.income_expense_types (user_id, organization_id, type, name, description, category, internal_transfer, system_only, manual_hidden)
    VALUES (p_actor, p_org, p_type, v_ten, 'Tiền chuyển giữa hai sổ của công ty, không phải thu hay chi.', 'Tiền nội bộ', true, true, true)
    RETURNING id INTO v_id;
  END IF;
  RETURN v_id;
END
$function$;

-- ---------------------------------------------------------------------------
-- 2. CHUYỂN TIỀN
-- ---------------------------------------------------------------------------
-- input: fromCashbookId, toCashbookId, amount, movedOn ('YYYY-MM-DD'), note, idempotencyKey.
CREATE OR REPLACE FUNCTION public.thu_chi_chuyen_so_v1(input jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $function$
DECLARE
  v_tu    uuid    := NULLIF(input->>'fromCashbookId', '')::uuid;
  v_den   uuid    := NULLIF(input->>'toCashbookId', '')::uuid;
  v_tien  numeric := NULLIF(input->>'amount', '')::numeric;
  v_ngay  date    := NULLIF(input->>'movedOn', '')::date;
  v_note  text    := NULLIF(btrim(COALESCE(input->>'note', '')), '');
  v_khoa  text    := app_private.thu_chi_ma_lan_bam_v1(input->>'idempotencyKey');
  v_org   uuid;
  v_uid   uuid;
  v_mid   uuid;
  v_op    app_private.canonical_write_operations;
  v_so_di public.accounts;
  v_so_den public.accounts;
  v_loi   text;
  v_toa   uuid;
  v_lan   uuid := gen_random_uuid();
  v_id    uuid;
  v_code  text;
  v_tra   jsonb;
  r       record;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Bạn chưa đăng nhập.' USING ERRCODE = '42501'; END IF;
  IF v_tu IS NULL OR v_den IS NULL THEN RAISE EXCEPTION 'Chọn sổ chuyển đi và sổ nhận tiền.' USING ERRCODE = '22023'; END IF;
  IF v_tu = v_den THEN RAISE EXCEPTION 'Sổ chuyển đi và sổ nhận tiền phải khác nhau.' USING ERRCODE = '22023'; END IF;
  IF v_tien IS NULL OR v_tien <= 0 OR v_tien <> round(v_tien) OR v_tien > 999999999999 THEN
    RAISE EXCEPTION 'Số tiền chuyển phải lớn hơn 0 và là số chẵn đồng.' USING ERRCODE = '22023';
  END IF;
  IF v_ngay IS NULL THEN RAISE EXCEPTION 'Chọn ngày chuyển.' USING ERRCODE = '22023'; END IF;
  IF char_length(v_note) > 1000 THEN RAISE EXCEPTION 'Ghi chú dài quá 1.000 ký tự. Ghi ngắn lại.' USING ERRCODE = '22023'; END IF;

  SELECT * INTO v_so_di FROM public.accounts a
   WHERE a.id = v_tu AND a.deleted_at IS NULL AND a.organization_id = ANY (public.my_org_ids());
  IF NOT FOUND THEN RAISE EXCEPTION 'Không tìm thấy sổ chuyển đi.' USING ERRCODE = 'P0002'; END IF;
  v_org := v_so_di.organization_id;
  SELECT n.user_id, n.membership_id INTO v_uid, v_mid FROM app_private.thu_chi_nguoi_bam_v1(v_org) n;
  PERFORM app_private.lock_org_for_decision_v1(v_org);
  v_op := app_private.thu_chi_mo_lan_bam_v1(v_org, 'thu_chi.chuyen_so.v1', v_org, v_uid, v_mid, v_khoa,
    md5(jsonb_build_object('tu', v_tu, 'den', v_den, 'tien', v_tien, 'ngay', v_ngay, 'note', v_note)::text), false);
  IF v_op.completed_at IS NOT NULL THEN
    IF EXISTS (SELECT 1 FROM public.income_expenses e WHERE e.id = v_op.subject_id AND e.approval_status = 'CANCELLED') THEN
      RAISE EXCEPTION 'Lần chuyển này đã bị huỷ sau đó. Tải lại trang để xem phiếu.' USING ERRCODE = 'PT409';
    END IF;
    RETURN v_op.response_payload;
  END IF;

  -- Cùng luật với ghi chi và ghi thu: giữ sổ mới lấy tiền ra, giữ hoặc biết sổ mới ghi tiền vào.
  IF v_so_di.is_virtual THEN RAISE EXCEPTION 'Sổ «%» là sổ nội bộ, không có tiền thật để chuyển.', v_so_di.name USING ERRCODE = '22023'; END IF;
  IF NOT app_private.thu_chi_giu_so_v1(v_org, v_tu, v_uid) THEN
    RAISE EXCEPTION 'Chỉ người giữ sổ «%» chuyển tiền ra được.', v_so_di.name USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_so_den FROM public.accounts a
   WHERE a.id = v_den AND a.organization_id = v_org AND a.deleted_at IS NULL
     AND (a.user_id = v_uid OR app_private.ie_has_cashbook_possession_v1(v_org, a.id, v_mid) OR app_private.is_org_owner_v1(v_org, v_uid));
  IF NOT FOUND THEN RAISE EXCEPTION 'Không tìm thấy sổ nhận tiền trong các sổ bạn được xem.' USING ERRCODE = 'P0002'; END IF;
  IF v_so_den.is_virtual THEN RAISE EXCEPTION 'Sổ «%» là sổ nội bộ, không nhận tiền thật được.', v_so_den.name USING ERRCODE = '22023'; END IF;
  v_loi := app_private.thu_chi_so_ngung_v1(ARRAY[v_tu, v_den]);
  IF v_loi IS NOT NULL THEN RAISE EXCEPTION '%', v_loi USING ERRCODE = '55000'; END IF;

  IF v_ngay > public.org_today_v1(v_org) THEN
    RAISE EXCEPTION 'Ngày chuyển % còn ở tương lai. Chọn hôm nay hoặc ngày trước đó.', to_char(v_ngay, 'DD/MM/YYYY') USING ERRCODE = '22023';
  END IF;
  IF v_ngay < public.org_today_v1(v_org) - 366 THEN
    RAISE EXCEPTION 'Ngày chuyển cách đây hơn một năm. Xem lại ngày.' USING ERRCODE = '22023';
  END IF;
  SELECT format('Sổ «%s» đã chốt tới ngày %s. Chọn ngày chuyển sau ngày đó.', x.ten, to_char(app_private.cashbook_closed_through_v1(x.id), 'DD/MM/YYYY'))
    INTO v_loi FROM (VALUES (v_tu, v_so_di.name), (v_den, v_so_den.name)) x(id, ten)
   WHERE v_ngay <= app_private.cashbook_closed_through_v1(x.id) LIMIT 1;
  IF v_loi IS NOT NULL THEN RAISE EXCEPTION '%', v_loi USING ERRCODE = '55000'; END IF;

  -- Phiếu nào cũng phải có toà: dùng toà chung của công ty như phiếu bàn giao.
  SELECT b.id INTO v_toa FROM public.buildings b
   WHERE b.organization_id = v_org AND b.is_virtual AND b.deleted_at IS NULL ORDER BY b.created_at, b.id LIMIT 1;
  v_toa := COALESCE(v_toa, public._chung_building(v_uid));

  v_tra := jsonb_build_object('transferId', v_lan, 'amount', v_tien, 'movedOn', v_ngay);
  FOR r IN SELECT * FROM (VALUES
      (1, 'EXPENSE', v_tu, 'Chuyển tiền sang sổ ' || v_so_den.name, 'from'),
      (2, 'INCOME', v_den, 'Nhận tiền từ sổ ' || v_so_di.name, 'to')) x(stt, chieu, so, ten, khoa) ORDER BY x.stt
  LOOP
    -- Phiếu đã duyệt trên sổ thật thì trigger a85b tự ghi bút toán vào ngày phiếu.
    INSERT INTO public.income_expenses
      (organization_id, user_id, type, name, building_id, account_id, voucher_date, total_amount, approval_status, approved_by, approved_at,
       business_result_accounting, notes, creator_name, system_source, correlation_id)
    VALUES
      (v_org, v_uid, r.chieu, r.ten, v_toa, r.so, v_ngay, v_tien, 'APPROVED', v_uid, now(),
       false, v_note, app_private.ie_actor_display_name_v1(v_uid), 'cashbook.transfer', v_lan)
    RETURNING id, code INTO v_id, v_code;
    INSERT INTO public.income_expense_items (income_expense_id, income_expense_type_id, description, quantity, unit_price, accounting_class)
    VALUES (v_id, app_private.thu_chi_hang_muc_noi_bo_v1(v_org, lower(r.chieu), v_uid), r.ten, 1, v_tien, 'INTERNAL');
    IF (app_private.thu_chi_but_toan_song_v1(v_id)).account_id IS DISTINCT FROM r.so THEN
      RAISE EXCEPTION 'Chưa ghi được tiền vào sổ quỹ nên chưa chuyển. Báo quản trị.' USING ERRCODE = '55000';
    END IF;
    v_tra := v_tra || jsonb_build_object(r.khoa || 'VoucherId', v_id, r.khoa || 'Code', v_code);
  END LOOP;

  PERFORM app_private.finance_v2_finish_canonical_op(v_org, 'thu_chi.chuyen_so.v1', v_org::text, v_uid, v_khoa,
    (v_tra->>'fromVoucherId')::uuid, v_tra, 'POSTED', NULL, NULL, NULL);
  RETURN v_tra;
END
$function$;

-- ---------------------------------------------------------------------------
-- 3. HÀM ĐANG CHẠY: nút Hoàn tác, Huỷ và báo cáo nhận ra lần chuyển tiền
-- ---------------------------------------------------------------------------
-- Vá thân hàm đang chạy: ghim md5 trước và sau. Thân đã là bản mới thì bỏ qua, thân lạ thì DỪNG, không đè.
DO $va_than_ham$
DECLARE
  r record; v_oid oid; v_md5 text; v_def text; i int;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    -- Huỷ một lần chuyển khoá cả hai phiếu theo một thứ tự, để hai người bấm trên hai phiếu không chờ nhau.
    ('app_private.thu_chi_khoa_de_huy_v1(uuid)', 'cea657d0a191f994eccd407be27ba7e7', 'f0b670ca8790049992bc99bae2452a1d', ARRAY[
ARRAY[$v0a$   WHERE f.revenue_voucher_id = p_voucher OR f.offset_voucher_id = p_voucher LIMIT 1;
  IF FOUND THEN
$v0a$,
$v0b$   WHERE f.revenue_voucher_id = p_voucher OR f.offset_voucher_id = p_voucher LIMIT 1;
  IF v_ie.system_source = 'cashbook.transfer' THEN
    PERFORM app_private.lock_org_for_decision_v1(v_ie.organization_id);
    PERFORM 1 FROM public.income_expenses ie
     WHERE ie.system_source = 'cashbook.transfer' AND ie.correlation_id = v_ie.correlation_id ORDER BY ie.id FOR UPDATE;
  ELSIF FOUND THEN
$v0b$]
    ]),
    -- Tiền chuyển giữa hai sổ không hoàn tác từng phiếu: huỷ cả lần chuyển.
    ('app_private.thu_chi_xet_hoan_tac_v1(income_expenses,jsonb)', '71aa2b6dd9b263f7110ffd392e1ddddc', '1c500bdd29d8d9aeba85eee0614cd6fb', ARRAY[
ARRAY[$v0a$  ELSIF v_flow = 'INVOICE_REFUND' THEN
$v0a$,
$v0b$  ELSIF p_ie.system_source = 'cashbook.transfer' THEN
    v_ly_do := 'Chuyển nhầm thì Huỷ rồi chuyển lại, không hoàn tác.';
  ELSIF v_flow = 'INVOICE_REFUND' THEN
$v0b$]
    ]),
    -- Huỷ một phiếu của lần chuyển là huỷ cả hai, nên xét cả hai: quyền ở sổ đi, phiên bàn giao, sổ đã chốt.
    ('app_private.thu_chi_xet_huy_v1(income_expenses,jsonb)', 'dc912a86c31148fe00de4e9f4a5fa91f', 'a25aa0a0fb056eda87653e4f4d18bf37', ARRAY[
ARRAY[$v0a$  v_phien  public.cash_handovers;
$v0a$,
$v0b$  v_phien  public.cash_handovers;
  v_kia    public.income_expenses;
$v0b$],
ARRAY[$v1a$  -- 3. Tiền phòng đã trừ vào một phiếu lương còn sống$v1a$,
$v1b$  -- Chuyển tiền giữa hai sổ.
  ELSIF v_nguon = 'cashbook.transfer' THEN
    v_mode := 'CHUYEN_SO';
    v_kia := app_private.thu_chi_ve_kia_chuyen_so_v1(p_ie);
    v_phien := app_private.thu_chi_phien_ban_giao_v1(v_kia);
    v_id := CASE WHEN p_ie.type = 'EXPENSE' THEN p_ie.account_id ELSE v_kia.account_id END;
    v_so_ten := (SELECT a.name FROM public.accounts a WHERE a.id = v_id);
    v_kem := jsonb_build_array(jsonb_build_object('voucherId', v_kia.id, 'code', v_kia.code));
    v_ef := ARRAY[format('Huỷ cả lần chuyển: %s từ sổ «%s» về lại sổ «%s».', app_private.thu_chi_tien_v1(p_ie.total_amount),
      (SELECT a.name FROM public.accounts a WHERE a.id = CASE WHEN p_ie.type = 'EXPENSE' THEN v_kia.account_id ELSE p_ie.account_id END), v_so_ten)];
    IF NOT v_chu AND NOT COALESCE((p_nguoi->'so') ? v_id::text, false) THEN
      v_ly_do := format('Tiền chuyển ra từ sổ «%s». Người giữ sổ đó hoặc chủ công ty mới huỷ được.', v_so_ten);
      v_ma := '42501';
    ELSIF v_phien.id IS NOT NULL THEN
      v_ly_do := format('Phiếu %s của lần chuyển này nằm trong phiên bàn giao %s. Huỷ phiên đó trước.', v_kia.code, v_phien.code);
    ELSE
      v_ly_do := app_private.thu_chi_khoa_ky_v1(v_kia, 'huỷ');
    END IF;

  -- 3. Tiền phòng đã trừ vào một phiếu lương còn sống$v1b$]
    ]),
    -- Huỷ cả hai phiếu của lần chuyển.
    ('app_private.thu_chi_huy_loi_v1(uuid,text,text,bigint,bigint,text)', 'a5ae489bd5264d6b000009a3e6ec9087', '0876dacde03bb4770be9a3895de2b8c6', ARRAY[
ARRAY[$v0a$  ELSIF v_mode = 'THU' THEN
$v0a$,
$v0b$  ELSIF v_mode = 'CHUYEN_SO' THEN
    PERFORM app_private.cancel_income_voucher_core_v1((v_xet #>> '{kem,0,voucherId}')::uuid, v_ly_do, v_uid, v_mid);
    v_loi := app_private.cancel_income_voucher_core_v1(p_voucher, v_ly_do, v_uid, v_mid);
  ELSIF v_mode = 'THU' THEN
$v0b$]
    ]),
    -- Khai nguồn mới là khoản đã qua người giữ sổ, để nhật ký so luật chi không báo lệch.
    ('app_private.spend_b0_source_v1(text,text)', '4247efb83b76dd1b2df636d4e9dff464', '35400038901f79a27d2e80875435c687', ARRAY[
ARRAY[$v0a$    ('handover.transfer',              'INCOME'),
$v0a$,
$v0b$    ('handover.transfer',              'INCOME'),
    ('cashbook.transfer',              'EXPENSE'),
    ('cashbook.transfer',              'INCOME'),
$v0b$]
    ]),
    -- Từ đây xuống: báo cáo cộng thu, chi bỏ tiền chuyển giữa hai sổ, cùng chỗ với phiếu chênh lệch chốt sổ (20261225065658).
    ('public.cashbook_settlement_report(date,date)', '2197c9434c11400d688abdf717f48b5c', '9b461576d868338766c6abe5e56c37c1', ARRAY[
ARRAY[$v0a$ie.type='INCOME' AND ie.system_source IS DISTINCT FROM 'cashbook.closing.diff'$v0a$,
$v0b$ie.type='INCOME' AND COALESCE(ie.system_source, '') NOT IN ('cashbook.closing.diff', 'cashbook.transfer')$v0b$],
ARRAY[$v1a$ie.type='EXPENSE' AND ie.system_source IS DISTINCT FROM 'cashbook.closing.diff'$v1a$,
$v1b$ie.type='EXPENSE' AND COALESCE(ie.system_source, '') NOT IN ('cashbook.closing.diff', 'cashbook.transfer')$v1b$]
    ]),
    -- Trợ lý AI: báo cáo Bàn giao.
    ('public.copilot_cashbook_settlement_v2(uuid,date,date)', '96907ab61d85361169813eff6ef1efbc', '6ba2f13e4af9321f755b964776c8a50d', ARRAY[
ARRAY[$v0a$ie.type = 'INCOME' AND ie.system_source IS DISTINCT FROM 'cashbook.closing.diff'$v0a$,
$v0b$ie.type = 'INCOME' AND COALESCE(ie.system_source, '') NOT IN ('cashbook.closing.diff', 'cashbook.transfer')$v0b$],
ARRAY[$v1a$ie.type = 'EXPENSE' AND ie.system_source IS DISTINCT FROM 'cashbook.closing.diff'$v1a$,
$v1b$ie.type = 'EXPENSE' AND COALESCE(ie.system_source, '') NOT IN ('cashbook.closing.diff', 'cashbook.transfer')$v1b$]
    ]),
    -- Trợ lý AI: bàn giao tiền mặt.
    ('public.copilot_report_handover_v1(uuid,date,date,integer)', '2f1cedafd30f88252927a446e3294f1e', '37f72ada6ee23e7475b48fc51f399858', ARRAY[
ARRAY[$v0a$ie.type='INCOME' AND ie.approval_status='APPROVED' AND ie.system_source IS DISTINCT FROM 'cashbook.closing.diff'$v0a$,
$v0b$ie.type='INCOME' AND ie.approval_status='APPROVED' AND COALESCE(ie.system_source, '') NOT IN ('cashbook.closing.diff', 'cashbook.transfer')$v0b$],
ARRAY[$v1a$ie.type='EXPENSE' AND ie.approval_status='APPROVED' AND ie.system_source IS DISTINCT FROM 'cashbook.closing.diff'$v1a$,
$v1b$ie.type='EXPENSE' AND ie.approval_status='APPROVED' AND COALESCE(ie.system_source, '') NOT IN ('cashbook.closing.diff', 'cashbook.transfer')$v1b$]
    ]),
    -- Tỷ lệ chi phí trên doanh thu.
    ('public.real_estate_expense_ratio_v1(uuid,uuid[],date,date,text,uuid[])', '80a29b6427291772bc6ddc8af4f41f4d', '58ba6678d12c0cb2efde8a43903bde5e', ARRAY[
ARRAY[$v0a$AND ie.system_source IS DISTINCT FROM 'cashbook.closing.diff'$v0a$,
$v0b$AND COALESCE(ie.system_source, '') NOT IN ('cashbook.closing.diff', 'cashbook.transfer')$v0b$]
    ]),
    -- Chi theo hạng mục.
    ('public.ie_expense_categories_v1(uuid,uuid[],date,date,text,boolean)', '21075d845141fe4e0f0647216657dd30', '41f6e4b67967ade42015c9d98bdcfdd4', ARRAY[
ARRAY[$v0a$AND ie.system_source IS DISTINCT FROM 'cashbook.closing.diff'$v0a$,
$v0b$AND COALESCE(ie.system_source, '') NOT IN ('cashbook.closing.diff', 'cashbook.transfer')$v0b$]
    ]),
    -- Trợ lý AI: tỷ lệ chi phí.
    ('public.copilot_report_expense_ratio_v1(uuid,date,date,uuid,integer)', '26eb1fbe7ebb82afde6d02e22df2ffa7', '4c31e988ec323d0d0de66bd90b029110', ARRAY[
ARRAY[$v0a$AND ie.system_source IS DISTINCT FROM 'cashbook.closing.diff'$v0a$,
$v0b$AND COALESCE(ie.system_source, '') NOT IN ('cashbook.closing.diff', 'cashbook.transfer')$v0b$]
    ]),
    -- Trợ lý AI: dòng tiền.
    ('public.copilot_report_cash_flow_v1(uuid,date,date,uuid,integer)', '8c91abfa5c9d06b70d9cddad2817b87e', '46dfdd2052b29098846937131de263d6', ARRAY[
ARRAY[$v0a$AND ie.system_source IS DISTINCT FROM 'cashbook.closing.diff'$v0a$,
$v0b$AND COALESCE(ie.system_source, '') NOT IN ('cashbook.closing.diff', 'cashbook.transfer')$v0b$]
    ]),
    -- Trợ lý AI: thu chi theo ngày.
    ('public.copilot_report_daily_cashbook_v1(uuid,date,date,uuid,integer)', '209ebb7ebd807aafcac0cf13824c466b', '73c807831159693cc0c7aa43fc431ba9', ARRAY[
ARRAY[$v0a$AND ie.system_source IS DISTINCT FROM 'cashbook.closing.diff'$v0a$,
$v0b$AND COALESCE(ie.system_source, '') NOT IN ('cashbook.closing.diff', 'cashbook.transfer')$v0b$]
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

REVOKE ALL ON FUNCTION public.thu_chi_chuyen_so_v1(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.thu_chi_chuyen_so_v1(jsonb) TO authenticated;
REVOKE ALL ON FUNCTION app_private.thu_chi_ve_kia_chuyen_so_v1(public.income_expenses) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION app_private.thu_chi_hang_muc_noi_bo_v1(uuid, text, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION app_private.guard_cashbook_transfer_pair_v1() FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 4. TỰ KIỂM TRƯỚC KHI KẾT THÚC: thiếu một thứ thì cả migration quay lui
-- ---------------------------------------------------------------------------
DO $kiem_sau$
DECLARE
  v_thieu text := '';
BEGIN
  IF NOT has_function_privilege('authenticated', 'public.thu_chi_chuyen_so_v1(jsonb)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.thu_chi_chuyen_so_v1(jsonb)', 'EXECUTE') THEN
    v_thieu := v_thieu || ' quyền gọi thu_chi_chuyen_so_v1';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger t WHERE t.tgrelid = 'public.income_expenses'::regclass
                  AND t.tgname = 'cashbook_transfer_pair' AND t.tgenabled = 'O' AND t.tgdeferrable AND t.tginitdeferred) THEN
    v_thieu := v_thieu || ' trigger hai phiếu đi cùng nhau';
  END IF;
  -- Bút toán của hai phiếu do trigger này ghi: thiếu nó thì có phiếu mà số dư hai sổ không đổi.
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger t WHERE t.tgrelid = 'public.income_expenses'::regclass
                  AND t.tgname = 'a85b_finance_v2_auto_posting_bridge_ins' AND t.tgenabled = 'O') THEN
    v_thieu := v_thieu || ' trigger tự ghi sổ a85b';
  END IF;
  IF v_thieu <> '' THEN RAISE EXCEPTION 'Chưa đủ:%', v_thieu USING ERRCODE = '55000'; END IF;
END
$kiem_sau$;

COMMIT;
