-- =============================================================================
-- CHỐT SỔ CUỐI NĂM (25/12/2026): nhập số tiền thật của từng sổ, chủ công ty bấm chốt một lượt.
--
-- VÌ SAO
--   Nghi thức chốt sổ đã có (đề nghị → xác nhận → biên bản → khoá) nhưng ép ngày chốt bằng hôm nay, đòi hai người khác nhau
--   và phải làm từng sổ. Phiếu chênh lệch lại bị cộng vào tổng thu, tổng chi của các báo cáo.
--
-- LÀM GÌ (giữ nguyên nghi thức, bảng đề nghị, bảng biên bản)
--   1. Chốt được tới một ngày đã qua, lùi nhiều nhất 31 ngày. Số trên máy là số dư cuối ngày chốt, nên thu chi sau ngày chốt
--      không ảnh hưởng. Phiếu trong kỳ bị huỷ hay hoàn tác sau ngày chốt thì coi như chưa từng có (mục 0b). Phiếu chênh lệch,
--      biên bản và ngày khoá đều mang ngày chốt.
--   2. Chủ công ty tự xác nhận được sổ mình đếm, và xác nhận được đề nghị gửi cho chủ khác. Người khác vẫn cần chủ xác nhận.
--   3. Phiếu Chưa chi, Chờ thu không cản chốt sổ (khi công tắc thu_chi.mot_duong.v1 bật): chi, thu sau thì tiền vào ngày sau.
--   4. Hai RPC cho màn «Chốt sổ cuối năm»: đọc bảng sổ, và gửi số của MỘT sổ. Web gọi lần lượt từng sổ nên sổ hỏng không kéo
--      các sổ khác.
--   5. Sổ đã chốt vẫn cho bàn giao phiếu cũ, dời lịch phiếu lặp, gắn hợp đồng: các việc này không đổi số dư.
--   6. Phiếu chênh lệch không vào tổng thu, tổng chi của các báo cáo; vẫn hiện trong lịch sử sổ và vẫn tính vào số dư.
--
-- HOÀN TÁC một lần chốt: dùng reopen_cashbook_v1 có sẵn (nút Mở khoá, chỉ chủ công ty).
-- KHOÁ: khoá công ty trước, rồi sổ, rồi đề nghị — cùng thứ tự với lõi Chi. reopen_cashbook_v1 đang khoá ngược nên đổi theo.
-- AN TOÀN CHẠY LẠI: hàm bị thay ghim md5 trước và sau; thân lạ thì dừng. Đổi chữ ký hai hàm bằng tham số có mặc định nên web
--   và Hermes đang chạy gọi như cũ.
-- =============================================================================

BEGIN;

SET LOCAL lock_timeout = '15s';

-- ---------------------------------------------------------------------------
-- 0. GHIM THÂN CŨ của các hàm viết lại trọn thân
-- ---------------------------------------------------------------------------
DO $ghim$
DECLARE
  r record; v_md5 text; v_co boolean;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('cashbook_closing_blockers_v1', 'e15296de76aff8f045b8b7fbc84d448b', '7977c52ad1e48bafb0d3a671125f574f'),
    ('propose_cashbook_closing_v1',  '504299642c31ff01f4a8c80aaaa11daa', '02bdc516acc16d156a4cdfadd7e5d0c8')
  ) AS t(ten, md5_cu, md5_moi) LOOP
    v_co := false;
    FOR v_md5 IN SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_catalog.pg_proc p
                  WHERE p.pronamespace = 'public'::regnamespace AND p.proname = r.ten LOOP
      v_co := true;
      IF v_md5 NOT IN (r.md5_cu, r.md5_moi) THEN
        RAISE EXCEPTION 'Thân public.% không phải bản đã rà (đang có %) — lấy lại định nghĩa rồi rà lại, không đè', r.ten, v_md5 USING ERRCODE = '55000';
      END IF;
    END LOOP;
    IF NOT v_co THEN RAISE EXCEPTION 'Thiếu hàm public.%', r.ten USING ERRCODE = '55000'; END IF;
  END LOOP;
END
$ghim$;

-- ---------------------------------------------------------------------------
-- 0b. SỐ TRÊN MÁY ĐỂ CHỐT SỔ
-- ---------------------------------------------------------------------------
-- Bút toán đảo của Huỷ, Hoàn tác mang ngày bấm, còn khoản nó xoá có thể nằm trong kỳ chốt. Tính theo ngày bấm thì khoản đã huỷ
-- vẫn nằm trong số cuối kỳ: phiếu chênh lệch bù một lần, bút toán đảo bù thêm lần nữa. Ở đây bút toán đảo tính theo ngày của bút
-- toán gốc, nên: số dư hôm nay sau khi chốt = số người giữ nhập + thu chi thật sau ngày chốt.
-- cashbook_balance_as_of_v1 giữ nguyên: đó là số dư từng ngày của lịch sử sổ, theo đúng ngày bút toán.
CREATE OR REPLACE FUNCTION app_private.cashbook_closing_balance_v1(p_cashbook uuid, p_closed_through date)
 RETURNS numeric
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $function$
  SELECT a.initial_amount + COALESCE((
    SELECT sum(l.signed_amount)
      FROM public.income_expense_posting_lines l
      JOIN public.income_expense_postings p ON p.id = l.posting_id
      LEFT JOIN public.income_expense_postings g ON g.id = p.reversal_of_id
     WHERE l.account_id = a.id
       AND l.organization_id = a.organization_id
       AND p.event_kind IN ('POSTING', 'REVERSAL')
       AND COALESCE(g.posted_on, p.posted_on) <= p_closed_through
  ), 0::numeric)
  FROM public.accounts a
  WHERE a.id = p_cashbook;
$function$;
REVOKE ALL ON FUNCTION app_private.cashbook_closing_balance_v1(uuid, date) FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 1. ĐIỀU KIỆN CHỐT, xét theo ngày chốt
-- ---------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.cashbook_closing_blockers_v1(uuid);
CREATE OR REPLACE FUNCTION public.cashbook_closing_blockers_v1(p_cashbook uuid, p_closed_through date DEFAULT NULL)
 RETURNS TABLE(code text, blocking boolean, detail text, count_n integer)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'app_private', 'public'
