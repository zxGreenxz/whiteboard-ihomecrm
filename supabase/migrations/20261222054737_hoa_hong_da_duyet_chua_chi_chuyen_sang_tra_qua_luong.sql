-- =============================================================================
-- Hoa hồng nhân viên ĐÃ DUYỆT nhưng CHƯA CHI: chuyển sang trả qua lương được
--
-- TRIỆU CHỨNG (production, 22/12/2026): duyệt phiếu hoa hồng của một nhân viên hưởng lương
-- rồi chốt lợi nhuận tháng thì phiếu mắc kẹt. Chốt lương đòi lợi nhuận tháng đã chốt; chốt lợi
-- nhuận đòi duyệt hết phiếu chờ; duyệt xong thì assign_commission_manager_v1 từ chối vì phiếu
-- không còn Chờ duyệt và tháng đã khoá. Bảng lương lại trừ khoản đó như đã chi dù sổ quỹ chưa
-- ghi chi đồng nào.
--
-- CHỦ CHỐT 22/12/2026: phiếu đã duyệt chưa chi vẫn chuyển sang trả qua lương được, kể cả khi kỳ
-- đã chốt, vì chỉ đổi sổ giữ phiếu, không đổi lợi nhuận (cùng lý do ngoại lệ Chi 16/11/2026).
--
-- SỬA (khuôn cửa hẹp sẵn có CASHBOOK_MOVE / LINK_CONTRACT / COLLECT_GPS):
--   1. Scope COMMISSION_TO_SALARY (giữ đủ 9 scope cũ).
--   2. ie_commission_to_salary_delta_ok_v1: MỘT nơi định nghĩa thay đổi được phép — phiếu chi đã
--      duyệt, không bút toán sống, từ sổ thật sang ĐÚNG sổ ảo hoa hồng của công ty; chỉ đổi
--      account_id, posting_mode, posting_status, approval_version (+1), updated_at.
--   3. Ba trigger (niêm phong canonical, khoá tháng lợi nhuận, khoá sổ quỹ đã chốt) nhận đúng
--      delta đó khi writer mở cửa.
--   4. Gán quản lý nhận thêm phiếu ĐÃ DUYỆT + UNPOSTED/REVERSED. Người gán phải có quyền duyệt;
--      lương kỳ đó đã chốt thì từ chối (không ai trả). Phiếu Chờ duyệt đi y như trước.
--   5. Chốt lương từ chối khi còn hoa hồng ở sổ thật chưa chi: bảng lương nay không trừ khoản đó
--      nữa, mà v1 lại tự duyệt (và ghi sổ) phiếu chờ — chốt là trả hai lần.
--   Phiếu đã sang sổ ảo không Chi được từ sổ quỹ nữa (post_approved_income_expense_v2 đòi CASHBOOK).
--   Không sửa dữ liệu cũ, không đổi chữ ký RPC public, không đổi ACL hàm đang có.
--
-- THÂN GỐC: chép từ pg_get_functiondef production 22/12/2026, ghim md5(replace(prosrc, chr(13), '')).
-- md5 thứ hai trong mỗi mảng là thân của chính file này, để chạy lượt hai.
-- =============================================================================

BEGIN;

SET LOCAL lock_timeout = '15s';

-- ---------------------------------------------------------------------------
-- 0. Nền phải có + thân đang chạy phải đúng bản đã rà (hoặc đã là bản này).
DO $truoc$
DECLARE
  v_sig text;
  v_dong text[];
  v_md5 text;
  v_chk text;
BEGIN
  FOREACH v_sig IN ARRAY ARRAY[
    'app_private.begin_ie_flex_write_v1(uuid,text)',
    'app_private.end_ie_flex_write_v1(uuid)',
    'app_private.salary_commission_book_v1(uuid)',
    'app_private.ie_actor_is_company_owner_v1(uuid,uuid)',
    'app_private.assert_period_open_for_edit_v1(uuid,text)',
    'public.can_do_on_building(text,text,uuid)',
    'public.lock_salary_month_v1(date,jsonb,text)'
  ] LOOP
    IF to_regprocedure(v_sig) IS NULL THEN
      RAISE EXCEPTION 'Thiếu % — DỪNG.', v_sig USING ERRCODE = '55000';
    END IF;
  END LOOP;
  IF to_regclass('app_private.ie_flex_writer_xids') IS NULL
     OR to_regclass('app_private.salary_commission_books') IS NULL
     OR to_regclass('app_private.salary_commission_inclusions') IS NULL
     OR to_regclass('public.income_expense_postings') IS NULL THEN
    RAISE EXCEPTION 'Thiếu bảng scope writer / sổ ảo hoa hồng / dấu chốt lương / bút toán — DỪNG.' USING ERRCODE = '55000';
  END IF;

  FOREACH v_dong SLICE 1 IN ARRAY ARRAY[
    ['app_private.guard_income_expense_owned_payload()', '577f0635d221a952c1208a6328861474', 'cd0b68b9f0777cc697828bae142c8cac'],
    ['public.income_expenses_check_profit_lock()', '93a5b43182877faac6b57f51479d2c20', '0c369db6279747dbd4342c3caa7ba201'],
    ['public.income_expenses_check_lock()', 'd78cb58e9b1cac3504ae7b7d697359bd', '4251fd5b78874cc574b9e2b85912efb2'],
    ['app_private.rent_support_salary_assign_before_v1(uuid,uuid,bigint,text)', '598aa6c53f4792e89d8990443ade3cf9', '5bf3fc6ba1650ce839f7698b6e7047c6'],
    ['app_private.rent_support_salary_lock_before_v2(date,jsonb,text)', '1c6520fa5eb59e690e567fe7e6b52e1c', 'd668366afc8fbf9cc5f764e0a2772a02']
  ] LOOP
    IF to_regprocedure(v_dong[1]) IS NULL THEN
      RAISE EXCEPTION 'Thiếu % — DỪNG.', v_dong[1] USING ERRCODE = '55000';
    END IF;
    SELECT md5(replace(p.prosrc, chr(13), '')) INTO v_md5 FROM pg_proc p
     WHERE p.oid = to_regprocedure(v_dong[1]);
    IF v_md5 <> ALL (v_dong[2:3]) THEN
      RAISE EXCEPTION '% KHÁC bản đã rà (md5 %) — DỪNG, chụp lại pg_get_functiondef rồi rà lại (đừng làm rơi bản vá của đợt khác).',
        v_dong[1], v_md5 USING ERRCODE = '55000';
    END IF;
  END LOOP;

  -- Ràng buộc scope phải đúng 9 scope đã rà (hoặc 10 sau lượt một). Có scope lạ nghĩa là
  -- một đợt khác vừa thêm cửa: DROP/ADD dưới đây sẽ làm rơi nó — dừng để rà lại.
  SELECT pg_get_constraintdef(c.oid) INTO v_chk FROM pg_constraint c
   WHERE c.conrelid = 'app_private.ie_flex_writer_xids'::regclass
     AND c.conname = 'ie_flex_writer_xids_scope_chk';
  IF v_chk IS NULL
     OR (SELECT array_agg(m[1] ORDER BY m[1] COLLATE "C") FROM regexp_matches(v_chk, '''([A-Z_]+)''', 'g') m)
        NOT IN (ARRAY['ANNOTATE', 'CASHBOOK_MOVE', 'COLLECT_GPS', 'FLEX_EDIT', 'HANDOVER', 'LINK_CONTRACT', 'REVISE', 'SALE_BONUS_DEPOSIT', 'STOP_RECURRING']::text[],
                ARRAY['ANNOTATE', 'CASHBOOK_MOVE', 'COLLECT_GPS', 'COMMISSION_TO_SALARY', 'FLEX_EDIT', 'HANDOVER', 'LINK_CONTRACT', 'REVISE', 'SALE_BONUS_DEPOSIT', 'STOP_RECURRING']::text[]) THEN
    RAISE EXCEPTION 'ie_flex_writer_xids_scope_chk khác tập scope đã rà (%) — DỪNG.', v_chk
      USING ERRCODE = '55000';
  END IF;
END
$truoc$;

-- ---------------------------------------------------------------------------
-- 1. Cho phép scope mới — GIỮ ĐỦ 9 scope cũ, chỉ thêm COMMISSION_TO_SALARY.
ALTER TABLE app_private.ie_flex_writer_xids
  DROP CONSTRAINT IF EXISTS ie_flex_writer_xids_scope_chk;
