-- =============================================================================
-- THU VÀ HOÀN TIỀN HOÁ ĐƠN (Đợt 2 của «Một đường thu chi», 25/12/2026).
--
-- VÌ SAO
--   1. Phiếu thu tiền phòng đứng tên người LẬP HOÁ ĐƠN, còn người thu thật nằm ở invoice_payment_collections.actor_id. Bốn hàm huỷ
--      lại so với tên trên phiếu, nên người thu hộ hoá đơn của người khác không huỷ được lần thu của chính mình.
--   2. Thu tiền và huỷ lần thu lấy dòng công ty FOR SHARE rồi mới xin khoá độc quyền. Hai người bấm cùng lúc thì chờ chéo nhau
--      (40P01). 20261222073146 đã nêu đúng ba hàm này ở mục «chưa sửa».
--   3. Hoàn tiền hoá đơn lấy trần là SỐ ĐÃ THU, không trừ số khách phải trả và phần dư đã giữ làm tiền thừa: hoá đơn thu đủ vẫn
--      lập được phiếu hoàn trọn số tiền, và cùng một khoản dư trả được hai lần. Trần đó cũng chỉ xét lúc LẬP: huỷ lần thu xong vẫn
--      chi được phiếu hoàn đã lập.
--
-- LÀM GÌ
--   1. thu_chi_la_nguoi_thu_v1: «người đang bấm là người thu của lần thu này và còn quyền thu tiền ở toà đó». Cả hàm nói nút
--      (can_cancel_income_voucher_v1, can_reverse_collection_v1) lẫn hàm ghi (cancel_income_voucher_v1, reverse_invoice_collection_v5)
--      hỏi nó. Chỉ THÊM người; người đứng tên phiếu và chủ công ty như cũ. Sổ đã chốt, tiền đã bàn giao, lợi nhuận đã chia, thứ tự
--      thu, tiền phòng đã trừ lương: giữ nguyên.
--   2. Thứ tự khoá của đường thu tiền hoá đơn: CÔNG TY → đợt thu → hoá đơn → phiếu → sổ. Lấy khoá công ty ở câu đầu bằng
--      lock_org_for_decision_v1, bỏ FOR SHARE trên organizations. Đổi thu_chi_khoa_de_huy_v1, change_collection_tender_method_v1 và
--      undo_invoice_payment_compat_v1 theo cùng thứ tự: để chúng khoá hoá đơn trước công ty thì sinh cặp chờ chéo mới. Thanh lý và bỏ
--      cọc sửa hoá đơn rồi mới xin khoá công ty, nên bốn cửa của chúng cũng khoá công ty trước: CÔNG TY → hợp đồng → hoá đơn.
--   3. invoice_refund_parts_v1: một công thức duy nhất cho số còn hoàn được
--        = đã thu − phần không phải tiền còn giữ của khách − đang giữ hoặc đã hoàn − còn phải thu của hoá đơn, không âm.
--      Hàm lập phiếu hoàn và cửa đọc mới public.invoice_refundable_v1 (cho nút trên web) cùng dùng nó. Khách chuyển sang phòng rẻ hơn thì
--      tổng hoá đơn giữ nguyên, phần giảm nằm ở lần chuyển phòng: phiếu hoàn của nó huỷ rồi vẫn lập lại được đúng số đó.
--   4. Phiếu hoàn còn sống không bao giờ vượt phần dư: bấm Chi thì xét lại, và lần thu làm phần dư thiếu đi thì không huỷ được trước khi
--      huỷ phiếu hoàn. Nút và hàm ghi cùng hỏi invoice_refund_pay_block_v1 và invoice_refund_conflict_v1.
--   5. Câu báo khi huỷ phiếu lương chưa chi hoặc vừa hoàn tác: không nói «phần đã trả giảm» vì số đó không đổi.
--
-- KHÔNG ĐỔI
--   Trần của phiếu hoàn do chính lần chuyển phòng lập: không quá số đã thu trừ các phiếu hoàn còn sống.
--   record_invoice_payment_v4 còn kiểu khoá cũ nhưng web và Hermes không gọi.
--
-- GIÁ PHẢI TRẢ: các lần thu, huỷ thu trong CÙNG công ty xếp hàng từ đầu hàm thay vì từ giữa hàm. Khác công ty không ảnh hưởng nhau.
-- AN TOÀN CHẠY LẠI: vá và thay hàm đều ghim md5 trước và sau, thân lạ thì dừng.
-- LÙI: hàm mới không ai khác gọi; muốn lùi thì dựng lại thân cũ của các hàm trong khối vá và khối thay.
-- =============================================================================

BEGIN;

SET LOCAL lock_timeout = '15s';

-- ---------------------------------------------------------------------------
-- 1. NGƯỜI THU THẬT
-- ---------------------------------------------------------------------------
-- can_v3 chỉ đọc, không khoá, nên gọi được từ hàm STABLE. Lần thu kiểu cũ không có collection ⇒ false.
CREATE OR REPLACE FUNCTION app_private.thu_chi_la_nguoi_thu_v1(p_collection uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.invoice_payment_collections c
      JOIN public.invoices i ON i.id = c.invoice_id
     WHERE c.id = p_collection
       AND c.actor_id = auth.uid()
       AND app_private.can_v3('thu_tien.collect', i.building_id, NULL));
