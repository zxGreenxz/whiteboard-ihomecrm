-- LỢI NHUẬN THEO THÁNG PHÁT SINH (chủ chốt 25/12/2026).
-- Phiếu CHI hệ thống lập nằm "Chưa chi" (UNAPPROVED) cho tới khi người giữ sổ bấm Chi, có khi sang
-- tháng sau. Vì vậy từ kỳ 12/2026:
--   1. lợi nhuận của tháng phát sinh cộng cả phiếu CHI chưa chi, trừ phiếu đang "cần rà"
--      (review_state = CHANGES_REQUESTED). Phiếu THU vẫn chỉ tính khi đã duyệt;
--   2. phiếu CHI chưa chi không chặn chốt tháng. Phiếu THU chờ duyệt và phiếu CHI cần rà vẫn chặn;
--   3. tháng đã chốt vẫn Chi, Hoàn tác về Chưa chi, thêm ảnh, chuyển hoa hồng sang trả qua lương được,
--      vì khoản đó đã nằm trong số chốt. Sửa tiền, toà, kỳ, hạng mục và huỷ vẫn bị khoá.
-- Kỳ trước 12/2026 giữ nguyên luật cũ và từng đồng.
-- Lùi: nạp lại thân cũ của các hàm trong khối vá (md5 cũ ghi ở từng dòng). Không có dữ liệu nào bị đổi.
BEGIN;
SET LOCAL lock_timeout = '15s';

-- MỐC nằm ở MỘT chỗ. Hàm SQL một câu, không SET, để Postgres nhúng thẳng vào câu gọi.
-- Đặt ở public vì profit_report_month_rows_v1 chạy bằng quyền người xem, mà người xem không có quyền
-- vào schema app_private.
CREATE OR REPLACE FUNCTION public.profit_unpaid_expense_since_v1()
 RETURNS date
 LANGUAGE sql
 IMMUTABLE PARALLEL SAFE
AS $function$
  SELECT DATE '2026-12-01'
$function$;
COMMENT ON FUNCTION public.profit_unpaid_expense_since_v1() IS
  'Kỳ lợi nhuận đầu tiên tính cả phiếu CHI chưa chi. Không đổi lùi: tháng trước mốc đã chốt và chia theo luật cũ.';

-- ĐIỀU KIỆN cũng nằm ở MỘT chỗ: trạng thái nào của phiếu CHI chưa chi được tính vào lợi nhuận.
-- Chỉ xét trạng thái; người gọi tự xét kỳ so với mốc.
CREATE OR REPLACE FUNCTION public.profit_unpaid_expense_counted_v1(p_type text, p_approval text, p_review text)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE PARALLEL SAFE
AS $function$
  SELECT p_type = 'EXPENSE' AND p_approval = 'UNAPPROVED' AND p_review IS DISTINCT FROM 'CHANGES_REQUESTED'
$function$;
COMMENT ON FUNCTION public.profit_unpaid_expense_counted_v1(text, text, text) IS
  'Phiếu CHI chưa chi có được tính vào lợi nhuận tháng phát sinh không (từ kỳ profit_unpaid_expense_since_v1). Phiếu cần rà thì không.';

