-- =============================================================================
-- Ghi vị trí thu tiền qua cửa hẹp COLLECT_GPS
--
-- TRIỆU CHỨNG (production, đo chỉ đọc 17/12/2026): sau khi thu tiền ở /thu-tien,
-- useQuickCollect gọi captureGpsAndRecord → RPC public.record_payment_gps cho từng
-- phiếu thu vừa lập. RPC này UPDATE bốn cột collect_* của income_expenses. Phiếu thu
-- mới (system_source invoice.collection.v5) là phiếu canonical, nên guard
-- a00_ie_owned_payload_freeze chặn 55000 "canonical income expense … is frozen
-- (update rejected)". EXCEPTION WHEN OTHERS của RPC nuốt lỗi, ghi
-- salary_award_errors và BỎ LUÔN mọi bước sau UPDATE: tick ngày công nguồn PAYMENT,
-- ngày treo pending_check, thông báo "Cần check nhà sau khi thu tiền". Từ 29/07/2026
-- đến 16/12/2026: 1.434 lượt, 100% cùng một câu lỗi; không phiếu thu nào từ 08/2026
-- có vị trí.
--
-- SỬA: theo đúng khuôn cửa hẹp sẵn có (CASHBOOK_MOVE / LINK_CONTRACT / HANDOVER):
--   1. Thêm scope COLLECT_GPS vào app_private.ie_flex_writer_xids (giữ đủ 8 scope cũ).
--   2. Guard: nhánh COLLECT_GPS chỉ cho đổi collect_lat, collect_lng,
--      collect_distance_m, collect_geofence_status (+ updated_at), MỘT CHIỀU (cả bốn
--      cột cũ đang NULL; trạng thái mới ∈ ok / out_of_range / gps_denied). Nhánh
--      đứng trước early-return phiếu legacy. Các nhánh khác, nhánh token lifecycle
--      và allowlist giữ NGUYÊN VĂN bản production.
--   3. record_payment_gps: khoá dòng phiếu (FOR NO KEY UPDATE); phiếu đã có vị trí ⇒
--      already_recorded, không ghi đè, không chạy lại các bước sau; phiếu không lập
--      hôm nay ⇒ not_today; mở COLLECT_GPS đúng phiếu quanh UPDATE rồi đóng. Phần
--      còn lại (geofence, tick, pending_check, thông báo, nuốt lỗi) giữ nguyên văn.
--   Không backfill phiếu cũ. Không đổi luật ngày công.
--
-- THÂN GỐC: chép từ pg_get_functiondef production 17/12/2026, ghim
-- md5(replace(prosrc, chr(13), '')):
--   guard_income_expense_owned_payload  358fbf1ffe189c1ae036a57192e7c91b (= thân 20260921085952)
--   record_payment_gps                  5326b861792d5c21e4e2cd18800eaa99 (= thân 20260703000002)
-- TEST trùng md5 với production ở cả hai hàm (đo cùng ngày). md5 thứ hai trong mỗi
-- mảng là thân của chính file này, để chạy lượt hai.
--
-- Khoá kỳ (check_lock / profit_lock) KHÔNG miễn trừ cửa này: phiếu mà kỳ đã chốt
-- vẫn không ghi được vị trí (đo 11/2026: 2/315 phiếu thu rơi vào trường hợp đó).
-- =============================================================================

BEGIN;

SET LOCAL lock_timeout = '15s';

-- ---------------------------------------------------------------------------
-- 0. Nền phải có + thân đang chạy phải đúng bản đã rà (hoặc đã là bản này).
DO $truoc$
DECLARE
  v_sig text;
  v_md5 text;
  v_chk text;