AS $function$
DECLARE
  v_org uuid;
  v_is_virtual boolean;
  v_closed date;
  v_n integer;
  v_mot boolean;
  v_ngay date;
  v_ma text;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Chưa đăng nhập' USING ERRCODE = '42501'; END IF;
  SELECT a.organization_id, COALESCE(a.is_virtual, false)
    INTO v_org, v_is_virtual
  FROM public.accounts a WHERE a.id = p_cashbook AND a.deleted_at IS NULL;
  IF v_org IS NULL THEN
    RAISE EXCEPTION 'Không tìm thấy sổ quỹ' USING ERRCODE = '42501';
  END IF;
  IF NOT public.is_super_admin() AND NOT EXISTS (
    SELECT 1 FROM public.organization_memberships m
     WHERE m.user_id = auth.uid() AND m.organization_id = v_org AND m.status = 'ACTIVE'
  ) THEN
    RAISE EXCEPTION 'Không thuộc tổ chức của sổ quỹ' USING ERRCODE = '42501';
  END IF;
  v_ngay := COALESCE(p_closed_through, public.org_today_v1(v_org));
  v_mot := app_private.thu_chi_mot_duong_v1(v_org);

  IF v_is_virtual THEN
    code := 'VIRTUAL_CASHBOOK'; blocking := true; count_n := 0;
    detail := 'Sổ ảo (Thối / Làm tròn) không đếm tiền mặt được nên không chốt riêng. Nó đóng theo sổ mẹ.';
    RETURN NEXT;
  END IF;

  v_closed := app_private.cashbook_closed_through_v1(p_cashbook);
  IF v_closed IS NOT NULL AND v_closed >= v_ngay THEN
    code := 'ALREADY_CLOSED'; blocking := true; count_n := 0;
    detail := format('Sổ đã chốt tới %s. Muốn chốt lại thì chủ công ty mở khoá sổ trước.', to_char(v_closed, 'DD/MM/YYYY'));
    RETURN NEXT;
  END IF;

  IF EXISTS (SELECT 1 FROM app_private.cashbook_closure_requests r
              WHERE r.cashbook_id = p_cashbook AND r.status = 'PENDING') THEN
    code := 'CLOSURE_PENDING'; blocking := true; count_n := 1;
    detail := 'Sổ này đã có một đề nghị chốt đang chờ xác nhận. Huỷ đề nghị cũ trước.';
    RETURN NEXT;
  END IF;

  -- Luật cũ (công tắc tắt): duyệt phiếu sau khi chốt là đẻ bút toán TRONG kỳ vừa khoá nên phải dọn trước. Luật mới: tiền vào
  -- sổ ở ngày bấm Chi / Thu, tức sau ngày chốt, nên chỉ nhắc.
  SELECT count(*) INTO v_n FROM public.income_expenses ie
   WHERE ie.account_id = p_cashbook AND ie.deleted_at IS NULL
     AND ie.approval_status = 'UNAPPROVED' AND ie.voucher_date <= v_ngay;
  IF v_n > 0 THEN
    code := 'PENDING_APPROVAL'; blocking := NOT v_mot; count_n := v_n;
    detail := CASE WHEN v_mot
      THEN format('%s phiếu Chưa chi hoặc Chờ thu còn gắn sổ này. Vẫn chốt được, chi hoặc thu sau thì tiền vào ngày sau khi chốt.', v_n)
      ELSE format('%s phiếu còn Chờ duyệt trong kỳ. Duyệt hoặc huỷ hết trước khi chốt.', v_n) END;
    RETURN NEXT;
  END IF;

  SELECT count(*) INTO v_n FROM public.income_expenses ie
   WHERE ie.account_id = p_cashbook AND ie.deleted_at IS NULL
     AND ie.approval_status = 'APPROVED'
     AND COALESCE(ie.posting_status, 'UNPOSTED') = 'UNPOSTED'
     AND ie.voucher_date <= v_ngay;
  IF v_n > 0 THEN
    code := 'APPROVED_NOT_POSTED'; blocking := NOT v_mot; count_n := v_n;
    detail := CASE WHEN v_mot
      THEN format('%s phiếu cũ chưa vào sổ. Vẫn chốt được, chi hoặc thu sau thì tiền vào ngày sau khi chốt.', v_n)
      ELSE format('%s phiếu đã duyệt nhưng chưa ghi sổ. Ghi sổ hết thì số dư mới đúng.', v_n) END;
    RETURN NEXT;
  END IF;

  -- Phiên bàn giao tiền mặt đang chờ, lập tới hết ngày chốt: tiền đã rời tay mà sổ chưa trừ, đếm sẽ thiếu.
  SELECT count(*) INTO v_n FROM public.cash_handovers h
   WHERE (h.from_account_id = p_cashbook OR h.to_account_id = p_cashbook)
     AND h.status = 'PENDING'
     AND (h.created_at AT TIME ZONE app_private.org_timezone_v1(v_org))::date <= v_ngay;
  IF v_n > 0 THEN
    code := 'HANDOVER_PENDING'; blocking := true; count_n := v_n;
    detail := format('%s phiên bàn giao tiền mặt đang chờ. Xác nhận hoặc huỷ hết trước khi chốt, nếu không chúng sẽ kẹt.', v_n);
    RETURN NEXT;
  END IF;

  -- Phiên lập trong kỳ mà phiếu chuyển vào sổ sau ngày chốt: tiền rời tay trong kỳ, máy trừ ngoài kỳ. Chốt lúc này thì phiếu
  -- chênh lệch trừ một lần, phiếu chuyển trừ lần nữa. Ngày phiếu chuyển là ngày xác nhận, hoặc muộn hơn nếu sổ kia đã chốt.
  SELECT count(*), string_agg(h.code, ', ' ORDER BY h.code) INTO v_n, v_ma
    FROM public.cash_handovers h
   WHERE (h.from_account_id = p_cashbook OR h.to_account_id = p_cashbook)
     AND h.status = 'CONFIRMED'
     AND (h.created_at AT TIME ZONE app_private.org_timezone_v1(v_org))::date <= v_ngay
     AND EXISTS (SELECT 1 FROM public.income_expenses t
                  WHERE t.handover_transfer_id = h.id AND t.account_id = p_cashbook AND t.deleted_at IS NULL AND t.voucher_date > v_ngay);
  IF v_n > 0 THEN
    code := 'HANDOVER_CROSSES_CLOSING'; blocking := true; count_n := v_n;
    detail := format('Phiên bàn giao %s lập tới hết ngày %s nhưng tiền vào sổ sau ngày đó. Huỷ phiên, chốt với số tiền như chưa bàn giao, rồi bàn giao lại.',
                     v_ma, to_char(v_ngay, 'DD/MM/YYYY'));
    RETURN NEXT;
  END IF;

  -- CẢNH BÁO, không chặn: phiên CONFIRMED có phiếu gốc trong kỳ sắp khoá sẽ
  -- không huỷ được nữa (huỷ phiên là huỷ phiếu chuyển nằm trong kỳ đã đóng).
  SELECT count(DISTINCT h.id) INTO v_n
  FROM public.cash_handovers h
  JOIN public.income_expenses ie ON ie.handover_id = h.id
  WHERE h.status = 'CONFIRMED'
    AND (h.from_account_id = p_cashbook OR h.to_account_id = p_cashbook)
    AND ie.voucher_date <= v_ngay;
  IF v_n > 0 THEN
    code := 'HANDOVER_BECOMES_FINAL'; blocking := false; count_n := v_n;
    detail := format('%s phiên bàn giao đã xác nhận sẽ KHÔNG huỷ được nữa sau khi chốt.', v_n);
    RETURN NEXT;
  END IF;

  -- CẢNH BÁO: phiếu chưa có ảnh chứng từ. Sau khi chốt vẫn bổ sung ảnh được
  -- (quyết định #8) nên chỉ nhắc.
  SELECT count(*) INTO v_n FROM public.income_expenses ie
   WHERE ie.account_id = p_cashbook AND ie.deleted_at IS NULL
     AND ie.approval_status = 'APPROVED' AND ie.voucher_date <= v_ngay
     AND (ie.attachments IS NULL OR jsonb_array_length(COALESCE(ie.attachments, '[]'::jsonb)) = 0);
  IF v_n > 0 THEN
    code := 'MISSING_ATTACHMENTS'; blocking := false; count_n := v_n;
    detail := format('%s phiếu chưa có ảnh chứng từ. Sau khi chốt vẫn bổ sung được, nhưng nên chụp trước.', v_n);
    RETURN NEXT;
  END IF;

  -- Không ai đủ quyền xác nhận thì đề nghị sẽ treo vĩnh viễn — nói trước. Chủ công ty tự xác nhận được nên không cần người khác.
  IF NOT app_private.ie_actor_is_company_owner_v1(v_org, auth.uid()) THEN
    SELECT count(*) INTO v_n
    FROM public.organization_memberships m
    WHERE m.organization_id = v_org AND m.status = 'ACTIVE' AND m.user_id <> auth.uid()
      AND COALESCE((SELECT allowed FROM app_private.authorize_tenant_action_v3(
            m.user_id, v_org, 'cashbooks.close_confirm', NULL, p_cashbook)), false);
    IF v_n = 0 THEN
      code := 'NO_CONFIRMER'; blocking := true; count_n := 0;
      detail := 'Chưa có ai khác đủ quyền XÁC NHẬN nhận bàn giao sổ này. Nhờ quản trị cấp quyền "Xác nhận nhận bàn giao" cho người nhận trước.';
      RETURN NEXT;
    END IF;
  END IF;
END
$function$;
REVOKE ALL ON FUNCTION public.cashbook_closing_blockers_v1(uuid, date) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.cashbook_closing_blockers_v1(uuid, date) TO authenticated;

-- ---------------------------------------------------------------------------
-- 2. ĐỀ NGHỊ, XÁC NHẬN, HUỶ ĐỀ NGHỊ
-- ---------------------------------------------------------------------------
-- Luật «hai người khác nhau» nay nằm trong hai hàm dưới, có ngoại lệ cho chủ công ty.
ALTER TABLE app_private.cashbook_closure_requests DROP CONSTRAINT IF EXISTS closure_request_two_party_chk;

DROP FUNCTION IF EXISTS public.propose_cashbook_closing_v1(uuid, numeric, uuid, text);
CREATE OR REPLACE FUNCTION public.propose_cashbook_closing_v1(
  p_cashbook uuid, p_counted_balance numeric, p_confirmer uuid, p_note text DEFAULT NULL, p_closed_through date DEFAULT NULL)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'app_private', 'public'
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_org uuid;
  v_membership uuid;
  v_today date;
  v_ngay date;
  v_system numeric;
  v_blockers text;
  v_id uuid;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'Chưa đăng nhập' USING ERRCODE = '42501'; END IF;
  IF p_counted_balance = 'NaN'::numeric THEN
    RAISE EXCEPTION 'Số tiền đếm không hợp lệ' USING ERRCODE = '22023';
  END IF;
  IF p_counted_balance IS NULL THEN
    RAISE EXCEPTION 'Phải nhập số tiền thực đếm' USING ERRCODE = '22023';
  END IF;
  SELECT a.organization_id INTO v_org
  FROM public.accounts a WHERE a.id = p_cashbook AND a.deleted_at IS NULL;
  IF v_org IS NULL THEN RAISE EXCEPTION 'Không tìm thấy sổ quỹ' USING ERRCODE = '42501'; END IF;
  -- Công ty trước, sổ sau. FOR UPDATE trên sổ: đua với trigger khoá sổ (nó giữ FOR KEY SHARE khi ghi phiếu), nên phiếu đang
  -- chèn dở sẽ đụng độ thật thay vì lọt vào kỳ vừa bị đóng băng.
  PERFORM app_private.lock_org_for_decision_v1(v_org);
  PERFORM 1 FROM public.accounts a WHERE a.id = p_cashbook AND a.deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Không tìm thấy sổ quỹ' USING ERRCODE = '42501'; END IF;
  IF p_confirmer IS NULL
     OR (p_confirmer = v_actor AND NOT app_private.ie_actor_is_company_owner_v1(v_org, v_actor)) THEN
    RAISE EXCEPTION 'Phải chọn NGƯỜI KHÁC để xác nhận nhận bàn giao — chốt sổ cần cả hai bên.'
      USING ERRCODE = '22023';
  END IF;
  SELECT m.id INTO v_membership FROM public.organization_memberships m
   WHERE m.user_id = v_actor AND m.organization_id = v_org AND m.status = 'ACTIVE' LIMIT 1;
  IF NOT public.is_super_admin() THEN
    IF NOT COALESCE((SELECT allowed FROM app_private.authorize_tenant_action_v3(
         v_actor, v_org, 'cashbooks.close', NULL, p_cashbook)), false) THEN
      RAISE EXCEPTION 'Không có quyền đề nghị chốt sổ quỹ này' USING ERRCODE = '42501';
    END IF;
    -- Người ĐANG GIỮ sổ mới đếm được tiền trong két.
    PERFORM app_private.assert_cashbook_access_v2(v_org, p_cashbook, 'CUSTODIAN', v_membership);
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.organization_memberships m
     WHERE m.user_id = p_confirmer AND m.organization_id = v_org AND m.status = 'ACTIVE'
  ) THEN
    RAISE EXCEPTION 'Người xác nhận không thuộc tổ chức này' USING ERRCODE = '22023';
  END IF;
  IF NOT COALESCE((SELECT allowed FROM app_private.authorize_tenant_action_v3(
       p_confirmer, v_org, 'cashbooks.close_confirm', NULL, p_cashbook)), false) THEN
    RAISE EXCEPTION 'Người được chọn không có quyền xác nhận nhận bàn giao sổ này'
      USING ERRCODE = '42501';
  END IF;
  -- Ngày chốt: mặc định hôm nay. Chốt lùi thì số đếm phải là số CUỐI ngày đó, và số trên máy cũng lấy tới hết ngày đó, nên thu
  -- chi sau ngày chốt không lẫn vào phần chênh lệch.
  v_today := public.org_today_v1(v_org);
  v_ngay := COALESCE(p_closed_through, v_today);
  IF v_ngay > v_today THEN
    RAISE EXCEPTION 'Chưa tới ngày % nên chưa chốt được.', to_char(v_ngay, 'DD/MM/YYYY') USING ERRCODE = '22023';
  END IF;
  IF v_ngay < v_today - 31 THEN
    RAISE EXCEPTION 'Chỉ chốt lùi được nhiều nhất 31 ngày.' USING ERRCODE = '22023';
  END IF;
  SELECT string_agg(b.detail, ' | ') INTO v_blockers
  FROM public.cashbook_closing_blockers_v1(p_cashbook, v_ngay) b WHERE b.blocking;
  IF v_blockers IS NOT NULL THEN
    RAISE EXCEPTION 'Chưa chốt được: %', v_blockers USING ERRCODE = '55000';
  END IF;
  v_system := app_private.cashbook_closing_balance_v1(p_cashbook, v_ngay);
  INSERT INTO app_private.cashbook_closure_requests
    (organization_id, cashbook_id, closed_through, counted_balance, system_balance,
     note, proposed_by, proposed_by_membership, confirmer_user_id)
  VALUES
    (v_org, p_cashbook, v_ngay, round(p_counted_balance, 2), round(v_system, 2),
     nullif(btrim(COALESCE(p_note, '')), ''), v_actor, v_membership, p_confirmer)
  RETURNING id INTO v_id;
  RETURN jsonb_build_object(
    'request_id', v_id,
    'cashbook_id', p_cashbook,
    'closed_through', v_ngay,
    'counted_balance', round(p_counted_balance, 2),
    'system_balance', round(v_system, 2),
    'difference', round(p_counted_balance - v_system, 2),
    'basis', 'POSTING_TRUTH_BY_POSTED_ON',
    'status', 'PENDING'
  );