REVOKE ALL ON FUNCTION public.profit_unpaid_expense_since_v1() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.profit_unpaid_expense_counted_v1(text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.profit_unpaid_expense_since_v1() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.profit_unpaid_expense_counted_v1(text, text, text) TO authenticated, service_role;

-- Như profit_line_locked_month_v1 nhưng chỉ xét tháng từ p_since. Phiếu CHI chưa chi trải tháng 11 và 12
-- chỉ được tính ở tháng 12, nên tháng 11 đã chốt không phải là tháng của nó.
CREATE OR REPLACE FUNCTION app_private.profit_line_locked_month_since_v1(
  p_building uuid, p_voucher_date date, p_start date, p_end date, p_since date)
 RETURNS date
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  SELECT pg_catalog.min(m.m)
    FROM app_private.profit_line_months_v1(p_voucher_date, p_start, p_end) AS m(m)
   WHERE m.m >= p_since
     AND app_private.profit_month_locked_v1(p_building, m.m)
$function$;
REVOKE ALL ON FUNCTION app_private.profit_line_locked_month_since_v1(uuid, date, date, date, date)
  FROM PUBLIC, anon, authenticated, service_role;

-- Phiếu có chạm tháng đã chốt TRƯỚC mốc không (theo ngày phiếu, hoặc theo kỳ đang tính lợi nhuận).
-- Có thì giữ nguyên khoá cũ: ở các tháng đó phiếu chưa chi chưa từng được tính.
CREATE OR REPLACE FUNCTION app_private.ie_touches_old_closed_profit_v1(
  p_row public.income_expenses, p_gom_da_chot boolean)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  SELECT COALESCE(p_row.voucher_date < public.profit_unpaid_expense_since_v1()
                  AND app_private.profit_month_locked_v1(p_row.building_id, p_row.voucher_date), false)
      OR COALESCE(app_private.ie_profit_period_locked_month_v1(p_row, p_gom_da_chot)
                  < public.profit_unpaid_expense_since_v1(), false)
$function$;
REVOKE ALL ON FUNCTION app_private.ie_touches_old_closed_profit_v1(public.income_expenses, boolean)
  FROM PUBLIC, anon, authenticated, service_role;

-- Lượt CHI hoặc HOÀN TÁC một phiếu CHI của tháng đã chốt: đúng là chỉ đổi dấu duyệt, dấu ghi sổ và sổ quỹ,
-- lợi nhuận tháng giữ nguyên. Trigger tự kiểm, không tin lời writer.
CREATE OR REPLACE FUNCTION app_private.ie_expense_pay_delta_ok_v1(
  p_old public.income_expenses, p_new public.income_expenses)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $function$
DECLARE
  v_doi text[] := ARRAY['approval_status', 'approved_by', 'approved_at', 'approval_version', 'approval_request_id',
                        'review_state', 'review_reason', 'review_version', 'review_owner_membership_id',
                        'review_deadline', 'change_field_mask',
                        'posting_status', 'active_posting_id_v2', 'posting_id', 'reversed_by_posting_id',
                        'posted_at_v2', 'posting_version', 'account_id', 'updated_at'];
BEGIN
  -- Trước và sau đều phải là phiếu CHI đang được tính: đã duyệt, hoặc chưa chi mà không bị cần rà.
  IF p_old.type IS DISTINCT FROM 'EXPENSE' OR p_old.deleted_at IS NOT NULL
     OR NOT (p_old.approval_status = 'APPROVED'
             OR public.profit_unpaid_expense_counted_v1(p_old.type, p_old.approval_status, p_old.review_state))
     OR NOT (p_new.approval_status = 'APPROVED'
             OR public.profit_unpaid_expense_counted_v1(p_new.type, p_new.approval_status, p_new.review_state)) THEN
    RETURN false;
  END IF;

  -- Không cột nào khác được đổi (số tiền, ngày, toà, hạng mục, cờ KQKD, ảnh, ghi chú, xoá…).
  IF p_old.posting_mode IS NULL THEN v_doi := v_doi || 'posting_mode'::text; END IF;
  IF (to_jsonb(p_old) - v_doi) IS DISTINCT FROM (to_jsonb(p_new) - v_doi) THEN
    RETURN false;
  END IF;

  -- Tháng đã chốt trước mốc: ở đó duyệt một phiếu chưa chi là làm đổi số đã chia.
  IF app_private.ie_touches_old_closed_profit_v1(p_old, true)
     OR app_private.ie_touches_old_closed_profit_v1(p_new, false) THEN
    RETURN false;
  END IF;

  -- Chỉ đổi dấu duyệt (vd chốt lương duyệt phiếu hoa hồng trả qua lương).
  IF (p_old.posting_status, p_old.active_posting_id_v2, p_old.posting_id, p_old.reversed_by_posting_id,
      p_old.posted_at_v2, p_old.posting_version, p_old.account_id)
     IS NOT DISTINCT FROM
     (p_new.posting_status, p_new.active_posting_id_v2, p_new.posting_id, p_new.reversed_by_posting_id,
      p_new.posted_at_v2, p_new.posting_version, p_new.account_id) THEN
    RETURN p_new.approval_status IS DISTINCT FROM p_old.approval_status
       AND (p_new.approval_status = 'APPROVED' OR p_new.posting_status IS DISTINCT FROM 'POSTED');
  END IF;

  -- Đổi dấu ghi sổ hoặc sổ quỹ: phải là luồng vòng đời V2 của CHÍNH phiếu trong CHÍNH giao dịch này.
  IF NOT EXISTS (
       SELECT 1 FROM app_private.ie_transition_authorization tk
        WHERE tk.income_expense_id = p_old.id
          AND tk.xid = pg_current_xact_id()
          AND tk.purpose = 'FINANCE_V2_LIFECYCLE') THEN
    RETURN false;
  END IF;

  IF p_new.posting_status = 'POSTED' THEN
    -- Đã chi: trỏ đúng bút toán thật của phiếu, chưa bị đảo, ở đúng sổ ghi trên phiếu.
    RETURN p_new.approval_status = 'APPROVED'
       AND EXISTS (
             SELECT 1 FROM public.income_expense_postings p
              WHERE p.id = p_new.active_posting_id_v2
                AND p.voucher_id = p_new.id
                AND p.event_kind = 'POSTING'
                AND p.account_id = p_new.account_id
                AND NOT EXISTS (SELECT 1 FROM public.income_expense_postings dao
                                 WHERE dao.reversal_of_id = p.id));
  END IF;
  -- Chưa chi / vừa hoàn tác: sổ quỹ không còn bút toán nào của phiếu.
  RETURN p_new.active_posting_id_v2 IS NULL
     AND NOT app_private.ie_has_live_posting_v1(p_new.id);
END
$function$;
REVOKE ALL ON FUNCTION app_private.ie_expense_pay_delta_ok_v1(public.income_expenses, public.income_expenses)
  FROM PUBLIC, anon, authenticated, service_role;

-- Vá thân hàm đang chạy: ghim md5 trước và sau. Thân đã là bản mới thì bỏ qua, thân lạ thì DỪNG, không đè.
DO $va_than_ham$
DECLARE
  r record; v_oid oid; v_md5 text; v_def text; i int;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    -- Nguồn duy nhất của báo cáo và chốt lợi nhuận: từ kỳ mốc cộng cả phiếu CHI chưa chi.
    ('public.fa_accrual_allocations(date,date,uuid[])', '31204e1e440e0836d1dde1eabf3d56d4', '757cbaa935e244c44ce201a930666e55', ARRAY[
ARRAY[$v0a$             THEN to_date(invoice.billing_month, 'YYYY-MM')
           END AS inv_month
    FROM allowed
$v0a$,
$v0b$             THEN to_date(invoice.billing_month, 'YYYY-MM')
           END AS inv_month,
           voucher.approval_status = 'UNAPPROVED' AS chua_chi
    FROM allowed
$v0b$],
ARRAY[$v1a$      AND voucher.approval_status = 'APPROVED'
$v1a$,
$v1b$      -- 25/12/2026: chi phí tính theo tháng PHÁT SINH, nên từ kỳ mốc phiếu CHI chưa chi cũng vào lợi
      -- nhuận (trừ phiếu cần rà). Phiếu THU vẫn chỉ tính khi đã duyệt.
      AND (voucher.approval_status = 'APPROVED'
           OR (p_end_date >= public.profit_unpaid_expense_since_v1()
               AND public.profit_unpaid_expense_counted_v1(voucher.type, voucher.approval_status, voucher.review_state)))
$v1b$],
ARRAY[$v2a$  WHERE unioned.m BETWEEN win.w_start AND win.w_end;
$v2a$,
$v2b$  WHERE unioned.m BETWEEN win.w_start AND win.w_end
    -- Phần của phiếu chưa chi rơi vào kỳ trước mốc thì không tính: các tháng đó giữ nguyên từng đồng.
    AND (unioned.m >= public.profit_unpaid_expense_since_v1()
         OR unioned.id NOT IN (SELECT vouchers.id FROM vouchers WHERE vouchers.chua_chi));
$v2b$]
    ]),
    -- Dấu nguồn v2.2 phải lấy đúng tập phiếu của fa_accrual_allocations. Dấu không chứa trạng thái phiếu nên Chi hay Hoàn tác không làm nó đổi.
    ('app_private.current_profit_building_source_hash_v2(uuid)', '7bae4d20612c097460a8c516c5282b5b', 'd6ae0f1d091c8ce47f05faecd4cdb51c', ARRAY[
ARRAY[$v0a$      AND voucher.approval_status = 'APPROVED'
$v0a$,
$v0b$      -- 25/12/2026: cùng tập phiếu với fa_accrual_allocations (từ kỳ mốc gồm cả phiếu CHI chưa chi).
      AND (voucher.approval_status = 'APPROVED'
           OR (v_profit.period_month >= public.profit_unpaid_expense_since_v1()
               AND public.profit_unpaid_expense_counted_v1(voucher.type, voucher.approval_status, voucher.review_state)))
$v0b$]
    ]),
    -- Từ kỳ mốc phiếu CHI chưa chi không chặn chốt tháng; phiếu THU chờ và phiếu CHI cần rà vẫn chặn.
    ('app_private.guard_profit_month_lock_pending_v1()', 'eb93654433e2815f229d0df8b5b24c17', 'b6467cd634727a804d2d0db7f89aa823', ARRAY[
ARRAY[$v0a$      SELECT COALESCE(NULLIF(ie.code, ''), 'phiếu chưa có mã') AS nhan,
$v0a$,
$v0b$      SELECT COALESCE(NULLIF(ie.code, ''), 'phiếu chưa có mã')
             -- 25/12/2026: từ kỳ mốc chỉ còn hai loại chặn chốt, nói rõ loại nào để biết phải làm gì.
             || CASE WHEN NEW.period_month < public.profit_unpaid_expense_since_v1() THEN ''
                     WHEN ie.type = 'EXPENSE' THEN ' (phiếu chi đang cần rà)'
                     ELSE ' (phiếu thu chờ duyệt)' END AS nhan,
$v0b$],
ARRAY[$v1a$                       AND m.m = date_trunc('month', NEW.period_month)::date)))
         AND ie.approval_status = 'UNAPPROVED'
$v1a$,
$v1b$                       AND m.m = date_trunc('month', NEW.period_month)::date))
              -- 25/12/2026: phiếu CHI cần rà theo hoá đơn của tháng đang chốt. Phiếu này chưa được tính,
              -- rà xong là vào lợi nhuận tháng, nên phải xong trước khi chốt.
              OR (NEW.period_month >= public.profit_unpaid_expense_since_v1()
                  AND ie.type = 'EXPENSE'
                  AND ie.business_result_accounting IS DISTINCT FROM false
                  AND app_private.ie_invoice_month_v1(ie.invoice_id) = date_trunc('month', NEW.period_month)::date))
         AND ie.approval_status = 'UNAPPROVED'
         -- 25/12/2026: từ kỳ mốc phiếu CHI chưa chi đã nằm trong lợi nhuận tháng phát sinh, Chi lúc nào
         -- cũng không đổi số, nên không còn lý do chặn chốt.
         AND NOT (NEW.period_month >= public.profit_unpaid_expense_since_v1()
                  AND public.profit_unpaid_expense_counted_v1(ie.type, ie.approval_status, ie.review_state))
