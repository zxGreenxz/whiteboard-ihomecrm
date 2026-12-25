-- =============================================================================
-- HERMES VÀ COPILOT THEO MỘT ĐƯỜNG THU CHI (25/12/2026)
--
-- VÌ SAO
--   Phiếu CHI chỉ còn hai trạng thái Chưa chi / Đã chi (migration một đường thu chi). Bot Zalo (Hermes) và
--   Copilot vẫn chạy luật cũ: lập phiếu rồi mới gắn ảnh nên phiếu nào cũng ra "chờ duyệt", "duyệt" tách khỏi
--   "chi", người giữ sổ mà không có quyền duyệt thì không chi được qua bot.
--
-- LÀM GÌ (chỉ khi công tắc BẬT, hỏi app_private.thu_chi_mot_duong_v1; TẮT thì y như trước)
--   1. Bot lập phiếu chi: ảnh đã xác minh của tin nhắn đi cùng lúc lập. Hàm ghi web quyết chi ngay hay lưu
--      Chưa chi; câu trả lời đọc trạng thái thật của phiếu.
--   2. "Duyệt" của bot thành "Chi": hỏi sổ khi người nhắn giữ nhiều sổ, cần ảnh, gọi lõi Chi chung với web.
--   3. Huỷ (một phiếu, cả đợt bảng kê) đi cửa Huỷ chung.
--   4. Copilot không còn duyệt / vào sổ phiếu chi: chỉ người dùng sang trang Thu chi. Chốt lương qua Copilot
--      dừng khi còn hoa hồng chưa chi, như trang Lương.
--
-- THỨ TỰ: áp SAU migration một đường thu chi (thiếu hàm của nó thì dừng, không vá gì).
-- AN TOÀN CHẠY LẠI: hàm mới CREATE OR REPLACE; hàm cũ vá có ghim md5 trước và sau, thân lạ thì dừng.
-- LÙI: đặt công tắc thu_chi.mot_duong.v1 về OFF là luật cũ trở lại ngay.
-- =============================================================================

BEGIN;

SET LOCAL lock_timeout = '15s';

DO $kiem_truoc$
BEGIN
  IF pg_catalog.to_regprocedure('app_private.thu_chi_mot_duong_v1(uuid)') IS NULL
     OR pg_catalog.to_regprocedure('public.thu_chi_huy_v1(jsonb)') IS NULL
     OR pg_catalog.to_regprocedure('public.thu_chi_thao_tac_v1(uuid[])') IS NULL
     -- Lõi Chi có thể thêm tham số tuỳ chọn sau hai tham số đầu; chỉ cần gọi được bằng (jsonb, text).
     OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
                     WHERE n.nspname = 'app_private' AND p.proname = 'thu_chi_chi_loi_v1'
                       AND p.pronargs >= 2 AND p.pronargs - p.pronargdefaults <= 2
                       AND p.proargtypes[0] = 'jsonb'::pg_catalog.regtype AND p.proargtypes[1] = 'text'::pg_catalog.regtype) THEN
    RAISE EXCEPTION 'Thiếu công tắc, lõi Chi, cửa Huỷ hoặc hàm hỏi nút của migration một đường thu chi: áp migration đó trước.' USING ERRCODE = '55000';
  END IF;
END
$kiem_truoc$;

-- ---------------------------------------------------------------------------
-- 1. CHỐT LƯƠNG QUA COPILOT: hoa hồng chưa chi thì dừng
-- ---------------------------------------------------------------------------

-- Cùng luật với chốt hoa hồng của trang Lương (app_private.rent_support_salary_lock_before_v2): phiếu hoa hồng ở
-- sổ thật hoặc chưa có sổ mà chưa chi thì tiền vẫn có thể ra từ sổ quỹ, chốt lúc này là trả hai lần. Phiếu ở sổ
-- "hoa hồng chờ trả lương" là trả qua lương nên qua. Bản xem trước và lần chạy của Copilot cùng gọi hàm này.
CREATE OR REPLACE FUNCTION app_private.salary_chan_hoa_hong_chua_chi_v1(p_org uuid, p_period date, p_managers jsonb)
 RETURNS void
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $function$
DECLARE
  v_thang    date := date_trunc('month', p_period)::date;
  v_chua_chi text;
BEGIN
  IF NOT COALESCE(app_private.thu_chi_mot_duong_v1(p_org), false) THEN RETURN; END IF;
  SELECT string_agg(COALESCE(NULLIF(ie.code, ''), 'phiếu chưa có mã')
                    || COALESCE(' (sổ ' || ac.name || ')', ' (chưa chọn sổ)'), ', ' ORDER BY ie.code)
    INTO v_chua_chi
    FROM (SELECT e.value::uuid AS id,
                 -- Người đã chốt kỳ này từ trước: số của họ đóng băng, chỉ còn xét phiếu chưa duyệt.
                 bool_or(NOT EXISTS (SELECT 1 FROM public.salary_monthly sm
                                      WHERE sm.staff_id = NULLIF(mg.value ->> 'staff_id', '')::uuid
                                        AND sm.period_month = v_thang AND sm.status = 'LOCKED')) AS chua_chot
            FROM jsonb_array_elements(p_managers) AS mg(value)
            CROSS JOIN LATERAL jsonb_array_elements_text(
              COALESCE(mg.value -> 'commission_voucher_ids', '[]'::jsonb)) AS e(value)
           GROUP BY 1) k
    JOIN public.income_expenses ie ON ie.id = k.id
    LEFT JOIN public.accounts ac ON ac.id = ie.account_id
   WHERE (k.chua_chot OR ie.approval_status = 'UNAPPROVED')
     AND ie.organization_id = p_org
     AND ie.deleted_at IS NULL
     AND ie.approval_status <> 'CANCELLED'
     AND COALESCE(ie.posting_mode, 'CASHBOOK') = 'CASHBOOK'
     AND COALESCE(ie.posting_status,
                  CASE WHEN ie.approval_status = 'APPROVED' THEN 'POSTED' ELSE 'UNPOSTED' END) <> 'POSTED'
     AND NOT EXISTS (SELECT 1 FROM app_private.salary_commission_books b
                      WHERE b.organization_id = ie.organization_id AND b.account_id = ie.account_id)
     AND (ie.approval_status = 'UNAPPROVED'
          OR NOT EXISTS (SELECT 1 FROM app_private.salary_commission_inclusions x
                          WHERE x.voucher_id = ie.id AND x.period_month = v_thang));
  IF v_chua_chi IS NOT NULL THEN
    RAISE EXCEPTION 'hoa_hong_chua_chi: Hoa hồng chưa chi từ sổ quỹ và chưa chuyển sang trả qua lương: %. Chọn cách trả cho từng phiếu rồi chốt lương.',
      v_chua_chi USING ERRCODE = '55000';
  END IF;
END
$function$;
REVOKE ALL ON FUNCTION app_private.salary_chan_hoa_hong_chua_chi_v1(uuid, date, jsonb) FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. COPILOT KHÔNG CHI HỘ: phiếu ra tiền từ sổ quỹ chỉ chi ở trang Thu chi
-- ---------------------------------------------------------------------------

-- Chi cần ảnh và người đang giữ sổ, hai thứ hộp Chi của trang Thu chi mới hỏi được. Phiếu không ra tiền từ sổ (hoa hồng
-- trả qua lương, cấn trừ) và phiếu đã chi không có nút Chi nên giữ lối cũ, cùng phạm vi với các cửa Duyệt của web.
-- Mã ở đầu câu để trang Copilot dịch được sang câu cho người dùng.
CREATE OR REPLACE FUNCTION app_private.copilot_chan_phieu_chi_v1(p_ie public.income_expenses)
 RETURNS void
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $function$
BEGIN
  IF p_ie.type = 'EXPENSE'
     AND COALESCE(p_ie.posting_mode, 'CASHBOOK') = 'CASHBOOK'
     AND COALESCE(p_ie.posting_status,
                  CASE WHEN p_ie.approval_status = 'APPROVED' THEN 'POSTED' ELSE 'UNPOSTED' END) NOT IN ('POSTED', 'NOT_APPLICABLE')
     AND NOT EXISTS (SELECT 1 FROM public.accounts a WHERE a.id = p_ie.account_id AND a.is_virtual)
     AND COALESCE(app_private.thu_chi_mot_duong_v1(p_ie.organization_id), false) THEN
    RAISE EXCEPTION 'chi_tren_trang_thu_chi: Phiếu chi chỉ còn nút Chi. Mở trang Thu chi, chọn phiếu rồi bấm Chi.' USING ERRCODE = '55000';
  END IF;