BEGIN
  FOREACH v_sig IN ARRAY ARRAY[
    'app_private.guard_income_expense_owned_payload()',
    'app_private.begin_ie_flex_write_v1(uuid,text)',
    'app_private.end_ie_flex_write_v1(uuid)',
    'app_private.is_income_expense_flow_owned(uuid)',
    'public.record_payment_gps(uuid,numeric,numeric)',
    'public.v5_tick_attendance(uuid,date,text,uuid,text)',
    'public.vn_local_date(timestamp with time zone)'
  ] LOOP
    IF to_regprocedure(v_sig) IS NULL THEN
      RAISE EXCEPTION 'Thiếu % — DỪNG.', v_sig USING ERRCODE = '55000';
    END IF;
  END LOOP;
  IF to_regclass('app_private.ie_flex_writer_xids') IS NULL
     OR to_regclass('app_private.ie_transition_authorization') IS NULL THEN
    RAISE EXCEPTION 'Thiếu bảng scope writer / token vòng đời — DỪNG.' USING ERRCODE = '55000';
  END IF;
  IF (SELECT count(*) FROM pg_attribute a
       WHERE a.attrelid = 'public.income_expenses'::regclass AND NOT a.attisdropped
         AND a.attname IN ('collect_lat', 'collect_lng', 'collect_distance_m',
                           'collect_geofence_status', 'created_at', 'user_id', 'updated_at')) <> 7 THEN
    RAISE EXCEPTION 'income_expenses thiếu cột collect_* / created_at / user_id / updated_at — DỪNG.'
      USING ERRCODE = '55000';
  END IF;

  SELECT md5(replace(p.prosrc, chr(13), '')) INTO v_md5 FROM pg_proc p
   WHERE p.oid = 'app_private.guard_income_expense_owned_payload()'::regprocedure;
  IF v_md5 <> ALL (ARRAY['358fbf1ffe189c1ae036a57192e7c91b', '577f0635d221a952c1208a6328861474']) THEN
    RAISE EXCEPTION 'guard_income_expense_owned_payload KHÁC bản đã rà (md5 %) — DỪNG, chụp lại pg_get_functiondef rồi rà lại (đừng làm rơi cửa của đợt khác).',
      v_md5 USING ERRCODE = '55000';
  END IF;
  SELECT md5(replace(p.prosrc, chr(13), '')) INTO v_md5 FROM pg_proc p
   WHERE p.oid = 'public.record_payment_gps(uuid,numeric,numeric)'::regprocedure;
  IF v_md5 <> ALL (ARRAY['5326b861792d5c21e4e2cd18800eaa99', 'b89828e612ec2805fda39288ed423db4']) THEN
    RAISE EXCEPTION 'record_payment_gps KHÁC bản đã rà (md5 %) — DỪNG, chụp lại pg_get_functiondef rồi rà lại.',
      v_md5 USING ERRCODE = '55000';
  END IF;

  -- Ràng buộc scope phải đúng 8 scope đã rà (hoặc 9 sau lượt một). Có scope lạ nghĩa là
  -- một đợt khác vừa thêm cửa: DROP/ADD dưới đây sẽ làm rơi nó — dừng để rà lại.
  SELECT pg_get_constraintdef(c.oid) INTO v_chk FROM pg_constraint c
   WHERE c.conrelid = 'app_private.ie_flex_writer_xids'::regclass
     AND c.conname = 'ie_flex_writer_xids_scope_chk';
  IF v_chk IS NULL
     OR (SELECT array_agg(m[1] ORDER BY m[1] COLLATE "C") FROM regexp_matches(v_chk, '''([A-Z_]+)''', 'g') m)
        NOT IN (ARRAY['ANNOTATE', 'CASHBOOK_MOVE', 'FLEX_EDIT', 'HANDOVER', 'LINK_CONTRACT', 'REVISE', 'SALE_BONUS_DEPOSIT', 'STOP_RECURRING']::text[],
                ARRAY['ANNOTATE', 'CASHBOOK_MOVE', 'COLLECT_GPS', 'FLEX_EDIT', 'HANDOVER', 'LINK_CONTRACT', 'REVISE', 'SALE_BONUS_DEPOSIT', 'STOP_RECURRING']::text[]) THEN
    RAISE EXCEPTION 'ie_flex_writer_xids_scope_chk khác tập scope đã rà (%) — DỪNG.', v_chk
      USING ERRCODE = '55000';
  END IF;
END
$truoc$;