$v1b$]
    ]),
    -- Phiếu CHI chưa chi từ kỳ mốc cũng đang được tính, nên phải khoá như phiếu đã duyệt.
    ('app_private.ie_profit_period_locked_month_v1(public.income_expenses,boolean)', '63d5d261a0eb6d526ca8b726d9648088', '558b8f23126f1aa7e5fb70d7b66ca0b6', ARRAY[
ARRAY[$v0a$  v_hd date;
BEGIN
$v0a$,
$v0b$  v_hd date;
  -- 25/12/2026: chỉ xét tháng chốt từ v_tu. Phiếu đã duyệt: mọi tháng. Phiếu CHI chưa chi: từ kỳ mốc,
  -- vì trước mốc nó không được tính.
  v_tu date := '-infinity';
BEGIN
$v0b$],
ARRAY[$v1a$     OR p_row.approval_status IS DISTINCT FROM 'APPROVED' THEN
    RETURN NULL;
  END IF;
$v1a$,
$v1b$     OR NOT (p_row.approval_status = 'APPROVED'
             OR public.profit_unpaid_expense_counted_v1(p_row.type, p_row.approval_status, p_row.review_state)) THEN
    RETURN NULL;
  END IF;
  IF p_row.approval_status IS DISTINCT FROM 'APPROVED' THEN
    v_tu := public.profit_unpaid_expense_since_v1();
  END IF;
$v1b$],
ARRAY[$v2a$     WHERE pm.building_id = p_row.building_id
       AND pm.locked_at IS NOT NULL
$v2a$,
$v2b$     WHERE pm.building_id = p_row.building_id
       AND pm.locked_at IS NOT NULL
       AND pm.period_month >= v_tu
$v2b$],
ARRAY[$v3a$  IF v_hd IS NOT NULL THEN
    -- như invoice_items$v3a$,
$v3b$  IF v_hd IS NOT NULL THEN
    IF v_hd < v_tu THEN RETURN NULL; END IF;
    -- như invoice_items$v3b$],
ARRAY[$v4a$    RETURN CASE WHEN app_private.profit_month_locked_v1(p_row.building_id, p_row.voucher_date)
                THEN pg_catalog.date_trunc('month', p_row.voucher_date)::date END;
$v4a$,
$v4b$    RETURN CASE WHEN p_row.voucher_date >= v_tu
                 AND app_private.profit_month_locked_v1(p_row.building_id, p_row.voucher_date)
                THEN pg_catalog.date_trunc('month', p_row.voucher_date)::date END;
$v4b$],
ARRAY[$v5a$  SELECT pg_catalog.min(app_private.profit_line_locked_month_v1(
           p_row.building_id, p_row.voucher_date, i.start_date, i.end_date))
$v5a$,
$v5b$  SELECT pg_catalog.min(app_private.profit_line_locked_month_since_v1(
           p_row.building_id, p_row.voucher_date, i.start_date, i.end_date, v_tu))
$v5b$]
    ]),
    -- Khoản theo hoá đơn đã nằm trong số chốt: từ kỳ mốc phiếu CHI được tính từ lúc LẬP, bấm Chi sau chốt không làm nó thành khoản mới.
    ('app_private.ie_invoice_locked_month_v1(public.income_expenses,date,boolean)', '3b9d71a1a55a33cc615e921108c75a1b', '49cc34af9ffbc74edd1fe96aec2551af', ARRAY[
ARRAY[$v0a$              AND p_row.approval_status = 'APPROVED'
              AND p_row.deleted_at IS NULL
              AND NOT COALESCE(p_row.created_at > pm.locked_at OR p_row.approved_at > pm.locked_at, false)))
$v0a$,
$v0b$              AND p_row.deleted_at IS NULL
              AND CASE WHEN p_row.type = 'EXPENSE' AND p_inv_month >= public.profit_unpaid_expense_since_v1()
                       -- 25/12/2026: phiếu CHI được tính từ lúc lập, không phải từ lúc duyệt.
                       THEN (p_row.approval_status = 'APPROVED'
                             OR public.profit_unpaid_expense_counted_v1(p_row.type, p_row.approval_status, p_row.review_state))
                            AND NOT COALESCE(p_row.created_at > pm.locked_at, false)
                       ELSE p_row.approval_status = 'APPROVED'
                            AND NOT COALESCE(p_row.created_at > pm.locked_at OR p_row.approved_at > pm.locked_at, false)
                  END))