$function$;
REVOKE ALL ON FUNCTION app_private.thu_chi_la_nguoi_thu_v1(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. SỐ CÒN HOÀN ĐƯỢC CỦA HOÁ ĐƠN
-- ---------------------------------------------------------------------------
-- paid_amount gồm cả phần nợ do hoá đơn sau gánh hộ, nhưng phần đó chỉ lấp chỗ thiếu (invoice_carried_debt_v1) nên không bao giờ sinh dư.
--   credited: phần nằm trong paid_amount mà không phải tiền khách nộp còn giữ cho hoá đơn này. Thu kiểu cũ (trước 21/07/2026) ghi trọn
--     tiền khách đưa vào payments.amount, phần dư chép sang tiền thừa để trừ kỳ sau; cấn trừ khi thanh lý (CT) thì không có tiền vào sổ.
--     Thu kiểu mới chỉ ghi phần áp vào hoá đơn nên ra 0.
--   pending, refunded: phiếu hoàn Chưa chi, phiếu hoàn Đã chi. Huỷ phiếu hoàn thì khoản đó tự rời khỏi hai số này.
--   surplus: phần dư chưa trừ phiếu hoàn. refundable = surplus − pending − refunded, không âm.
-- Chuyển phòng (giam): tổng hoá đơn giữ nguyên, phần giảm nằm ở lần chuyển SAU CÙNG của hoá đơn = các khoản hoàn còn sống lúc đó + khoản
--   hoàn của lần đó. Tính theo lần chuyển chứ không theo phiếu hoàn, nên huỷ phiếu vẫn lập lại được. Ai đã hạ tổng hoá đơn sau đó thì bớt
--   đúng phần đã hạ, để không giảm hai lần.
--   Phiếu hoàn của chuyển phòng làm tròn số đã thu lên nghìn (room_transfer_invoice_balance_v1), nên ở đây làm tròn y như vậy.
-- p_bo_thanh_toan: tính như thể các thanh toán này đã huỷ.
CREATE OR REPLACE FUNCTION app_private.invoice_refund_parts_v1(p_invoice_ids uuid[], p_bo_thanh_toan uuid[] DEFAULT NULL)
 RETURNS TABLE(invoice_id uuid, refundable numeric, pending numeric, refunded numeric, credited numeric, surplus numeric)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $function$
  SELECT i.id, GREATEST(du.du - hoan.pending - hoan.refunded, 0), hoan.pending, hoan.refunded, tra.credited, du.du
    FROM public.invoices i
    CROSS JOIN LATERAL (
      SELECT COALESCE(sum(GREATEST(p.amount - (COALESCE(p.received_amount, p.amount) - COALESCE(p.credit_amount, 0)), 0))
                      FILTER (WHERE NOT COALESCE(p.id = ANY (p_bo_thanh_toan), false)), 0) AS credited,
             COALESCE(sum(p.amount) FILTER (WHERE p.id = ANY (p_bo_thanh_toan)), 0) AS bo
        FROM public.payments p WHERE p.invoice_id = i.id AND p.reversed_at IS NULL) tra
    CROSS JOIN LATERAL (
      SELECT COALESCE(sum(r.amount) FILTER (WHERE r.reservation_state = 'HELD'), 0) AS pending,
             COALESCE(sum(r.amount) FILTER (WHERE r.reservation_state = 'CONSUMED'), 0) AS refunded
        FROM app_private.invoice_refund_reservations r
       WHERE r.invoice_id = i.id AND r.organization_id = i.organization_id
         AND r.reservation_state IN ('HELD', 'CONSUMED')) hoan
    CROSS JOIN LATERAL (
      SELECT COALESCE(GREATEST(max(c.giam) - GREATEST(COALESCE((
               SELECT -sum(a.delta) FROM public.invoice_adjustments a
                WHERE a.invoice_id = i.id AND a.adjusted_at > max(c.luc) AND a.idempotency_key NOT LIKE 'room-transfer:%'), 0), 0), 0), 0) AS giam
        FROM (SELECT first_value(COALESCE(e.prior_refunds, 0) + COALESCE(r.amount, 0)) OVER (ORDER BY e.move_date DESC) AS giam,
                     -- Phiếu hoàn huỷ rồi lập lại đúng số cũ: mốc là phiếu đầu tiên, không thì tổng hoá đơn hạ ở giữa bị quên.
                     (SELECT min(r0.created_at) FROM app_private.invoice_refund_reservations r0 WHERE r0.invoice_id = r.invoice_id AND r0.amount = r.amount) AS luc
                FROM app_private.room_transfer_rent_events e
                LEFT JOIN app_private.invoice_refund_reservations r ON r.id = e.refund_reservation_id
               WHERE e.organization_id = i.organization_id AND e.contract_id = i.contract_id
                 AND (e.invoiced_id = i.id OR r.invoice_id = i.id)) c) cp
    CROSS JOIN LATERAL (SELECT GREATEST(COALESCE(i.paid_amount, 0) - tra.bo, 0) AS thu, GREATEST(COALESCE(i.total_amount, 0), 0) AS tong) d
    CROSS JOIN LATERAL (
      SELECT CASE WHEN i.deleted_at IS NOT NULL OR i.status = 'CANCELLED'::public.invoice_status THEN 0::numeric
                  ELSE GREATEST(CASE WHEN cp.giam > 0 THEN GREATEST(d.thu, LEAST(ceil(d.thu / 1000) * 1000, d.tong)) ELSE d.thu END
                                - tra.credited - GREATEST(d.tong - cp.giam, 0), 0) END AS du) du
   WHERE i.id = ANY (p_invoice_ids);
$function$;
REVOKE ALL ON FUNCTION app_private.invoice_refund_parts_v1(uuid[], uuid[]) FROM PUBLIC, anon, authenticated, service_role;

-- Bấm Chi phiếu hoàn: câu từ chối khi các phiếu hoàn còn sống của hoá đơn vượt phần dư; được chi thì NULL.
CREATE OR REPLACE FUNCTION app_private.invoice_refund_pay_block_v1(p_voucher uuid)
 RETURNS text
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $function$
  SELECT CASE WHEN x.pending + x.refunded <= x.surplus THEN NULL
              WHEN x.surplus <= 0 THEN 'Hoá đơn này không còn tiền dư để hoàn: lần thu đã huỷ hoặc số phải thu đã tăng. Thu đủ hoá đơn trước, hoặc huỷ phiếu hoàn này.'
              ELSE format('Hoá đơn này chỉ dư %s mà các phiếu hoàn đã lập cộng lại %s. Thu đủ hoá đơn trước, hoặc huỷ phiếu hoàn này rồi lập lại đúng số dư.',
                          app_private.thu_chi_tien_v1(x.surplus), app_private.thu_chi_tien_v1(x.pending + x.refunded)) END
    FROM app_private.invoice_refund_reservations r
    CROSS JOIN LATERAL app_private.invoice_refund_parts_v1(ARRAY[r.invoice_id]) x
   WHERE r.refund_voucher_id = p_voucher AND r.reservation_state = 'HELD';
$function$;
REVOKE ALL ON FUNCTION app_private.invoice_refund_pay_block_v1(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- Huỷ các thanh toán này (cùng một hoá đơn) thì phải huỷ phiếu hoàn nào trước: mã phiếu, mới nhất trước; không vướng thì NULL.
CREATE OR REPLACE FUNCTION app_private.invoice_refund_conflict_v1(p_thanh_toan uuid[])
 RETURNS text
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $function$
DECLARE
  v_hd uuid;
  v_ma text;
BEGIN
  SELECT p.invoice_id INTO v_hd FROM public.payments p
   WHERE p.id = ANY (p_thanh_toan) AND p.reversed_at IS NULL
     AND EXISTS (SELECT 1 FROM app_private.invoice_refund_reservations r
                  WHERE r.organization_id = p.organization_id AND r.invoice_id = p.invoice_id AND r.reservation_state IN ('HELD', 'CONSUMED'))
   LIMIT 1;
  IF v_hd IS NULL THEN RETURN NULL; END IF;
  SELECT string_agg(COALESCE(e.code, e.name), ', ' ORDER BY s.truoc) INTO v_ma
    FROM app_private.invoice_refund_parts_v1(ARRAY[v_hd], p_thanh_toan) x
    JOIN (SELECT r.refund_voucher_id, COALESCE(sum(r.amount) OVER (ORDER BY r.created_at DESC, r.id ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0) AS truoc
            FROM app_private.invoice_refund_reservations r
           WHERE r.invoice_id = v_hd AND r.reservation_state IN ('HELD', 'CONSUMED')) s ON x.pending + x.refunded - s.truoc > x.surplus
    JOIN public.income_expenses e ON e.id = s.refund_voucher_id;
  RETURN v_ma;
END
$function$;
REVOKE ALL ON FUNCTION app_private.invoice_refund_conflict_v1(uuid[]) FROM PUBLIC, anon, authenticated, service_role;

-- Cửa đọc cho web: nút Hoàn trả khách hiện khi refundable > 0. Hoá đơn ở toà người bấm không có quyền ghi nhận thanh toán thì bỏ qua,
-- đúng quyền mà create_invoice_refund_obligation_v2 đòi.
CREATE OR REPLACE FUNCTION public.invoice_refundable_v1(p_invoice_ids uuid[])
 RETURNS TABLE(invoice_id uuid, refundable numeric, pending numeric, refunded numeric, credited numeric)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $function$
DECLARE
  v_ids uuid[];
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Chưa đăng nhập' USING ERRCODE = '42501';
  END IF;
  IF COALESCE(cardinality(p_invoice_ids), 0) > 500 THEN
    RAISE EXCEPTION 'Mỗi lần hỏi tối đa 500 hoá đơn' USING ERRCODE = '22023';
  END IF;
  SELECT array_agg(i.id) INTO v_ids
    FROM public.invoices i
   WHERE i.id = ANY (p_invoice_ids)
     AND (i.organization_id = ANY (public.my_org_ids()) OR public.is_super_admin())
     AND app_private.has_building_perm_v1(i.building_id, 'invoices.record_payment');
  RETURN QUERY SELECT x.invoice_id, x.refundable, x.pending, x.refunded, x.credited
                 FROM app_private.invoice_refund_parts_v1(v_ids) x;
END
$function$;
REVOKE ALL ON FUNCTION public.invoice_refundable_v1(uuid[]) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.invoice_refundable_v1(uuid[]) TO authenticated;

-- ---------------------------------------------------------------------------
-- 3. VÁ CÁC HÀM ĐANG CHẠY
-- ---------------------------------------------------------------------------
-- Vá thân hàm đang chạy: ghim md5 trước và sau. Thân đã là bản mới thì bỏ qua, thân lạ thì DỪNG, không đè.
DO $va_than_ham$
DECLARE
  -- Thân do migration sau trong cùng đợt để lại: chạy lại tệp này thì giữ nguyên, không đè.
  c_ban_sau CONSTANT text[] := ARRAY[
    '65be7087b5ecbc3440a122260e645eaa', 'c8d5767713d4c6d69474101e167e9397', 'd4a111837cdb3f8c995b8451ca4165a1',
    'f0b670ca8790049992bc99bae2452a1d'];
  r record; v_oid oid; v_md5 text; v_def text; i int;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    -- Nút Huỷ phiếu thu: thêm người thu thật; còn phiếu hoàn dựa vào khoản thu này thì chưa huỷ được.
    ('public.can_cancel_income_voucher_v1(uuid[])', 'fe1644323bd1f6cfbfa65154b91a739f', 'c8c3e8d98ac19b877442726aa79ea83b', ARRAY[
ARRAY[$v0a$          AND v.user_id IS DISTINCT FROM v_actor THEN
      reason_code := 'NOT_OWNER';$v0a$,
$v0b$          AND v.user_id IS DISTINCT FROM v_actor
          AND NOT app_private.thu_chi_la_nguoi_thu_v1(v.payment_collection_id) THEN
      reason_code := 'NOT_OWNER';$v0b$],
ARRAY[$v1a$                reason_code := 'CREDIT_SPENT';
              ELSE
                eligible := true;
              END IF;$v1a$,
$v1b$                reason_code := 'CREDIT_SPENT';
              ELSE
                -- Khách đã được hoàn phần dư của hoá đơn này: huỷ phiếu hoàn trước.
                blocking_voucher_code := app_private.invoice_refund_conflict_v1(ARRAY(SELECT p.id FROM public.payments p WHERE p.collection_id = v_coll.id));
                IF blocking_voucher_code IS NOT NULL THEN reason_code := 'REFUND_ALIVE'; ELSE eligible := true; END IF;
              END IF;$v1b$],
ARRAY[$v2a$          reason_code := 'INVOICE_NO_PAYMENT';
        ELSE
          v_mode := 'MANUAL';
          eligible := true;
        END IF;$v2a$,
$v2b$          reason_code := 'INVOICE_NO_PAYMENT';
        ELSE
          v_mode := 'MANUAL';
          blocking_voucher_code := app_private.invoice_refund_conflict_v1(ARRAY[v.payment_id]);
          IF blocking_voucher_code IS NOT NULL THEN reason_code := 'REFUND_ALIVE'; ELSE eligible := true; END IF;
        END IF;$v2b$]
    ]),
    -- Cửa Huỷ chung hỏi can_cancel_income_voucher_v1 nên tự theo luật mới; ở đây là câu từ chối, câu báo của phiếu lương, và tiền phòng
    -- trừ vào lương (huỷ lương là huỷ luôn lần thu đó).
    ('app_private.thu_chi_xet_huy_v1(public.income_expenses,jsonb)', '6a758c20fbd49ddf7ea50195f1cb0c4f', 'c2cf5bfcad8ca1495b4af937cb8f0870', ARRAY[
ARRAY[$v0a$'Chỉ người đứng tên phiếu thu này hoặc chủ công ty huỷ được.'$v0a$,
$v0b$'Chỉ người đã thu khoản này hoặc chủ công ty huỷ được.'$v0b$],
ARRAY[$v1a$        WHEN 'CREDIT_SPENT' THEN 'Tiền thừa của lần thu này đã cấn vào hoá đơn khác. Gỡ khoản cấn đó trước.'
$v1a$,
$v1b$        WHEN 'CREDIT_SPENT' THEN 'Tiền thừa của lần thu này đã cấn vào hoá đơn khác. Gỡ khoản cấn đó trước.'
        WHEN 'REFUND_ALIVE' THEN format('Hoá đơn này còn phiếu hoàn khách %s. Huỷ phiếu đó trước rồi mới huỷ lần thu.', r.blocking_voucher_code)
$v1b$],
ARRAY[$v2a$      v_ef := v_ef || format('Bảng lương tháng %s của %s: phần đã trả giảm %s.',$v2a$,
$v2b$      v_ef := v_ef || format(CASE WHEN v_tt = 'DA_CHI' THEN 'Bảng lương tháng %s của %s: phần đã trả giảm %s.'
                                     ELSE 'Bảng lương tháng %s của %s: phần đã trả không đổi vì phiếu này chưa chi.' END,$v2b$],
ARRAY[$v3a$          v_ly_do := app_private.thu_chi_khoa_ky_v1((SELECT e FROM public.income_expenses e WHERE e.id = r.id), 'huỷ');
        END IF;$v3a$,
$v3b$          v_ly_do := app_private.thu_chi_khoa_ky_v1((SELECT e FROM public.income_expenses e WHERE e.id = r.id), 'huỷ');
          v_ma_sau := app_private.invoice_refund_conflict_v1(ARRAY[r.payment_id]);
          IF v_ly_do IS NULL AND v_ma_sau IS NOT NULL THEN
            v_ly_do := format('Hoá đơn tiền phòng trừ vào lương này còn phiếu hoàn khách %s. Huỷ phiếu đó trước.', v_ma_sau);
          END IF;
        END IF;$v3b$]
    ]),
    -- Chi phiếu hoàn hoá đơn: xét lại phần dư lúc chi, không chỉ lúc lập.
    ('app_private.thu_chi_xet_chi_v1(public.income_expenses,jsonb)', '10bcbb8d3a9965036cd902a703609663', '7518214dddaeff72351fdb6ccd277a29', ARRAY[
ARRAY[$v0a$      v_ly_do := 'Phiếu do luồng thu tiền hoá đơn giữ, không ghi sổ ở đây.';
      v_ma := '42501';
    END IF;$v0a$,
$v0b$      v_ly_do := 'Phiếu do luồng thu tiền hoá đơn giữ, không ghi sổ ở đây.';
      v_ma := '42501';
    ELSIF v_flow = 'INVOICE_REFUND' THEN
      v_ly_do := app_private.invoice_refund_pay_block_v1(p_ie.id);
    END IF;$v0b$]
    ]),
    -- Huỷ lần thu: khoá công ty ngay câu đầu; thêm người thu thật.
    ('public.reverse_invoice_collection_v5(uuid,date,text,text)', 'a0d7076b9317ca2bbb7eb680660ac5ee', 'c4b61598ffa67bf2a09bd8cdad1e2d52', ARRAY[
ARRAY[$v0a$  SELECT * INTO v_collection
  FROM public.invoice_payment_collections
  WHERE id = p_collection_id
  FOR UPDATE;$v0a$,
$v0b$  -- Thứ tự khoá: công ty → đợt thu → hoá đơn → phiếu → sổ.
  SELECT c.organization_id INTO v_org FROM public.invoice_payment_collections c WHERE c.id = p_collection_id;
  PERFORM app_private.lock_org_for_decision_v1(v_org);

  SELECT * INTO v_collection
  FROM public.invoice_payment_collections
  WHERE id = p_collection_id
  FOR UPDATE;$v0b$],
ARRAY[$v1a$  FOR SHARE OF building_row, organization_row;$v1a$,
$v1b$  FOR SHARE OF building_row;$v1b$],
ARRAY[$v2a$  PERFORM app_private.lock_org_for_decision_v1(v_org);

  -- ĐỢT A (vá sau audit)$v2a$,
$v2b$  -- ĐỢT A (vá sau audit)$v2b$],
ARRAY[$v3a$       AND NOT EXISTS (SELECT 1 FROM public.income_expenses src
                        WHERE src.id = v_tender.voucher_id AND src.user_id = v_actor) THEN$v3a$,
$v3b$       AND NOT app_private.thu_chi_la_nguoi_thu_v1(p_collection_id)
       AND NOT EXISTS (SELECT 1 FROM public.income_expenses src
                        WHERE src.id = v_tender.voucher_id AND src.user_id = v_actor) THEN$v3b$],
ARRAY[$v4a$    RAISE EXCEPTION 'Credit của collection đã được sử dụng; phải unwind trước khi hoàn tác'
      USING ERRCODE = '55000';
  END IF;$v4a$,
$v4b$    RAISE EXCEPTION 'Credit của collection đã được sử dụng; phải unwind trước khi hoàn tác'
      USING ERRCODE = '55000';
  END IF;
  -- Khách đã được hoàn phần dư của hoá đơn này: huỷ phiếu hoàn trước, không thì tiền hoàn không còn căn cứ.
  v_block := app_private.invoice_refund_conflict_v1(ARRAY(SELECT p.id FROM public.payments p WHERE p.collection_id = p_collection_id));
  IF v_block IS NOT NULL THEN
    RAISE EXCEPTION 'Hoá đơn này còn phiếu hoàn khách %. Huỷ phiếu đó trước rồi mới huỷ lần thu.', v_block USING ERRCODE = '55000';
  END IF;$v4b$]
    ]),
    -- Hoàn tác một thanh toán: khoá công ty ngay câu đầu.
    ('public.reverse_invoice_payment_v3(uuid,text,text)', 'eb7d4674808305377c83a3f5622409f6', '92018445c3feed83ad51bf80f99c0a77', ARRAY[
ARRAY[$v0a$BEGIN
  SELECT payment.collection_id, building_row.organization_id,$v0a$,
$v0b$BEGIN
  -- Thứ tự khoá: công ty → thanh toán, đợt thu → hoá đơn → phiếu → sổ.
  SELECT invoice.organization_id INTO v_org
  FROM public.payments payment
  JOIN public.invoices invoice ON invoice.id = payment.invoice_id
  WHERE payment.id = p_payment_id;
  PERFORM app_private.lock_org_for_decision_v1(v_org);

  SELECT payment.collection_id, building_row.organization_id,$v0b$],
ARRAY[$v1a$  FOR SHARE OF building_row, organization_row;$v1a$,
$v1b$  FOR SHARE OF building_row;$v1b$],
ARRAY[$v2a$  IF v_collection_id IS NULL THEN
    PERFORM app_private.lock_org_for_decision_v1(v_org);
$v2a$,
$v2b$  IF v_collection_id IS NULL THEN
$v2b$],
ARRAY[$v3a$      RAISE EXCEPTION 'Đây là bút toán cấn trừ thanh lý, không phải khoản thu tiền để hoàn tác riêng'
        USING ERRCODE = '55000';
    END IF;$v3a$,
$v3b$      RAISE EXCEPTION 'Đây là bút toán cấn trừ thanh lý, không phải khoản thu tiền để hoàn tác riêng'
        USING ERRCODE = '55000';
    END IF;
    IF app_private.invoice_refund_conflict_v1(ARRAY[p_payment_id]) IS NOT NULL THEN
      RAISE EXCEPTION 'Hoá đơn này còn phiếu hoàn khách %. Huỷ phiếu đó trước rồi mới huỷ lần thu.',
        app_private.invoice_refund_conflict_v1(ARRAY[p_payment_id]) USING ERRCODE = '55000';
    END IF;$v3b$]
    ]),
    -- Thu tiền hoá đơn: khoá công ty trước hoá đơn.
    ('public.record_invoice_collection_v5(uuid,date,jsonb,text,boolean,text,text,numeric,text)', '769d02736c40d9e722f48a48e1f5bebb', '20b10d2000f059fdb64f0da8f11b24dd', ARRAY[
ARRAY[$v0a$  SELECT * INTO v_invoice
  FROM public.invoices
  WHERE id = p_invoice_id AND deleted_at IS NULL
  FOR UPDATE;$v0a$,
$v0b$  -- Thứ tự khoá: công ty → hoá đơn → phiếu → sổ.
  SELECT i.organization_id INTO v_org FROM public.invoices i WHERE i.id = p_invoice_id AND i.deleted_at IS NULL;
  PERFORM app_private.lock_org_for_decision_v1(v_org);

  SELECT * INTO v_invoice
  FROM public.invoices
  WHERE id = p_invoice_id AND deleted_at IS NULL
  FOR UPDATE;$v0b$],
ARRAY[$v1a$  FOR SHARE OF building_row, org_row;$v1a$,
$v1b$  FOR SHARE OF building_row;$v1b$],
ARRAY[$v2a$  PERFORM app_private.lock_org_for_decision_v1(v_org);
  SELECT allowed INTO v_authz$v2a$,
$v2b$  SELECT allowed INTO v_authz$v2b$]
    ]),
    -- Cửa Huỷ chung: công ty trước đợt thu và hoá đơn, như đường thu tiền. Phiếu chi vẫn là khoá đầu tiên.
    ('app_private.thu_chi_khoa_de_huy_v1(uuid)', 'd0edec4eb1459b421f938b22b93f9dd7', 'cea657d0a191f994eccd407be27ba7e7', ARRAY[
ARRAY[$v0a$  ELSIF v_ie.type = 'INCOME' THEN
    IF v_ie.contract_id IS NULL AND v_ie.room_id IS NOT NULL AND public.ie_has_deposit_item(p_voucher) THEN
      PERFORM 1 FROM public.rooms rm WHERE rm.id = v_ie.room_id AND rm.organization_id = v_ie.organization_id FOR NO KEY UPDATE;
    END IF;
    IF v_ie.payment_collection_id IS NOT NULL THEN
      PERFORM 1 FROM public.invoice_payment_collections c WHERE c.id = v_ie.payment_collection_id FOR UPDATE;
      PERFORM 1 FROM public.invoices i
        WHERE i.id = (SELECT c.invoice_id FROM public.invoice_payment_collections c WHERE c.id = v_ie.payment_collection_id) FOR UPDATE;
    END IF;
  ELSE
    PERFORM 1 FROM public.income_expenses ie WHERE ie.id = p_voucher FOR UPDATE;
    IF v_ie.salary_staff_id IS NOT NULL THEN
      PERFORM 1 FROM public.invoices i
        WHERE i.id = (SELECT t.invoice_id FROM app_private.thu_chi_phieu_tru_phong_v1(p_voucher) t) FOR UPDATE;
    END IF;
  END IF;
  PERFORM app_private.lock_org_for_decision_v1(v_ie.organization_id);
$v0a$,
$v0b$  ELSIF v_ie.type = 'INCOME' THEN
    IF v_ie.contract_id IS NULL AND v_ie.room_id IS NOT NULL AND public.ie_has_deposit_item(p_voucher) THEN
      PERFORM 1 FROM public.rooms rm WHERE rm.id = v_ie.room_id AND rm.organization_id = v_ie.organization_id FOR NO KEY UPDATE;
    END IF;
  ELSE
    PERFORM 1 FROM public.income_expenses ie WHERE ie.id = p_voucher FOR UPDATE;
  END IF;
  PERFORM app_private.lock_org_for_decision_v1(v_ie.organization_id);
  IF v_doi IS NULL AND v_ie.type = 'INCOME' AND v_ie.payment_collection_id IS NOT NULL THEN
    PERFORM 1 FROM public.invoice_payment_collections c WHERE c.id = v_ie.payment_collection_id FOR UPDATE;
    PERFORM 1 FROM public.invoices i
      WHERE i.id = (SELECT c.invoice_id FROM public.invoice_payment_collections c WHERE c.id = v_ie.payment_collection_id) FOR UPDATE;
  ELSIF v_doi IS NULL AND v_ie.type = 'EXPENSE' AND v_ie.salary_staff_id IS NOT NULL THEN
    PERFORM 1 FROM public.invoices i
      WHERE i.id = (SELECT t.invoice_id FROM app_private.thu_chi_phieu_tru_phong_v1(p_voucher) t) FOR UPDATE;
  END IF;
$v0b$]
    ]),
    -- Đổi hình thức thu: khoá công ty trước đợt thu và hoá đơn.
    ('public.change_collection_tender_method_v1(uuid,text,uuid,text,text)', '9946e76eb2fbf34793e5b3305835b2a1', 'c66182da1efc9d53ae99f92d27ffae7d', ARRAY[
ARRAY[$v0a$  -- ── Khoá theo đúng thứ tự của hoàn tác khoản thu: đợt thu → hoá đơn → tổ chức → dòng → phiếu$v0a$,
$v0b$  -- ── Khoá theo đúng thứ tự của huỷ lần thu: công ty → đợt thu → hoá đơn → dòng → phiếu$v0b$],
ARRAY[$v1a$  SELECT * INTO v_collection FROM public.invoice_payment_collections c WHERE c.id = v_collection_id FOR UPDATE;
  SELECT * INTO v_invoice FROM public.invoices i WHERE i.id = v_collection.invoice_id FOR UPDATE;
  v_org := v_collection.organization_id;
  PERFORM app_private.lock_org_for_decision_v1(v_org);
$v1a$,
$v1b$  SELECT c.organization_id INTO v_org FROM public.invoice_payment_collections c WHERE c.id = v_collection_id;
  PERFORM app_private.lock_org_for_decision_v1(v_org);
  SELECT * INTO v_collection FROM public.invoice_payment_collections c WHERE c.id = v_collection_id FOR UPDATE;
  SELECT * INTO v_invoice FROM public.invoices i WHERE i.id = v_collection.invoice_id FOR UPDATE;
$v1b$]
    ]),
    -- Hoàn tác thanh toán từ web: khoá công ty trước thanh toán và hoá đơn.
    ('public.undo_invoice_payment_compat_v1(uuid,text,text)', '810828247388c177f43673475b4306fa', 'b61e4c4155f17d9c8284d1e8bf46f9f2', ARRAY[
ARRAY[$v0a$  SELECT payment_row.organization_id, invoice_row.building_id, invoice_row.id,$v0a$,
$v0b$  -- Thứ tự khoá: công ty → thanh toán → hoá đơn → phiếu.
  SELECT p.organization_id INTO v_org FROM public.payments p WHERE p.id = p_payment_id;
  PERFORM app_private.lock_org_for_decision_v1(v_org);

  SELECT payment_row.organization_id, invoice_row.building_id, invoice_row.id,$v0b$],
ARRAY[$v1a$  PERFORM app_private.lock_org_for_decision_v1(v_org);
  SELECT allowed INTO v_authz$v1a$,
$v1b$  SELECT allowed INTO v_authz$v1b$],
ARRAY[$v2a$  PERFORM app_private.begin_accounting_chain_write_v1();
$v2a$,
$v2b$  IF app_private.invoice_refund_conflict_v1(ARRAY[p_payment_id]) IS NOT NULL THEN
    RAISE EXCEPTION 'Hoá đơn này còn phiếu hoàn khách %. Huỷ phiếu đó trước rồi mới huỷ lần thu.',
      app_private.invoice_refund_conflict_v1(ARRAY[p_payment_id]) USING ERRCODE = '55000';
  END IF;
  PERFORM app_private.begin_accounting_chain_write_v1();
$v2b$]
    ]),
    -- Lập phiếu hoàn: trần là số còn hoàn được, không phải số đã thu.
    ('app_private.reserve_invoice_refund_with_reason_v2(uuid,uuid,uuid,numeric,text,text,uuid,uuid,text,text)', 'e6ccb3c5ba1fe4522459acbbd331d0d1', 'fa04feb3749d22ebec6257d585a05199', ARRAY[
ARRAY[$v0a$  v_live numeric(18,2);
$v0a$,
$v0b$  v_nguon text := COALESCE(p_system_source, 'invoice.refund');
$v0b$],
ARRAY[$v1a$  -- Idempotent replay.
$v1a$,
$v1b$  -- Khoá công ty rồi hoá đơn trước khi đọc gì: hai người cùng lập thì người sau thấy phiếu của người trước.
  PERFORM app_private.lock_org_for_decision_v1(p_org);
  SELECT * INTO v_inv FROM public.invoices i WHERE i.id = p_invoice_id AND i.organization_id = p_org FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Không tìm thấy hoá đơn cần hoàn tiền.' USING ERRCODE = 'P0002';
  END IF;

  -- Idempotent replay.
$v1b$],
ARRAY[$v2a$  -- Lock the invoice + refundable cap (paid_amount less already-live reservations).
  SELECT * INTO v_inv FROM public.invoices i WHERE i.id = p_invoice_id AND i.organization_id = p_org FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'reserve_invoice_refund_obligation_v2: invoice % not found', p_invoice_id USING ERRCODE = 'P0002';
  END IF;
  v_refundable := COALESCE(v_inv.paid_amount, 0);

  SELECT COALESCE(sum(r.amount), 0) INTO v_live
  FROM app_private.invoice_refund_reservations r
  WHERE r.organization_id = p_org AND r.invoice_id = p_invoice_id
    AND r.reservation_state IN ('HELD','CONSUMED');

  IF v_live + p_amount > v_refundable THEN
    RAISE EXCEPTION 'reserve_invoice_refund_obligation_v2: refund % exceeds refundable due (live % + new % > paid %)',
      p_amount, v_live, p_amount, v_refundable USING ERRCODE = '55000';
  END IF;
$v2a$,
$v2b$  -- Chuyển phòng giữ nguyên tổng hoá đơn, phần giảm tiền phòng nằm ở chính phiếu hoàn sắp lập, nên trần của nó là số đã thu trừ các
  -- phiếu hoàn còn sống (room_transfer_invoice_balance_v1 đã tính phần giảm). Mọi nguồn khác: chỉ phần khách nộp thừa.
  SELECT CASE WHEN v_nguon = 'room_transfer.refund' THEN COALESCE(v_inv.paid_amount, 0) - x.pending - x.refunded ELSE x.refundable END
    INTO v_refundable
    FROM app_private.invoice_refund_parts_v1(ARRAY[p_invoice_id]) x;
  IF p_amount > v_refundable THEN
    RAISE EXCEPTION '%', CASE WHEN v_refundable > 0
      THEN format('Hoá đơn này chỉ còn hoàn được %s.', app_private.thu_chi_tien_v1(v_refundable))
      ELSE 'Hoá đơn này không còn tiền dư để hoàn.' END USING ERRCODE = '55000';
  END IF;
  IF v_nguon = 'room_transfer.refund' THEN v_nguon := 'invoice.refund'; END IF;
$v2b$],
ARRAY[$v3a$    'UNAPPROVED', p_org, NULL, COALESCE(p_system_source, 'invoice.refund'),$v3a$,
$v3b$    'UNAPPROVED', p_org, NULL, v_nguon,$v3b$],
ARRAY[$v4a$CASE WHEN COALESCE(p_system_source,'invoice.refund') = 'termination.refund'$v4a$,
$v4b$CASE WHEN v_nguon = 'termination.refund'$v4b$],
ARRAY[$v5a$  RETURNING id INTO v_existing.id;
$v5a$,
$v5b$  RETURNING id INTO v_existing.id;

  -- Lập lại đúng khoản hoàn của một lần chuyển phòng mà phiếu cũ đã huỷ: lần chuyển đó trỏ sang phiếu mới, để lần chuyển sau trong cùng
  -- kỳ còn thấy khoản đã hoàn.
  IF p_system_source IS DISTINCT FROM 'room_transfer.refund' THEN
    UPDATE app_private.room_transfer_rent_events e SET refund_reservation_id = v_existing.id
     WHERE e.organization_id = p_org AND e.contract_id = v_inv.contract_id
       AND e.move_date = (SELECT e2.move_date
                            FROM app_private.room_transfer_rent_events e2
                            JOIN app_private.invoice_refund_reservations r ON r.id = e2.refund_reservation_id
                           WHERE e2.organization_id = p_org AND e2.contract_id = v_inv.contract_id AND r.invoice_id = p_invoice_id
                             AND r.reservation_state IN ('RELEASED', 'REVERSED') AND r.amount = p_amount
                           ORDER BY e2.move_date DESC LIMIT 1);
  END IF;
$v5b$]
    ]),
    -- Chuyển phòng gọi thẳng hàm lập phiếu hoàn bằng nguồn riêng; quyền và người lập kiểm như cửa công khai.
    ('app_private.settle_room_transfer_invoice_v1(jsonb,uuid,date)', 'd6cfc45b0ff7b45aca20b41de72a5cae', '35a2c7ed0f67d003fc1065658034b0b0', ARRAY[
ARRAY[$v0a$  reason text:='Chênh lệch tiền thuê khi chuyển phòng ngày '||to_char(p_date,'DD/MM/YYYY');
$v0a$,
$v0b$  reason text:='Chênh lệch tiền thuê khi chuyển phòng ngày '||to_char(p_date,'DD/MM/YYYY'); nguoi record;
$v0b$],
ARRAY[$v1a$    reservation:=public.create_invoice_refund_obligation_v2(inv.id,reduction_refund,reason,'REFUND_CONTRA_REVENUE',
      'room-transfer:'||gen_random_uuid()::text);
$v1a$,
$v1b$    SELECT * INTO nguoi FROM app_private.ie_compat_actor_v2(inv.organization_id);
    IF nguoi.membership_id IS NULL THEN RAISE EXCEPTION 'Không có membership active trong organization invoice' USING ERRCODE='42501'; END IF;
    PERFORM app_private.require_building_perm_v1(inv.building_id,'hoàn tiền hoá đơn','invoices.record_payment');
    reservation:=app_private.reserve_invoice_refund_with_reason_v2(inv.organization_id,inv.id,inv.building_id,reduction_refund,
      'REFUND_CONTRA_REVENUE','room_transfer.refund',nguoi.user_id,nguoi.membership_id,'room-transfer:'||gen_random_uuid()::text,reason);
$v1b$]
    ]),
    -- Bỏ cọc và thanh lý sửa hoá đơn của hợp đồng rồi mới xin khoá công ty: khoá công ty trước, không thì chờ chéo với người đang thu tiền.
    ('public.terminate_contract_forfeit(uuid,date,jsonb)', '90d7a59aabd9c393254b97b80ab6e480', 'f0843de19f20ea1a2864f006ae11926b', ARRAY[
ARRAY[$v0a$  SELECT contract_row.room_id, contract_row.organization_id
    INTO v_room, v_org$v0a$,
$v0b$  -- Thứ tự khoá: công ty → hợp đồng → hoá đơn → phiếu, như đường thu tiền.
  SELECT c.organization_id INTO v_org FROM public.contracts c WHERE c.id = p_contract_id AND c.deleted_at IS NULL;
  PERFORM app_private.lock_org_for_decision_v1(v_org);

  SELECT contract_row.room_id, contract_row.organization_id
    INTO v_room, v_org$v0b$]
    ]),
    ('public.terminate_contract_forfeit_with_credit_v1(uuid,date,jsonb,text)', '69428aa18faa916f997c796a24419d1e', '94268cc7758e2b4cb3df0995a2865357', ARRAY[
ARRAY[$v0a$  SELECT contract_row.organization_id INTO v_org
  FROM public.contracts contract_row$v0a$,
$v0b$  -- Thứ tự khoá: công ty → hợp đồng → hoá đơn → phiếu, như đường thu tiền.
  SELECT c.organization_id INTO v_org FROM public.contracts c WHERE c.id = p_contract_id AND c.deleted_at IS NULL;
  PERFORM app_private.lock_org_for_decision_v1(v_org);

  SELECT contract_row.organization_id INTO v_org
  FROM public.contracts contract_row$v0b$]
    ]),
    ('public.terminate_contract_move_out(uuid,date,numeric,numeric,numeric,numeric,text,jsonb,text,uuid,jsonb)', 'cd28634a91538a43936653ac34e1138d', '0420bf7649e1306b1ed1308bddaed9c9', ARRAY[
ARRAY[$v0a$  SELECT
    contract_row.room_id,
    contract_row.organization_id,$v0a$,
$v0b$  -- Thứ tự khoá: công ty → hợp đồng → hoá đơn → phiếu, như đường thu tiền.
  SELECT c.organization_id INTO v_org FROM public.contracts c WHERE c.id = p_contract_id AND c.deleted_at IS NULL;
  PERFORM app_private.lock_org_for_decision_v1(v_org);

  SELECT
    contract_row.room_id,
    contract_row.organization_id,$v0b$]
    ]),
    ('public.terminate_contract_move_out_with_credit_v1(uuid,date,numeric,numeric,numeric,numeric,text,jsonb,text,uuid,text,jsonb)', 'dfffdc97765e2ce18223f90c81a79ffa', '8ad10e3dfd01e64666cefb74ca173bbc', ARRAY[
ARRAY[$v0a$  SELECT contract_row.organization_id INTO v_org
  FROM public.contracts contract_row$v0a$,
$v0b$  -- Thứ tự khoá: công ty → hợp đồng → hoá đơn → phiếu, như đường thu tiền.
  SELECT c.organization_id INTO v_org FROM public.contracts c WHERE c.id = p_contract_id AND c.deleted_at IS NULL;
  PERFORM app_private.lock_org_for_decision_v1(v_org);

  SELECT contract_row.organization_id INTO v_org
  FROM public.contracts contract_row$v0b$]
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
-- 4. BA HÀM THAY TRỌN THÂN
-- ---------------------------------------------------------------------------
-- Thân trong repo của ba hàm này lệch với production từ trước (từng được sửa bằng cách khác), nên chép trọn thân production rồi sửa, thay
-- vì vá. Từ đây repo và production lại khớp.
DO $ghim_thay$
DECLARE
  r record; v_md5 text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.cancel_income_voucher_v1(uuid,text)', 'dcd0e6f3e1140a271d6e605944b9ef37', '4309ddee332f3d51c9fbafa36445d075'),
    ('public.can_reverse_collection_v1(uuid[])', 'a5a7ba81231b967210bb6f069dc4b15e', 'cae9ed7f3533b576dff53d79a5ede9ff'),
    ('public.create_invoice_refund_obligation_v2(uuid,numeric,text,text,text)', 'b830487c198cfc50633eaadef2b9d829', '96b3d1062218d4dc03a71cbf68c83d12')
  ) AS t(ham, md5_cu, md5_moi) LOOP
    SELECT md5(replace(p.prosrc, chr(13), '')) INTO v_md5 FROM pg_catalog.pg_proc p WHERE p.oid = pg_catalog.to_regprocedure(r.ham);
    IF v_md5 IS NULL OR v_md5 NOT IN (r.md5_cu, r.md5_moi) THEN
      RAISE EXCEPTION 'Thân % không phải bản đã rà (đang có %, chờ %) — lấy lại định nghĩa rồi rà lại, không đè', r.ham, v_md5, r.md5_cu USING ERRCODE = '55000';
    END IF;
  END LOOP;
END
$ghim_thay$;

-- Huỷ phiếu thu: thêm người thu thật.
CREATE OR REPLACE FUNCTION public.cancel_income_voucher_v1(p_voucher uuid, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'app_private', 'public'
AS $function$
DECLARE
  v public.income_expenses%ROWTYPE;
  v_actor uuid := auth.uid();
  v_is_super boolean;
  v_membership uuid;
  v_reason text := btrim(COALESCE(p_reason, ''));
  v_flow text;
  v_coll public.invoice_payment_collections%ROWTYPE;
  v_inv public.invoices%ROWTYPE;
  v_lot public.customer_credit_lots%ROWTYPE;
  v_blocker record;
  v_core jsonb;
  v_counter_code text;
  v_paid numeric;
BEGIN
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'Chưa đăng nhập' USING ERRCODE = '42501';
  END IF;
  IF char_length(v_reason) < 8 THEN
    RAISE EXCEPTION 'Phải ghi lý do huỷ (ít nhất 8 ký tự) để còn đối soát về sau.'
      USING ERRCODE = '22023';
  END IF;

  PERFORM app_private.thu_chi_khoa_de_huy_v1(p_voucher);  -- phòng, công ty, đợt thu, hoá đơn, rồi phiếu

  SELECT * INTO v FROM public.income_expenses
   WHERE id = p_voucher AND deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Phiếu không tồn tại' USING ERRCODE = 'P0002';
  END IF;

  -- Kiểm THÀNH VIÊN ngay sau khi tìm thấy phiếu: mọi thông điệp phía dưới (tên
  -- sổ quỹ, mã phiên bàn giao, mã phiếu chặn) đều là thông tin của tổ chức sở
  -- hữu phiếu — người ngoài không được nghe. Đọc thẳng bảng membership, KHÔNG
  -- join qua bảng có RLS (nếu không phép đo rò chéo tổ chức sẽ báo sạch nhầm).
  v_is_super := public.is_super_admin();
  SELECT m.id INTO v_membership FROM public.organization_memberships m
   WHERE m.user_id = v_actor AND m.organization_id = v.organization_id
     AND m.status = 'ACTIVE' LIMIT 1;
  IF v_membership IS NULL AND NOT v_is_super THEN
    RAISE EXCEPTION 'Không thuộc tổ chức của phiếu' USING ERRCODE = '42501';
  END IF;

  IF v.type <> 'INCOME' THEN
    RAISE EXCEPTION 'Đây là phiếu CHI — huỷ ở luồng phiếu chi, cửa này chỉ dành cho phiếu thu.'
      USING ERRCODE = 'P0001';
  END IF;

  -- Luật #8 (chủ chốt 01/08/2026, áp cho CẢ trang Thu chi lẫn trang Thu tiền):
  -- chỉ chính người đã thu/lập phiếu, chủ tổ chức, hoặc super admin. Phiếu thu hoá đơn đứng tên người lập hoá đơn, nên người thu
  -- thật (invoice_payment_collections.actor_id) hỏi riêng.
  IF NOT v_is_super
     AND NOT app_private.is_org_owner_v1(v.organization_id, v_actor)
     AND v.user_id IS DISTINCT FROM v_actor
     AND NOT app_private.thu_chi_la_nguoi_thu_v1(v.payment_collection_id) THEN
    RAISE EXCEPTION 'Chỉ người đã thu khoản này (hoặc chủ tổ chức) mới huỷ được. Nhờ người thu hoặc chủ tổ chức thực hiện.'
      USING ERRCODE = '42501';
  END IF;

  -- Đã huỷ rồi thì không còn gì để làm. Nhánh này đứng SAU khối quyền: ma trận
  -- quyền 02/08/2026 cho thấy đặt trước sẽ trả HTTP 200 cho người KHÔNG có
  -- quyền, lệch với reader (reader nói ALREADY_CANCELLED cho mọi người, nhưng
  -- mã 200 của writer thì nói sai về quyền).
  IF v.approval_status = 'CANCELLED' THEN
    RETURN jsonb_build_object('id', p_voucher, 'changed', false, 'reason', 'đã huỷ trước đó');
  END IF;

  -- Ba khoá thời gian — GIỮ NGUYÊN theo quyết định #2 của chủ.
  PERFORM app_private.assert_period_open_for_edit_v1(p_voucher, 'huỷ');

  SELECT o.flow_kind INTO v_flow
  FROM app_private.income_expense_flow_ownership o
  WHERE o.income_expense_id = p_voucher;

  -- ══ NHÁNH 1: khoản thu hoá đơn V5 (đi theo cả ĐỢT THU) ═════════════
  -- Bộ đếm toàn vẹn count_invalid_payment_reversals_in_place_v1 định nghĩa
  -- bất biến ở mức COLLECTION (collection phải REVERSED, payment phải trỏ về
  -- đúng collection…). Huỷ lẻ MỘT phiếu của đợt thu nhiều phiếu sẽ làm bộ đếm
  -- khác 0 và kẹt vĩnh viễn assert_accounting_feature_activation_v1.
  -- ⇒ luôn đi qua reverse_invoice_collection_v5 nguyên đợt.
  IF v.payment_collection_id IS NOT NULL OR v_flow = 'INVOICE_COLLECTION_V5' THEN
    SELECT * INTO v_coll FROM public.invoice_payment_collections
     WHERE id = v.payment_collection_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Phiếu thu gắn đợt thu hoá đơn nhưng không tìm thấy đợt thu — báo quản trị.'
        USING ERRCODE = 'P0001';
    END IF;
    IF v_coll.status <> 'ACTIVE' THEN
      RAISE EXCEPTION 'Đợt thu của phiếu này đã được hoàn tác trước đó.' USING ERRCODE = 'P0001';
    END IF;

    SELECT * INTO v_inv FROM public.invoices WHERE id = v_coll.invoice_id;

    -- LIFO — GIỮ theo quyết định #9. reverse_v5 cũng chặn ở trong, nhưng câu
    -- của nó không nói phải huỷ phiếu NÀO trước; ở đây nêu đích danh.
    IF abs(COALESCE(v_inv.paid_amount, 0)
           - (v_coll.expected_paid_amount + v_coll.applied_amount)) >= 0.01 THEN
      SELECT ie.code, ie.voucher_date INTO v_blocker
      FROM public.invoice_payment_collections c2
      JOIN public.invoice_payment_tenders t2 ON t2.collection_id = c2.id
      JOIN public.income_expenses ie ON ie.id = t2.voucher_id
      WHERE c2.invoice_id = v_coll.invoice_id
        AND c2.status = 'ACTIVE'
        AND c2.id <> v_coll.id
      ORDER BY c2.collection_date DESC, c2.created_at DESC, ie.code DESC
      LIMIT 1;

      IF v_blocker.code IS NOT NULL THEN
        RAISE EXCEPTION 'Phải huỷ khoản thu mới hơn trước: phiếu % ngày %. Hệ thống gỡ khoản thu theo thứ tự ngược thời gian để công nợ của hoá đơn không bị lệch.',
          v_blocker.code, to_char(v_blocker.voucher_date, 'DD/MM/YYYY')
          USING ERRCODE = 'P0001';
      END IF;
      RAISE EXCEPTION 'Hoá đơn còn khoản thu mới hơn phải huỷ trước (thứ tự ngược thời gian).'
        USING ERRCODE = 'P0001';
    END IF;

    -- Tiền thừa đã đem cấn sang hoá đơn khác thì máy không tự gỡ được.
    SELECT * INTO v_lot FROM public.customer_credit_lots
     WHERE source_collection_id = v_coll.id;
    IF FOUND AND v_lot.remaining_amount <> v_lot.amount THEN
      RAISE EXCEPTION 'Tiền thừa của lần thu này đã được cấn vào hoá đơn khác — phải gỡ khoản đã cấn trước rồi mới huỷ được.'
        USING ERRCODE = 'P0001';
    END IF;

    -- Ngày hoàn tác: reverse_v5 chặn cả hai đầu (không sớm hơn ngày thu, không
    -- ở tương lai). Kẹp vào khoảng hợp lệ thay vì để nó ném 22023.
    PERFORM public.reverse_invoice_collection_v5(
      v_coll.id,
      GREATEST(public.org_today_v1(v.organization_id), v_coll.collection_date),
      v_reason,
      'inccancel-' || replace(p_voucher::text, '-', '') || '-' || substr(md5(v_reason), 1, 8));

    RETURN jsonb_build_object(
      'id', p_voucher, 'changed', true, 'mode', 'COLLECTION',
      'collection_id', v_coll.id);
  END IF;

  -- ══ NHÁNH 2: cặp phiếu bỏ cọc (thu + chi cấn nhau) ═════════════════
  -- Huỷ một chân mà để chân kia sống thì hai sổ lệch nhau vĩnh viễn; hàm
  -- chuyên trách khoá và lật CẢ CẶP theo đúng thứ tự.
  -- Điều kiện phải HẸP ĐÚNG bằng thứ handler chịu được: set_termination_forfeit_status_v1
  -- mở đầu bằng SELECT … FROM termination_forfeit_authorizations và ném 55000
  -- 'Voucher is not a termination forfeit pair' nếu không có dòng. Bắt theo
  -- system_source/notes như trước làm phiếu forfeit MỒ CÔI (có nhãn nhưng không
  -- có dòng cặp — 8 phiếu như vậy trên org TEST) kẹt vĩnh viễn ở HTTP 500.
  -- Phiếu mồ côi nay rơi xuống nhánh 3 và huỷ được bình thường.
  IF EXISTS (SELECT 1 FROM app_private.termination_forfeit_authorizations f
              WHERE f.revenue_voucher_id = p_voucher OR f.offset_voucher_id = p_voucher) THEN
    PERFORM public.set_termination_forfeit_status_v1(p_voucher, 'CANCELLED');
    RETURN jsonb_build_object('id', p_voucher, 'changed', true, 'mode', 'FORFEIT_PAIR');
  END IF;

  -- ══ NHÁNH 3: mọi phiếu thu còn lại ═════════════════════════════════
  -- Thủ công, thu cọc hợp đồng, thu hoá đơn LEGACY (system_source
  -- 'invoice.payment' — 1542 phiếu, nhóm lớn nhất), thu thanh lý…
  -- Không còn hỏi luồng nào sở hữu phiếu: "huỷ ở đâu cũng là huỷ".
  IF v.reversal_of_income_expense_id IS NOT NULL THEN
    RAISE EXCEPTION 'Đây là bút toán đối ứng của một phiếu khác — huỷ phiếu gốc chứ không huỷ riêng phiếu này.'
      USING ERRCODE = 'P0001';
  END IF;

  -- Đã có phiếu ĐỐI ỨNG còn sống ⇒ tiền đã ra khỏi két bằng đường cũ rồi. Huỷ
  -- tiếp ở đây sẽ đảo bút toán LẦN HAI và rút khỏi sổ quỹ một khoản chưa từng
  -- vào. Hậu điều kiện sum=0 của lõi không thấy được vì nó chỉ cộng bút toán
  -- mang posting_subject_id của CHÍNH phiếu này, còn phiếu đối ứng mang id khác.
  SELECT c.code INTO v_counter_code
  FROM public.income_expenses c
  WHERE c.reversal_of_income_expense_id = p_voucher
    AND c.deleted_at IS NULL
    AND c.approval_status <> 'CANCELLED'
  LIMIT 1;
  IF v_counter_code IS NOT NULL THEN
    RAISE EXCEPTION 'Khoản thu này đã trả lại bằng phiếu chi % nên không còn gì để huỷ.',
      v_counter_code USING ERRCODE = 'P0001';
  END IF;

  -- Gắn hoá đơn nhưng KHÔNG có khoản thanh toán liên kết: đảo bút toán được
  -- (tiền rời két) nhưng recompute_invoice_for_id dẫn xuất paid_amount TỪ
  -- payments nên hoá đơn vẫn PAID — sổ quỹ nói "không thu", công nợ nói "đã
  -- thu đủ". Từ chối thay vì để lệch âm thầm.
  IF v.invoice_id IS NOT NULL AND v.payment_id IS NULL THEN
    RAISE EXCEPTION 'Khoản thu này gắn hoá đơn nhưng không có khoản thanh toán liên kết — huỷ ở màn hình hoá đơn/thanh lý để công nợ được tính lại đúng.'
      USING ERRCODE = 'P0001';
  END IF;

  -- Khách đã được hoàn phần dư của hoá đơn này: huỷ phiếu hoàn trước.
  v_counter_code := app_private.invoice_refund_conflict_v1(ARRAY[v.payment_id]);
  IF v_counter_code IS NOT NULL THEN
    RAISE EXCEPTION 'Hoá đơn này còn phiếu hoàn khách %. Huỷ phiếu đó trước rồi mới huỷ lần thu.', v_counter_code USING ERRCODE = '55000';
  END IF;

  -- begin/end_accounting_chain_write_v1: guard_payment_canonical_link chỉ cho
  -- core-writer đổi payments.reversed_at.
  PERFORM app_private.begin_accounting_chain_write_v1();

  v_core := app_private.cancel_income_voucher_core_v1(p_voucher, v_reason, v_actor, v_membership);

  -- Hoá đơn mở lại nợ (quyết định #4). recompute_invoice_for_id dẫn xuất
  -- paid_amount TỪ payments chứ không đọc trạng thái phiếu, nên phải đánh dấu
  -- khoản thanh toán. Đánh dấu `reversed_at` thay vì xoá — giữ dấu vết, đúng
  -- cách đường thu tiền V5 đang làm (client cũ xoá thẳng payments).
  IF v.payment_id IS NOT NULL THEN
    UPDATE public.payments
       SET reversed_at = COALESCE(reversed_at, clock_timestamp()),
           updated_at = now()
     WHERE id = v.payment_id;
  END IF;

  PERFORM app_private.end_accounting_chain_write_v1();

  -- Trigger trg_payments_recompute_invoice / trg_voucher_recompute_invoice /
  -- trg_ie_recompute_contract_deposit đã tự chạy, nhưng gọi lại tường minh cho
  -- ca phiếu gắn hoá đơn mà KHÔNG có payment (thu cọc ghi thẳng vào hợp đồng).
  IF v.invoice_id IS NOT NULL THEN
    PERFORM public.recompute_invoice_for_id(v.invoice_id);
  END IF;
  IF v.contract_id IS NOT NULL THEN
    PERFORM public.recompute_contract_deposit_paid(v.contract_id);
  END IF;

  RETURN v_core || jsonb_build_object('mode', 'MANUAL');
END
$function$;
REVOKE ALL ON FUNCTION public.cancel_income_voucher_v1(uuid,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cancel_income_voucher_v1(uuid,text) TO authenticated;

-- Nút hoàn tác lần thu: thêm người thu thật.
CREATE OR REPLACE FUNCTION public.can_reverse_collection_v1(p_collection_ids uuid[])
 RETURNS TABLE(collection_id uuid, mode text, reason_code text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'app_private', 'public'
AS $function$
DECLARE
  v_id uuid;
  v_org uuid;
  v_status text;
  v_block text;
  v_worst text;
  v_inv public.invoices%ROWTYPE;
  v_coll public.invoice_payment_collections%ROWTYPE;
  v_lot public.customer_credit_lots%ROWTYPE;
  v_ok boolean;
  v_super boolean := public.is_super_admin();
  -- WP2_UNDO_VISIBLE_BOOK
  v_book_bypass boolean := false;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Chưa đăng nhập' USING ERRCODE = '42501'; END IF;

  FOREACH v_id IN ARRAY COALESCE(p_collection_ids, ARRAY[]::uuid[]) LOOP
    SELECT * INTO v_coll FROM public.invoice_payment_collections c WHERE c.id = v_id;
    CONTINUE WHEN v_coll.id IS NULL;
    v_org := v_coll.organization_id;
    v_status := v_coll.status;

    -- Không rò rỉ trạng thái sang tổ chức khác.
    IF NOT v_super AND NOT EXISTS (
      SELECT 1 FROM public.organization_memberships m
       WHERE m.user_id = auth.uid() AND m.organization_id = v_org AND m.status = 'ACTIVE'
    ) THEN CONTINUE; END IF;

    SELECT * INTO v_inv FROM public.invoices i WHERE i.id = v_coll.invoice_id;
    v_book_bypass := v_super OR app_private.is_org_owner_v1(v_org, auth.uid());

    IF v_status <> 'ACTIVE' THEN
      collection_id := v_id; mode := 'BLOCKED'; reason_code := 'ALREADY_REVERSED';
      RETURN NEXT; CONTINUE;
    END IF;

    -- ĐỢT A: reader nói cùng luật với writer (01/08/2026). Writer đã bỏ hẳn
    -- gate thu_tien.undo; điều kiện duy nhất còn lại là CHÍNH NGƯỜI ĐÃ THU
    -- (∨ chủ tổ chức ∨ super admin), kiểm ngay dưới đây.
    -- Chỉ chính người đã thu (hoặc chủ tổ chức / super admin).
    IF NOT v_super
       AND NOT app_private.is_org_owner_v1(v_org, auth.uid())
       AND NOT app_private.thu_chi_la_nguoi_thu_v1(v_id)
       AND EXISTS (SELECT 1 FROM public.invoice_payment_tenders t2
                    JOIN public.income_expenses src ON src.id = t2.voucher_id
                    WHERE t2.collection_id = v_id AND src.user_id IS DISTINCT FROM auth.uid()) THEN
      collection_id := v_id; mode := 'BLOCKED'; reason_code := 'NOT_COLLECTOR';
      RETURN NEXT; CONTINUE;
    END IF;

    -- ĐỢT A: bỏ gate quyền/sổ-được-nhìn theo từng tender, khớp writer.

    -- LIFO: phải hoàn tác khoản thu MỚI NHẤT trước.
    IF abs(COALESCE(v_inv.paid_amount, 0)
           - (v_coll.expected_paid_amount + v_coll.applied_amount)) >= 0.01 THEN
      collection_id := v_id; mode := 'BLOCKED'; reason_code := 'NOT_LIFO';
      RETURN NEXT; CONTINUE;
    END IF;

    -- Credit đã tiêu một phần thì writer từ chối.
    SELECT * INTO v_lot FROM public.customer_credit_lots l WHERE l.source_collection_id = v_id;
    IF v_lot.id IS NOT NULL AND v_lot.remaining_amount <> v_lot.amount THEN
      collection_id := v_id; mode := 'BLOCKED'; reason_code := 'CREDIT_USED';
      RETURN NEXT; CONTINUE;
    END IF;

    -- Còn phiếu hoàn khách dựa vào khoản thu này: huỷ phiếu hoàn trước.
    IF app_private.invoice_refund_conflict_v1(ARRAY(SELECT p.id FROM public.payments p WHERE p.collection_id = v_id)) IS NOT NULL THEN
      collection_id := v_id; mode := 'BLOCKED'; reason_code := 'REFUND_ALIVE';
      RETURN NEXT; CONTINUE;
    END IF;

    -- KHOÁ KỲ: áp dụng cho CẢ HAI chế độ (xem mục 1).
    v_worst := NULL;
    FOR v_block IN
      SELECT app_private.period_block_code_v1(t.voucher_id)
      FROM public.invoice_payment_tenders t
      WHERE t.collection_id = v_id AND t.voucher_id IS NOT NULL
    LOOP
      IF v_block IS NOT NULL THEN v_worst := v_block; EXIT; END IF;
    END LOOP;

    collection_id := v_id;
    IF v_worst IS NOT NULL THEN
      mode := 'BLOCKED'; reason_code := v_worst;
    ELSE
      -- ĐỢT A: writer đã bỏ rẽ nhánh Chuẩn kế toán cho phiếu thu — luôn huỷ
      -- tại chỗ, không sinh phiếu đối ứng. Reader phải nói đúng như vậy.
      mode := 'IN_PLACE_CANCEL'; reason_code := NULL;
    END IF;
    RETURN NEXT;
  END LOOP;
END
$function$;
REVOKE ALL ON FUNCTION public.can_reverse_collection_v1(uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_reverse_collection_v1(uuid[]) TO authenticated;

-- Lập phiếu hoàn từ web. Khoá mặc định đổi theo số lần đã huỷ, để huỷ xong lập lại cùng số tiền không nhận lại phiếu đã huỷ.
CREATE OR REPLACE FUNCTION public.create_invoice_refund_obligation_v2(p_invoice_id uuid, p_amount numeric, p_reason text DEFAULT NULL::text, p_refund_class text DEFAULT 'REFUND_CONTRA_REVENUE'::text, p_idempotency_key text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'app_private', 'public'
AS $function$
DECLARE
  v_org uuid; v_building uuid; v_actor record; v_result jsonb;
BEGIN
  SELECT i.organization_id, i.building_id INTO v_org, v_building
  FROM public.invoices i WHERE i.id = p_invoice_id;
  IF v_org IS NULL THEN RAISE EXCEPTION 'Invoice không tồn tại' USING ERRCODE='P0002'; END IF;
  SELECT * INTO v_actor FROM app_private.ie_compat_actor_v2(v_org);
  IF v_actor.membership_id IS NULL THEN
    RAISE EXCEPTION 'Không có membership active trong organization invoice' USING ERRCODE='42501';
  END IF;
  PERFORM app_private.require_building_perm_v1(v_building, 'hoàn tiền hoá đơn', 'invoices.record_payment'); -- [q26] kiểm quyền máy chủ khớp web
  v_result := app_private.reserve_invoice_refund_with_reason_v2(
    v_org, p_invoice_id, v_building, p_amount, p_refund_class, 'invoice.refund',
    v_actor.user_id, v_actor.membership_id,
    COALESCE(p_idempotency_key, 'refund:' || p_invoice_id::text || ':' || md5(p_amount::text || COALESCE(p_reason,''))
      || COALESCE((SELECT ':' || count(*) FROM app_private.invoice_refund_reservations r
                    WHERE r.invoice_id = p_invoice_id AND r.reservation_state IN ('RELEASED', 'REVERSED') HAVING count(*) > 0), '')),
    p_reason);
  RETURN v_result;
END
$function$;
REVOKE ALL ON FUNCTION public.create_invoice_refund_obligation_v2(uuid,numeric,text,text,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_invoice_refund_obligation_v2(uuid,numeric,text,text,text) TO authenticated;

-- ---------------------------------------------------------------------------
-- 5. TỰ KIỂM
-- ---------------------------------------------------------------------------
DO $tu_kiem$
DECLARE
  v_ham text;
BEGIN
  -- Không hàm nào của đường thu tiền còn khoá chia sẻ dòng công ty rồi nâng khoá.
  SELECT string_agg(p.oid::regprocedure::text, ', ') INTO v_ham
    FROM pg_catalog.pg_proc p
   WHERE p.oid IN ('public.record_invoice_collection_v5(uuid,date,jsonb,text,boolean,text,text,numeric,text)'::regprocedure,
                   'public.reverse_invoice_collection_v5(uuid,date,text,text)'::regprocedure,
                   'public.reverse_invoice_payment_v3(uuid,text,text)'::regprocedure,
                   'public.change_collection_tender_method_v1(uuid,text,uuid,text,text)'::regprocedure,
                   'public.undo_invoice_payment_compat_v1(uuid,text,text)'::regprocedure,
                   'app_private.thu_chi_khoa_de_huy_v1(uuid)'::regprocedure,
                   'public.terminate_contract_forfeit(uuid,date,jsonb)'::regprocedure,
                   'public.terminate_contract_forfeit_with_credit_v1(uuid,date,jsonb,text)'::regprocedure,
                   'public.terminate_contract_move_out(uuid,date,numeric,numeric,numeric,numeric,text,jsonb,text,uuid,jsonb)'::regprocedure,
                   'public.terminate_contract_move_out_with_credit_v1(uuid,date,numeric,numeric,numeric,numeric,text,jsonb,text,uuid,text,jsonb)'::regprocedure,
                   'app_private.reserve_invoice_refund_with_reason_v2(uuid,uuid,uuid,numeric,text,text,uuid,uuid,text,text)'::regprocedure)
     AND (p.prosrc ~* 'for share of [^;]*org' OR position('PERFORM app_private.lock_org_for_decision_v1(' IN p.prosrc) = 0);
  IF v_ham IS NOT NULL THEN
    RAISE EXCEPTION 'Còn hàm khoá chia sẻ dòng công ty hoặc chưa khoá công ty: %', v_ham USING ERRCODE = '55000';
  END IF;

  IF has_function_privilege('anon', 'public.invoice_refundable_v1(uuid[])', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.invoice_refundable_v1(uuid[])', 'EXECUTE')
     OR has_function_privilege('authenticated', 'app_private.invoice_refund_parts_v1(uuid[],uuid[])', 'EXECUTE')
     OR has_function_privilege('authenticated', 'app_private.invoice_refund_pay_block_v1(uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'app_private.invoice_refund_conflict_v1(uuid[])', 'EXECUTE')
     OR has_function_privilege('authenticated', 'app_private.thu_chi_la_nguoi_thu_v1(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'Quyền EXECUTE của hàm mới không đúng' USING ERRCODE = '55000';
  END IF;

  -- Tiền thừa kiểu cũ đã giữ làm credit không được hiện lại thành số còn hoàn.
  IF EXISTS (
    SELECT 1 FROM public.excess_amounts e
      JOIN public.payments p ON p.id = e.source_payment_id AND p.reversed_at IS NULL AND p.collection_id IS NULL
      JOIN public.invoices i ON i.id = p.invoice_id AND i.paid_amount > i.total_amount
      CROSS JOIN LATERAL app_private.invoice_refund_parts_v1(ARRAY[i.id]) x
     GROUP BY i.id, i.paid_amount, i.total_amount, x.refundable
    HAVING x.refundable > GREATEST(i.paid_amount - GREATEST(i.total_amount, 0) - sum(e.amount), 0)) THEN
    RAISE EXCEPTION 'Có hoá đơn tính lại phần dư đã giữ làm tiền thừa thành số còn hoàn' USING ERRCODE = '55000';
  END IF;
END
$tu_kiem$;

COMMIT;