-- ---------------------------------------------------------------------------
-- 1. Cho phép scope mới — GIỮ ĐỦ 8 scope cũ, chỉ thêm COLLECT_GPS.
ALTER TABLE app_private.ie_flex_writer_xids
  DROP CONSTRAINT IF EXISTS ie_flex_writer_xids_scope_chk;
ALTER TABLE app_private.ie_flex_writer_xids
  ADD CONSTRAINT ie_flex_writer_xids_scope_chk
  CHECK (scope IN ('ANNOTATE', 'FLEX_EDIT', 'LINK_CONTRACT', 'SALE_BONUS_DEPOSIT', 'CASHBOOK_MOVE', 'HANDOVER', 'STOP_RECURRING', 'REVISE', 'COLLECT_GPS'));

-- ---------------------------------------------------------------------------
-- 2. Guard phiếu canonical: nguyên văn production + nhánh COLLECT_GPS.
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
$function$
;

-- ---------------------------------------------------------------------------
-- 3. record_payment_gps: nguyên văn production + khoá dòng, một chiều, chỉ phiếu hôm
--    nay, mở/đóng COLLECT_GPS quanh UPDATE.
CREATE OR REPLACE FUNCTION public.record_payment_gps(p_income_expense_id uuid, p_lat numeric, p_lng numeric)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_uid UUID := auth.uid();
  v_ie public.income_expenses;
  v_bld UUID;
  v_b public.buildings;
  v_geo JSONB;
  v_dist INT; v_status TEXT;
  v_today DATE := public.vn_local_date(now());
  v_checked BOOLEAN;
  v_sad public.salary_attendance_day;
  v_tick JSONB;