END
$function$;
REVOKE ALL ON FUNCTION app_private.copilot_chan_phieu_chi_v1(public.income_expenses) FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. VÁ CÁC HÀM ĐANG CHẠY
-- ---------------------------------------------------------------------------
-- Vá thân hàm đang chạy: ghim md5 trước và sau. Thân đã là bản mới thì bỏ qua, thân lạ thì DỪNG, không đè.
DO $va_than_ham$
DECLARE
  r record; v_oid oid; v_md5 text; v_def text; i int;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    -- Dịch câu lỗi mới của lõi Chi và cửa Huỷ chung sang mã lý do sẵn có. Cần cả khi công tắc TẮT, vì cửa duyệt cũ cũng đi lõi đó.
    ('app_private.hermes_expense_reason_v1(text,text,text)', 'f24547e7fdab34954ffec14450e4e9bb', 'd8c1c2195ea3ef670f14ad95722482e3', ARRAY[
ARRAY[$v0a$    WHEN p_sqlstate='54000' THEN 'amount_out_of_range'
$v0a$,
$v0b$    -- 25/12/2026: câu lỗi của lõi Chi và cửa Huỷ chung (web và bot cùng gọi). Các câu đó không mang nhãn [..] nên nhận theo cụm chữ.
    WHEN COALESCE(p_message,'') ~* '(không giữ sổ|sổ quỹ không còn dùng được|» là sổ nội bộ|người giữ sổ đó)' THEN 'cashbook_not_held'
    WHEN COALESCE(p_message,'') ~* '(chưa có ảnh|nh chứng từ chưa tải xong|nh chưa tải lên xong|ường dẫn ảnh không hợp lệ)' THEN 'evidence_required'
    WHEN COALESCE(p_message,'') ~* '(đã chốt tới ngày|đã chốt lợi nhuận|đã chốt & bàn giao|huỷ phiên đó trước)' THEN 'period_locked'
    WHEN COALESCE(p_message,'') ~* 'đang bật chuẩn kế toán' THEN 'strict_mode'
    WHEN COALESCE(p_message,'') ~* 'do luồng thu tiền hoá đơn giữ' THEN 'system_voucher'
    WHEN COALESCE(p_message,'') ~* '(đã nằm trong sổ quỹ|phiếu ghi nhận nội bộ|phiếu đã huỷ|trạng thái không chi được)' THEN 'not_pending'
    WHEN p_sqlstate='54000' THEN 'amount_out_of_range'
$v0b$]
    ]),
    -- BẬT: báo luật mới cho lõi giải tên; «Chi» không đòi quyền duyệt của CRM (ai giữ sổ cũng chi được, lõi Chi tự kiểm).
    ('app_private.hermes_action_guard_v1(jsonb,text)', 'b4a8ca85bcffd401179ef0d47583fe41', 'c108c37f82e520b849791f09ecc3644b', ARRAY[
ARRAY[$v0a$DECLARE b jsonb; a app_private.hermes_action_policies; v_org uuid; v_buildings uuid[]:='{}'; v_web uuid[];$v0a$,
$v0b$DECLARE b jsonb; a app_private.hermes_action_policies; v_org uuid; v_buildings uuid[]:='{}'; v_web uuid[]; v_moi boolean:=false;$v0b$],
ARRAY[$v1a$  IF p_action IS NULL OR NOT FOUND THEN RAISE EXCEPTION 'hermes_action_denied' USING ERRCODE='42501'; END IF;
$v1a$,
$v1b$  IF p_action IS NULL OR NOT FOUND THEN RAISE EXCEPTION 'hermes_action_denied' USING ERRCODE='42501'; END IF;
  -- 25/12/2026, một đường thu chi. Lõi giải tên chạy dưới quyền người hỏi, không gọi được hàm công tắc, nên chốt này báo cho nó qua biến cục bộ
  -- của giao dịch (tên thao tác khi BẬT, rỗng khi TẮT). «Chi» không đòi quyền duyệt: người đang giữ sổ là người chi, lõi Chi tự kiểm việc giữ
  -- sổ; ở đây chỉ cần quyền xem phiếu để giới hạn toà. Khoá Hermes của thao tác, trần công ty và phạm vi kết nối giữ nguyên.
  IF p_action LIKE 'expense.%' THEN
    v_moi:=COALESCE(app_private.thu_chi_mot_duong_v1(v_org),false);
    PERFORM set_config('app.hermes_mot_duong',CASE WHEN v_moi THEN p_action ELSE '' END,true);
    IF v_moi AND p_action='expense.approve' THEN a.crm_permission:='income_expenses.view'; END IF;
  END IF;
$v1b$]
    ]),
    -- Danh sách khoá báo cho connector phải khớp chốt quyền ở trên.
    ('public.hermes_action_capabilities_v1(uuid)', '38e4f7e069992ee89a357b8d637d6a53', '87136c1583fb573360f07b7bd29c834f', ARRAY[
ARRAY[$v0a$    SELECT p.crm_permission INTO v_perm FROM app_private.hermes_action_policies p WHERE p.capability=key ORDER BY p.action LIMIT 1;
$v0a$,
$v0b$    SELECT p.crm_permission INTO v_perm FROM app_private.hermes_action_policies p WHERE p.capability=key ORDER BY p.action LIMIT 1;
    -- 25/12/2026: công tắc một đường thu chi BẬT thì «Chi» chỉ cần quyền xem phiếu (như hermes_action_guard_v1).
    IF key='income_expenses.approve_vouchers' AND app_private.thu_chi_mot_duong_v1(p_organization_id) THEN v_perm:='income_expenses.view'; END IF;
$v0b$]
    ]),
    -- BẬT: «Chi» nhận cả phiếu cũ đã duyệt chưa chi; lập phiếu không giữ sổ vẫn lưu được (Chưa chi).
    ('app_private.hermes_expense_resolve_core_v1(uuid,uuid[],text,jsonb)', '5432d22759a7ae6b9c05ec06b8ea96d6', 'f95e5a2dd5e76d4765f2e086df15acae', ARRAY[
ARRAY[$v0a$          WHERE ie.id=ANY(v_narrow) AND ie.approval_status='UNAPPROVED';
$v0a$,
$v0b$          WHERE ie.id=ANY(v_narrow) AND (ie.approval_status='UNAPPROVED'
            -- 25/12/2026 (BẬT): phiếu cũ đã duyệt mà chưa chi, hoặc đã hoàn tác, cũng là «Chưa chi».
            OR (current_setting('app.hermes_mot_duong',true)='expense.approve' AND ie.approval_status='APPROVED' AND ie.posting_status IN ('UNPOSTED','REVERSED')));
$v0b$],
ARRAY[$v1a$        IF NOT (v_hits#>>'{0,held}')::boolean THEN RETURN jsonb_strip_nulls($v1a$,
$v1b$        -- 25/12/2026 (BẬT, chỉ expense.create): không giữ sổ thì phiếu vẫn lưu ở «Chưa chi», bước ghi tự bỏ sổ và nói lý do. Bảng kê vẫn đòi giữ sổ.
        IF NOT (v_hits#>>'{0,held}')::boolean AND COALESCE(current_setting('app.hermes_mot_duong',true),'')<>'expense.create' THEN RETURN jsonb_strip_nulls($v1b$],
ARRAY[$v2a$      IF v_cashbook IS NULL THEN RETURN jsonb_strip_nulls($v2a$,
$v2b$      IF v_cashbook IS NULL AND COALESCE(current_setting('app.hermes_mot_duong',true),'')<>'expense.create' THEN RETURN jsonb_strip_nulls($v2b$]
    ]),
    -- BẬT: ảnh đi cùng lúc lập phiếu; đọc lại trạng thái thật; phiếu Chưa chi được phép để trống sổ.
    ('app_private.hermes_expense_create_run_v1(uuid,jsonb,jsonb,text)', 'b09458a449e47e8cd810341babcdc783', 'dc7084858aeb6c57c0043cf0314c2187', ARRAY[
ARRAY[$v0a$  v_state text; v_msg text; v_detail text; v_constraint text;
BEGIN
$v0a$,
$v0b$  v_state text; v_msg text; v_detail text; v_constraint text;
  v_moi boolean:=COALESCE(app_private.thu_chi_mot_duong_v1(p_org),false); v_refs jsonb:='[]'::jsonb; v_held boolean:=false; v_pay boolean:=false; v_unpaid text;
BEGIN
  -- 25/12/2026, một đường thu chi (BẬT): ảnh bước ghi đã xác minh đi vào phiếu NGAY lúc lập, vì hàm ghi web quyết chi ngay hay lưu «Chưa chi» đúng
  -- lúc đó (có ảnh và người lập đang giữ sổ).
  IF v_moi THEN v_refs:=COALESCE(p_resolved->'attachments','[]'::jsonb); END IF;
$v0b$],
ARRAY[$v1a$    -- Cam kết của kỳ (khoản cam kết theo phí cố định), đọc TRƯỚC khoản này.
$v1a$,
$v1b$    -- v_pay: điều người dùng được báo trước là «chi ngay». Người chi phải là người GIỮ sổ (như hộp Chi của web), ngày phiếu không ở tương lai.
    v_held:=v_moi AND v_res->>'cashbookId' IS NOT NULL AND EXISTS(SELECT 1 FROM public.list_cashbooks_for_expense_v2() c JOIN public.accounts a ON a.id=c.id
      WHERE a.id=(v_res->>'cashbookId')::uuid AND a.organization_id=p_org AND a.deleted_at IS NULL AND NOT COALESCE(a.is_virtual,false));
    v_pay:=v_held AND jsonb_array_length(v_refs)>0 AND (v_res->>'voucherDate')::date<=(now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date;
    -- Cam kết của kỳ (khoản cam kết theo phí cố định), đọc TRƯỚC khoản này.
$v1b$],
ARRAY[$v2a$      NULLIF(v_item->>'payee',''),NULL,NULL,(v_res->>'cashbookId')::uuid,'[]'::jsonb,NULL,NULL,(v_res->>'voucherDate')::date,
$v2a$,
$v2b$      NULLIF(v_item->>'payee',''),NULL,NULL,CASE WHEN v_moi AND NOT v_pay THEN NULL ELSE (v_res->>'cashbookId')::uuid END,v_refs,NULL,NULL,(v_res->>'voucherDate')::date,
$v2b$],
ARRAY[$v3a$    IF v_row.id IS NULL OR v_row.organization_id IS DISTINCT FROM p_org OR v_row.type IS DISTINCT FROM 'EXPENSE'
      OR v_row.building_id IS DISTINCT FROM (v_res->>'buildingId')::uuid OR v_row.account_id IS DISTINCT FROM (v_res->>'cashbookId')::uuid
$v3a$,
$v3b$    -- BẬT: đọc lại dòng phiếu (chi ngay đổi trạng thái sau lúc chèn). Phiếu «Chưa chi» để trống sổ; phiếu ra «Đã chi» mà người dùng không được
    -- báo trước thì lùi cả khoản.
    IF v_moi THEN SELECT ie.* INTO v_row FROM public.income_expenses ie WHERE ie.id=v_row.id; END IF;
    IF v_row.id IS NULL OR v_row.organization_id IS DISTINCT FROM p_org OR v_row.type IS DISTINCT FROM 'EXPENSE'
      OR v_row.building_id IS DISTINCT FROM (v_res->>'buildingId')::uuid
      OR (v_row.account_id IS DISTINCT FROM (v_res->>'cashbookId')::uuid AND NOT (v_moi AND v_row.approval_status='UNAPPROVED' AND v_row.account_id IS NULL))
      OR (v_moi AND v_row.approval_status IS DISTINCT FROM 'UNAPPROVED' AND NOT v_pay)
$v3b$],
ARRAY[$v4a$      'force',v_force,'threshold',v_threshold,'fee',v_fee,'commitment',v_commitment,'remaining',v_remaining,'dups',v_dups));
$v4a$,
$v4b$      'force',v_force,'threshold',v_threshold,'fee',v_fee,'commitment',v_commitment,'remaining',v_remaining,'dups',v_dups)
      ||CASE WHEN v_moi THEN jsonb_build_object('willPay',v_pay,'unpaid',v_unpaid) ELSE '{}'::jsonb END
      -- Phiếu chi ngay lúc lập: cảnh báo vượt mức mà lõi Chi vừa ghi (không vào basis: lượt xem trước chưa có).
      ||CASE WHEN v_moi AND v_row.posting_status='POSTED' THEN jsonb_build_object('warnings',COALESCE(public.thu_chi_thao_tac_v1(ARRAY[v_row.id])#>'{0,warnings}','[]'::jsonb)) ELSE '{}'::jsonb END);
$v4b$],
ARRAY[$v5a$    -- basis: sự thật mà người dùng sẽ thấy (đã giải, tiền, trạng thái + lý do sinh, phiếu trùng, cam kết còn lại) — không gồm mã/ID phiếu mới.
    v_basis:=v_basis||jsonb_build_array(jsonb_build_array(v_res,v_amount,v_item->>'content',v_item->>'payee',v_row.approval_status,v_row.posting_status,
      v_reason,(SELECT$v5a$,
$v5b$    -- basis: sự thật mà người dùng sẽ thấy (đã giải, tiền, trạng thái + lý do sinh, phiếu trùng, cam kết còn lại) — không gồm mã/ID phiếu mới.
    -- BẬT: lượt xem trước chưa có tệp ảnh trong kho nên trạng thái lúc chạy thử không phải trạng thái lúc ghi; thay bằng điều đã báo người dùng.
    v_basis:=v_basis||jsonb_build_array(jsonb_build_array(v_res,v_amount,v_item->>'content',v_item->>'payee',
      CASE WHEN v_moi THEN 'MOT_DUONG' ELSE v_row.approval_status::text END,CASE WHEN v_moi THEN v_pay::text ELSE v_row.posting_status::text END,
      CASE WHEN v_moi THEN concat_ws('|',jsonb_array_length(v_refs)::text,v_unpaid) ELSE v_reason END,(SELECT$v5b$],
ARRAY[$v6a$    v_reason:=NULL; v_reason_used:=false;
$v6a$,
$v6b$    -- Vì sao phiếu nằm ở «Chưa chi» (NULL = sẽ chi ngay).
    v_unpaid:=CASE WHEN v_moi THEN NULLIF(concat_ws('; ',CASE WHEN jsonb_array_length(v_refs)=0 THEN 'thiếu ảnh chứng từ' END,
      CASE WHEN v_res->>'cashbookId' IS NULL THEN 'anh/chị không giữ sổ quỹ nào' WHEN NOT v_held THEN 'anh/chị không giữ sổ '||COALESCE(v_res->>'cashbookName','này') END,
      CASE WHEN (v_res->>'voucherDate')::date>(now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date THEN 'ngày phiếu ở tương lai' END),'') END;
    v_reason:=NULL; v_reason_used:=false;
$v6b$]
    ]),
    -- BẬT: lập phiếu nói đúng Đã chi / Chưa chi, «duyệt» thành «Chi», huỷ đi cửa Huỷ chung, sửa phiếu không gắn sổ.
    ('app_private.hermes_expense_write_step_v1(jsonb,text,text,uuid,jsonb,jsonb,text,jsonb)', '74a10c35f041dd52197b579d54a8f8aa', '9168e9d24b4106dbc66a6fed1d78519a', ARRAY[
ARRAY[$v0a$v_sug jsonb; v_lock jsonb;
BEGIN
$v0a$,
$v0b$v_sug jsonb; v_lock jsonb;
  v_moi boolean:=false; v_refs jsonb:='[]'::jsonb; v_photo_n int:=0; v_books jsonb; v_picked jsonb; v_book uuid; v_urls jsonb; v_pay jsonb; v_lock_items jsonb;
  v_luu_y text;
BEGIN
$v0b$],
ARRAY[$v1a$  v_org:=(ctx->>'organizationId')::uuid;
$v1a$,
$v1b$  v_org:=(ctx->>'organizationId')::uuid;
  -- 25/12/2026, một đường thu chi. v_refs = đường dẫn ảnh tin nhắn do bước ảnh (hermes_expense_create_photos_step_v1) đã kiểm và truyền qua
  -- p_resolution; vỏ RPC chỉ đưa vào đó kết quả của lõi giải nên người gọi không tự đặt được.
  v_moi:=COALESCE(app_private.thu_chi_mot_duong_v1(v_org),false);
  IF v_moi THEN v_refs:=COALESCE(p_resolution->'attachments','[]'::jsonb); v_photo_n:=jsonb_array_length(v_refs); END IF;
$v1b$],
ARRAY[$v2a$    PERFORM 1 FROM public.accounts a WHERE a.id IN (SELECT ie.account_id FROM public.income_expenses ie
$v2a$,
$v2b$    -- 25/12/2026, một đường thu chi (BẬT): «duyệt» thành «CHI». Phiếu chi chỉ còn Chưa chi / Đã chi, nên một lần đồng ý là tiền ra khỏi sổ, qua
    -- lõi chung với trang Thu chi. Sổ: sổ người dùng nêu; không nêu thì sổ thật DUY NHẤT họ đang giữ; nhiều sổ thì hỏi, không đoán. Ảnh: ảnh của tin
    -- nhắn, không có thì ảnh sẵn trên phiếu. Không còn chốt ngưỡng tự duyệt: vượt mức vẫn chi, lõi lo cảnh báo và báo chủ. Lượt xem trước chạy thử
    -- đúng lõi đó trong khối con rồi lùi.
    IF v_moi THEN
      -- "Chỉ duyệt" không còn nghĩa: phiếu hoặc đã chi, hoặc chưa.
      IF p_params->'post'='false'::jsonb THEN RETURN jsonb_build_object('kind','rejected','reason','invalid_params'); END IF;
      IF p_phase='apply' AND (p_expected_basis IS DISTINCT FROM md5(v_resolved::text) OR v_resolved->>'cashbookId' IS NULL
          OR EXISTS(SELECT 1 FROM jsonb_array_elements(v_resolved->'vouchers') x WHERE x->>'plan' IS NULL OR x->>'plan' NOT IN ('pay','skip'))) THEN
        RETURN jsonb_build_object('kind','rejected','reason','state_changed'); END IF;
      SELECT COALESCE(jsonb_agg(jsonb_build_object('id',a.id,'name',a.name) ORDER BY a.name,a.id),'[]'::jsonb) INTO v_books
        FROM public.list_cashbooks_for_expense_v2() c JOIN public.accounts a ON a.id=c.id
        WHERE a.organization_id=v_org AND a.deleted_at IS NULL AND NOT COALESCE(a.is_virtual,false) AND (p_phase<>'apply' OR a.id::text=v_resolved->>'cashbookId');
      IF jsonb_array_length(v_books)=0 THEN RETURN jsonb_build_object('kind','rejected','reason','cashbook_not_held'); END IF;
      v_picked:=v_books;
      v_hint:=NULLIF(public.hermes_name_fold_v1(p_params->>'cashbook'),'');
      IF p_phase<>'apply' AND v_hint IS NOT NULL THEN
        SELECT COALESCE(jsonb_agg(b.v ORDER BY b.n) FILTER (WHERE public.hermes_name_fold_v1(b.v->>'name')=v_hint),
            jsonb_agg(b.v ORDER BY b.n) FILTER (WHERE char_length(v_hint)>=2 AND strpos(public.hermes_name_fold_v1(b.v->>'name'),v_hint)>0),'[]'::jsonb)
          INTO v_picked FROM jsonb_array_elements(v_books) WITH ORDINALITY b(v,n);
      END IF;
      IF jsonb_array_length(v_picked)<>1 THEN
        v_out:=CASE WHEN jsonb_array_length(v_picked)=0 THEN v_books ELSE v_picked END;
        RETURN jsonb_build_object('kind','needs_input','reason','name_unresolved','field','cashbook','wanted',COALESCE(left(btrim(p_params->>'cashbook'),200),''),
          'why',CASE WHEN v_hint IS NULL THEN 'unspecified' WHEN jsonb_array_length(v_picked)=0 THEN 'not_visible' ELSE 'ambiguous' END,
          'candidates',(SELECT jsonb_agg(jsonb_build_object('name',left(b.v->>'name',120)) ORDER BY b.n) FROM jsonb_array_elements(v_out) WITH ORDINALITY b(v,n) WHERE b.n<=8),
          'more',jsonb_array_length(v_out)>8);
      END IF;
      v_book:=(v_picked#>>'{0,id}')::uuid; v_cashbook_name:=v_picked#>>'{0,name}';
      -- Lõi khoá sổ FOR UPDATE sau khi guard đã giữ công ty; khoá trước, NOWAIT (55P03 ⇒ state_changed), như các dòng khác của nhánh này.
      PERFORM 1 FROM public.accounts a WHERE a.id=v_book FOR UPDATE NOWAIT;
      v_plans:='[]'::jsonb; v_results:='[]'::jsonb; v_done:=0; v_n_skip:=0; v_sum_post:=0; i:=0;
      BEGIN
        IF p_phase='apply' THEN
          v_begin:=app_private.hermes_action_receipt_begin_v1(p_binding,p_action,p_request_id,jsonb_build_object('params',p_params,'resolved',v_resolved));
          IF v_begin->>'state'='replay' THEN RETURN v_begin->'result'; END IF;
          IF v_begin->>'state'='conflict' THEN RETURN jsonb_build_object('kind','rejected','reason','request_conflict'); END IF;
          IF v_begin->>'state' IS DISTINCT FROM 'new' THEN RAISE EXCEPTION 'hermes_action_outcome_unknown' USING ERRCODE='PT409'; END IF;
        END IF;
        FOR v_res IN SELECT value FROM jsonb_array_elements(v_resolved->'vouchers') LOOP
          i:=i+1; v_why:=NULL; v_err_state:=NULL; v_err_msg:=NULL; v_pay:=NULL;
          SELECT * INTO v_voucher FROM public.income_expenses ie WHERE ie.id=(v_res->>'voucherId')::uuid;
          v_count:=jsonb_array_length(CASE WHEN jsonb_typeof(v_voucher.attachments)='array' THEN v_voucher.attachments ELSE '[]'::jsonb END);
          IF p_phase='apply' AND v_res->>'plan'='skip' THEN v_why:=COALESCE(v_res->>'skip','crm_refused');
          ELSE
            v_why:=app_private.hermes_expense_manual_v1(v_voucher.id);
            -- Chi được: phiếu qua sổ quỹ, chưa huỷ, chưa nằm trong sổ (chờ duyệt cũ, đã duyệt chưa chi, đã hoàn tác).
            IF v_why IS NULL AND (COALESCE(v_voucher.posting_mode,'CASHBOOK')<>'CASHBOOK' OR v_voucher.approval_status NOT IN ('UNAPPROVED','APPROVED')
                OR COALESCE(v_voucher.posting_status,CASE WHEN v_voucher.approval_status='APPROVED' THEN 'POSTED' ELSE 'UNPOSTED' END)='POSTED') THEN v_why:='not_pending'; END IF;
            IF v_why IS NULL AND p_phase='apply' AND (v_voucher.approval_version IS DISTINCT FROM (v_res->>'approvalVersion')::bigint
                OR v_voucher.posting_version IS DISTINCT FROM (v_res->>'postingVersion')::bigint) THEN v_why:='state_changed'; END IF;
            IF v_why IS NULL THEN
              BEGIN
                -- Phiếu chỉ có ảnh ở phần bổ sung (gắn ảnh cho nhiều phiếu qua Zalo) thì đưa các ảnh đó lên phiếu làm chứng từ.
                v_urls:=v_refs;
                IF v_photo_n=0 AND v_count=0 THEN
                  SELECT COALESCE(jsonb_agg(x.u ORDER BY x.luc,x.u),'[]'::jsonb) INTO v_urls FROM (SELECT u.value u,min(s.created_at) luc
                    FROM public.income_expense_supplements s CROSS JOIN LATERAL jsonb_array_elements_text(s.attachments) u(value)
                    WHERE s.income_expense_id=v_voucher.id AND s.organization_id=v_org AND jsonb_typeof(s.attachments)='array' GROUP BY 1 ORDER BY 2,1 LIMIT 20) x;
                  v_count:=jsonb_array_length(v_urls);
                END IF;
                v_pay:=app_private.thu_chi_chi_loi_v1(jsonb_build_object('voucherId',v_voucher.id,'cashbookId',v_book,'postedOn',v_today,'evidenceIds','[]'::jsonb,
                    'attachmentUrls',v_urls,'expectedApprovalVersion',v_voucher.approval_version,'expectedPostingVersion',v_voucher.posting_version,
                    'idempotencyKey',CASE WHEN p_phase='apply' THEN 'hermes-approve:' ELSE 'hermes-approve-dry:' END||p_request_id::text||':'||i),'thu_chi.chi.v1');
                -- Không tin mỗi câu trả lời: phiếu phải đã chi từ đúng sổ và mang đủ ảnh của tin nhắn.
                IF v_pay->>'postingStatus' IS DISTINCT FROM 'POSTED' OR NOT EXISTS(SELECT 1 FROM public.income_expenses ie WHERE ie.id=v_voucher.id
                    AND ie.approval_status='APPROVED' AND ie.posting_status='POSTED' AND ie.account_id=v_book AND COALESCE(ie.attachments,'[]'::jsonb) @> v_refs) THEN
                  RAISE EXCEPTION 'hermes_expense_pay_mismatch' USING ERRCODE='PT409'; END IF;
                IF p_phase<>'apply' THEN RAISE EXCEPTION 'hermes_expense_dry_run' USING ERRCODE='HD001'; END IF;
              EXCEPTION
                WHEN SQLSTATE 'HD001' THEN NULL;
                WHEN OTHERS THEN
                  IF SQLSTATE IN ('40P01','55P03') OR (p_phase<>'apply' AND SQLSTATE IN ('40001','PT409')) THEN RAISE; END IF;
                  GET STACKED DIAGNOSTICS v_err_state=RETURNED_SQLSTATE,v_err_msg=MESSAGE_TEXT,v_constraint=CONSTRAINT_NAME;
                  v_why:=app_private.hermes_expense_reason_v1(v_err_state,v_err_msg,NULLIF(v_constraint,''));
                  -- Xem trước kèm ảnh tin nhắn: tệp chỉ được tải lên ở lượt ghi nên lần chạy thử dừng đúng ở chỗ thiếu ảnh, mọi điều trước đó đã qua.
                  IF p_phase<>'apply' AND v_photo_n>0 AND v_why='evidence_required' THEN v_why:=NULL; END IF;
              END;
            END IF;
            IF v_why IS NOT NULL AND v_why<>'state_changed' AND v_final IS NULL THEN
              v_final:=v_why; v_final_item:=i; v_final_state:=v_err_state; v_final_msg:=v_err_msg; END IF;
          END IF;
          IF v_why IS NULL THEN v_done:=v_done+1; v_sum_post:=v_sum_post+v_voucher.total_amount; ELSE v_n_skip:=v_n_skip+1; END IF;
          v_note:=CASE v_why WHEN 'not_pending' THEN CASE WHEN v_voucher.approval_status='CANCELLED' THEN 'phiếu đã huỷ'
              WHEN COALESCE(v_voucher.posting_mode,'CASHBOOK')<>'CASHBOOK' THEN 'phiếu ghi nhận nội bộ, không có tiền ra khỏi sổ quỹ' ELSE 'phiếu đã chi rồi' END
            WHEN 'system_voucher' THEN 'phiếu hệ thống / phiếu tự lập định kỳ — chi ở trang Thu chi' WHEN 'web_only' THEN 'phiếu THU — xử lý trên web'
            WHEN 'evidence_required' THEN 'thiếu ảnh chứng từ — gửi kèm ảnh rồi chi lại' WHEN 'cashbook_not_held' THEN 'anh/chị không giữ sổ '||v_cashbook_name
            WHEN 'not_allowed' THEN 'anh/chị không có quyền với phiếu này' WHEN 'period_locked' THEN 'kỳ của sổ quỹ đã chốt' WHEN 'not_found' THEN 'không thấy phiếu'
            WHEN 'state_changed' THEN 'phiếu vừa đổi' ELSE 'CRM từ chối — kiểm trên web' END;
          -- Vượt mức vẫn chi, nhưng người chi phải được báo (lõi tự báo chủ công ty).
          v_luu_y:=CASE WHEN v_why IS NULL AND jsonb_typeof(v_pay->'warnings')='array' THEN (SELECT left(regexp_replace(string_agg(w.v->>'text',' ' ORDER BY w.n),'[[:cntrl:]]+',' ','g'),200)
            FROM jsonb_array_elements(v_pay->'warnings') WITH ORDINALITY w(v,n)) END;
          -- Ảnh còn ở tin nhắn nên lần chạy thử dừng trước chỗ lõi xét mức: tự nhắc theo cùng ngưỡng.
          IF p_phase<>'apply' AND v_why IS NULL AND v_pay IS NULL THEN
            SELECT 'từ mức '||app_private.hermes_vnd_text_v1(c.threshold)||' trở lên — vẫn chi, kiểm lại số tiền trước khi đồng ý' INTO v_luu_y
              FROM app_private.ie_auto_approve_config c WHERE c.organization_id=v_org AND v_voucher.total_amount>=c.threshold; END IF;
          IF p_phase='apply' THEN
            v_results:=v_results||jsonb_build_array(jsonb_strip_nulls(jsonb_build_object('code',v_voucher.code,
              'outcome',CASE WHEN v_why IS NULL THEN 'paid' WHEN v_why='state_changed' THEN 'state_changed' ELSE 'rejected' END,
              'reason',CASE WHEN v_why<>'state_changed' THEN v_why END,
              'statusText',CASE WHEN v_why IS NULL THEN 'Đã chi từ sổ '||v_cashbook_name||COALESCE('; lưu ý: '||v_luu_y,'')
                WHEN v_why='state_changed' THEN 'Phiếu vừa đổi sau bản xem trước — xem trước lại' ELSE 'Không chi: '||v_note END)));
          ELSE
            v_plans:=v_plans||jsonb_build_array(jsonb_strip_nulls(jsonb_build_object('voucherId',v_voucher.id,'voucherCode',v_voucher.code,'buildingId',v_voucher.building_id,
              'approvalVersion',v_voucher.approval_version,'postingVersion',v_voucher.posting_version,'plan',CASE WHEN v_why IS NULL THEN 'pay' ELSE 'skip' END,'skip',v_why)));
            v_items:=v_items||jsonb_build_array(jsonb_strip_nulls(jsonb_build_object('stt',i,'code',v_voucher.code,'content',v_voucher.name,
              'building',(SELECT b.name FROM public.buildings b WHERE b.id=v_voucher.building_id),
              'category',(SELECT t.name FROM public.income_expense_items it JOIN public.income_expense_types t ON t.id=it.income_expense_type_id
                WHERE it.income_expense_id=v_voucher.id ORDER BY it.created_at,it.id LIMIT 1),
              'amount',app_private.hermes_vnd_text_v1(v_voucher.total_amount),'maker',v_voucher.creator_name,
              'ageDays',v_today-(v_voucher.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date,'attachments',v_count,
              'plan',CASE WHEN v_why IS NULL THEN format('CHI %s từ sổ %s',app_private.hermes_vnd_text_v1(v_voucher.total_amount),v_cashbook_name) ELSE 'không chi: '||v_note END)));
            IF v_luu_y IS NOT NULL THEN v_warnings:=v_warnings||to_jsonb(v_voucher.code||': '||v_luu_y); END IF;
          END IF;
        END LOOP;
        IF p_phase='apply' THEN
          IF v_done=0 AND v_final IS NULL THEN RAISE EXCEPTION 'hermes_expense_state_changed' USING ERRCODE='HS001'; END IF;
          IF v_done=0 THEN
            RETURN app_private.hermes_action_receipt_finish_v1(p_binding,p_action,p_request_id,
              jsonb_strip_nulls(jsonb_build_object('kind','rejected','reason',v_final,'item',CASE WHEN i>1 THEN v_final_item END)),v_final_state,v_final_msg);
          END IF;
          v_outcome:=jsonb_build_object('kind','applied',
            'link',CASE WHEN i=1 THEN '/income-expense/voucher/'||(v_resolved#>>'{vouchers,0,voucherId}') ELSE '/income-expense' END,
            'result',jsonb_build_object('items',v_results,'cashbook',v_cashbook_name,'totalPosted',v_sum_post,'totalPostedText',app_private.hermes_vnd_text_v1(v_sum_post)));
          RETURN app_private.hermes_action_receipt_finish_v1(p_binding,p_action,p_request_id,v_outcome);
        END IF;
      EXCEPTION
        WHEN SQLSTATE 'HS001' THEN RETURN jsonb_build_object('kind','rejected','reason','state_changed');
      END;
      -- Xem trước: không phiếu nào chi được ⇒ từ chối với lý do của phiếu đầu tiên (lô từ hai phiếu nói phiếu số mấy).
      IF v_done=0 THEN RETURN jsonb_strip_nulls(jsonb_build_object('kind','rejected','reason',v_final,'item',CASE WHEN i>1 THEN v_final_item END)); END IF;
      IF v_n_skip>0 THEN v_warnings:=v_warnings||to_jsonb(format('%s phiếu không chi được — xem cột plan của từng phiếu',v_n_skip)); END IF;
      v_resolved:=jsonb_build_object('vouchers',v_plans,'cashbookId',v_book,'cashbookName',v_cashbook_name);
      RETURN jsonb_build_object('kind','preview','basis',md5(v_resolved::text),'resolved',v_resolved,'confirm','required','warnings',v_warnings,
        'preview',jsonb_build_object('summary',format('CHI %s phiếu từ sổ %s, tổng %s%s%s.',v_done,v_cashbook_name,app_private.hermes_vnd_text_v1(v_sum_post),
            CASE WHEN v_photo_n>0 THEN format('; kèm %s ảnh',v_photo_n) ELSE '' END,CASE WHEN v_n_skip>0 THEN format('; không chi %s phiếu',v_n_skip) ELSE '' END),
          'cashbook',v_cashbook_name,'items',v_items));
    END IF;
    PERFORM 1 FROM public.accounts a WHERE a.id IN (SELECT ie.account_id FROM public.income_expenses ie
$v2b$],
ARRAY[$v3a$        'account_id',v_resolved->>'cashbookId','building_id',CASE WHEN v_moved THEN v_resolved->>'newBuildingId' END));
$v3a$,
$v3b$        -- BẬT: phiếu chưa chi để trống sổ tới lúc chi ⇒ sửa phiếu không gắn sổ.
        'account_id',CASE WHEN NOT v_moi THEN v_resolved->>'cashbookId' END,'building_id',CASE WHEN v_moved THEN v_resolved->>'newBuildingId' END));
$v3b$],
ARRAY[$v4a$COALESCE((SELECT a.name FROM public.accounts a WHERE a.id=v_voucher.account_id),'(chưa chọn)'),v_resolved->>'cashbookName'),
$v4a$,
$v4b$COALESCE((SELECT a.name FROM public.accounts a WHERE a.id=v_voucher.account_id),'(chưa chọn)'),CASE WHEN NOT v_moi THEN v_resolved->>'cashbookName' END),
$v4b$],
ARRAY[$v5a$        SELECT format('Sửa phiếu %s (chờ duyệt): %s.',v_voucher.code,string_agg($v5a$,
$v5b$        IF v_moi AND v_resolved ? 'cashbookId' THEN v_warnings:=v_warnings||to_jsonb('Phiếu chưa chi không gắn sổ quỹ: nêu sổ khi chi phiếu'::text); END IF;
        SELECT format('Sửa phiếu %s (%s): %s.',v_voucher.code,CASE WHEN v_moi THEN 'chưa chi' ELSE 'chờ duyệt' END,string_agg($v5b$],
ARRAY[$v6a$            'willBe','Sau khi sửa phiếu vẫn CHỜ DUYỆT; lần sửa ghi vào lịch sử phiếu')));
$v6a$,
$v6b$            'willBe',CASE WHEN v_moi THEN 'Sau khi sửa phiếu vẫn CHƯA CHI; lần sửa ghi vào lịch sử phiếu' ELSE 'Sau khi sửa phiếu vẫn CHỜ DUYỆT; lần sửa ghi vào lịch sử phiếu' END)));
$v6b$],
ARRAY[$v7a$'statusText','Đã sửa; phiếu vẫn chờ duyệt'));
$v7a$,
$v7b$'statusText',CASE WHEN v_moi THEN 'Đã sửa; phiếu vẫn chưa chi' ELSE 'Đã sửa; phiếu vẫn chờ duyệt' END));
$v7b$],
ARRAY[$v8a$      BEGIN
        v_out:=public.cancel_income_expense_flex_v1(v_voucher.id,p_params->>'reason',v_voucher.approval_version,v_voucher.posting_version);
$v8a$,
$v8b$      BEGIN
        IF v_moi THEN
          -- 25/12/2026 (BẬT): cửa Huỷ chung với trang Thu chi. Gửi yêu cầu chờ bên kia đồng ý (pending) chưa phải là đã huỷ.
          v_out:=public.thu_chi_huy_v1(jsonb_build_object('voucherId',v_voucher.id,'reason',p_params->>'reason','idempotencyKey','hermes-cancel-dry:'||p_request_id::text,
            'expectedApprovalVersion',v_voucher.approval_version,'expectedPostingVersion',v_voucher.posting_version));
          v_out:=v_out||jsonb_build_object('changed',COALESCE((v_out->>'changed')::boolean,false) AND NOT COALESCE((v_out->>'pending')::boolean,false),
            'cancellation_kind',COALESCE((SELECT ie.cancellation_kind FROM public.income_expenses ie WHERE ie.id=v_voucher.id),
              CASE WHEN v_voucher.posting_status='POSTED' THEN 'CANCELLED_AFTER_POSTING' ELSE 'CANCELLED_UNPOSTED' END));
        ELSE
          v_out:=public.cancel_income_expense_flex_v1(v_voucher.id,p_params->>'reason',v_voucher.approval_version,v_voucher.posting_version);
        END IF;
$v8b$],
ARRAY[$v9a$      IF NOT COALESCE((v_out->>'changed')::boolean,false) THEN RETURN jsonb_build_object('kind','rejected','reason','not_pending'); END IF;
      -- "Đã vào sổ" theo kết cục THẬT$v9a$,
$v9b$      -- BẬT: cửa Huỷ chỉ gửi được yêu cầu, còn chờ bên kia đồng ý ⇒ việc này làm trên web.
      IF NOT COALESCE((v_out->>'changed')::boolean,false) THEN
        RETURN jsonb_build_object('kind','rejected','reason',CASE WHEN COALESCE((v_out->>'pending')::boolean,false) THEN 'web_only' ELSE 'not_pending' END); END IF;
      -- "Đã vào sổ" theo kết cục THẬT$v9b$],
ARRAY[$v10a$      RETURN jsonb_build_object('kind','preview','basis',v_basis,'resolved',v_resolved,'confirm','required','warnings',v_warnings,
        'preview',jsonb_strip_nulls(jsonb_build_object(
          'summary',format('Huỷ phiếu$v10a$,
$v10b$      IF v_moi THEN
        -- Việc phụ của cửa Huỷ (hồ sơ gốc đổi theo, phiếu huỷ theo) nói trước khi người dùng đồng ý; câu trả tiền về sổ đã có ở willBe thì bỏ.
        SELECT v_warnings||COALESCE(jsonb_agg(left(regexp_replace(x.c,'[[:cntrl:]]+',' ','g'),300) ORDER BY x.n) FILTER (WHERE btrim(x.c)<>''
          AND x.c IS DISTINCT FROM format('Trả lại %s vào sổ «%s».',app_private.hermes_vnd_text_v1(v_voucher.total_amount),v_cashbook_name)),'[]'::jsonb) INTO v_warnings FROM (
          SELECT e.v c,e.n FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(v_out->'effects')='array' THEN v_out->'effects' ELSE '[]'::jsonb END) WITH ORDINALITY e(v,n) WHERE e.n<=6
          UNION ALL SELECT 'Huỷ theo phiếu '||string_agg(a.v->>'code',', '),7 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(v_out->'alsoCancelled')='array' THEN v_out->'alsoCancelled' ELSE '[]'::jsonb END) a(v)
            HAVING count(*)>0) x;
      END IF;
      RETURN jsonb_build_object('kind','preview','basis',v_basis,'resolved',v_resolved,'confirm','required','warnings',v_warnings,
        'preview',jsonb_strip_nulls(jsonb_build_object(
          'summary',format('Huỷ phiếu$v10b$],
ARRAY[$v11a$          'willBe',CASE WHEN v_posted THEN format('ĐÃ VÀO SỔ$v11a$,
$v11b$          'willBe',CASE WHEN v_moi AND v_posted THEN format('ĐÃ CHI từ sổ %s ⇒ huỷ sẽ trả lại %s vào sổ đó, KHÔNG khôi phục được',
              COALESCE(v_cashbook_name,'quỹ'),app_private.hermes_vnd_text_v1(v_voucher.total_amount))
            WHEN v_moi THEN 'CHƯA CHI ⇒ phiếu chuyển sang Đã huỷ, sổ quỹ không đổi'
            WHEN v_posted THEN format('ĐÃ VÀO SỔ$v11b$],
ARRAY[$v12a$      IF p_expected_basis IS DISTINCT FROM v_basis THEN RAISE EXCEPTION 'hermes_expense_state_changed' USING ERRCODE='HS001'; END IF;
      v_out:=public.cancel_income_expense_flex_v1(v_voucher.id,p_params->>'reason',v_voucher.approval_version,v_voucher.posting_version);
$v12a$,
$v12b$      IF p_expected_basis IS DISTINCT FROM v_basis THEN RAISE EXCEPTION 'hermes_expense_state_changed' USING ERRCODE='HS001'; END IF;
      IF v_moi THEN
        -- 25/12/2026 (BẬT): cửa Huỷ chung với trang Thu chi. Gửi yêu cầu chờ bên kia đồng ý (pending) chưa phải là đã huỷ.
        v_out:=public.thu_chi_huy_v1(jsonb_build_object('voucherId',v_voucher.id,'reason',p_params->>'reason','idempotencyKey','hermes-cancel:'||p_request_id::text,
          'expectedApprovalVersion',v_voucher.approval_version,'expectedPostingVersion',v_voucher.posting_version));
        v_out:=v_out||jsonb_build_object('changed',COALESCE((v_out->>'changed')::boolean,false) AND NOT COALESCE((v_out->>'pending')::boolean,false),
          'cancellation_kind',COALESCE((SELECT ie.cancellation_kind FROM public.income_expenses ie WHERE ie.id=v_voucher.id),
            CASE WHEN v_voucher.posting_status='POSTED' THEN 'CANCELLED_AFTER_POSTING' ELSE 'CANCELLED_UNPOSTED' END));
      ELSE
        v_out:=public.cancel_income_expense_flex_v1(v_voucher.id,p_params->>'reason',v_voucher.approval_version,v_voucher.posting_version);
      END IF;
$v12b$],
ARRAY[$v13a$        'statusText',CASE WHEN v_out->>'cancellation_kind'='CANCELLED_AFTER_POSTING' THEN$v13a$,
$v13b$        'statusText',CASE WHEN v_moi AND v_out->>'cancellation_kind'='CANCELLED_AFTER_POSTING' THEN 'Đã huỷ; tiền trả lại sổ '||COALESCE(v_cashbook_name,'quỹ')
          WHEN v_moi THEN 'Đã huỷ (phiếu chưa chi nên sổ quỹ không đổi)' WHEN v_out->>'cancellation_kind'='CANCELLED_AFTER_POSTING' THEN$v13b$],
ARRAY[$v14a$      IF (v_res->>'voucherDate')::date<v_today-7 THEN
$v14a$,
$v14b$      -- BẬT: ngưỡng không còn chặn; người lập được nhắc trước khi đồng ý (lần chi ghi cảnh báo và báo chủ công ty).
      IF v_moi AND (f->>'willPay')::boolean AND (f->>'threshold') IS NOT NULL AND (v_item->>'amount')::numeric>=(f->>'threshold')::numeric THEN
        v_warnings:=v_warnings||to_jsonb(format('Khoản %s: từ mức %s trở lên — vẫn chi ngay, kiểm lại số tiền trước khi đồng ý',i,app_private.hermes_vnd_text_v1((f->>'threshold')::numeric))); END IF;
      IF (v_res->>'voucherDate')::date<v_today-7 THEN
$v14b$],
ARRAY[$v15a$      OR v_res->>'cashbookId' IS NULL OR v_res->>'voucherDate' IS NULL OR v_res->>'periodStart' IS NULL OR v_res->>'periodEnd' IS NULL THEN
$v15a$,
$v15b$      OR (v_res->>'cashbookId' IS NULL AND NOT v_moi) OR v_res->>'voucherDate' IS NULL OR v_res->>'periodStart' IS NULL OR v_res->>'periodEnd' IS NULL THEN
$v15b$],
ARRAY[$v16a$    IF NOT app_private.hermes_expense_cashbook_ok_v1(v_org,auth.uid(),(v_res->>'cashbookId')::uuid) THEN
$v16a$,
$v16b$    -- BẬT: không giữ sổ thì phiếu lưu ở «Chưa chi», không từ chối.
    IF NOT v_moi AND NOT app_private.hermes_expense_cashbook_ok_v1(v_org,auth.uid(),(v_res->>'cashbookId')::uuid) THEN
$v16b$],
ARRAY[$v17a$  -- Lượt 8: create_income_expense_v1 khoá FOR SHARE phòng và sổ của từng khoản sau khi guard đã giữ công ty; nhiều hàm web khoá ghi sổ /
$v17a$,
$v17b$  -- BẬT: khoản chỉ lưu «Chưa chi» không đụng sổ nào nên sổ đã chốt không được chặn nó; chỉ khoản sẽ chi ngay mới xét khoá sổ, và lõi Chi khoá
  -- dòng sổ đó FOR UPDATE nên khoá trước đúng mode, NOWAIT.
  v_lock_items:=v_resolved->'items';
  IF v_moi THEN
    SELECT jsonb_agg(CASE WHEN v_photo_n>0 AND EXISTS(SELECT 1 FROM public.list_cashbooks_for_expense_v2() c WHERE c.id::text=x.v->>'cashbookId') THEN x.v ELSE x.v-'cashbookId' END ORDER BY x.n)
      INTO v_lock_items FROM jsonb_array_elements(v_resolved->'items') WITH ORDINALITY x(v,n);
    PERFORM 1 FROM public.accounts a WHERE a.id IN (SELECT (x->>'cashbookId')::uuid FROM jsonb_array_elements(v_lock_items) x) ORDER BY a.id FOR UPDATE NOWAIT;
  END IF;
  -- Lượt 8: create_income_expense_v1 khoá FOR SHARE phòng và sổ của từng khoản sau khi guard đã giữ công ty; nhiều hàm web khoá ghi sổ /
$v17b$],
ARRAY[$v18a$    v_lock:=app_private.hermes_expense_lock_facts_v1(v_resolved->'items',NULL,'item',false);
$v18a$,
$v18b$    v_lock:=app_private.hermes_expense_lock_facts_v1(v_lock_items,NULL,'item',false);
$v18b$],
ARRAY[$v19a$      v_run:=app_private.hermes_expense_create_run_v1(v_org,p_params,v_resolved,'hermes-dry:'||p_request_id::text);
$v19a$,
$v19b$      v_run:=app_private.hermes_expense_create_run_v1(v_org,p_params,v_resolved||jsonb_build_object('attachments',v_refs),'hermes-dry:'||p_request_id::text);
$v19b$],
ARRAY[$v20a$        IF app_private.hermes_expense_reason_v1(SQLSTATE,SQLERRM,NULLIF(v_constraint,''))='period_locked' THEN
          v_lock:=app_private.hermes_expense_lock_facts_v1(v_resolved->'items',$v20a$,
$v20b$        IF app_private.hermes_expense_reason_v1(SQLSTATE,SQLERRM,NULLIF(v_constraint,''))='period_locked' THEN
          v_lock:=app_private.hermes_expense_lock_facts_v1(v_lock_items,$v20b$],
ARRAY[$v21a$        ELSE 'CHỜ DUYỆT: '||v_why||'; muốn chi được thì thêm ảnh chứng từ ở trang phiếu' END;
$v21a$,
$v21b$        ELSE 'CHỜ DUYỆT: '||v_why||'; muốn chi được thì thêm ảnh chứng từ ở trang phiếu' END;
      -- BẬT: chỉ hai kết cục, nói đúng điều sẽ xảy ra và vì sao phiếu còn «Chưa chi».
      IF v_moi THEN v_will:=CASE WHEN (f->>'willPay')::boolean THEN 'CHI NGAY khi ghi — trừ sổ '||COALESCE(v_res->>'cashbookName','quỹ')
        ELSE 'LƯU, CHƯA CHI (sổ quỹ không đổi): '||COALESCE(f->>'unpaid','chi sau') END; END IF;
$v21b$],
ARRAY[$v22a$        'cashbook',v_res->>'cashbookName','willBe',v_will,'commitment',v_commit)));
$v22a$,
$v22b$        'cashbook',CASE WHEN NOT v_moi OR (f->>'willPay')::boolean THEN v_res->>'cashbookName' END,'willBe',v_will,'commitment',v_commit)));
$v22b$],
ARRAY[$v23a$        'items',v_items,'note','Chưa nhận ảnh qua Zalo: sau khi ghi, thêm ảnh ở trang phiếu.'));
$v23a$,
$v23b$        'items',v_items,'note',CASE WHEN v_moi THEN 'Có ảnh chứng từ và đang giữ sổ thì phiếu chi ngay khi ghi; thiếu một trong hai thì phiếu lưu ở Chưa chi, chi sau.'
          ELSE 'Chưa nhận ảnh qua Zalo: sau khi ghi, thêm ảnh ở trang phiếu.' END));
$v23b$],
ARRAY[$v24a$    v_run:=app_private.hermes_expense_create_run_v1(v_org,p_params,v_resolved,'hermes-expense:'||p_request_id::text);
$v24a$,
$v24b$    v_run:=app_private.hermes_expense_create_run_v1(v_org,p_params,v_resolved||jsonb_build_object('attachments',v_refs),'hermes-expense:'||p_request_id::text);
$v24b$],
ARRAY[$v25a$        'cashbook',v_res->>'cashbookName','voucherDate',v_res->>'voucherDate','approvalStatus',f->>'approvalStatus','postingStatus',f->>'postingStatus',
        'statusText',CASE WHEN$v25a$,
$v25b$        'cashbook',CASE WHEN NOT v_moi OR f->>'postingStatus'='POSTED' THEN v_res->>'cashbookName' END,'voucherDate',v_res->>'voucherDate','approvalStatus',f->>'approvalStatus','postingStatus',f->>'postingStatus',
        'statusText',CASE WHEN v_moi AND f->>'postingStatus'='POSTED' THEN 'Đã chi từ sổ '||COALESCE(v_res->>'cashbookName','quỹ')
            ||COALESCE('; lưu ý: '||(SELECT left(string_agg(w->>'text',' '),200) FROM jsonb_array_elements(CASE WHEN jsonb_typeof(f->'warnings')='array' THEN f->'warnings' ELSE '[]'::jsonb END) w),'')
          WHEN v_moi THEN 'Đã lưu, chưa chi: '||COALESCE(f->>'unpaid','chưa nhận được ảnh hoặc sổ quỹ lúc lập, bấm Chi ở trang Thu chi') WHEN$v25b$],
ARRAY[$v26a$      IF app_private.hermes_expense_reason_v1(SQLSTATE,SQLERRM,NULL)='period_locked' THEN
        v_lock:=app_private.hermes_expense_lock_facts_v1(v_resolved->'items',$v26a$,
$v26b$      IF app_private.hermes_expense_reason_v1(SQLSTATE,SQLERRM,NULL)='period_locked' THEN
        v_lock:=app_private.hermes_expense_lock_facts_v1(v_lock_items,$v26b$]
    ]),
    -- BẬT: ảnh đi cùng lúc lập phiếu thay vì gắn sau; «Chi» cũng nhận ảnh tin nhắn.
    ('app_private.hermes_expense_create_photos_step_v1(jsonb,text,text,uuid,jsonb,jsonb,text,uuid,jsonb)', '619a5596af9137c6530a1eff88df964c', 'c00d674c161747e3fdc9ef8bfac13ba3', ARRAY[
ARRAY[$v0a$wrote jsonb; err_constraint text; photo_digest text;
BEGIN
$v0a$,
$v0b$wrote jsonb; err_constraint text; photo_digest text;
  v_moi boolean:=false; staged jsonb:=p_resolution;
BEGIN
$v0b$],
ARRAY[$v1a$  IF p_action IS DISTINCT FROM 'expense.create' OR p_request_id IS NULL OR$v1a$,
$v1b$  IF p_action IS NULL OR p_action NOT IN ('expense.create','expense.approve') OR p_request_id IS NULL OR$v1b$],
ARRAY[$v2a$    OR (CASE WHEN jsonb_typeof(plain->'items')='array' THEN jsonb_array_length(plain->'items')<>1 ELSE true END)
$v2a$,
$v2b$    OR (p_action='expense.create' AND (CASE WHEN jsonb_typeof(plain->'items')='array' THEN jsonb_array_length(plain->'items')<>1 ELSE true END))
    OR (p_action='expense.approve' AND jsonb_typeof(plain->'voucherCodes') IS DISTINCT FROM 'array')
$v2b$],
ARRAY[$v3a$  org:=(app_private.hermes_action_guard_v1(p_binding,'expense.attach_photos')->>'organizationId')::uuid;
$v3a$,
$v3b$  org:=(app_private.hermes_action_guard_v1(p_binding,'expense.attach_photos')->>'organizationId')::uuid;
  -- 25/12/2026, một đường thu chi. TẮT: «duyệt» không nhận ảnh kèm, như trước.
  v_moi:=COALESCE(app_private.thu_chi_mot_duong_v1(org),false);
  IF p_action='expense.approve' AND NOT v_moi THEN RETURN jsonb_build_object('kind','rejected','reason','invalid_params'); END IF;
$v3b$],
ARRAY[$v4a$  IF p_phase='preview' THEN
    outcome:=app_private.hermes_expense_write_step_v1(p_binding,p_action,'preview',p_request_id,plain,NULL,NULL,p_resolution);
$v4a$,
$v4b$  IF p_phase='preview' THEN
    -- BẬT: bước ghi cần biết lượt này CÓ ảnh mới nói đúng «chi ngay» hay «chưa chi». Tệp chỉ được tải lên ở lượt ghi nên ở đây là đường dẫn giữ
    -- chỗ, chỉ dùng trong lần chạy thử rồi lùi.
    IF v_moi AND jsonb_typeof(p_resolution)='object' THEN
      SELECT p_resolution||jsonb_build_object('attachments',jsonb_agg(left(issuer,-8)||'/storage/v1/object/public/income-expense-attachments/'||actor::text
          ||'/hermes-'||p_request_id::text||'-'||p_request_id::text||'-'||(x->>'sha256')||CASE x->>'mime' WHEN 'image/jpeg' THEN '.jpg' WHEN 'image/png' THEN '.png' ELSE '.webp' END ORDER BY k))
        INTO staged FROM jsonb_array_elements(photos) WITH ORDINALITY e(x,k);
    END IF;
    outcome:=app_private.hermes_expense_write_step_v1(p_binding,p_action,'preview',p_request_id,plain,NULL,NULL,staged);
$v4b$],
ARRAY[$v5a$      'note',format('Kèm %s ảnh Zalo: ảnh gắn vào phiếu trong cùng lần ghi; không gắn được ảnh thì không lập phiếu nào.',n)));
$v5a$,
$v5b$      'note',CASE WHEN p_action='expense.approve' THEN format('Kèm %s ảnh Zalo: ảnh gắn vào từng phiếu làm chứng từ chi; không gắn được ảnh thì không chi.',n)
        ELSE format('Kèm %s ảnh Zalo: ảnh gắn vào phiếu trong cùng lần ghi; không gắn được ảnh thì không lập phiếu nào.',n) END));
$v5b$],
ARRAY[$v6a$plain,p_resolved,left(p_expected_basis,-65),NULL);
$v6a$,
$v6b$plain,p_resolved,left(p_expected_basis,-65),
      CASE WHEN v_moi THEN jsonb_build_object('attachments',refs) END);
$v6b$],
ARRAY[$v7a$      wrote:=public.annotate_income_expense_v1(voucher_id,refs,NULL,NULL,'APPEND','hermes-photo:'||p_request_id::text);
$v7a$,
$v7b$      -- BẬT: ảnh đã vào phiếu lúc lập (phiếu đã chi thì không dán thêm được nữa); chỉ còn kiểm phiếu mang đủ ảnh.
      IF v_moi THEN wrote:=jsonb_build_object('id',voucher_id);
      ELSE wrote:=public.annotate_income_expense_v1(voucher_id,refs,NULL,NULL,'APPEND','hermes-photo:'||p_request_id::text); END IF;
$v7b$],
ARRAY[$v8a$    IF i<1 OR i IS DISTINCT FROM jsonb_array_length(p_resolved->'items') THEN
$v8a$,
$v8b$    IF p_action='expense.create' AND (i<1 OR i IS DISTINCT FROM jsonb_array_length(p_resolved->'items')) THEN
$v8b$],
ARRAY[$v9a$    outcome:=jsonb_set(outcome,'{result}',(outcome->'result')||jsonb_build_object(
      'vouchers',(SELECT$v9a$,
$v9b$    outcome:=jsonb_set(outcome,'{result}',(outcome->'result')||CASE WHEN p_action='expense.create' THEN jsonb_build_object(
      'vouchers',(SELECT$v9b$],
ARRAY[$v10a$        FROM jsonb_array_elements(outcome#>'{result,vouchers}') WITH ORDINALITY e(x,k)),
      'photoCount',n,'uploadId',p_upload_id));
$v10a$,
$v10b$        FROM jsonb_array_elements(outcome#>'{result,vouchers}') WITH ORDINALITY e(x,k))) ELSE '{}'::jsonb END
      ||jsonb_build_object('photoCount',n,'uploadId',p_upload_id));
$v10b$]
    ]),
    -- BẬT: nghi trùng không xét sổ (phiếu Chưa chi để trống sổ); khoá sổ đúng mode của lõi Chi.
    ('app_private.hermes_statement_write_v1(jsonb,uuid,jsonb,uuid,jsonb,jsonb)', '77190efea4a42d392956077f32191150', '13c856ebb720067879fe8ac35a5fc304', ARRAY[
ARRAY[$v0a$  batch_snapshot jsonb; new_batch text; seen jsonb;
BEGIN
  IF context->>'kind' IS DISTINCT FROM 'ready' THEN RETURN context; END IF;
$v0a$,
$v0b$  batch_snapshot jsonb; new_batch text; seen jsonb; v_moi boolean:=false;
BEGIN
  IF context->>'kind' IS DISTINCT FROM 'ready' THEN RETURN context; END IF;
  v_moi:=COALESCE(app_private.thu_chi_mot_duong_v1(org),false); -- 25/12/2026, một đường thu chi
$v0b$],
ARRAY[$v1a$        AND ie.account_id=(target->>'cashbookId')::uuid
        AND ie.total_amount=$v1a$,
$v1b$        -- BẬT: phiếu «Chưa chi» để trống sổ, và sổ chỉ chọn lúc chi nên có thể khác sổ của bảng kê ⇒ sổ không còn phân biệt hai khoản chi.
        AND (v_moi OR ie.account_id=(target->>'cashbookId')::uuid)
        AND ie.total_amount=$v1b$],
ARRAY[$v2a$  PERFORM 1 FROM public.accounts a WHERE a.id IN (SELECT (v->>'cashbookId')::uuid FROM jsonb_array_elements(lock_items) v) ORDER BY a.id FOR SHARE NOWAIT;
$v2a$,
$v2b$  -- BẬT: dòng nào cũng có ảnh nên chi ngay, và lõi Chi khoá dòng sổ FOR UPDATE: khoá đúng mode từ đầu, không nâng khoá giữa chừng.
  IF v_moi THEN
    PERFORM 1 FROM public.accounts a WHERE a.id IN (SELECT (v->>'cashbookId')::uuid FROM jsonb_array_elements(lock_items) v) ORDER BY a.id FOR UPDATE NOWAIT; END IF;
  PERFORM 1 FROM public.accounts a WHERE a.id IN (SELECT (v->>'cashbookId')::uuid FROM jsonb_array_elements(lock_items) v) ORDER BY a.id FOR SHARE NOWAIT;
$v2b$],
ARRAY[$v3a$      ||CASE WHEN cardinality(o.asked_rows)>0 THEN jsonb_build_object('askedRows',to_jsonb(o.asked_rows)) ELSE '{}'::jsonb END
$v3a$,
$v3b$      ||CASE WHEN cardinality(o.asked_rows)>0 THEN jsonb_build_object('askedRows',to_jsonb(o.asked_rows)) ELSE '{}'::jsonb END
      -- BẬT: cảnh báo vượt mức của các phiếu vừa chi, gom theo câu (lõi Chi đã ghi trên phiếu và báo chủ công ty). Connector bản cũ bỏ qua khoá này.
      ||CASE WHEN v_moi THEN (SELECT CASE WHEN count(*)>0 THEN jsonb_build_object('warnings',jsonb_agg(jsonb_build_object('text',y.t,'codes',y.c) ORDER BY y.t)) ELSE '{}'::jsonb END
        FROM (SELECT left(w.v->>'text',200) t,jsonb_agg(x.v->>'code' ORDER BY x.i) c
          FROM jsonb_array_elements(public.thu_chi_thao_tac_v1(ARRAY(SELECT (z->>'voucherId')::uuid FROM jsonb_array_elements(vouchers) z))) r(v)
          JOIN jsonb_array_elements(vouchers) WITH ORDINALITY x(v,i) ON x.v->>'voucherId'=r.v->>'voucherId'
          CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(r.v->'warnings')='array' THEN r.v->'warnings' ELSE '[]'::jsonb END) w(v) GROUP BY 1) y) ELSE '{}'::jsonb END
$v3b$]
    ]),
    -- BẬT: huỷ cả đợt bảng kê đi cửa Huỷ chung.
    ('app_private.hermes_statement_cancel_v1(jsonb,text,text,uuid,jsonb,jsonb,text,jsonb)', 'd819330663a019742a41402079580f71', '12d4e607b4064460b3353138e61d9d6d', ARRAY[
ARRAY[$v0a$  failed text; codes jsonb:='[]';
BEGIN
$v0a$,
$v0b$  failed text; codes jsonb:='[]'; v_moi boolean:=false;
BEGIN
$v0b$],
ARRAY[$v1a$  org:=(ctx->>'organizationId')::uuid; conn:=(ctx->>'connectionId')::uuid;
$v1a$,
$v1b$  org:=(ctx->>'organizationId')::uuid; conn:=(ctx->>'connectionId')::uuid;
  v_moi:=COALESCE(app_private.thu_chi_mot_duong_v1(org),false);
$v1b$],
ARRAY[$v2a$          IF v.type='INCOME' THEN out:=public.cancel_income_voucher_v1(v.id,reason_text);
$v2a$,
$v2b$          IF v_moi THEN
            -- 25/12/2026 (BẬT): cửa Huỷ chung với trang Thu chi, cho cả phiếu chi lẫn phiếu thu của đợt.
            out:=public.thu_chi_huy_v1(jsonb_build_object('voucherId',v.id,'reason',reason_text,'idempotencyKey','hermes-statement-cancel-dry:'||p_request_id::text||':'||v.id::text,
              'expectedApprovalVersion',v.approval_version,'expectedPostingVersion',v.posting_version));
            out:=out||jsonb_build_object('changed',COALESCE((out->>'changed')::boolean,false) AND NOT COALESCE((out->>'pending')::boolean,false),
              'cancellation_kind',COALESCE((SELECT ie.cancellation_kind FROM public.income_expenses ie WHERE ie.id=v.id),
                CASE WHEN v.posting_status='POSTED' THEN 'CANCELLED_AFTER_POSTING' ELSE 'CANCELLED_UNPOSTED' END));
          ELSIF v.type='INCOME' THEN out:=public.cancel_income_voucher_v1(v.id,reason_text);
$v2b$],
ARRAY[$v3a$ie.organization_id=org;
      IF v.type='INCOME' THEN out:=public.cancel_income_voucher_v1(v.id,reason_text);
$v3a$,
$v3b$ie.organization_id=org;
      IF v_moi THEN
        -- 25/12/2026 (BẬT): cửa Huỷ chung với trang Thu chi, cho cả phiếu chi lẫn phiếu thu của đợt.
        out:=public.thu_chi_huy_v1(jsonb_build_object('voucherId',v.id,'reason',reason_text,'idempotencyKey','hermes-statement-cancel:'||p_request_id::text||':'||v.id::text,
          'expectedApprovalVersion',v.approval_version,'expectedPostingVersion',v.posting_version));
        out:=out||jsonb_build_object('changed',COALESCE((out->>'changed')::boolean,false) AND NOT COALESCE((out->>'pending')::boolean,false),
          'cancellation_kind',COALESCE((SELECT ie.cancellation_kind FROM public.income_expenses ie WHERE ie.id=v.id),
            CASE WHEN v.posting_status='POSTED' THEN 'CANCELLED_AFTER_POSTING' ELSE 'CANCELLED_UNPOSTED' END));
      ELSIF v.type='INCOME' THEN out:=public.cancel_income_voucher_v1(v.id,reason_text);
$v3b$],
ARRAY[$v4a$jsonb_build_array(reversed||' phiếu đã vào sổ: huỷ sẽ tạo bút toán đảo vào sổ, KHÔNG khôi phục được')
$v4a$,
$v4b$jsonb_build_array(CASE WHEN v_moi THEN reversed||' phiếu đã chi / đã thu: huỷ sẽ trả tiền về đúng sổ, KHÔNG khôi phục được'
          ELSE reversed||' phiếu đã vào sổ: huỷ sẽ tạo bút toán đảo vào sổ, KHÔNG khôi phục được' END)
$v4b$]
    ]),
    -- Hàm cũ, chỉ còn fixture gọi: chấp nhận phiếu Chưa chi để trống sổ, không sửa gì khác.
    ('public.hermes_expense_action_v1(jsonb,text,jsonb)', 'bf40e4ee0bb2cef46470304aa6ed5693', '78705e106c31ee4c90d55cc9ae6fde5a', ARRAY[
ARRAY[$v0a$ OR v_row.account_id IS DISTINCT FROM v_cashbook
$v0a$,
$v0b$
    OR (v_row.account_id IS DISTINCT FROM v_cashbook -- 25/12/2026: công tắc BẬT thì phiếu chưa chi để trống sổ
      AND NOT (v_row.account_id IS NULL AND v_row.approval_status='UNAPPROVED' AND COALESCE(app_private.thu_chi_mot_duong_v1(c.organization_id),false)))
$v0b$]
    ]),
    -- BẬT: không duyệt / vào sổ phiếu chi qua Copilot. Lần chạy luôn dựng lại bản xem trước nên chặn ở đây là đủ.
    ('public.copilot_preview_ie_duyet_v1(uuid,jsonb)', '1da6b9a9c1a0bfc37501724d398b585a', 'edd3445ff4570b6305f7f5639053915a', ARRAY[
ARRAY[$v0a$  IF v_ie.building_id IS NOT NULL THEN
$v0a$,
$v0b$  -- 25/12/2026, một đường thu chi: phiếu ra tiền từ sổ quỹ chỉ chi ở trang Thu chi.
  PERFORM app_private.copilot_chan_phieu_chi_v1(v_ie);

  IF v_ie.building_id IS NOT NULL THEN
$v0b$]
    ]),
    -- BẬT: không duyệt / vào sổ phiếu chi qua Copilot. Lần chạy luôn dựng lại bản xem trước nên chặn ở đây là đủ.
    ('public.copilot_preview_ie_duyet_vao_so_v1(uuid,jsonb)', '8d693d469a1a9c00735ae9608c49a28c', '2b94e694c8cdf601ce3927636aef06ce', ARRAY[
ARRAY[$v0a$  IF v_ie.building_id IS NOT NULL THEN
$v0a$,
$v0b$  -- 25/12/2026, một đường thu chi: phiếu ra tiền từ sổ quỹ chỉ chi ở trang Thu chi.
  PERFORM app_private.copilot_chan_phieu_chi_v1(v_ie);

  IF v_ie.building_id IS NOT NULL THEN
$v0b$]
    ]),
    -- BẬT: không duyệt / vào sổ phiếu chi qua Copilot. Lần chạy luôn dựng lại bản xem trước nên chặn ở đây là đủ.
    ('public.copilot_preview_ie_vao_so_v1(uuid,jsonb)', 'd7bafb8da29711fa3673905c192d133f', '4a26180bbed31a5d40118a005e54367a', ARRAY[
ARRAY[$v0a$  IF v_ie.building_id IS NOT NULL THEN
$v0a$,
$v0b$  -- 25/12/2026, một đường thu chi: phiếu ra tiền từ sổ quỹ chỉ chi ở trang Thu chi.
  PERFORM app_private.copilot_chan_phieu_chi_v1(v_ie);

  IF v_ie.building_id IS NOT NULL THEN
$v0b$]
    ]),
    -- BẬT: phiếu chi không còn hàng chờ duyệt nên không nộp.
    ('app_private.copilot_plan_submit_voucher_v1(uuid,uuid,uuid,integer)', '628f2b53d94a936b944b796de0e16868', '36a897900766ad7899947f9aa5f0d6bc', ARRAY[
ARRAY[$v0a$  IF v_ie.approval_status IS DISTINCT FROM 'UNAPPROVED'
     OR v_ie.posting_status IS DISTINCT FROM 'UNPOSTED' THEN
$v0a$,
$v0b$  -- 25/12/2026, một đường thu chi: phiếu chi không chờ ai duyệt, chỉ chờ người giữ sổ chi.
  PERFORM app_private.copilot_chan_phieu_chi_v1(v_ie);
  IF v_ie.approval_status IS DISTINCT FROM 'UNAPPROVED'
     OR v_ie.posting_status IS DISTINCT FROM 'UNPOSTED' THEN
$v0b$]
    ]),
    -- BẬT: bước nộp hồ sơ cho phiếu chi bị từ chối ngay lúc lập kế hoạch, không để hỏng giữa chừng.
    ('public.copilot_plan_create_v1(uuid,text,jsonb)', '3013cda9827608d450ceeb63e13a09a9', 'e9bc7c3e6c1e3ada4d1549ecf28ae8b6', ARRAY[
ARRAY[$v0a$        v_canonical := jsonb_build_object('$ref_step', v_ref);
$v0a$,
$v0b$        -- 25/12/2026, một đường thu chi: phiếu chi không còn hàng chờ duyệt để nộp. Phiếu của bước trước chưa có nên hỏi bằng loại phiếu sẽ lập.
        PERFORM app_private.copilot_chan_phieu_chi_v1(jsonb_populate_record(NULL::public.income_expenses,
          jsonb_build_object('type', v_gom -> (v_ref - 1) -> 'canonical' ->> 'type', 'organization_id', p_organization_id)));
        v_canonical := jsonb_build_object('$ref_step', v_ref);
$v0b$],
ARRAY[$v1a$        v_canonical := jsonb_build_object('voucher_id', v_voucher);
$v1a$,
$v1b$        PERFORM app_private.copilot_chan_phieu_chi_v1(v_ie);
        v_canonical := jsonb_build_object('voucher_id', v_voucher);
$v1b$]
    ]),
    -- BẬT: còn hoa hồng chưa chi thì dừng ngay ở bản xem trước.
    ('public.copilot_preview_salary_khoa_thang_v1(uuid,jsonb)', '638f54192b9652ab6572494c8bb5c7e0', '05ef45ce082974fc963dcb75b76b95e9', ARRAY[
ARRAY[$v0a$  v_canonical := jsonb_build_object(
$v0a$,
$v0b$  -- 25/12/2026, một đường thu chi: chốt lương không duyệt hộ hoa hồng nữa.
  PERFORM app_private.salary_chan_hoa_hong_chua_chi_v1(p_organization_id, v_period, v_managers_that);

  v_canonical := jsonb_build_object(
$v0b$],
ARRAY[$v1a$(tong thuc nhan %s d), duyet kem %s phieu hoa hong (tong %s d)', v_n, v_tong_thuc_nhan, v_so_phieu_hoa_hong, v_tong_hoa_hong)
$v1a$,
$v1b$(tong thuc nhan %s d), %s %s phieu hoa hong (tong %s d)', v_n, v_tong_thuc_nhan,
                                 CASE WHEN app_private.thu_chi_mot_duong_v1(p_organization_id) THEN 'tinh kem' ELSE 'duyet kem' END, v_so_phieu_hoa_hong, v_tong_hoa_hong)
$v1b$]
    ]),
    -- BẬT: kiểm lại hoa hồng chưa chi ngay trước khi chốt; phần đọc lại không đòi phiếu trả qua lương phải được duyệt.
    ('public.copilot_execute_salary_khoa_thang_v1(text,jsonb)', '535e13efef9e72a78cd64a06668a3862', '635745e66e5c0e26bad0b500f5e6a7cd', ARRAY[
ARRAY[$v0a$  v_ket := public.lock_salary_month_v2(v_period, v_managers, v_key_goc);
$v0a$,
$v0b$  -- 25/12/2026, một đường thu chi: phiếu có thể vừa đổi cách trả sau bản xem trước. Kiểm TRƯỚC lõi chốt lương vì lõi đó duyệt phiếu chờ trước rồi
  -- mới báo.
  PERFORM app_private.salary_chan_hoa_hong_chua_chi_v1(v_org, v_period, v_managers);

  v_ket := public.lock_salary_month_v2(v_period, v_managers, v_key_goc);
$v0b$],
ARRAY[$v1a$       AND ie.organization_id = v_org
       AND ie.approval_status = 'APPROVED';
$v1a$,
$v1b$       AND ie.organization_id = v_org
       AND (ie.approval_status = 'APPROVED'
            -- BẬT: phiếu ở sổ hoa hồng chờ trả lương là trả qua lương, chốt được mà không cần thêm bước duyệt.
            OR (ie.approval_status = 'UNAPPROVED' AND app_private.thu_chi_mot_duong_v1(v_org)
                AND EXISTS (SELECT 1 FROM app_private.salary_commission_books b
                             WHERE b.organization_id = ie.organization_id AND b.account_id = ie.account_id)));
$v1b$]
    ]),
    -- Hermes trả "phần chờ duyệt" cộng thêm vào lãi lỗ: phiếu CHI chưa chi từ kỳ mốc đã nằm trong lãi lỗ, không cộng lần hai.
    ('app_private.hermes_pnl_pending_v1(date,date,uuid[],boolean)', '5c75e3a0a0b899af80fd8d8ddc4a082b', 'f06acb00e7437f5f2556000229af8111', ARRAY[
ARRAY[$v0a$        CASE WHEN voucher.invoice_id IS NOT NULL AND invoice.billing_month ~ '^\d{4}-\d{2}$' THEN to_date(invoice.billing_month,'YYYY-MM') END AS inv_month
$v0a$,
$v0b$        CASE WHEN voucher.invoice_id IS NOT NULL AND invoice.billing_month ~ '^\d{4}-\d{2}$' THEN to_date(invoice.billing_month,'YYYY-MM') END AS inv_month,
        public.profit_unpaid_expense_counted_v1(voucher.type, voucher.approval_status, voucher.review_state) AS da_tinh
$v0b$],
ARRAY[$v1a$      INTO v_result FROM unioned u,win WHERE u.m BETWEEN win.w_start AND win.w_end;
$v1a$,
$v1b$      INTO v_result FROM unioned u,win WHERE u.m BETWEEN win.w_start AND win.w_end
        -- 25/12/2026: từ kỳ mốc phiếu CHI chưa chi đã nằm trong lãi lỗ (fa_accrual_allocations), không còn là phần chờ.
        AND NOT (u.m>=public.profit_unpaid_expense_since_v1() AND u.id IN (SELECT v.id FROM vouchers v WHERE v.da_tinh));
$v1b$]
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

COMMIT;