END
$function$;
REVOKE ALL ON FUNCTION public.propose_cashbook_closing_v1(uuid, numeric, uuid, text, date) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.propose_cashbook_closing_v1(uuid, numeric, uuid, text, date) TO authenticated;

-- ---------------------------------------------------------------------------
-- 3. VÁ CÁC HÀM ĐANG CHẠY
-- ---------------------------------------------------------------------------
-- Hai hàm của nghi thức, hai trigger khoá sổ, và mọi hàm báo cáo đang cộng phiếu chênh lệch vào tổng thu, tổng chi. Các hàm tính
-- lợi nhuận (fa_*, monthly_building_profit, landlord_settlement_*…) đã bỏ phiếu này sẵn vì nó mang business_result_accounting=false.
-- Ghim md5 trước và sau: thân đã là bản mới thì bỏ qua, thân lạ thì DỪNG, không đè.
DO $va_than_ham$
DECLARE
  -- Thân do migration sau trong cùng đợt để lại: chạy lại tệp này thì giữ nguyên, không đè.
  c_ban_sau CONSTANT text[] := ARRAY[
    'ca96c34dc300ab33517c70bce42b1c97', '6346e6c3b493e615d61b525e0342c7fe', '41f6e4b67967ade42015c9d98bdcfdd4',
    '46dfdd2052b29098846937131de263d6', '73c807831159693cc0c7aa43fc431ba9', '87885dc3f72e018d6edef404f2deeaad',
    'b57804c66254c93f4ea9e23843b09773', 'f32413117e10134c594d62a8cff500cb'];
  r record; v_oid oid; v_md5 text; v_def text; i int;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    -- Chủ công ty tự xác nhận được; phiếu chênh lệch tránh toà đã chốt lợi nhuận tháng đó.
    ('public.confirm_cashbook_closing_v1(uuid,numeric)', '080a1e19af70a2066b6f443689d48e61', '02675a0f60275a6cf00f6aa75fa60edc', ARRAY[
ARRAY[$v0a$  v_on_behalf boolean := false;
$v0a$,
$v0b$  v_on_behalf boolean := false;
  v_chu boolean;
$v0b$],
ARRAY[$v1a$  SELECT * INTO r FROM app_private.cashbook_closure_requests
   WHERE id = p_request FOR UPDATE;
$v1a$,
$v1b$  SELECT * INTO r FROM app_private.cashbook_closure_requests WHERE id = p_request;
  IF NOT FOUND THEN RAISE EXCEPTION 'Không tìm thấy đề nghị' USING ERRCODE = 'P0002'; END IF;
  -- Công ty trước, sổ sau, rồi tới đề nghị: cùng thứ tự với lõi Chi.
  PERFORM app_private.lock_org_for_decision_v1(r.organization_id);
  PERFORM 1 FROM public.accounts a WHERE a.id = r.cashbook_id FOR UPDATE;
  v_chu := app_private.ie_actor_is_company_owner_v1(r.organization_id, v_actor);
  SELECT * INTO r FROM app_private.cashbook_closure_requests
   WHERE id = p_request FOR UPDATE;
$v1b$],
ARRAY[$v2a$  IF v_actor = r.proposed_by THEN
$v2a$,
$v2b$  -- 25/12/2026 (chủ chốt): chủ công ty tự đếm, tự chốt được sổ mình giữ. Người khác vẫn cần người thứ hai.
  IF v_actor = r.proposed_by AND NOT v_chu THEN
$v2b$],
ARRAY[$v3a$  IF v_actor <> r.confirmer_user_id AND NOT public.is_super_admin() THEN
$v3a$,
$v3b$  IF v_actor <> r.confirmer_user_id AND NOT v_chu AND NOT public.is_super_admin() THEN
$v3b$],
ARRAY[$v4a$  v_on_behalf := (v_actor <> r.confirmer_user_id);
$v4a$,
$v4b$  v_on_behalf := (v_actor <> r.confirmer_user_id AND NOT v_chu);
$v4b$],
ARRAY[$v5a$  PERFORM 1 FROM public.accounts a WHERE a.id = r.cashbook_id FOR UPDATE;
  PERFORM app_private.lock_org_for_decision_v1(r.organization_id);

$v5a$,
$v5b$$v5b$],
ARRAY[$v6a$  FROM public.cashbook_closing_blockers_v1(r.cashbook_id) b
$v6a$,
$v6b$  FROM public.cashbook_closing_blockers_v1(r.cashbook_id, r.closed_through) b
$v6b$],
ARRAY[$v7a$    SELECT a.quick_default_building_id INTO v_bld FROM public.accounts a WHERE a.id = r.cashbook_id;
    IF v_bld IS NULL THEN
      SELECT b.id INTO v_bld FROM public.buildings b
       WHERE b.organization_id = r.organization_id AND b.deleted_at IS NULL
       ORDER BY b.created_at LIMIT 1;
    END IF;
    IF v_bld IS NULL THEN
      RAISE EXCEPTION 'Không tìm được toà để ghi phiếu chênh lệch — không chốt được sổ lệch.'
        USING ERRCODE = '55000';
$v7a$,
$v7b$    -- Toà mặc định của sổ trước, rồi toà lập sớm nhất. Toà đã chốt lợi nhuận tháng đó không nhận thêm phiếu nên bỏ qua.
    SELECT b.id INTO v_bld FROM public.buildings b
     WHERE b.organization_id = r.organization_id AND b.deleted_at IS NULL
       AND NOT app_private.profit_month_locked_v1(b.id, r.closed_through)
     ORDER BY (b.id = (SELECT a.quick_default_building_id FROM public.accounts a WHERE a.id = r.cashbook_id)) DESC NULLS LAST,
              b.created_at LIMIT 1;
    IF v_bld IS NULL THEN
      RAISE EXCEPTION 'Mọi toà đã chốt lợi nhuận tháng % nên không ghi được phiếu chênh lệch. Mở khoá lợi nhuận một toà rồi chốt sổ lại.',
        to_char(r.closed_through, 'MM/YYYY') USING ERRCODE = '55000';
$v7b$],
ARRAY[$v8a$  v_system := round(app_private.cashbook_balance_as_of_v1(r.cashbook_id, r.closed_through), 2);
$v8a$,
$v8b$  v_system := round(app_private.cashbook_closing_balance_v1(r.cashbook_id, r.closed_through), 2);
$v8b$],
ARRAY[$v9a$  v_after := round(app_private.cashbook_balance_as_of_v1(r.cashbook_id, r.closed_through), 2);
$v9a$,
$v9b$  v_after := round(app_private.cashbook_closing_balance_v1(r.cashbook_id, r.closed_through), 2);
$v9b$]
    ]),
    -- Mở khoá sổ: công ty trước, sổ sau. Thứ tự cũ (sổ trước) khoá chéo với chốt sổ.
    ('public.reopen_cashbook_v1(uuid,text,date,uuid,text)', '243fd52f8745d0dac0813c0188fd7f32', '2465fb9b48216d132d9ecb728d59838c', ARRAY[
ARRAY[$v0a$  -- Cùng khóa với chốt sổ và writer phiếu. Không khóa request sau accounts:
  -- confirm khóa request trước accounts; đọc pending rồi từ chối tránh đảo thứ tự.
  SELECT * INTO v_account FROM public.accounts a WHERE a.id = p_cashbook AND a.deleted_at IS NULL FOR UPDATE;
$v0a$,
$v0b$  -- Cùng khóa, cùng thứ tự với chốt sổ và lõi thu chi: công ty, rồi sổ. Không khóa request, chỉ đọc pending rồi từ chối.
  SELECT * INTO v_account FROM public.accounts a WHERE a.id = p_cashbook AND a.deleted_at IS NULL;
$v0b$],
ARRAY[$v1a$    RAISE EXCEPTION '[REOPEN_FORBIDDEN] Tổ chức của sổ không còn hoạt động.' USING ERRCODE = '42501';
  END IF;
$v1a$,
$v1b$    RAISE EXCEPTION '[REOPEN_FORBIDDEN] Tổ chức của sổ không còn hoạt động.' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_account FROM public.accounts a WHERE a.id = p_cashbook AND a.deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION '[REOPEN_FORBIDDEN] Không có quyền mở sổ này.' USING ERRCODE = '42501'; END IF;
$v1b$]
    ]),
    -- Chủ công ty rút được đề nghị của người giữ sổ để nhập lại.
    ('public.cancel_cashbook_closing_v1(uuid,text)', '97eb507c9902b6bc3de67cf7a5e1fd25', '3e260e286b71a86907552f0a4177dee9', ARRAY[
ARRAY[$v0a$  IF v_actor NOT IN (r.proposed_by, r.confirmer_user_id) AND NOT public.is_super_admin() THEN
$v0a$,
$v0b$  IF v_actor NOT IN (r.proposed_by, r.confirmer_user_id) AND NOT public.is_super_admin()
     AND NOT app_private.ie_actor_is_company_owner_v1(r.organization_id, v_actor) THEN
$v0b$]
    ]),
    -- Sổ đã chốt vẫn cho ghi cột không đụng tiền (cùng danh sách với income_expenses_check_profit_lock): bàn giao phiếu cũ, dời lịch phiếu lặp, gắn hợp đồng. Câu báo nói rõ phải làm gì.
    ('public.income_expenses_check_lock()', 'adaa68fbe4a2dbe995904bd5ea9b9444', 'd7863061a60b1b1e7c47e096d01e53d5', ARRAY[
ARRAY[$v0a$  v_name text;
BEGIN
$v0a$,
$v0b$  v_name text;
  v_mien text[] := ARRAY['repeat_remaining', 'repeat_next_date', 'handover_id',
                         'verified_at', 'verified_by', 'verified_by_name', 'verified_note',
                         'has_restricted_item', 'updated_at'];
BEGIN
$v0b$],
ARRAY[$v1a$    IF v_lock IS NOT NULL AND v_pairs.vdate <= v_lock THEN
$v1a$,
$v1b$    IF v_lock IS NOT NULL AND v_pairs.vdate <= v_lock THEN
      -- 25/12/2026: chỉ đổi cột không đụng tiền thì cho qua. Ba cột vòng đời chỉ miễn chiều NULL -> giá trị;
      -- contract_id chỉ miễn khi hàm tạo hợp đồng gắn phiếu cọc giữ chỗ.
      IF TG_OP = 'UPDATE' THEN
        IF OLD.posting_mode   IS NULL THEN v_mien := v_mien || 'posting_mode'::text; END IF;
        IF OLD.posting_status IS NULL THEN v_mien := v_mien || 'posting_status'::text; END IF;
        IF OLD.review_state   IS NULL THEN v_mien := v_mien || 'review_state'::text; END IF;
        IF OLD.contract_id IS NULL AND EXISTS (
          SELECT 1 FROM app_private.ie_flex_writer_xids w
           WHERE w.income_expense_id = OLD.id
             AND w.transaction_id = pg_current_xact_id()
             AND w.backend_pid = pg_backend_pid()
             AND w.scope = 'LINK_CONTRACT') THEN
          v_mien := v_mien || 'contract_id'::text;
        END IF;
        IF (to_jsonb(OLD) - v_mien) IS NOT DISTINCT FROM (to_jsonb(NEW) - v_mien) THEN
          RETURN NEW;
        END IF;
      END IF;
$v1b$],
ARRAY[$v2a$        '[CASHBOOK_CLOSED] Sổ quỹ "%" đã chốt & bàn giao tới ngày % — phiếu có ngày phát sinh ≤ ngày này không sửa/huỷ/xoá được nữa.',
        COALESCE(v_name, v_pairs.acct::text), v_lock
$v2a$,
$v2b$        '[CASHBOOK_CLOSED] Sổ quỹ "%" đã chốt tới hết ngày %. %',
        COALESCE(v_name, v_pairs.acct::text), to_char(v_lock, 'DD/MM/YYYY'),
        CASE WHEN TG_OP = 'INSERT' THEN 'Chọn ngày sau ngày chốt, hoặc nhờ chủ công ty mở khoá sổ.'
             ELSE 'Phiếu trong kỳ đã chốt không sửa, hoàn tác hay huỷ được; cần thì nhờ chủ công ty mở khoá sổ.' END
$v2b$]
    ]),
    -- Câu báo khi chi, thu hay hoàn tác vào kỳ đã chốt.
    ('public.income_expense_posting_lines_check_lock()', '857e6a143d7f74e0ecef06cfcd0ead55', 'edf6f4b07526df8d10a145761d18099f', ARRAY[
ARRAY[$v0a$      '[CASHBOOK_CLOSED] Sổ quỹ "%" đã chốt tới ngày % — không ghi thêm bút toán vào kỳ đã chốt.',
      COALESCE(v_name, v_acct::text), v_lock
$v0a$,
$v0b$      '[CASHBOOK_CLOSED] Sổ quỹ "%" đã chốt tới hết ngày %. %',
      COALESCE(v_name, v_acct::text), to_char(v_lock, 'DD/MM/YYYY'),
      CASE WHEN v_kind = 'REVERSAL' THEN 'Tiền trong kỳ đã chốt không hoàn tác được; cần thì nhờ chủ công ty mở khoá sổ.'
           ELSE 'Chọn ngày sau ngày chốt, hoặc nhờ chủ công ty mở khoá sổ.' END
$v0b$]
    ]),
    -- Phiếu THU theo cùng luật với phiếu chi: Chờ thu chưa có tiền trong sổ nên chốt sổ không khoá nó.
    ('app_private.thu_chi_ngay_vao_so_v1(income_expenses)', 'd75f07ae1ec8335f7cc3ed9e854f02ff', 'f5a169f40af86d0998094b8e81a79f1c', ARRAY[
ARRAY[$v0a$  IF p_ie.type IS DISTINCT FROM 'EXPENSE' OR NOT app_private.thu_chi_mot_duong_v1(p_ie.organization_id) THEN$v0a$,
$v0b$  IF NOT app_private.thu_chi_mot_duong_v1(p_ie.organization_id) THEN$v0b$]
    ]),
    -- Lập phiếu ngày cũ trên sổ đã chốt: nói rõ ngày chốt và cách làm tiếp. Tiền tố để web và Hermes nhận đúng loại lỗi.
    ('public.create_income_expense_v1(text,text,uuid,uuid,uuid,uuid,text,text,text,uuid,jsonb,boolean,text,date,jsonb,text)', '54b6dfe6ec214b4e1a82db74b90a82e4', 'e90848187d80f8202abd3e727ba06ec2', ARRAY[
ARRAY[$v0a$RAISE EXCEPTION 'Sổ quỹ đã khoá tại ngày phiếu';$v0a$,
$v0b$RAISE EXCEPTION '[CASHBOOK_CLOSED] Sổ quỹ đã khoá tại ngày phiếu: đã chốt tới hết ngày %. Chọn ngày sau ngày chốt, hoặc nhờ chủ công ty mở khoá sổ.',
        to_char(v_account_lock_date, 'DD/MM/YYYY');$v0b$]
    ]),
    -- Báo cáo Dòng tiền (web và Hermes).
    ('app_private.cash_flow_external_voucher_rows_v1(uuid,date,date,uuid[])', '9ea7ece7e8f3e762ba5b58e5eadb3fdb', '91b9bcad72c21b43db6da29adb3c7622', ARRAY[
ARRAY[$v0a$      AND COALESCE(ie.system_source, '') <> 'handover.transfer'
$v0a$,
$v0b$      AND COALESCE(ie.system_source, '') NOT IN ('handover.transfer', 'cashbook.closing.diff')
$v0b$]
    ]),
    -- Báo cáo bàn giao: đã thu, đã chi trong kỳ.
    ('public.cashbook_settlement_report(date,date)', '50d5c1fe2c026ee9680f519e53f2800f', '2197c9434c11400d688abdf717f48b5c', ARRAY[
ARRAY[$v0a$               WHERE ie.account_id = s.id AND ie.type='INCOME'
$v0a$,
$v0b$               WHERE ie.account_id = s.id AND ie.type='INCOME' AND ie.system_source IS DISTINCT FROM 'cashbook.closing.diff'
$v0b$],
ARRAY[$v1a$               WHERE ie.account_id = s.id AND ie.type='EXPENSE'
$v1a$,
$v1b$               WHERE ie.account_id = s.id AND ie.type='EXPENSE' AND ie.system_source IS DISTINCT FROM 'cashbook.closing.diff'
$v1b$]
    ]),
    -- Tỷ lệ chi phí trên doanh thu.
    ('public.real_estate_expense_ratio_v1(uuid,uuid[],date,date,text,uuid[])', 'e81232dc7f4c937f8ce35279db87d2a2', '80a29b6427291772bc6ddc8af4f41f4d', ARRAY[
ARRAY[$v0a$      AND ie.approval_status='APPROVED' AND ie.deleted_at IS NULL AND ie.voucher_date BETWEEN v_from AND v_to
$v0a$,
$v0b$      AND ie.approval_status='APPROVED' AND ie.deleted_at IS NULL AND ie.voucher_date BETWEEN v_from AND v_to
      AND ie.system_source IS DISTINCT FROM 'cashbook.closing.diff'
$v0b$]
    ]),
    -- Chi theo hạng mục (Hermes).
    ('public.ie_expense_categories_v1(uuid,uuid[],date,date,text,boolean)', '3528c9af1e8ef93d57c1293bc736bade', '21075d845141fe4e0f0647216657dd30', ARRAY[
ARRAY[$v0a$    AND ie.voucher_date BETWEEN p_from AND p_to
$v0a$,
$v0b$    AND ie.voucher_date BETWEEN p_from AND p_to AND ie.system_source IS DISTINCT FROM 'cashbook.closing.diff'
$v0b$]
    ]),
    -- Trợ lý AI: dòng tiền.
    ('public.copilot_report_cash_flow_v1(uuid,date,date,uuid,integer)', 'b7fc97938e8102259ca6bf9fa5344e63', '8c91abfa5c9d06b70d9cddad2817b87e', ARRAY[
ARRAY[$v0a$      AND p.posted_on BETWEEN p_tu AND p_den
$v0a$,
$v0b$      AND p.posted_on BETWEEN p_tu AND p_den
      AND ie.system_source IS DISTINCT FROM 'cashbook.closing.diff'
$v0b$]
    ]),
    -- Trợ lý AI: thu chi theo ngày.
    ('public.copilot_report_daily_cashbook_v1(uuid,date,date,uuid,integer)', '15c0be59ac5a7ae8eb54dd76d6c4695c', '209ebb7ebd807aafcac0cf13824c466b', ARRAY[
ARRAY[$v0a$      AND p.posted_on BETWEEN p_tu AND p_den
$v0a$,
$v0b$      AND p.posted_on BETWEEN p_tu AND p_den
      AND ie.system_source IS DISTINCT FROM 'cashbook.closing.diff'
$v0b$]
    ]),
    -- Trợ lý AI: tỷ lệ chi phí.
    ('public.copilot_report_expense_ratio_v1(uuid,date,date,uuid,integer)', '379dbadf262b1ca22ad2e30926d6ed12', '26eb1fbe7ebb82afde6d02e22df2ffa7', ARRAY[
ARRAY[$v0a$      AND (v_thay_han_che OR NOT COALESCE(ie.has_restricted_item, false))
$v0a$,
$v0b$      AND (v_thay_han_che OR NOT COALESCE(ie.has_restricted_item, false))
      AND ie.system_source IS DISTINCT FROM 'cashbook.closing.diff'
$v0b$]
    ]),
    -- Trợ lý AI: báo cáo bàn giao.
    ('public.copilot_cashbook_settlement_v2(uuid,date,date)', 'bf2693ca904e8857f676e008b506411d', '96907ab61d85361169813eff6ef1efbc', ARRAY[
ARRAY[$v0a$          AND ie.type = 'INCOME'
$v0a$,
$v0b$          AND ie.type = 'INCOME' AND ie.system_source IS DISTINCT FROM 'cashbook.closing.diff'
$v0b$],
ARRAY[$v1a$          AND ie.type = 'EXPENSE'
$v1a$,
$v1b$          AND ie.type = 'EXPENSE' AND ie.system_source IS DISTINCT FROM 'cashbook.closing.diff'
$v1b$]
    ]),
    -- Trợ lý AI: bàn giao tiền mặt.
    ('public.copilot_report_handover_v1(uuid,date,date,integer)', 'ff363b6f2e2f9a65b16818815e5170d1', '2f1cedafd30f88252927a446e3294f1e', ARRAY[
ARRAY[$v0a$ie.type='INCOME' AND ie.approval_status='APPROVED'
$v0a$,
$v0b$ie.type='INCOME' AND ie.approval_status='APPROVED' AND ie.system_source IS DISTINCT FROM 'cashbook.closing.diff'
$v0b$],
ARRAY[$v1a$ie.type='EXPENSE' AND ie.approval_status='APPROVED'
$v1a$,
$v1b$ie.type='EXPENSE' AND ie.approval_status='APPROVED' AND ie.system_source IS DISTINCT FROM 'cashbook.closing.diff'
$v1b$]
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

-- Người tự chốt sổ của mình thì không gửi thông báo cho chính mình.
DROP TRIGGER IF EXISTS z95_notify_closing_request ON app_private.cashbook_closure_requests;
CREATE TRIGGER z95_notify_closing_request
  AFTER INSERT ON app_private.cashbook_closure_requests
  FOR EACH ROW WHEN (NEW.status = 'PENDING' AND NEW.confirmer_user_id <> NEW.proposed_by)
  EXECUTE FUNCTION app_private.notify_closing_request_v1();
DROP TRIGGER IF EXISTS z95_notify_closing_done ON app_private.cashbook_closures;
CREATE TRIGGER z95_notify_closing_done
  AFTER INSERT ON app_private.cashbook_closures
  FOR EACH ROW WHEN (NEW.proposed_by IS DISTINCT FROM NEW.confirmed_by)
  EXECUTE FUNCTION app_private.notify_closing_done_v1();

-- ---------------------------------------------------------------------------
-- 4. HAI RPC CHO MÀN «CHỐT SỔ CUỐI NĂM»
-- ---------------------------------------------------------------------------
-- Bảng sổ tới hết một ngày. Chủ công ty thấy mọi sổ thật; người khác chỉ thấy sổ mình đang giữ.
-- VOLATILE vì hàm hỏi quyền khoá dòng công ty (FOR SHARE).
CREATE OR REPLACE FUNCTION public.cashbook_closing_sheet_v1(p_organization_id uuid, p_closed_through date)
 RETURNS TABLE(cashbook_id uuid, cashbook_name text, bank_name text, holder_name text, state text,
               system_balance numeric, counted_balance numeric, closed_through date,
               request_id uuid, closure_id bigint, stale boolean, can_enter boolean, can_close boolean)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'app_private', 'public'
AS $function$
#variable_conflict use_column
DECLARE
  v_actor uuid := auth.uid();
  v_chu boolean;
  v_super boolean := COALESCE(public.is_super_admin(), false);
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'Chưa đăng nhập' USING ERRCODE = '42501'; END IF;
  IF p_closed_through IS NULL THEN RAISE EXCEPTION 'Thiếu ngày chốt' USING ERRCODE = '22023'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.organization_memberships m
                  WHERE m.user_id = v_actor AND m.organization_id = p_organization_id AND m.status = 'ACTIVE') THEN
    RAISE EXCEPTION 'Không thuộc công ty này' USING ERRCODE = '42501';
  END IF;
  v_chu := app_private.ie_actor_is_company_owner_v1(p_organization_id, v_actor);

  RETURN QUERY
  WITH giu AS (
    SELECT b.cashbook_id AS so, string_agg(DISTINCT pr.full_name, ', ' ORDER BY pr.full_name) AS ten, bool_or(m.user_id = v_actor) AS toi
      FROM public.cashbook_possession_bindings b
      JOIN public.organization_memberships m ON m.id = b.membership_id AND m.status = 'ACTIVE'
      LEFT JOIN public.profiles pr ON pr.id = m.user_id
     WHERE b.organization_id = p_organization_id AND b.possession_kind = 'CUSTODIAN'
       AND b.valid_from <= now() AND (b.valid_to IS NULL OR b.valid_to > now())
     GROUP BY b.cashbook_id
  ), so AS (
    SELECT a.id, a.name::text AS ten, a.bank_name::text AS ngan_hang, g.ten AS nguoi_giu, COALESCE(g.toi, false) AS toi,
           app_private.cashbook_closed_through_v1(a.id) AS den,
           round(app_private.cashbook_closing_balance_v1(a.id, p_closed_through), 2) AS may
      FROM public.accounts a LEFT JOIN giu g ON g.so = a.id
     WHERE a.organization_id = p_organization_id AND a.deleted_at IS NULL AND NOT COALESCE(a.is_virtual, false)
       AND (v_chu OR COALESCE(g.toi, false))
       -- Sổ đã ngưng thì không nhập số được nữa; chỉ còn hiện khi kỳ này đã chốt trước lúc ngưng.
       AND (a.stopped_at IS NULL OR app_private.cashbook_closed_through_v1(a.id) >= p_closed_through)
  )
  SELECT s.id, s.ten, s.ngan_hang, s.nguoi_giu,
         CASE WHEN s.den >= p_closed_through THEN 'CLOSED' WHEN r.id IS NOT NULL THEN 'PENDING' ELSE 'OPEN' END,
         -- Sổ đã chốt: hiện số trên máy TRƯỚC khi lập phiếu chênh lệch, để cột chênh lệch còn nghĩa.
         COALESCE(c.system_balance, s.may),
         COALESCE(c.counted_balance, r.counted_balance),
         s.den, r.id, c.id,
         COALESCE(r.system_balance <> s.may, false),
         COALESCE(s.den < p_closed_through, true)
           AND (v_super OR (s.toi AND COALESCE((SELECT q.allowed FROM app_private.authorize_tenant_action_v3(
                  v_actor, p_organization_id, 'cashbooks.close', NULL, s.id) q), false))),
         v_chu
    FROM so s
    LEFT JOIN LATERAL (
      SELECT x.id, x.counted_balance, x.system_balance FROM app_private.cashbook_closures x
       WHERE x.cashbook_id = s.id AND x.closed_through = p_closed_through AND s.den >= p_closed_through
         AND x.id > COALESCE((SELECT max(o.last_closure_id) FROM app_private.cashbook_reopenings o WHERE o.cashbook_id = s.id), 0)
       ORDER BY x.id DESC LIMIT 1) c ON true
    LEFT JOIN app_private.cashbook_closure_requests r
      ON r.cashbook_id = s.id AND r.status = 'PENDING' AND r.closed_through = p_closed_through
         AND NOT COALESCE(s.den >= p_closed_through, false)
   ORDER BY s.ten, s.id;
END
$function$;
REVOKE ALL ON FUNCTION public.cashbook_closing_sheet_v1(uuid, date) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.cashbook_closing_sheet_v1(uuid, date) TO authenticated;

-- Gửi số thật của MỘT sổ. Người giữ sổ: thành đề nghị chờ chủ chốt. Chủ công ty: chốt luôn (dùng đề nghị sẵn có nếu cùng số).
-- Bấm lại cùng số thì trả lại kết quả cũ, không lập thêm gì.
CREATE OR REPLACE FUNCTION public.cashbook_closing_submit_v1(
  p_cashbook uuid, p_closed_through date, p_counted_balance numeric, p_system_balance numeric)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'app_private', 'public'
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_org uuid;
  v_chu boolean;
  v_giu boolean;
  v_so numeric := round(p_counted_balance, 2);
  v_may numeric;
  v_nguoi_ky uuid;
  v_de_nghi uuid;
  v_kq jsonb;
  r app_private.cashbook_closure_requests%ROWTYPE;
  c app_private.cashbook_closures%ROWTYPE;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'Chưa đăng nhập' USING ERRCODE = '42501'; END IF;
  IF p_closed_through IS NULL OR v_so IS NULL OR v_so = 'NaN'::numeric OR p_system_balance IS NULL THEN
    RAISE EXCEPTION 'Phải nhập số tiền thật của sổ' USING ERRCODE = '22023';
  END IF;
  SELECT a.organization_id INTO v_org
    FROM public.accounts a
    JOIN public.organization_memberships m ON m.organization_id = a.organization_id AND m.user_id = v_actor AND m.status = 'ACTIVE'
   WHERE a.id = p_cashbook AND a.deleted_at IS NULL LIMIT 1;
  IF v_org IS NULL THEN RAISE EXCEPTION 'Không tìm thấy sổ quỹ' USING ERRCODE = '42501'; END IF;
  PERFORM app_private.lock_org_for_decision_v1(v_org);
  PERFORM 1 FROM public.accounts a WHERE a.id = p_cashbook FOR UPDATE;
  v_chu := app_private.ie_actor_is_company_owner_v1(v_org, v_actor);
  v_giu := EXISTS (
    SELECT 1 FROM public.cashbook_possession_bindings b
      JOIN public.organization_memberships m ON m.id = b.membership_id AND m.user_id = v_actor AND m.status = 'ACTIVE'
     WHERE b.organization_id = v_org AND b.cashbook_id = p_cashbook AND b.possession_kind = 'CUSTODIAN'
       AND b.valid_from <= now() AND (b.valid_to IS NULL OR b.valid_to > now()));
  -- Hai hàm nghi thức tự kiểm quyền khi ghi; hai lối trả kết quả cũ dưới đây không ghi gì nên phải kiểm ở đây.
  IF NOT v_chu AND NOT v_giu THEN
    RAISE EXCEPTION 'Bạn không giữ sổ này nên không nhập số được' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO c FROM app_private.cashbook_closures x
   WHERE x.cashbook_id = p_cashbook AND x.closed_through = p_closed_through
     AND app_private.cashbook_closed_through_v1(p_cashbook) >= p_closed_through
     AND x.id > COALESCE((SELECT max(o.last_closure_id) FROM app_private.cashbook_reopenings o WHERE o.cashbook_id = p_cashbook), 0)
   ORDER BY x.id DESC LIMIT 1;
  IF FOUND AND c.counted_balance = v_so THEN
    RETURN jsonb_build_object('cashbook_id', p_cashbook, 'status', 'CONFIRMED', 'closure_id', c.id, 'closed_through', p_closed_through,
      'difference', c.counted_balance - c.system_balance, 'lap', true);
  END IF;

  v_may := round(app_private.cashbook_closing_balance_v1(p_cashbook, p_closed_through), 2);
  IF c.id IS NULL AND v_may <> round(p_system_balance, 2) THEN
    RAISE EXCEPTION 'Số trên máy vừa đổi vì có thu chi mới. Xem lại số thật rồi bấm lại.' USING ERRCODE = 'PT409';
  END IF;

  SELECT * INTO r FROM app_private.cashbook_closure_requests q
   WHERE q.cashbook_id = p_cashbook AND q.status = 'PENDING' FOR UPDATE;
  IF FOUND THEN
    IF r.closed_through = p_closed_through AND r.counted_balance = v_so AND r.system_balance = v_may
       AND (v_chu OR r.proposed_by = v_actor) THEN
      v_de_nghi := r.id;
    ELSE
      PERFORM public.cancel_cashbook_closing_v1(r.id, 'Nhập lại số ở bảng chốt sổ');
    END IF;
  END IF;

  IF v_de_nghi IS NULL THEN
    IF NOT v_giu AND NOT COALESCE(public.is_super_admin(), false) THEN
      RAISE EXCEPTION 'Người giữ sổ chưa nhập số thật. Khi họ gửi số rồi bạn chốt được.' USING ERRCODE = '42501';
    END IF;
    IF v_chu THEN
      v_nguoi_ky := v_actor;
    ELSE
      -- Gửi cho một chủ công ty ký được sổ này, ưu tiên người đang giữ sổ. Chủ nào cũng chốt được.
      SELECT m.user_id INTO v_nguoi_ky FROM public.organization_memberships m
       WHERE m.organization_id = v_org AND m.status = 'ACTIVE' AND m.user_id <> v_actor
         AND app_private.ie_actor_is_company_owner_v1(v_org, m.user_id)
         AND COALESCE((SELECT q.allowed FROM app_private.authorize_tenant_action_v3(
               m.user_id, v_org, 'cashbooks.close_confirm', NULL, p_cashbook) q), false)
       ORDER BY EXISTS (SELECT 1 FROM public.cashbook_possession_bindings b
                         WHERE b.membership_id = m.id AND b.possession_kind = 'CUSTODIAN'
                           AND b.valid_from <= now() AND (b.valid_to IS NULL OR b.valid_to > now())) DESC, m.id
       LIMIT 1;
      IF v_nguoi_ky IS NULL THEN
        RAISE EXCEPTION 'Chưa có chủ công ty nào được quyền xác nhận chốt sổ này.' USING ERRCODE = '55000';
      END IF;
    END IF;
    v_kq := public.propose_cashbook_closing_v1(p_cashbook, v_so, v_nguoi_ky, NULL, p_closed_through);
    v_de_nghi := (v_kq->>'request_id')::uuid;
  ELSIF NOT v_chu THEN
    RETURN jsonb_build_object('cashbook_id', p_cashbook, 'status', 'PENDING', 'request_id', r.id, 'closed_through', p_closed_through,
      'difference', r.counted_balance - r.system_balance, 'lap', true);
  END IF;

  IF v_chu THEN
    v_kq := public.confirm_cashbook_closing_v1(v_de_nghi, v_so);
  END IF;
  RETURN jsonb_build_object('cashbook_id', p_cashbook, 'status', v_kq->>'status', 'request_id', v_de_nghi, 'closure_id', v_kq->'closure_id',
    'closed_through', p_closed_through, 'difference', (v_kq->>'difference')::numeric, 'lap', false);
END
$function$;
REVOKE ALL ON FUNCTION public.cashbook_closing_submit_v1(uuid, date, numeric, numeric) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.cashbook_closing_submit_v1(uuid, date, numeric, numeric) TO authenticated;

-- ---------------------------------------------------------------------------
-- 5. TỰ KIỂM TRƯỚC KHI KẾT THÚC: thiếu một thứ thì cả migration quay lui
-- ---------------------------------------------------------------------------
DO $kiem_sau$
DECLARE
  v_f text;
  v_thieu text := '';
BEGIN
  FOREACH v_f IN ARRAY ARRAY[
    'public.cashbook_closing_blockers_v1(uuid,date)', 'public.propose_cashbook_closing_v1(uuid,numeric,uuid,text,date)',
    'public.confirm_cashbook_closing_v1(uuid,numeric)', 'public.cancel_cashbook_closing_v1(uuid,text)',
    'public.cashbook_closing_sheet_v1(uuid,date)', 'public.cashbook_closing_submit_v1(uuid,date,numeric,numeric)'] LOOP
    IF NOT has_function_privilege('authenticated', v_f, 'EXECUTE') THEN v_thieu := v_thieu || ' ' || v_f || ' (web chưa gọi được)'; END IF;
    IF has_function_privilege('anon', v_f, 'EXECUTE') THEN v_thieu := v_thieu || ' ' || v_f || ' (đang mở cho người chưa đăng nhập)'; END IF;
  END LOOP;
  -- Hai chữ ký cùng tên thì PostgREST không biết chọn hàm nào.
  IF (SELECT count(*) FROM pg_catalog.pg_proc p WHERE p.pronamespace = 'public'::regnamespace
       AND p.proname IN ('cashbook_closing_blockers_v1', 'propose_cashbook_closing_v1')) <> 2 THEN
    v_thieu := v_thieu || ' chữ ký cũ của hàm chốt sổ chưa mất';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_constraint WHERE conname = 'closure_request_two_party_chk') THEN
    v_thieu := v_thieu || ' ràng buộc hai người chưa gỡ';
  END IF;
  IF (SELECT count(*) FROM pg_catalog.pg_trigger t WHERE t.tgenabled = 'O' AND t.tgqual IS NOT NULL
       AND t.tgname IN ('z95_notify_closing_request', 'z95_notify_closing_done')) <> 2 THEN
    v_thieu := v_thieu || ' trigger báo chốt sổ';
  END IF;
  -- Mọi bước của chốt sổ phải cùng một số trên máy.
  SELECT v_thieu || COALESCE(string_agg(' ' || p.proname || ' (chưa dùng số dư chốt sổ)', ''), '') INTO v_thieu FROM pg_catalog.pg_proc p
   WHERE p.pronamespace = 'public'::regnamespace
     AND p.proname IN ('propose_cashbook_closing_v1', 'confirm_cashbook_closing_v1', 'cashbook_closing_sheet_v1', 'cashbook_closing_submit_v1')
     AND (p.prosrc LIKE '%cashbook_balance_as_of_v1%' OR p.prosrc NOT LIKE '%cashbook_closing_balance_v1%');
  IF v_thieu <> '' THEN RAISE EXCEPTION 'Chưa đủ:%', v_thieu USING ERRCODE = '55000'; END IF;
END
$kiem_sau$;

NOTIFY pgrst, 'reload schema';

COMMIT;