BEGIN
  -- 17/12/2026: khoá dòng phiếu trước khi đọc để hai lượt gọi cùng phiếu xếp hàng;
  -- lượt sau thấy vị trí đã ghi và dừng ở nhánh already_recorded.
  SELECT * INTO v_ie FROM public.income_expenses WHERE id = p_income_expense_id FOR NO KEY UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('action','none','reason','ie_not_found'); END IF;
  IF v_ie.user_id IS DISTINCT FROM v_uid AND NOT public.is_admin() THEN
    RETURN jsonb_build_object('action','none','reason','not_owner_of_receipt');
  END IF;
  -- 17/12/2026: một chiều. Phiếu đã có vị trí (kể cả gps_denied / out_of_range)
  -- thì không ghi đè và không chạy lại các bước sau: lần ghi đầu đã chạy chúng
  -- trong cùng khối (lỗi ở bất kỳ bước nào làm rơi cả lần ghi đó).
  IF v_ie.collect_lat IS NOT NULL OR v_ie.collect_lng IS NOT NULL
     OR v_ie.collect_distance_m IS NOT NULL OR v_ie.collect_geofence_status IS NOT NULL THEN
    RETURN jsonb_build_object('action','none','reason','already_recorded',
                              'geofence_status', v_ie.collect_geofence_status);
  END IF;
  -- 17/12/2026: chỉ phiếu lập HÔM NAY (giờ VN). Ngày công ở dưới luôn tính cho
  -- hôm nay, nên phiếu ngày cũ (gồm các phiếu bị chặn 29/07–16/12 còn trống vị
  -- trí) không được dùng làm bằng chứng thu tiền tại toà cho hôm nay.
  IF public.vn_local_date(v_ie.created_at) IS DISTINCT FROM v_today THEN
    RETURN jsonb_build_object('action','none','reason','not_today');
  END IF;
  v_bld := COALESCE(v_ie.building_id, (SELECT building_id FROM public.rooms WHERE id = v_ie.room_id));
  IF v_bld IS NULL THEN RETURN jsonb_build_object('action','none','reason','no_building'); END IF;

  SELECT * INTO v_b FROM public.buildings WHERE id = v_bld;
  v_geo := public.get_acceptance_geofence_config();
  IF p_lat IS NULL OR p_lng IS NULL THEN v_status := 'gps_denied'; v_dist := NULL;
  ELSIF v_b.latitude IS NULL OR v_b.longitude IS NULL THEN v_status := 'ok'; v_dist := NULL;
  ELSE
    v_dist := public.v5_distance_m(p_lat, p_lng, v_b.latitude, v_b.longitude);
    v_status := CASE WHEN v_dist <= COALESCE((v_geo->>'radius_m')::int, 70) THEN 'ok' ELSE 'out_of_range' END;
  END IF;

  -- 17/12/2026: phiếu canonical chỉ nhận bốn cột này qua cửa hẹp COLLECT_GPS
  -- của guard a00_ie_owned_payload_freeze; mở đúng phiếu này, đóng ngay sau.
  PERFORM app_private.begin_ie_flex_write_v1(p_income_expense_id, 'COLLECT_GPS');
  UPDATE public.income_expenses SET collect_lat = p_lat, collect_lng = p_lng,
    collect_distance_m = v_dist, collect_geofence_status = v_status
  WHERE id = p_income_expense_id;
  PERFORM app_private.end_ie_flex_write_v1(p_income_expense_id);

  IF v_status <> 'ok' THEN
    -- GPS lệch toà (thu hộ từ xa) / denied: không dấu chân, phiếu vẫn nguyên
    RETURN jsonb_build_object('action','none','geofence_status', v_status, 'distance_m', v_dist);
  END IF;

  -- toà ĐÃ được mình check hôm nay? → tick luôn
  SELECT EXISTS (SELECT 1 FROM public.inspection_sessions
    WHERE user_id = v_uid AND building_id = v_bld AND session_date = v_today
      AND status IN ('passed','quick_done')) INTO v_checked;

  SELECT * INTO v_sad FROM public.salary_attendance_day WHERE user_id = v_uid AND work_date = v_today;

  IF v_checked THEN
    v_tick := public.v5_tick_attendance(v_uid, v_today, 'PAYMENT', p_income_expense_id, 'thu tiền + đã check');
    RETURN jsonb_build_object('action','ticked','geofence_status',v_status,'tick',v_tick);
  END IF;

  IF FOUND AND v_sad.status = 'ticked' THEN
    -- C14: ngày ĐÃ ticked → KHÔNG sinh treo; gợi ý piggyback thay thế
    RETURN jsonb_build_object('action','piggyback_prompt','geofence_status',v_status,'building_id',v_bld);
  END IF;

  -- chưa check + ngày chưa tick → SAD pending_check + thông báo TREO (dedup toà+ngày)
  INSERT INTO public.salary_attendance_day (user_id, work_date, status, evidence)
  VALUES (v_uid, v_today, 'pending_check',
          jsonb_build_array(jsonb_build_object('at', now(), 'kind', 'pending_check',
            'building_id', v_bld, 'ref_id', p_income_expense_id)))
  ON CONFLICT (user_id, work_date) DO UPDATE SET
    status = CASE WHEN salary_attendance_day.status = 'pending' THEN 'pending_check' ELSE salary_attendance_day.status END,
    evidence = salary_attendance_day.evidence || jsonb_build_array(jsonb_build_object(
      'at', now(), 'kind', 'pending_check', 'building_id', v_bld, 'ref_id', p_income_expense_id)),
    updated_at = now();

  BEGIN
    INSERT INTO public.notifications (user_id, type, channel, status, subject, content, metadata)
    VALUES (v_uid, 'CUSTOM', 'IN_APP', 'PENDING',
      'Cần check nhà sau khi thu tiền',
      'Cần check nhà ' || COALESCE(v_b.name,'') || ' sau khi thu tiền — hoàn thành để chốt ngày công hôm nay',
      jsonb_build_object('v5','pending_check','building_id', v_bld, 'date', v_today, 'url', '/my-day'));
  EXCEPTION WHEN unique_violation THEN NULL; -- 1 thông báo/toà/ngày
  END;

  RETURN jsonb_build_object('action','pending_check','geofence_status',v_status,'building_id',v_bld);
EXCEPTION WHEN OTHERS THEN
  INSERT INTO public.salary_award_errors(staff_id, fn_name, source_id, error_text, payload)
  VALUES (v_uid, 'record_payment_gps', p_income_expense_id, SQLERRM, NULL);
  RETURN jsonb_build_object('action','none','reason','error_logged');