$v0b$]
    ]),
    -- Dòng của phiếu CHI chưa chi nằm trong tháng đã chốt (từ kỳ mốc) không được sửa, xoá.
    ('app_private.guard_ie_item_profit_period_v1()', 'e73ef82fadeb7c91ff87fe9725e06ab4', '032bc8042f4a88b54aa91d92138934a5', ARRAY[
ARRAY[$v0a$  v_hd date;
BEGIN
  -- Dòng CŨ của phiếu đang tính LN (đã duyệt, chưa xoá) — sửa / xoá phần của tháng đã chốt.
$v0a$,
$v0b$  v_hd date;
  v_tu date;
BEGIN
  -- Dòng CŨ của phiếu đang tính LN (đã duyệt, chưa xoá) — sửa / xoá phần của tháng đã chốt.
  -- 25/12/2026: phiếu CHI chưa chi cũng đang được tính, nhưng chỉ từ kỳ mốc (v_tu).
$v0b$],
ARRAY[$v1a$       AND v_p.approval_status = 'APPROVED'
       AND v_p.business_result_accounting IS DISTINCT FROM false
       AND (v_p.business_result_accounting IS TRUE OR OLD.accounting_class = 'PNL')
$v1a$,
$v1b$       AND (v_p.approval_status = 'APPROVED'
            OR public.profit_unpaid_expense_counted_v1(v_p.type, v_p.approval_status, v_p.review_state))
       AND v_p.business_result_accounting IS DISTINCT FROM false
       AND (v_p.business_result_accounting IS TRUE OR OLD.accounting_class = 'PNL')
$v1b$],
ARRAY[$v2a$      v_hd := app_private.ie_invoice_month_v1(v_p.invoice_id);
      v_m := CASE WHEN v_hd IS NOT NULL
                  THEN app_private.ie_invoice_locked_month_v1(v_p, v_hd, true)
                  ELSE app_private.profit_line_locked_month_v1(v_p.building_id, v_p.voucher_date, OLD.start_date, OLD.end_date)
             END;
$v2a$,
$v2b$      v_tu := CASE WHEN v_p.approval_status = 'APPROVED' THEN '-infinity'::date
                   ELSE public.profit_unpaid_expense_since_v1() END;
      v_hd := app_private.ie_invoice_month_v1(v_p.invoice_id);
      v_m := CASE WHEN v_hd < v_tu THEN NULL
                  WHEN v_hd IS NOT NULL
                  THEN app_private.ie_invoice_locked_month_v1(v_p, v_hd, true)
                  ELSE app_private.profit_line_locked_month_since_v1(v_p.building_id, v_p.voucher_date, OLD.start_date, OLD.end_date, v_tu)
             END;
$v2b$]
    ]),
    -- Tháng đã chốt từ kỳ mốc: cho Chi, Hoàn tác, thêm ảnh, chuyển hoa hồng sang lương; còn lại vẫn khoá.
    ('public.income_expenses_check_profit_lock()', '0c369db6279747dbd4342c3caa7ba201', '480de4b72c239e42b9e0c8c99d6e5a48', ARRAY[
ARRAY[$v0a$    IF OLD.review_state IS NULL THEN v_mien := v_mien || 'review_state'::text; END IF;
$v0a$,
$v0b$    -- 25/12/2026: trừ khi đó là "cần rà" trên phiếu CHI chưa chi đã nằm trong số chốt — cần rà là rút
    -- phiếu khỏi lợi nhuận, tháng đã chốt thì không được.
    IF OLD.review_state IS NULL
       AND NOT (v_ky_cu IS NOT NULL AND OLD.approval_status = 'UNAPPROVED'
                AND NEW.review_state IS NOT DISTINCT FROM 'CHANGES_REQUESTED') THEN
      v_mien := v_mien || 'review_state'::text;
    END IF;
$v0b$],
ARRAY[$v1a$    -- 22/12/2026 (chủ chốt, cùng lý do ngoại lệ 16/11): hoa hồng nhân viên ĐÃ DUYỆT còn chờ chi
$v1a$,
$v1b$    -- 25/12/2026 (chủ chốt: chi phí tính theo tháng PHÁT SINH): từ kỳ 12/2026 phiếu CHI chưa chi đã
    -- nằm trong số chốt, nên bấm Chi hay Hoàn tác về Chưa chi không đổi lợi nhuận tháng. Hàm tự
    -- kiểm: chỉ cột duyệt / ghi sổ / sổ quỹ đổi, bút toán thật, không chạm tháng đã chốt trước mốc
    -- (ở đó phiếu chưa chi chưa từng được tính, duyệt là đổi số đã chia).
    IF app_private.ie_expense_pay_delta_ok_v1(OLD, NEW) THEN
      RETURN NEW;
    END IF;

    -- 22/12/2026 (chủ chốt, cùng lý do ngoại lệ 16/11): hoa hồng nhân viên ĐÃ DUYỆT còn chờ chi
$v1b$],
ARRAY[$v2a$      IF app_private.ie_commission_to_salary_delta_ok_v1(OLD, NEW) THEN
        RETURN NEW;
$v2a$,
$v2b$      -- 25/12/2026: hoa hồng CHƯA CHI cũng vậy, trừ tháng đã chốt trước mốc.
      IF app_private.ie_commission_to_salary_delta_ok_v1(OLD, NEW)
         AND (OLD.approval_status = 'APPROVED'
              OR NOT app_private.ie_touches_old_closed_profit_v1(OLD, true)) THEN
        RETURN NEW;
$v2b$],
ARRAY[$v3a$           (to_jsonb(NEW) - v_mien - 'attachments'::text) THEN
      RETURN NEW;
    END IF;
$v3a$,
$v3b$           (to_jsonb(NEW) - v_mien - 'attachments'::text) THEN
      RETURN NEW;
    END IF;

    -- 25/12/2026: phiếu CHI chưa chi của tháng đã chốt vẫn THÊM được ảnh và ghi chú, vì phải có ảnh mới
    -- Chi được. Gỡ ảnh vẫn khoá.
    IF v_scope = 'ANNOTATE'
       AND public.profit_unpaid_expense_counted_v1(OLD.type, OLD.approval_status, OLD.review_state)
       AND OLD.deleted_at IS NULL
       AND jsonb_typeof(NEW.attachments) = 'array'
       AND NEW.attachments @> COALESCE(OLD.attachments, '[]'::jsonb)
       AND (to_jsonb(OLD) - v_mien - ARRAY['attachments', 'notes'])
           IS NOT DISTINCT FROM
           (to_jsonb(NEW) - v_mien - ARRAY['attachments', 'notes']) THEN
      RETURN NEW;
    END IF;
$v3b$]
    ]),
    -- Hoa hồng CHƯA CHI cũng chuyển sang trả qua lương được sau khi chốt lợi nhuận.
    ('app_private.ie_commission_to_salary_delta_ok_v1(public.income_expenses,public.income_expenses)', 'e20d8ab2f1883315315d6fdc7241b3c3', '4fb9dd205966892b3bc8318c588ae1e7', ARRAY[
ARRAY[$v0a$    AND p_old.approval_status = 'APPROVED'
$v0a$,
$v0b$    -- đã duyệt, hoặc chưa chi (25/12/2026: từ kỳ mốc phiếu chưa chi cũng đã nằm trong số chốt)
    AND (p_old.approval_status = 'APPROVED'
         OR public.profit_unpaid_expense_counted_v1(p_old.type, p_old.approval_status, p_old.review_state))
$v0b$]
    ]),
    -- Chốt lợi nhuận không còn đòi duyệt hết hoa hồng, nên phải gán được hoa hồng CHƯA CHI của tháng đã chốt vào lương (nếu không là kẹt vòng như trước 22/12).
    ('app_private.rent_support_salary_assign_before_v1(uuid,uuid,bigint,text)', '5bf3fc6ba1650ce839f7698b6e7047c6', '24b4f1d26454df6b7ab28fca6346bd69', ARRAY[
ARRAY[$v0a$  v_da_duyet   boolean := false;
$v0a$,
$v0b$  v_da_duyet   boolean := false;
  -- 25/12/2026: hoa hồng chưa chi nhưng tháng của nó đã chốt (từ kỳ mốc), tức đã nằm trong số chốt.
  v_da_chot_ln boolean := false;
$v0b$],
ARRAY[$v1a$  IF NOT v_da_duyet THEN
    PERFORM app_private.assert_period_open_for_edit_v1(p_voucher_id, 'sửa');
  END IF;
$v1a$,
$v1b$  -- 25/12/2026: hoa hồng CHƯA CHI của tháng đã chốt từ kỳ mốc đi cùng cửa đó, vì nó cũng đã nằm
  -- trong số chốt. Tháng chốt trước mốc vẫn khoá như cũ.
  v_da_chot_ln := NOT v_da_duyet
    AND public.profit_unpaid_expense_counted_v1(v_row.type, v_row.approval_status, v_row.review_state)
    AND (app_private.profit_month_locked_v1(v_row.building_id, v_row.voucher_date)
         OR app_private.ie_profit_period_locked_month_v1(v_row, true) IS NOT NULL)
    AND NOT app_private.ie_touches_old_closed_profit_v1(v_row, true);
  IF NOT v_da_duyet AND NOT v_da_chot_ln THEN
    PERFORM app_private.assert_period_open_for_edit_v1(p_voucher_id, 'sửa');
  END IF;
$v1b$],
ARRAY[$v2a$      p_voucher_id, CASE WHEN v_da_duyet THEN 'COMMISSION_TO_SALARY' ELSE 'REVISE' END);
$v2a$,
$v2b$      p_voucher_id, CASE WHEN v_da_duyet OR v_da_chot_ln THEN 'COMMISSION_TO_SALARY' ELSE 'REVISE' END);
$v2b$]
    ]),
    -- Cầu quyết toán chủ nhà ↔ lợi nhuận: hai vế phải cùng luật tính, nếu không phiếu CHI chưa chi thành "lệch công thức" giả.
    ('app_private.landlord_kqkd_bridge_v1(uuid,date,jsonb,boolean)', '0fdd6b4411f0c8231fcd6a5cc879f74c', '0102ab82e34d27a1fc355fb9af24c4d1', ARRAY[
ARRAY[$v0a$     WHERE e->>'group' = 'PNL' AND e->>'status' = 'APPROVED'
$v0a$,
$v0b$     WHERE e->>'group' = 'PNL'
       -- 25/12/2026: cùng tập phiếu với fa_accrual_allocations. Gói quyết toán không mang review_state
       -- nên phải tra lại trên phiếu.
       AND (e->>'status' = 'APPROVED'
            OR (p_month >= public.profit_unpaid_expense_since_v1()
                AND EXISTS (SELECT 1 FROM public.income_expenses ie
                             WHERE ie.id = (e->>'id')::uuid
                               AND public.profit_unpaid_expense_counted_v1(ie.type, e->>'status', ie.review_state))))
$v0b$]
    ]),
    -- Danh sách phiếu chặn chốt phải cùng luật với cửa chốt tháng.
    ('public.finance_v2_pending_kqkd_blockers(uuid,date)', '93076ea7a6a17206a069e6514fe6c7f8', '3307d713e346be2ed7ca47e790d5c55b', ARRAY[
ARRAY[$v0a$           ie.posting_mode,
           ie.posting_status
$v0a$,
$v0b$           ie.posting_mode,
           ie.posting_status,
           ie.type
$v0b$],
ARRAY[$v1a$    SELECT * FROM c WHERE c.source_approval_status = 'UNAPPROVED'
$v1a$,
$v1b$    -- 25/12/2026: từ kỳ mốc phiếu CHI chưa chi không chặn chốt; còn phiếu THU chờ và phiếu CHI cần rà.
    SELECT * FROM c WHERE c.source_approval_status = 'UNAPPROVED'
      AND (v_period >= public.profit_unpaid_expense_since_v1()
           AND public.profit_unpaid_expense_counted_v1(c.type, c.source_approval_status, c.source_review_state)) IS NOT TRUE
$v1b$]
    ]),
    -- Bảng dòng của Báo cáo lợi nhuận: mỗi phiếu kèm cờ counted_in_profit để màn cộng đúng tập phiếu mà bản chốt tính.
    ('public.profit_report_month_rows_v1(text,uuid[],uuid[],text,text,boolean)', 'b983ef713bf80ef869a49e22ddd98e84', '426355e4d1b90c40a45df3c66028f51b', ARRAY[
ARRAY[$v0a$           (SELECT r.name FROM public.rooms r WHERE r.id = v.room_id) AS phong
      FROM public.income_expenses v
$v0a$,
$v0b$           (SELECT r.name FROM public.rooms r WHERE r.id = v.room_id) AS phong,
           -- 25/12/2026: trạng thái phiếu này có được tính vào lợi nhuận tháng đang xem không (cùng luật
           -- fa_accrual_allocations): đã duyệt, hoặc phiếu CHI chưa chi từ kỳ mốc.
           (v.approval_status = 'APPROVED'
            OR (v_from >= public.profit_unpaid_expense_since_v1()
                AND public.profit_unpaid_expense_counted_v1(v.type, v.approval_status, v.review_state))) AS da_tinh
      FROM public.income_expenses v
$v0b$],
ARRAY[$v1a$            OR v.approval_status = p_approval)
$v1a$,
$v1b$            OR v.approval_status = p_approval
            -- hỏi "đã duyệt" là hỏi phần đã vào lợi nhuận, nên từ kỳ mốc gồm cả phiếu CHI chưa chi
            OR (p_approval = 'APPROVED' AND v_from >= public.profit_unpaid_expense_since_v1()
                AND public.profit_unpaid_expense_counted_v1(v.type, v.approval_status, v.review_state)))
$v1b$],
ARRAY[$v2a$pg_catalog.jsonb_build_object('o', u.organization_id, 'n', u.nhanh, 'p', u.phong)), '{}'::jsonb),
$v2a$,
$v2b$pg_catalog.jsonb_build_object('o', u.organization_id, 'n', u.nhanh, 'p', u.phong, 't', u.da_tinh)), '{}'::jsonb),
$v2b$],
ARRAY[$v3a$               'approval_status', d.value->'header'->'approval_status',
$v3a$,
$v3b$               'approval_status', d.value->'header'->'approval_status',
               'counted_in_profit', v_ung->(d.value->'header'->>'id')->'t',
$v3b$]
    ]),
    -- Phiếu phát sinh sau chốt: từ kỳ mốc phiếu CHI được tính từ lúc lập, nên bấm Chi sau chốt không phải khoản mới.
    ('public.profit_post_lock_vouchers_v1(date,date,uuid[])', 'a130357717b85876fb13a9270dccfd48', '8ea1f26e6bad5980eb5eb78c04a82f17', ARRAY[
ARRAY[$v0a$       AND (v.created_at > lk.locked_at OR v.approved_at > lk.locked_at)
$v0a$,
$v0b$       AND (v.created_at > lk.locked_at
            -- 25/12/2026: từ kỳ mốc phiếu CHI được tính từ lúc lập, Chi sau chốt không đổi số chốt.
            OR (v.approved_at > lk.locked_at AND NOT (v.type = 'EXPENSE' AND lk.month >= public.profit_unpaid_expense_since_v1())))
$v0b$]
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

-- Hàm mới không được lộ cho người chưa đăng nhập; hàm nội bộ không ai ngoài máy chủ gọi được.
DO $kiem$
DECLARE
  v_ham text;
BEGIN
  FOREACH v_ham IN ARRAY ARRAY[
    'public.profit_unpaid_expense_since_v1()',
    'public.profit_unpaid_expense_counted_v1(text,text,text)'] LOOP
    IF pg_catalog.has_function_privilege('anon', v_ham, 'EXECUTE')
       OR NOT pg_catalog.has_function_privilege('authenticated', v_ham, 'EXECUTE') THEN
      RAISE EXCEPTION 'Sai quyền gọi hàm %', v_ham USING ERRCODE = '55000';
    END IF;
  END LOOP;
  FOREACH v_ham IN ARRAY ARRAY[
    'app_private.profit_line_locked_month_since_v1(uuid,date,date,date,date)',
    'app_private.ie_touches_old_closed_profit_v1(public.income_expenses,boolean)',
    'app_private.ie_expense_pay_delta_ok_v1(public.income_expenses,public.income_expenses)'] LOOP
    IF pg_catalog.has_function_privilege('anon', v_ham, 'EXECUTE')
       OR pg_catalog.has_function_privilege('authenticated', v_ham, 'EXECUTE')
       OR pg_catalog.has_function_privilege('service_role', v_ham, 'EXECUTE') THEN
      RAISE EXCEPTION 'Hàm nội bộ % đang gọi được từ ngoài', v_ham USING ERRCODE = '55000';
    END IF;
  END LOOP;
END
$kiem$;

COMMIT;