ALTER TABLE app_private.ie_flex_writer_xids
  ADD CONSTRAINT ie_flex_writer_xids_scope_chk
  CHECK (scope IN ('ANNOTATE', 'FLEX_EDIT', 'LINK_CONTRACT', 'SALE_BONUS_DEPOSIT', 'CASHBOOK_MOVE', 'HANDOVER', 'STOP_RECURRING', 'REVISE', 'COLLECT_GPS', 'COMMISSION_TO_SALARY'));

-- ---------------------------------------------------------------------------
-- 2. Bút toán còn sống của phiếu + định nghĩa duy nhất của thay đổi được phép.
CREATE OR REPLACE FUNCTION app_private.ie_has_live_posting_v1(p_voucher uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.income_expense_postings p
     WHERE p.voucher_id = p_voucher
       AND p.event_kind = 'POSTING'
       AND NOT EXISTS (SELECT 1 FROM public.income_expense_postings dao WHERE dao.reversal_of_id = p.id));
$function$;
REVOKE ALL ON FUNCTION app_private.ie_has_live_posting_v1(uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION app_private.ie_commission_to_salary_delta_ok_v1(p_old public.income_expenses, p_new public.income_expenses)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $function$
DECLARE
  v_doi text[] := ARRAY['account_id', 'posting_mode', 'posting_status', 'approval_version', 'updated_at'];
BEGIN
  -- a001_ie_lifecycle_normalize điền review_state khi đang NULL: chỉ miễn đúng chiều NULL -> giá trị.
  IF p_old.review_state IS NULL THEN v_doi := v_doi || 'review_state'::text; END IF;

  RETURN COALESCE(
        p_old.type = 'EXPENSE'
    AND p_old.approval_status = 'APPROVED'
    AND p_old.deleted_at IS NULL
    -- từ sổ thật, chưa chi (hoặc lần chi đã hoàn tác), không bút toán sống
    AND p_old.posting_mode = 'CASHBOOK'
    AND p_old.posting_status IN ('UNPOSTED', 'REVERSED')
    AND p_old.active_posting_id_v2 IS NULL
    AND NOT app_private.ie_has_live_posting_v1(p_old.id)
    -- sang đúng sổ ảo hoa hồng của công ty
    AND p_new.posting_mode = 'NON_CASH'
    AND p_new.posting_status = 'NOT_APPLICABLE'
    AND p_new.approval_version = p_old.approval_version + 1
    AND EXISTS (SELECT 1 FROM app_private.salary_commission_books b
                 WHERE b.organization_id = p_old.organization_id
                   AND b.account_id = p_new.account_id)
    -- không cột nào khác
    AND (to_jsonb(p_old) - v_doi) IS NOT DISTINCT FROM (to_jsonb(p_new) - v_doi),
    false);
END
$function$;
REVOKE ALL ON FUNCTION app_private.ie_commission_to_salary_delta_ok_v1(public.income_expenses, public.income_expenses)
  FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3a. Guard niêm phong phiếu canonical. NGUYÊN VĂN bản production + nhánh COMMISSION_TO_SALARY.
CREATE OR REPLACE FUNCTION app_private.guard_income_expense_owned_payload()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'app_private'
AS $function$
declare
  v_authorized boolean;
  v_annotate_free text[];
begin
  if tg_op = 'DELETE' then
    if app_private.is_income_expense_flow_owned(old.id) then
      raise exception 'canonical income expense % is frozen (delete rejected)', old.id
        using errcode = '55000';
    end if;
    return old;
  end if;

  if tg_op = 'UPDATE' then
    -- WP1: cửa ANNOTATE đứng TRƯỚC early-return.
    -- Trước WP1 khối này nằm SAU early-return "phiếu không flow-owned",
    -- nên phần tự kiểm delta chỉ có hiệu lực trên 175/2528 phiếu: mở scope
    -- ANNOTATE trên một phiếu KHÔNG flow-owned rồi UPDATE total_amount là đi
    -- lọt (đã đo trên prod: total_amount thành 999999.00, không ai lên tiếng).
    -- Năng lực vẫn nằm ở app_private.ie_flex_writer_xids (chỉ writer definer
    -- mở được), KHÔNG mượn cột purpose của ie_transition_authorization vì cột
    -- đó bị writer canon ghi đè và purpose FINANCE_V2_LIFECYCLE làm tắt cầu a85.
    -- ĐỢT C: cửa ĐỔI SỔ QUỸ của phiếu THU (move_income_voucher_cashbook_v1).
    -- Guard chặn account_id vì cột đó không nằm trong allowlist lifecycle —
    -- đúng với mọi writer khác, nhưng hàm kia tồn tại CHÍNH ĐỂ đổi cột đó, và
    -- nó phải để cầu a85 chạy (đảo bút toán sổ cũ + ghi generation mới ở sổ
    -- mới) nên không dùng được token FINANCE_V2_LIFECYCLE. Cho ĐÚNG
    -- account_id + updated_at, không cột nào khác; mọi khoá kỳ vẫn chặn vì
    -- check_lock / profit_lock chỉ miễn trừ scope ANNOTATE.
    if exists (
      select 1 from app_private.ie_flex_writer_xids w
       where w.income_expense_id = old.id
         and w.transaction_id = pg_current_xact_id()
         and w.backend_pid = pg_backend_pid()
         and w.scope = 'CASHBOOK_MOVE'
    ) then
      if (to_jsonb(old) - array['account_id','updated_at'])
         is distinct from
         (to_jsonb(new) - array['account_id','updated_at']) then
        raise exception 'cashbook move scope may only change account_id of %', old.id
          using errcode = '55000';
      end if;
      return new;
    end if;

    if exists (
      select 1 from app_private.ie_flex_writer_xids w
       where w.income_expense_id = old.id
         and w.transaction_id = pg_current_xact_id()
         and w.backend_pid = pg_backend_pid()
         and w.scope = 'ANNOTATE'
    ) then
      -- a001_ie_lifecycle_normalize chạy TRƯỚC trigger này và ĐIỀN
      -- posting_mode / posting_status / review_state khi chúng đang NULL, ở
      -- MỌI update. Prod còn 173 phiếu NULL (75 trong đó flow-owned — tức
      -- annotate trên chúng đang hỏng sẵn từ Đợt 2, bản vá này chữa luôn).
      -- Chỉ miễn ĐÚNG chiều NULL -> giá trị, không miễn cả cột.
      v_annotate_free := array['attachments','notes','updated_at'];
      if old.posting_mode   is null then v_annotate_free := v_annotate_free || 'posting_mode'; end if;
      if old.posting_status is null then v_annotate_free := v_annotate_free || 'posting_status'; end if;
      if old.review_state   is null then v_annotate_free := v_annotate_free || 'review_state'; end if;

      if (to_jsonb(old) - v_annotate_free)
         is distinct from
         (to_jsonb(new) - v_annotate_free) then
        raise exception 'annotate scope may only change attachments/notes of %', old.id
          using errcode = '55000';
      end if;
      return new;
    end if;

    -- ĐỢT D: cửa GẮN PHIẾU CỌC VÀO HỢP ĐỒNG (create_contract_v2 và
    -- trg_contract_link_orphan_deposits). Hai hàm đó vốn đã mở scope
    -- 'LINK_CONTRACT' và mô tả đúng cửa này trong comment, nhưng nhánh guard
    -- tương ứng bị mất khi hàm được vá lại ngoài migration ⇒ mọi hợp đồng ký
    -- trên phòng "Đã cọc" fail 55000. Không dùng token lifecycle được vì
    -- contract_id không nằm trong allowlist (và không nên nằm: allowlist áp
    -- cho MỌI writer có token). Cửa này một chiều NULL -> NOT NULL nên không
    -- re-parent / không gỡ link được qua đây; thanh lý muốn đổi phải đi
    -- đường riêng. Phiếu legacy (không flow-owned) không cần cửa nhưng vẫn đi
    -- qua đây khi writer mở scope — giữ một đường ghi duy nhất, đồng thời
    -- siết luôn đường legacy.
    if exists (
      select 1 from app_private.ie_flex_writer_xids w
       where w.income_expense_id = old.id
         and w.transaction_id = pg_current_xact_id()
         and w.backend_pid = pg_backend_pid()
         and w.scope = 'LINK_CONTRACT'
    ) then
      if old.contract_id is not null or new.contract_id is null then
        raise exception 'link contract scope may only set contract_id from NULL of %', old.id
          using errcode = '55000';
      end if;
      if (to_jsonb(old) - array['contract_id','updated_at'])
         is distinct from
         (to_jsonb(new) - array['contract_id','updated_at']) then
        raise exception 'link contract scope may only change contract_id of %', old.id
          using errcode = '55000';
      end if;
      return new;
    end if;

    -- ĐỢT E: cửa BÀN GIAO TIỀN MẶT (create_cash_handover gắn phiếu vào phiên:
    -- handover_id NULL -> id; confirm_cancel_handover nhả phiếu khi cả hai bên
    -- xác nhận hủy: id -> NULL). Guard chưa từng có cửa này — phiếu sinh trước
    -- 18/07/2026 đều legacy nên rơi early-return, mọi phiên bàn giao CONFIRMED
    -- trong lịch sử có 0 phiếu canonical; từ khi màn Thu/Chi đi
    -- create_income_expense_v1 thì phiếu mới flow-owned, và phiên đầu tiên quét
    -- chúng (07/08/2026) chết 55000 nguyên khối. Token lifecycle không dùng
    -- được: handover_id không nằm trong allowlist (và không nên nằm). Cửa cho
    -- đổi ĐÚNG handover_id, cả hai chiều — chiều và điều kiện nghiệp vụ do
    -- writer + trigger trg_ie_handover_guard giữ (phiếu trong phiên sống bị
    -- khoá; nhả chỉ sau khi phiên CANCELLED bởi 2 bên xác nhận).
    if exists (
      select 1 from app_private.ie_flex_writer_xids w
       where w.income_expense_id = old.id
         and w.transaction_id = pg_current_xact_id()
         and w.backend_pid = pg_backend_pid()
         and w.scope = 'HANDOVER'
    ) then
      if (to_jsonb(old) - array['handover_id','updated_at'])
         is distinct from
         (to_jsonb(new) - array['handover_id','updated_at']) then
        raise exception 'handover scope may only change handover_id of %', old.id
          using errcode = '55000';
      end if;
      return new;
    end if;

    -- 17/12/2026: cửa GHI VỊ TRÍ THU TIỀN (record_payment_gps). Phiếu thu mới
    -- là phiếu canonical nên UPDATE bốn cột collect_* chết 55000 từ 29/07/2026;
    -- lỗi bị nuốt ở RPC nên mất luôn tick ngày công nguồn PAYMENT, ngày treo
    -- pending_check và thông báo nhắc kiểm tra nhà. Cửa chỉ cho GHI MỘT LẦN:
    -- bốn cột cũ đều NULL, trạng thái mới là một trong ba giá trị writer sinh
    -- ra; ngoài bốn cột đó và updated_at không cột nào được đổi (tiền, sổ,
    -- trạng thái duyệt/ghi sổ giữ nguyên). Đứng trước early-return nên phiếu
    -- legacy cũng đi qua đây khi writer mở cửa. Khoá kỳ check_lock /
    -- profit_lock không miễn trừ cửa này.
    if exists (
      select 1 from app_private.ie_flex_writer_xids w
       where w.income_expense_id = old.id
         and w.transaction_id = pg_current_xact_id()
         and w.backend_pid = pg_backend_pid()
         and w.scope = 'COLLECT_GPS'
    ) then
      if old.collect_lat is not null
         or old.collect_lng is not null
         or old.collect_distance_m is not null
         or old.collect_geofence_status is not null
         or new.collect_geofence_status is null
         or new.collect_geofence_status not in ('ok', 'out_of_range', 'gps_denied') then
        raise exception 'collect gps scope may only record GPS once on %', old.id
          using errcode = '55000';
      end if;
      if (to_jsonb(old) - array['collect_lat','collect_lng','collect_distance_m',
                                'collect_geofence_status','updated_at'])
         is distinct from
         (to_jsonb(new) - array['collect_lat','collect_lng','collect_distance_m',
                                'collect_geofence_status','updated_at']) then
        raise exception 'collect gps scope may only change collect_* of %', old.id
          using errcode = '55000';
      end if;
      return new;
    end if;

    -- 22/12/2026: cửa CHUYỂN HOA HỒNG ĐÃ DUYỆT CHƯA CHI SANG TRẢ QUA LƯƠNG
    -- (gán quản lý sau khi duyệt). Chỉ đổi sổ sang sổ ảo hoa hồng của công ty và dấu ghi sổ
    -- đi theo sổ đó; điều kiện nằm trọn trong ie_commission_to_salary_delta_ok_v1. Đứng
    -- trước early-return nên phiếu legacy cũng bị soi khi writer mở cửa.
    if exists (
      select 1 from app_private.ie_flex_writer_xids w
       where w.income_expense_id = old.id
         and w.transaction_id = pg_current_xact_id()
         and w.backend_pid = pg_backend_pid()
         and w.scope = 'COMMISSION_TO_SALARY'
    ) then
      if not app_private.ie_commission_to_salary_delta_ok_v1(old, new) then
        raise exception 'commission to salary scope may only move an approved unposted commission of % to the salary commission book', old.id
          using errcode = '55000';
      end if;
      return new;
    end if;

    if not app_private.is_income_expense_flow_owned(old.id)
       and not (new.id is distinct from old.id
                and app_private.is_income_expense_flow_owned(new.id)) then
      return new; -- unmarked legacy row: unchanged behavior
    end if;

    -- canonical row: check for a live transition token in THIS transaction
    select exists (
      select 1 from app_private.ie_transition_authorization t
       where t.income_expense_id = old.id and t.xid = pg_current_xact_id()
    ) into v_authorized;

    if not v_authorized then
      raise exception 'canonical income expense % is frozen (update rejected)', old.id
        using errcode = '55000';
    end if;

    -- ALLOWLIST, not denylist. t5_08 widened: lifecycle metadata
    -- (approved_by/approved_at, verified_*) joins the original lifecycle
    -- columns. EVERY other column must be NOT DISTINCT FROM its old value.
    if (to_jsonb(old) - array['approval_status','posting_id','posted_at_v2',
                              'reversed_by_posting_id','updated_at',
                              'birth_operation_id','birth_txid','source_payload_hash',
                              'approved_by','approved_at',
                              'verified_at','verified_by','verified_by_name',
                              'verified_note',
                              'review_state','review_version','review_reason',
                              'approval_version','posting_version',
                              'posting_status','posting_mode','active_posting_id_v2',
                              'cancellation_kind','deleted_at','approval_request_id','notes'])
       is distinct from
       (to_jsonb(new) - array['approval_status','posting_id','posted_at_v2',
                              'reversed_by_posting_id','updated_at',
                              'birth_operation_id','birth_txid','source_payload_hash',
                              'approved_by','approved_at',
                              'verified_at','verified_by','verified_by_name',
                              'verified_note',
                              'review_state','review_version','review_reason',
                              'approval_version','posting_version',
                              'posting_status','posting_mode','active_posting_id_v2',
                              'cancellation_kind','deleted_at','approval_request_id','notes']) then
      raise exception 'authorized transition may only change lifecycle columns of %', old.id
        using errcode = '55000';
    end if;
    return new;
  end if;

  return new;
end;
$function$;

-- ---------------------------------------------------------------------------
-- 3b. Khoá tháng lợi nhuận. NGUYÊN VĂN bản production + ngoại lệ COMMISSION_TO_SALARY.
CREATE OR REPLACE FUNCTION public.income_expenses_check_profit_lock()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $function$
DECLARE
  v_mien text[];
  v_scope text;
  v_ky_cu date;
  v_ky_moi date;
BEGIN
  -- 22/10/2026 (F06): ngoài NGÀY PHIẾU còn xét tháng KQKD theo KỲ (luật fa_accrual_allocations)
  -- của bản cũ / bản mới khi đang tính LN (đã duyệt). Phiếu theo hoá đơn cùng toà (thu mới nợ
  -- cũ) thêm vào tháng đã chốt được; khoản đã nằm trong số chốt thì không gỡ được.
  IF TG_OP <> 'INSERT' THEN
    v_ky_cu := app_private.ie_profit_period_locked_month_v1(OLD, true);
  END IF;
  IF TG_OP <> 'DELETE' THEN
    v_ky_moi := app_private.ie_profit_period_locked_month_v1(NEW, false);
  END IF;

  -- Đường nhanh: cả vị trí cũ lẫn mới đều ở tháng đang mở.
  IF NOT (
    (TG_OP <> 'INSERT' AND app_private.profit_month_locked_v1(OLD.building_id, OLD.voucher_date))
    OR (TG_OP <> 'DELETE' AND app_private.profit_month_locked_v1(NEW.building_id, NEW.voucher_date))
    OR v_ky_cu IS NOT NULL
    OR v_ky_moi IS NOT NULL
  ) THEN
    RETURN COALESCE(NEW, OLD);
  END IF;

  IF TG_OP = 'UPDATE' THEN
    -- Cột KHÔNG đổi tiền: máy dời lịch phiếu lặp, gắn/nhả phiên bàn giao tiền
    -- mặt, đánh dấu đã kiểm, cờ hạng mục hạn chế (suy từ loại thu chi).
    v_mien := ARRAY['repeat_remaining', 'repeat_next_date', 'handover_id',
                    'verified_at', 'verified_by', 'verified_by_name', 'verified_note',
                    'has_restricted_item', 'updated_at'];
    -- Ba cột vòng đời được điền khi còn NULL: chỉ miễn đúng chiều NULL -> giá trị.
    IF OLD.posting_mode IS NULL THEN v_mien := v_mien || 'posting_mode'::text; END IF;
    IF OLD.posting_status IS NULL THEN v_mien := v_mien || 'posting_status'::text; END IF;
    IF OLD.review_state IS NULL THEN v_mien := v_mien || 'review_state'::text; END IF;

    IF (to_jsonb(OLD) - v_mien) IS NOT DISTINCT FROM (to_jsonb(NEW) - v_mien) THEN
      RETURN NEW;
    END IF;

    SELECT w.scope INTO v_scope
      FROM app_private.ie_flex_writer_xids w
     WHERE w.income_expense_id = OLD.id
       AND w.transaction_id = pg_current_xact_id()
       AND w.backend_pid = pg_backend_pid();

    -- Dừng lặp lại: chỉ tắt việc sinh phiếu tương lai, không đụng số nào của kỳ.
    IF v_scope = 'STOP_RECURRING'
       AND COALESCE(NEW.repeat_cycle, 'NONE') = 'NONE'
       AND (to_jsonb(OLD) - v_mien - ARRAY['repeat_cycle', 'repeat_infinity', 'repeat_count'])
           IS NOT DISTINCT FROM
           (to_jsonb(NEW) - v_mien - ARRAY['repeat_cycle', 'repeat_infinity', 'repeat_count']) THEN
      RETURN NEW;
    END IF;

    -- Tạo hợp đồng gắn phiếu cọc giữ chỗ: chỉ contract_id đi từ NULL.
    IF v_scope = 'LINK_CONTRACT'
       AND OLD.contract_id IS NULL
       AND NEW.contract_id IS NOT NULL
       AND (to_jsonb(OLD) - v_mien - 'contract_id'::text)
           IS NOT DISTINCT FROM
           (to_jsonb(NEW) - v_mien - 'contract_id'::text) THEN
      RETURN NEW;
    END IF;

    -- 16/11/2026 (chủ chốt: "phiếu đã duyệt của tháng đã chốt vẫn chi được, vì chi không đổi
    -- lợi nhuận tháng đó"): GHI SỔ (Chi / Thu) phiếu ĐÃ DUYỆT còn chờ ghi sổ. Ghi sổ chỉ đưa
    -- tiền vào sổ quỹ ở ngày chi; lợi nhuận tháng tính theo phiếu đã duyệt
    -- (fa_accrual_allocations không đọc cột ghi sổ / sổ quỹ) nên số chốt không đổi. Trigger tự
    -- kiểm, không tin lời writer:
    --   · phiếu đã duyệt, chưa xoá, đang chờ ghi sổ (UNPOSTED / REVERSED) sang POSTED;
    --   · chỉ các cột dấu ghi sổ đổi (duyệt, số tiền, ngày, toà, hạng mục… giữ nguyên);
    --   · token vòng đời V2 của CHÍNH phiếu trong CHÍNH transaction (chỉ hàm definer cấp được,
    --     người dùng không tự đặt; không riêng hàm của nút Chi — nên các vế còn lại mới là rào);
    --   · bút toán được trỏ tới là bút toán POSTING thật của phiếu, chưa bị đảo, đúng sổ quỹ
    --     vừa ghi lên đầu phiếu.
    IF OLD.approval_status = 'APPROVED'
       AND OLD.deleted_at IS NULL
       AND OLD.posting_status IN ('UNPOSTED', 'REVERSED')
       AND NEW.posting_status = 'POSTED'
       AND (to_jsonb(OLD) - v_mien - ARRAY['posting_status', 'active_posting_id_v2', 'posting_id',
                                           'reversed_by_posting_id', 'posted_at_v2', 'posting_version',
                                           'account_id'])
           IS NOT DISTINCT FROM
           (to_jsonb(NEW) - v_mien - ARRAY['posting_status', 'active_posting_id_v2', 'posting_id',
                                           'reversed_by_posting_id', 'posted_at_v2', 'posting_version',
                                           'account_id']) THEN
      IF EXISTS (
           SELECT 1 FROM app_private.ie_transition_authorization tk
            WHERE tk.income_expense_id = OLD.id
              AND tk.xid = pg_current_xact_id()
              AND tk.purpose = 'FINANCE_V2_LIFECYCLE')
         AND EXISTS (
           SELECT 1 FROM public.income_expense_postings p
            WHERE p.id = NEW.active_posting_id_v2
              AND p.voucher_id = NEW.id
              AND p.event_kind = 'POSTING'
              AND p.account_id = NEW.account_id
              AND NOT EXISTS (
                SELECT 1 FROM public.income_expense_postings dao
                 WHERE dao.reversal_of_id = p.id)) THEN
        RETURN NEW;
      END IF;
    END IF;

    -- 22/12/2026 (chủ chốt, cùng lý do ngoại lệ 16/11): hoa hồng nhân viên ĐÃ DUYỆT còn chờ chi
    -- được chuyển sang trả qua lương. Chỉ đổi sổ giữ phiếu; duyệt, số tiền, ngày, toà, hạng mục
    -- giữ nguyên nên số lợi nhuận đã chốt không đổi. Không có cửa này thì kẹt vòng: chốt lương đòi
    -- chốt lợi nhuận, chốt lợi nhuận đòi duyệt hết phiếu, duyệt xong lại không gán vào lương được.
    IF v_scope = 'COMMISSION_TO_SALARY' THEN
      IF app_private.ie_commission_to_salary_delta_ok_v1(OLD, NEW) THEN
        RETURN NEW;
      END IF;
    END IF;

    -- Ảnh chứng từ của lần chi đó: hộp Chi ghi ảnh lên phiếu TRƯỚC lệnh ghi sổ (chứng từ lập
    -- từ ảnh đang nằm trên phiếu). Chỉ THÊM ảnh, chỉ khi phiếu đã duyệt còn chờ ghi sổ. Gỡ ảnh,
    -- sửa ghi chú và phiếu đã ghi sổ vẫn bị khoá (dùng Bổ sung).
    IF v_scope = 'ANNOTATE'
       AND OLD.approval_status = 'APPROVED'
       AND OLD.deleted_at IS NULL
       AND OLD.posting_status IN ('UNPOSTED', 'REVERSED')
       AND jsonb_typeof(NEW.attachments) = 'array'
       AND NEW.attachments @> COALESCE(OLD.attachments, '[]'::jsonb)
       AND (to_jsonb(OLD) - v_mien - 'attachments'::text)
           IS NOT DISTINCT FROM
           (to_jsonb(NEW) - v_mien - 'attachments'::text) THEN
      RETURN NEW;
    END IF;
  END IF;

  IF TG_OP <> 'INSERT' THEN
    PERFORM app_private.assert_profit_month_open_v2(
      OLD.building_id, OLD.voucher_date,
      CASE WHEN TG_OP = 'DELETE' THEN 'xoá phiếu' ELSE 'sửa phiếu' END);
  END IF;
  IF TG_OP <> 'DELETE' THEN
    PERFORM app_private.assert_profit_month_open_v2(
      NEW.building_id, NEW.voucher_date,
      CASE WHEN TG_OP = 'INSERT' THEN 'lập phiếu' ELSE 'sửa phiếu' END);
  END IF;

  -- 22/10/2026 (F06): ngày phiếu ở tháng mở nhưng kỳ rơi vào tháng đã chốt.
  IF v_ky_cu IS NOT NULL THEN
    PERFORM app_private.raise_profit_period_locked_v1(OLD.building_id, v_ky_cu);
  END IF;
  IF v_ky_moi IS NOT NULL THEN
    PERFORM app_private.raise_profit_period_locked_v1(NEW.building_id, v_ky_moi);
  END IF;

  RETURN COALESCE(NEW, OLD);
END
$function$;

-- ---------------------------------------------------------------------------
-- 3c. Khoá sổ quỹ đã chốt. NGUYÊN VĂN bản production + ngoại lệ COMMISSION_TO_SALARY.
CREATE OR REPLACE FUNCTION public.income_expenses_check_lock()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $function$
DECLARE
  v_pairs record;
  v_lock date;
  v_name text;
BEGIN
  -- Ngoại lệ ANNOTATE (quyết định #8): sau khi chốt vẫn bổ sung được ảnh
  -- chứng từ / ghi chú. Guard TỰ KIỂM delta chứ không tin lời writer — phiếu
  -- không flow-owned không có lớp kiểm cột nào khác.
  IF TG_OP = 'UPDATE' AND EXISTS (
    SELECT 1 FROM app_private.ie_flex_writer_xids w
     WHERE w.income_expense_id = OLD.id
       AND w.transaction_id = pg_current_xact_id()
       AND w.backend_pid = pg_backend_pid()
       AND w.scope = 'ANNOTATE'
  ) AND (to_jsonb(OLD) - ARRAY['attachments','notes','updated_at'])
        IS NOT DISTINCT FROM
        (to_jsonb(NEW) - ARRAY['attachments','notes','updated_at']) THEN
    RETURN NEW;
  END IF;

  -- Cửa DỪNG LẶP LẠI: chỉ tắt việc SINH PHIẾU TƯƠNG LAI, không đụng một con số
  -- nào của kỳ đã khoá. Trigger TỰ KIỂM delta chứ không tin lời writer, và chỉ
  -- nhận chiều TẮT (NEW.repeat_cycle = 'NONE').
  IF TG_OP = 'UPDATE' AND EXISTS (
    SELECT 1 FROM app_private.ie_flex_writer_xids w
     WHERE w.income_expense_id = OLD.id
       AND w.transaction_id = pg_current_xact_id()
       AND w.backend_pid = pg_backend_pid()
       AND w.scope = 'STOP_RECURRING'
  ) THEN
    DECLARE
      v_tudo text[] := ARRAY['repeat_cycle','repeat_infinity','repeat_count',
                             'repeat_remaining','repeat_next_date','updated_at'];
    BEGIN
      -- a001_ie_lifecycle_normalize chạy TRƯỚC và ĐIỀN ba cột này khi chúng
      -- đang NULL, ở MỌI update. Chỉ miễn ĐÚNG chiều NULL -> giá trị.
      IF OLD.posting_mode   IS NULL THEN v_tudo := v_tudo || 'posting_mode'; END IF;
      IF OLD.posting_status IS NULL THEN v_tudo := v_tudo || 'posting_status'; END IF;
      IF OLD.review_state   IS NULL THEN v_tudo := v_tudo || 'review_state'; END IF;

      IF (to_jsonb(OLD) - v_tudo) IS NOT DISTINCT FROM (to_jsonb(NEW) - v_tudo)
         AND COALESCE(NEW.repeat_cycle, 'NONE') = 'NONE' THEN
        RETURN NEW;
      END IF;
    END;
  END IF;

  -- 22/12/2026: chuyển hoa hồng đã duyệt CHƯA CHI sang trả qua lương. Phiếu không có bút toán
  -- sống nên số dư của sổ đã chốt không đổi; tháng của phiếu đã chốt thì đây là lối ra duy nhất
  -- ngoài Chi (Chi cũng bị khoá này chặn). Trigger tự kiểm delta, không tin lời writer.
  IF TG_OP = 'UPDATE' THEN
    IF EXISTS (
      SELECT 1 FROM app_private.ie_flex_writer_xids w
       WHERE w.income_expense_id = OLD.id
         AND w.transaction_id = pg_current_xact_id()
         AND w.backend_pid = pg_backend_pid()
         AND w.scope = 'COMMISSION_TO_SALARY'
    ) THEN
      IF app_private.ie_commission_to_salary_delta_ok_v1(OLD, NEW) THEN
        RETURN NEW;
      END IF;
    END IF;
  END IF;

  -- Mọi cặp (sổ, ngày) mà thao tác này CHẠM tới — cả phía cũ lẫn phía mới, và
  -- cả sổ Thối / sổ Làm tròn, vì tồn quỹ cộng theo account của từng DÒNG posting.
  FOR v_pairs IN
    SELECT acct, vdate FROM (
      SELECT CASE WHEN TG_OP <> 'INSERT' THEN OLD.account_id END          AS acct,
             CASE WHEN TG_OP <> 'INSERT' THEN OLD.voucher_date END        AS vdate
      UNION ALL
      SELECT CASE WHEN TG_OP <> 'INSERT' THEN OLD.change_account_id END,
             CASE WHEN TG_OP <> 'INSERT' THEN OLD.voucher_date END
      UNION ALL
      SELECT CASE WHEN TG_OP <> 'INSERT' THEN OLD.rounding_account_id END,
             CASE WHEN TG_OP <> 'INSERT' THEN OLD.voucher_date END
      UNION ALL
      SELECT CASE WHEN TG_OP <> 'DELETE' THEN NEW.account_id END,
             CASE WHEN TG_OP <> 'DELETE' THEN NEW.voucher_date END
      UNION ALL
      SELECT CASE WHEN TG_OP <> 'DELETE' THEN NEW.change_account_id END,
             CASE WHEN TG_OP <> 'DELETE' THEN NEW.voucher_date END
      UNION ALL
      SELECT CASE WHEN TG_OP <> 'DELETE' THEN NEW.rounding_account_id END,
             CASE WHEN TG_OP <> 'DELETE' THEN NEW.voucher_date END
    ) s
    WHERE acct IS NOT NULL AND vdate IS NOT NULL
  LOOP
    -- FOR KEY SHARE: giao dịch ghi phiếu giữ khoá dòng trên `accounts`, nên
    -- giao dịch đang CHỐT SỔ (FOR UPDATE) phải chờ. Không có nó thì trigger
    -- đọc lock_date bằng SELECT trần và hai bên không bao giờ đụng nhau —
    -- một phiếu vẫn lọt vào kỳ vừa bị đóng băng vĩnh viễn.
    PERFORM 1 FROM public.accounts a WHERE a.id = v_pairs.acct FOR KEY SHARE;

    v_lock := app_private.cashbook_closed_through_v1(v_pairs.acct);
    IF v_lock IS NOT NULL AND v_pairs.vdate <= v_lock THEN
      SELECT a.name INTO v_name FROM public.accounts a WHERE a.id = v_pairs.acct;
      RAISE EXCEPTION
        '[CASHBOOK_CLOSED] Sổ quỹ "%" đã chốt & bàn giao tới ngày % — phiếu có ngày phát sinh ≤ ngày này không sửa/huỷ/xoá được nữa.',
        COALESCE(v_name, v_pairs.acct::text), v_lock
        USING ERRCODE = 'P0001';
    END IF;
  END LOOP;

  RETURN COALESCE(NEW, OLD);
END;
$function$;

-- ---------------------------------------------------------------------------
-- 4. Gán quản lý nhận hoa hồng: nhận thêm phiếu đã duyệt chưa chi.
CREATE OR REPLACE FUNCTION app_private.rent_support_salary_assign_before_v1(p_voucher_id uuid, p_manager_id uuid, p_expected_approval_version bigint, p_idempotency_key text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $function$
DECLARE
  v_actor      uuid := auth.uid();
  v_is_super   boolean := public.is_super_admin();
  v_key        text;
  v_org        uuid;
  v_row        public.income_expenses%ROWTYPE;
  v_link       app_private.commission_manager_links%ROWTYPE;
  v_book       uuid;
  v_mgr_name   text;
  v_actor_name text;
  v_before     jsonb;
  v_after      jsonb;
  v_rev_no     integer;
  v_reason     text;
  v_version    bigint;
  v_moved      boolean := false;
  -- 22/12/2026: phiếu ĐÃ DUYỆT nhưng chưa chi thật cũng chuyển sang trả qua lương được.
  v_da_duyet   boolean := false;
  v_ky_luong   date;
BEGIN
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'Bạn chưa đăng nhập' USING ERRCODE = '42501';
  END IF;
  IF p_voucher_id IS NULL OR p_manager_id IS NULL THEN
    RAISE EXCEPTION 'Thiếu phiếu hoặc quản lý' USING ERRCODE = '22023';
  END IF;
  v_key := app_private.salary_request_key_v1(p_idempotency_key);

  -- Khoá tổ chức rồi khoá phiếu.
  SELECT ie.organization_id INTO v_org FROM public.income_expenses ie WHERE ie.id = p_voucher_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Phiếu không tồn tại' USING ERRCODE = 'P0002';
  END IF;
  PERFORM app_private.lock_org_for_decision_v1(v_org);
  SELECT * INTO v_row FROM public.income_expenses ie WHERE ie.id = p_voucher_id FOR UPDATE;
  IF NOT FOUND OR v_row.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'Phiếu không tồn tại' USING ERRCODE = 'P0002';
  END IF;

  -- Quyền: super admin, chủ công ty, người lập phiếu, hoặc người sửa được thu chi ở toà.
  IF NOT (v_is_super
          OR app_private.ie_actor_is_company_owner_v1(v_org, v_actor)
          OR v_row.user_id = v_actor
          OR app_private.ie_can_edit_money_axis_v1(v_org, v_row.building_id)) THEN
    RAISE EXCEPTION 'Không có quyền sửa phiếu này' USING ERRCODE = '42501';
  END IF;

  -- Gọi lại cùng khoá: trả kết quả cũ (trước CAS vì phiên bản có thể đã tăng).
  SELECT * INTO v_link FROM app_private.commission_manager_links l WHERE l.voucher_id = p_voucher_id;
  IF FOUND AND v_link.request_key = v_key AND v_link.updated_by = v_actor THEN
    IF v_link.manager_id IS DISTINCT FROM p_manager_id THEN
      RAISE EXCEPTION 'Khoá idempotency đã dùng cho một nội dung khác' USING ERRCODE = '22023';
    END IF;
    RETURN jsonb_build_object('voucher_id', p_voucher_id, 'manager_id', v_link.manager_id,
      'account_id', v_row.account_id, 'approval_version', v_row.approval_version, 'lap_lai', true);
  END IF;

  -- Loại phiếu.
  IF v_row.type IS DISTINCT FROM 'EXPENSE' OR NOT app_private.ie_has_commission_item_v1(p_voucher_id) THEN
    RAISE EXCEPTION 'Chỉ gán quản lý cho phiếu chi có hạng mục hoa hồng' USING ERRCODE = '22023';
  END IF;
  IF v_row.approval_status NOT IN ('UNAPPROVED', 'APPROVED') THEN
    RAISE EXCEPTION 'Phiếu đã huỷ — không gán quản lý được' USING ERRCODE = '55000';
  END IF;
  v_da_duyet := v_row.approval_status = 'APPROVED';
  IF COALESCE(v_row.posting_status, 'UNPOSTED') = 'POSTED' OR v_row.active_posting_id_v2 IS NOT NULL
     OR (v_da_duyet AND app_private.ie_has_live_posting_v1(p_voucher_id)) THEN
    RAISE EXCEPTION 'Phiếu đã chi từ sổ quỹ — không chuyển sang trả qua lương được' USING ERRCODE = '55000';
  END IF;
  IF v_da_duyet THEN
    -- Phiếu đã duyệt: chỉ người duyệt được thu chi ở toà (hoặc chủ công ty / super admin).
    IF NOT (v_is_super
            OR app_private.ie_actor_is_company_owner_v1(v_org, v_actor)
            OR COALESCE(public.can_do_on_building('income_expenses', 'approve', v_row.building_id), false)) THEN
      RAISE EXCEPTION 'Phiếu đã duyệt — chỉ người có quyền duyệt thu chi mới chuyển sang trả qua lương được'
        USING ERRCODE = '42501';
    END IF;
    IF v_row.posting_mode IS DISTINCT FROM 'CASHBOOK'
       OR v_row.posting_status IS NULL
       OR v_row.posting_status NOT IN ('UNPOSTED', 'REVERSED') THEN
      RAISE EXCEPTION 'Phiếu đã duyệt và không chờ chi từ sổ quỹ — không đổi quản lý ở đây' USING ERRCODE = '55000';
    END IF;
  END IF;
  -- Lương của kỳ này đã chốt thì phiếu chuyển sang (đã duyệt hay chờ duyệt) sẽ không ai trả: số
  -- lương đóng băng không gồm nó, sổ ảo thì không Chi được. Bắt mở chốt lương trước.
  SELECT min(x.period_month) INTO v_ky_luong
    FROM app_private.salary_commission_inclusions x WHERE x.voucher_id = p_voucher_id;
  IF v_ky_luong IS NULL THEN
    SELECT min(sm.period_month) INTO v_ky_luong
      FROM public.income_expense_items it
      JOIN public.salary_monthly sm
        ON sm.staff_id = p_manager_id
       AND sm.period_month = date_trunc('month', it.start_date)::date
       AND sm.status = 'LOCKED'
     WHERE it.income_expense_id = p_voucher_id;
  END IF;
  IF v_ky_luong IS NOT NULL THEN
    RAISE EXCEPTION 'Lương kỳ % đã chốt — mở chốt lương rồi chuyển phiếu, hoặc Chi phiếu từ sổ quỹ',
      to_char(v_ky_luong, 'MM/YYYY') USING ERRCODE = '55000';
  END IF;
  IF p_expected_approval_version IS NOT NULL
     AND v_row.approval_version IS DISTINCT FROM p_expected_approval_version THEN
    RAISE EXCEPTION 'Phiếu vừa được người khác sửa — tải lại để xem thay đổi.' USING ERRCODE = 'PT409';
  END IF;
  IF v_row.system_source IS NOT NULL AND v_row.system_source <> 'contract.commission' THEN
    RAISE EXCEPTION 'Phiếu do hệ thống sinh (%) — không gán quản lý ở đây', v_row.system_source
      USING ERRCODE = '42501';
  END IF;
  IF v_row.invoice_id IS NOT NULL OR v_row.payment_id IS NOT NULL
     OR v_row.payment_collection_id IS NOT NULL OR v_row.utility_account_id IS NOT NULL
     OR v_row.salary_staff_id IS NOT NULL OR v_row.shareholder_id IS NOT NULL
     OR v_row.profit_manager_id IS NOT NULL
     OR v_row.handover_id IS NOT NULL OR v_row.handover_transfer_id IS NOT NULL
     OR v_row.reversal_of_income_expense_id IS NOT NULL THEN
    RAISE EXCEPTION 'Phiếu gắn luồng khác (hoá đơn / lương / chia lợi nhuận / bàn giao / phiếu đảo) — không gán quản lý'
      USING ERRCODE = '42501';
  END IF;
  PERFORM app_private.assert_no_engine_request_v1(p_voucher_id);

  -- Quản lý phải đang hưởng lương ở đúng công ty của phiếu.
  IF NOT EXISTS (SELECT 1 FROM public.manager_salary_config c
                  WHERE c.staff_id = p_manager_id AND c.organization_id = v_org AND c.is_active) THEN
    RAISE EXCEPTION 'Người này không phải quản lý hưởng lương của công ty' USING ERRCODE = '22023';
  END IF;
  SELECT COALESCE(NULLIF(btrim(p.full_name), ''), 'Quản lý') INTO v_mgr_name
    FROM public.profiles p WHERE p.id = p_manager_id;

  -- Kỳ đã đóng ở vị trí hiện tại (sổ chốt, tháng lợi nhuận…). Phiếu đã duyệt chưa chi không
  -- xét: đổi sổ giữ phiếu không đổi lợi nhuận tháng hay số dư sổ nào (hai trigger khoá kỳ tự
  -- kiểm lại đúng delta đó ở cửa COMMISSION_TO_SALARY).
  IF NOT v_da_duyet THEN
    PERFORM app_private.assert_period_open_for_edit_v1(p_voucher_id, 'sửa');
  END IF;

  v_book := app_private.salary_commission_book_v1(v_org);
  v_actor_name := app_private.ie_actor_display_name_v1(v_actor);
  v_version := v_row.approval_version;

  IF v_row.account_id IS DISTINCT FROM v_book THEN
    v_reason := left('Gán quản lý nhận hoa hồng: ' || COALESCE(v_mgr_name, 'Quản lý')
                     || ' — chuyển sang sổ ảo "Hoa hồng QL chờ trả lương" (tiền trả qua lương)', 1000);
    v_before := app_private.ie_revision_snapshot_v1(p_voucher_id);
    PERFORM app_private.begin_ie_flex_write_v1(
      p_voucher_id, CASE WHEN v_da_duyet THEN 'COMMISSION_TO_SALARY' ELSE 'REVISE' END);
    UPDATE public.income_expenses ie
       SET account_id = v_book,
           posting_mode = 'NON_CASH',
           posting_status = 'NOT_APPLICABLE',
           approval_version = ie.approval_version + 1,
           updated_at = now()
     WHERE ie.id = p_voucher_id;
    PERFORM app_private.end_ie_flex_write_v1(p_voucher_id);
    v_after := app_private.ie_revision_snapshot_v1(p_voucher_id);
    v_version := v_version + 1;
    v_moved := true;

    SELECT COALESCE(max(r.revision_no), 0) + 1 INTO v_rev_no
      FROM public.income_expense_revisions r WHERE r.income_expense_id = p_voucher_id;
    INSERT INTO public.income_expense_revisions
      (organization_id, income_expense_id, revision_no, kind, actor_id, actor_name, reason,
       changed_fields, before_snapshot, after_snapshot, idempotency_key)
    VALUES
      (v_org, p_voucher_id, v_rev_no, 'EDIT_PENDING', v_actor, COALESCE(v_actor_name, 'Người dùng'),
       v_reason, ARRAY['account_id']::text[], v_before, v_after, v_key);
  END IF;

  PERFORM app_private.append_income_expense_event_v1(
    v_org, p_voucher_id, 'REVISED', v_actor, v_actor_name, v_row.approval_status, v_row.approval_status,
    left(CASE WHEN v_da_duyet THEN 'Phiếu đã duyệt chưa chi, chuyển sang trả qua lương. ' ELSE '' END
         || 'Gán quản lý nhận hoa hồng: ' || COALESCE(v_mgr_name, 'Quản lý')
         || CASE WHEN v_moved THEN ' (chuyển sang sổ ảo "Hoa hồng QL chờ trả lương")' ELSE '' END, 1000));

  INSERT INTO app_private.commission_manager_links
    (voucher_id, organization_id, manager_id, request_key, created_by, updated_by)
  VALUES (p_voucher_id, v_org, p_manager_id, v_key, v_actor, v_actor)
  ON CONFLICT (voucher_id) DO UPDATE
     SET manager_id = EXCLUDED.manager_id,
         request_key = EXCLUDED.request_key,
         updated_by = EXCLUDED.updated_by,
         updated_at = clock_timestamp();

  RETURN jsonb_build_object('voucher_id', p_voucher_id, 'manager_id', p_manager_id,
    'account_id', v_book, 'approval_version', v_version, 'moved', v_moved, 'lap_lai', false);
END
$function$;

-- ---------------------------------------------------------------------------
-- 5. Chốt lương: từ chối khi còn hoa hồng ở sổ thật chưa chi.
CREATE OR REPLACE FUNCTION app_private.rent_support_salary_lock_before_v2(p_period_month date, p_managers jsonb, p_idempotency_key text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $function$
DECLARE
  v_actor  uuid := auth.uid();
  v_ket    jsonb;
  v_thang  date;
  v_org    uuid;
  v_mgr    jsonb;
  v_staff  uuid;
  v_vid    uuid;
  v_cu     app_private.salary_commission_inclusions%ROWTYPE;
  v_ie     record;
  v_gan    uuid;
  v_dem    integer := 0;
  v_chua_chi text;
  v_lech   text;
  v_da_chot uuid[];
BEGIN
  v_thang := date_trunc('month', p_period_month)::date;
  -- Công ty suy ĐÚNG như v1: từ nhân viên ĐẦU TIÊN (v1 buộc mọi người còn lại là thành viên
  -- công ty đó). Suy riêng từng người sẽ lệch v1 với người có cấu hình lương ở công ty khác
  -- (soát chéo 27/09).
  v_org := app_private.salary_staff_org_v1(NULLIF(p_managers -> 0 ->> 'staff_id', '')::uuid);
  -- Người đã chốt kỳ này từ trước: số của họ đóng băng, v1 bỏ qua ⇒ không xét và không ghi dấu
  -- "đã tính vào lương" cho phiếu phát sinh sau lần chốt đó.
  SELECT COALESCE(array_agg(sm.staff_id), '{}'::uuid[]) INTO v_da_chot
    FROM public.salary_monthly sm
   WHERE sm.period_month = v_thang AND sm.status = 'LOCKED'
     AND sm.staff_id IN (SELECT NULLIF(mg.value ->> 'staff_id', '')::uuid
                           FROM jsonb_array_elements(p_managers) AS mg(value));

  -- 22/12/2026: bảng lương chỉ trừ hoa hồng mà sổ quỹ ĐÃ GHI CHI. Phiếu còn ở sổ thật mà chưa chi
  -- nằm trong số thực nhận nhưng tiền vẫn có thể ra từ sổ đó ⇒ chốt lúc này là trả hai lần. Đọc
  -- TRƯỚC v1 vì v1 tự duyệt phiếu chờ và phiếu ở sổ thật được ghi sổ ngay khi duyệt; báo lỗi SAU
  -- v1 để quyền và số liệu được kiểm trước. Phiếu đã có dấu của kỳ (lần gửi lại) bỏ qua.
  SELECT string_agg(COALESCE(NULLIF(ie.code, ''), 'phiếu chưa có mã')
                    || COALESCE(' (sổ ' || ac.name || ')', ' (chưa chọn sổ)'), ', ' ORDER BY ie.code)
    INTO v_chua_chi
    FROM (SELECT e.value::uuid AS id,
                 bool_or(NULLIF(mg.value ->> 'staff_id', '')::uuid <> ALL (v_da_chot)) AS chua_chot
            FROM jsonb_array_elements(p_managers) AS mg(value)
            CROSS JOIN LATERAL jsonb_array_elements_text(
              COALESCE(mg.value -> 'commission_voucher_ids', '[]'::jsonb)) AS e(value)
           GROUP BY 1) k
    JOIN public.income_expenses ie ON ie.id = k.id
    LEFT JOIN public.accounts ac ON ac.id = ie.account_id
         -- Người đã chốt chỉ còn xét phiếu CHƯA DUYỆT: v1 duyệt mọi phiếu chờ được gửi lên, kể cả của
         -- họ hoặc phiếu đã có dấu rồi bị bỏ duyệt, và phiếu ở sổ thật ra tiền ngay lúc đó.
   WHERE (k.chua_chot OR ie.approval_status = 'UNAPPROVED')
     -- Chỉ phiếu của công ty đang chốt: câu lỗi không được nêu mã phiếu công ty khác.
     AND ie.organization_id = v_org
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

  -- Phần hoa hồng màn hình đã trừ khỏi tiền chuyển phải đúng bằng phần sổ quỹ ĐÃ CHI. Trang mở từ
  -- trước khi phiếu được chuyển sang lương vẫn trừ nó ⇒ không ai trả; trừ thiếu ⇒ trả hai lần. Số sửa
  -- tay của dòng hoa hồng (salary_line_overrides, dòng mới nhất) thay số phiếu, như bảng lương.
  SELECT string_agg(COALESCE(NULLIF(btrim(pf.full_name), ''), 'nhân viên'), ', ' ORDER BY pf.full_name)
    INTO v_lech
    FROM jsonb_array_elements(p_managers) AS mg(value)
    CROSS JOIN LATERAL (SELECT NULLIF(mg.value ->> 'staff_id', '')::uuid AS staff) s
    LEFT JOIN public.profiles pf ON pf.id = s.staff
    CROSS JOIN LATERAL (
      SELECT COALESCE(sum(COALESCE(o.amount, q.tong)), 0) AS da_chi
        FROM public.income_expenses ie
        CROSS JOIN LATERAL (
          SELECT COALESCE(sum(it.amount), 0) AS tong
            FROM public.income_expense_items it
            JOIN public.income_expense_types t ON t.id = it.income_expense_type_id
           WHERE it.income_expense_id = ie.id
             AND (upper(COALESCE(t.category, '')) = 'HOA HỒNG' OR t.name ~* 'hoa h[ồô]ng|hhmg')
             AND it.start_date >= v_thang AND it.start_date < (v_thang + interval '1 month')::date) q
        LEFT JOIN LATERAL (
          SELECT x.amount FROM app_private.salary_line_overrides x
           WHERE x.organization_id = v_org AND x.staff_id = s.staff AND x.period_month = v_thang
             AND x.line_key = 'sale:' || ie.id::text
           ORDER BY x.seq DESC LIMIT 1) o ON true
       WHERE ie.organization_id = v_org
         AND ie.id IN (SELECT e.value::uuid FROM jsonb_array_elements_text(
                         COALESCE(mg.value -> 'commission_voucher_ids', '[]'::jsonb)) AS e(value))
         AND (ie.posting_status = 'POSTED'
              OR (ie.approval_status = 'APPROVED'
                  AND (ie.posting_status IS NULL OR ie.posting_mode = 'NON_CASH')))
         AND NOT EXISTS (SELECT 1 FROM app_private.salary_commission_books b
                          WHERE b.organization_id = ie.organization_id AND b.account_id = ie.account_id)) c
   WHERE s.staff <> ALL (v_da_chot)
     AND abs(COALESCE((mg.value ->> 'gross_total')::numeric, 0)
             - COALESCE((mg.value ->> 'advances_total')::numeric, 0)
             - COALESCE((mg.value ->> 'room_rent')::numeric, 0)
             - COALESCE((mg.value ->> 'take_home')::numeric, 0) - c.da_chi) > 1;
  -- v1 kiểm đăng nhập, quyền salary.lock, idempotency, khoá org, số liệu.
  v_ket := public.lock_salary_month_v1(p_period_month, p_managers, p_idempotency_key);
  IF v_chua_chi IS NOT NULL THEN
    RAISE EXCEPTION 'Hoa hồng chưa chi từ sổ quỹ và chưa chuyển sang trả qua lương: %. Chọn cách trả cho từng phiếu rồi chốt lương.',
      v_chua_chi USING ERRCODE = '55000';
  END IF;
  IF v_lech IS NOT NULL THEN
    RAISE EXCEPTION 'Hoa hồng của % vừa đổi cách trả, bảng lương đang mở là bản cũ. Tải lại bảng lương rồi chốt lại.',
      v_lech USING ERRCODE = '55000';
  END IF;
  FOR v_mgr IN SELECT value FROM jsonb_array_elements(p_managers) LOOP
    v_staff := NULLIF(v_mgr ->> 'staff_id', '')::uuid;
    CONTINUE WHEN v_staff IS NULL;
    FOR v_vid IN
      SELECT DISTINCT e.value::uuid
        FROM jsonb_array_elements_text(COALESCE(v_mgr -> 'commission_voucher_ids', '[]'::jsonb)) AS e(value)
    LOOP
      SELECT ie.id, ie.organization_id, ie.deleted_at, ie.approval_status INTO v_ie
        FROM public.income_expenses ie WHERE ie.id = v_vid;
      IF NOT FOUND OR v_ie.organization_id IS DISTINCT FROM v_org THEN
        RAISE EXCEPTION 'Phiếu hoa hồng % không thuộc công ty của quản lý', v_vid USING ERRCODE = '22023';
      END IF;
      IF v_ie.deleted_at IS NOT NULL OR v_ie.approval_status = 'CANCELLED' THEN
        RAISE EXCEPTION 'Phiếu hoa hồng % đã huỷ / xoá — không tính vào lương', v_vid USING ERRCODE = '22023';
      END IF;
      -- Đúng phiếu hoa hồng, có hạng mục hoa hồng TRONG kỳ (màn lương gom theo tháng
      -- của hạng mục) — chặn một danh sách sai/cũ kéo phiếu tháng khác vào kỳ này.
      IF NOT EXISTS (
        SELECT 1 FROM public.income_expense_items it
          JOIN public.income_expense_types t ON t.id = it.income_expense_type_id
         WHERE it.income_expense_id = v_vid
           AND (upper(COALESCE(t.category, '')) = 'HOA HỒNG' OR t.name ~* 'hoa h[ồô]ng|hhmg')
           AND it.start_date >= v_thang AND it.start_date < (v_thang + interval '1 month')::date) THEN
        RAISE EXCEPTION 'Phiếu % không có hạng mục hoa hồng trong kỳ % — không tính vào lương kỳ này',
          v_vid, to_char(v_thang, 'MM/YYYY') USING ERRCODE = '22023';
      END IF;
      -- Đã gán ô QL thì chỉ đúng người được gán mới nhận.
      SELECT l.manager_id INTO v_gan FROM app_private.commission_manager_links l WHERE l.voucher_id = v_vid;
      IF FOUND AND v_gan IS DISTINCT FROM v_staff THEN
        RAISE EXCEPTION 'Phiếu hoa hồng % đã gán cho quản lý khác — không tính vào lương người này', v_vid
          USING ERRCODE = '22023';
      END IF;
      SELECT * INTO v_cu FROM app_private.salary_commission_inclusions x
       WHERE x.voucher_id = v_vid AND x.period_month = v_thang;
      IF FOUND THEN
        IF v_cu.staff_id IS DISTINCT FROM v_staff THEN
          RAISE EXCEPTION 'Phiếu hoa hồng % đã tính vào lương kỳ % của người khác — không tính lần nữa',
            v_vid, to_char(v_cu.period_month, 'MM/YYYY') USING ERRCODE = '55000';
        END IF;
        CONTINUE;
      END IF;
      CONTINUE WHEN v_staff = ANY (v_da_chot);
      INSERT INTO app_private.salary_commission_inclusions
        (voucher_id, organization_id, staff_id, period_month, created_by)
      VALUES (v_vid, v_org, v_staff, v_thang, v_actor);
      v_dem := v_dem + 1;
    END LOOP;
  END LOOP;

  RETURN v_ket || jsonb_build_object('commission_marked', v_dem);
END
$function$;

-- ---------------------------------------------------------------------------
-- 6. Nghiệm thu: thân sau khi áp đúng bản này, trigger còn gắn, hàm mới không ai gọi thẳng được.
DO $sau$
DECLARE
  v_dong text[];
  v_md5 text;
  v_ten text;
BEGIN
  FOREACH v_dong SLICE 1 IN ARRAY ARRAY[
    ['app_private.guard_income_expense_owned_payload()', 'cd0b68b9f0777cc697828bae142c8cac'],
    ['public.income_expenses_check_profit_lock()', '0c369db6279747dbd4342c3caa7ba201'],
    ['public.income_expenses_check_lock()', '4251fd5b78874cc574b9e2b85912efb2'],
    ['app_private.rent_support_salary_assign_before_v1(uuid,uuid,bigint,text)', '5bf3fc6ba1650ce839f7698b6e7047c6'],
    ['app_private.rent_support_salary_lock_before_v2(date,jsonb,text)', 'd668366afc8fbf9cc5f764e0a2772a02']
  ] LOOP
    SELECT md5(replace(p.prosrc, chr(13), '')) INTO v_md5 FROM pg_proc p WHERE p.oid = to_regprocedure(v_dong[1]);
    IF v_md5 IS DISTINCT FROM v_dong[2] THEN
      RAISE EXCEPTION '% sau khi áp có md5 % — DỪNG.', v_dong[1], v_md5 USING ERRCODE = '55000';
    END IF;
  END LOOP;

  FOREACH v_dong SLICE 1 IN ARRAY ARRAY[
    ['a00_ie_owned_payload_freeze', 'app_private.guard_income_expense_owned_payload()'],
    ['a02_ie_profit_lock_upd', 'public.income_expenses_check_profit_lock()'],
    ['trg_ie_check_lock_upd', 'public.income_expenses_check_lock()']
  ] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_trigger t
                    WHERE t.tgrelid = 'public.income_expenses'::regclass
                      AND t.tgname = v_dong[1] AND t.tgenabled = 'O'
                      AND t.tgfoid = to_regprocedure(v_dong[2])) THEN
      RAISE EXCEPTION 'trigger % không còn gắn %', v_dong[1], v_dong[2] USING ERRCODE = '55000';
    END IF;
  END LOOP;

  FOREACH v_ten IN ARRAY ARRAY[
    'app_private.ie_has_live_posting_v1(uuid)',
    'app_private.ie_commission_to_salary_delta_ok_v1(public.income_expenses,public.income_expenses)',
    'app_private.rent_support_salary_assign_before_v1(uuid,uuid,bigint,text)',
    'app_private.rent_support_salary_lock_before_v2(date,jsonb,text)'
  ] LOOP
    IF has_function_privilege('anon', v_ten, 'EXECUTE')
       OR has_function_privilege('authenticated', v_ten, 'EXECUTE')
       OR NOT (SELECT p.prosecdef FROM pg_proc p WHERE p.oid = to_regprocedure(v_ten)) THEN
      RAISE EXCEPTION 'ACL / SECURITY DEFINER của % sai', v_ten USING ERRCODE = '55000';
    END IF;
  END LOOP;
END
$sau$;

COMMIT;