END; $function$
;

REVOKE ALL ON FUNCTION public.record_payment_gps(uuid, numeric, numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_payment_gps(uuid, numeric, numeric) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 4. Nghiệm thu.
DO $sau$
DECLARE
  v_def text;
  v_scope text;
BEGIN
  v_def := regexp_replace(
    pg_get_functiondef('app_private.guard_income_expense_owned_payload()'::regprocedure), '--[^\n]*', '', 'g');
  FOREACH v_scope IN ARRAY ARRAY['CASHBOOK_MOVE', 'ANNOTATE', 'LINK_CONTRACT', 'HANDOVER', 'COLLECT_GPS'] LOOP
    IF position(format('w.scope = %L', v_scope) IN v_def) = 0 THEN
      RAISE EXCEPTION 'guard mất cửa %', v_scope USING ERRCODE = '55000';
    END IF;
  END LOOP;
  IF position('app_private.ie_transition_authorization' IN v_def) = 0
     OR position('is frozen (update rejected)' IN v_def) = 0
     OR position('is frozen (delete rejected)' IN v_def) = 0
     OR position('authorized transition may only change lifecycle columns' IN v_def) = 0
     OR position('collect gps scope may only change collect_* of' IN v_def) = 0
     OR position('collect gps scope may only record GPS once on' IN v_def) = 0 THEN
    RAISE EXCEPTION 'guard mất dấu bắt buộc' USING ERRCODE = '55000';
  END IF;
  IF NOT (SELECT p.prosecdef FROM pg_proc p
           WHERE p.oid = 'app_private.guard_income_expense_owned_payload()'::regprocedure) THEN
    RAISE EXCEPTION 'guard phải giữ SECURITY DEFINER' USING ERRCODE = '55000';
  END IF;
  IF (SELECT count(*) FROM pg_trigger t
       WHERE t.tgrelid = 'public.income_expenses'::regclass
         AND t.tgname = 'a00_ie_owned_payload_freeze'
         AND t.tgenabled = 'O'
         AND t.tgfoid = 'app_private.guard_income_expense_owned_payload()'::regprocedure) <> 1 THEN
    RAISE EXCEPTION 'trigger a00_ie_owned_payload_freeze không còn gắn guard' USING ERRCODE = '55000';
  END IF;

  v_def := regexp_replace(
    pg_get_functiondef('public.record_payment_gps(uuid,numeric,numeric)'::regprocedure), '--[^\n]*', '', 'g');
  IF position('app_private.begin_ie_flex_write_v1(p_income_expense_id, ''COLLECT_GPS'')' IN v_def) = 0
     OR position('app_private.end_ie_flex_write_v1(p_income_expense_id)' IN v_def) = 0
     OR position('FOR NO KEY UPDATE' IN v_def) = 0
     OR position('already_recorded' IN v_def) = 0
     OR position('not_today' IN v_def) = 0
     OR position('''PAYMENT''' IN v_def) = 0
     OR position('pending_check' IN v_def) = 0 THEN
    RAISE EXCEPTION 'record_payment_gps thiếu cửa COLLECT_GPS / khoá dòng / nhánh cũ' USING ERRCODE = '55000';
  END IF;
  IF NOT (SELECT p.prosecdef AND p.provolatile = 'v'
                 AND p.proconfig @> ARRAY['search_path=public']
            FROM pg_proc p WHERE p.oid = 'public.record_payment_gps(uuid,numeric,numeric)'::regprocedure) THEN
    RAISE EXCEPTION 'record_payment_gps phải giữ SECURITY DEFINER, VOLATILE, search_path=public' USING ERRCODE = '55000';
  END IF;
  IF has_function_privilege('anon', 'public.record_payment_gps(uuid,numeric,numeric)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.record_payment_gps(uuid,numeric,numeric)', 'EXECUTE') THEN
    RAISE EXCEPTION 'ACL record_payment_gps sai (anon phải bị chặn, authenticated phải gọi được)' USING ERRCODE = '55000';
  END IF;
END
$sau$;

COMMIT;
