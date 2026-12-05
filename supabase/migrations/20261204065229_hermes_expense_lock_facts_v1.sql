-- Phiếu chi qua Hermes bị từ chối vì kỳ đã chốt (04/12/2026): bot từng chỉ nhận mã period_locked + số khoản, nên trả lời "kỳ tháng 11 đã chốt"
-- khi thực tế chỉ các tháng <= 10 bị khoá (bot lấy ngày làm dịch vụ in trên chứng từ làm ngày phiếu). Migration này:
--   1. Thêm một hàm riêng tư đọc dữ kiện khoá cho cả lô ĐÃ GIẢI (toà, ngày phiếu, sổ, kỳ, hạng mục): khoá chốt lợi nhuận theo NGÀY PHIẾU và
--      sổ quỹ đã chốt tới một ngày (hai khoá áp cho MỌI phiếu mới ở trigger INSERT), và — chỉ khi hàm ghi web vừa báo [PROFIT_LOCKED] — tháng
--      đã chốt mà KỲ của khoản rơi vào. Khoá kỳ do trigger dòng app_private.guard_ie_item_profit_period_v1 áp cho phiếu ĐÃ DUYỆT lẫn CHỜ DUYỆT
--      (APPROVED / UNAPPROVED), chỉ với dòng tính KQKD (nhãn PNL) ⇒ hàm chỉ xét kỳ của khoản có hạng mục mang nhãn PNL (không phải chuyển nội
--      bộ, không phải cọc). Trả loại khoá, tháng, tên toà (của đúng khoản người dùng đang ghi, cắt ≤ 100 đơn vị UTF-16 theo ký tự để luôn hợp
--      khuôn FACT_ROOM của broker), tên sổ + ngày chốt sổ, MỌI số thứ tự khoản / dòng dính khoá (gom thành dải), và today='locked' khi lập
--      với ngày hôm nay (giờ Việt Nam) cũng bị đúng khoá đó (để bot không đưa lối ra "lập lại với ngày hôm nay"). Không nới khoá nào: chỉ đọc
--      bằng chính các hàm kiểm khoá mà trigger dùng; không có khoá ⇒ NULL.
--   2. Vá thân bước ghi expense.create (ghim md5 thân 20261024120211 đang chạy production, đo 04/12/2026) ở bốn chỗ: một biến; KIỂM TRƯỚC mọi
--      khoản sau khi đã giải và khoá dòng (lượt xem trước, và lượt ghi khi chưa có biên nhận — biên nhận đã có thì phát lại kết quả cũ); hai
--      khối bắt lỗi (lưới đỡ khi hàm ghi web vẫn báo kỳ đã chốt). Lượt ghi chỉ đổi state_changed thành period_locked khi đọc được dữ kiện khoá.
-- Mã lý do giữ nguyên period_locked; dữ kiện đi kèm khoá 'facts' theo khuôn đóng của broker (ACTION_REJECT_FACTS). Không ghi dữ liệu. Idempotent:
-- vá chỉ chạy trên đúng thân cũ, thân đã vá thì bỏ qua.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='120s';

DO $requires$
BEGIN
  IF to_regprocedure('app_private.profit_month_locked_v1(uuid,date)') IS NULL
    OR to_regprocedure('app_private.profit_line_locked_month_v1(uuid,date,date,date)') IS NULL
    OR to_regprocedure('app_private.cashbook_closed_through_v1(uuid)') IS NULL
    OR to_regprocedure('app_private.hermes_expense_reason_v1(text,text,text)') IS NULL
    OR to_regclass('app_private.hermes_action_receipts') IS NULL THEN
    RAISE EXCEPTION 'hermes_expense_lock_facts_dependency_invalid'; END IF;
  IF COALESCE((SELECT md5(replace(p.prosrc,chr(13),'')) FROM pg_proc p
      WHERE p.oid=to_regprocedure('app_private.hermes_expense_write_step_v1(jsonb,text,text,uuid,jsonb,jsonb,text,jsonb)')),'')
      NOT IN ('7d8e72b0c313c86b3ccad6a327a21634','74a10c35f041dd52197b579d54a8f8aa') THEN
    RAISE EXCEPTION 'hermes_expense_lock_facts_body_drift'; END IF;
END $requires$;

-- p_items: các khoản đã giải (buildingId, buildingName, voucherDate, cashbookId, cashbookName, periodStart, periodEnd, typeId); p_numbers: số
-- người dùng thấy cho từng khoản (NULL ⇒ 1, 2, 3 …; bảng kê ⇒ sourceRow); p_unit: 'item' (khoản) / 'row' (dòng bảng kê); p_period: có xét
-- tháng của kỳ hay không. Nhóm đầu tiên (loại khoá, tháng, toà, sổ) nêu đủ dữ kiện; khoản dính khoá ở nhóm khác chỉ nêu số.
CREATE OR REPLACE FUNCTION app_private.hermes_expense_lock_facts_v1(p_items jsonb,p_numbers jsonb,p_unit text,p_period boolean)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,app_private AS $fn$
DECLARE r jsonb; k int; num int; d date; b uuid; cb uuid; closed date; kind text; month date; key text; first_key text; first jsonb;
  hit int[]:='{}'; other int[]:='{}'; hit_text text; other_text text; label text; name_key text; today_locked boolean;
  today constant date:=(now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date;
BEGIN
  IF jsonb_typeof(p_items) IS DISTINCT FROM 'array' OR jsonb_array_length(p_items) NOT BETWEEN 1 AND 30 OR p_unit IS NULL OR p_unit NOT IN ('item','row')
    OR (p_numbers IS NOT NULL AND (jsonb_typeof(p_numbers) IS DISTINCT FROM 'array' OR jsonb_array_length(p_numbers)<>jsonb_array_length(p_items)))
    THEN RETURN NULL; END IF;
  FOR k IN 0..jsonb_array_length(p_items)-1 LOOP
    r:=p_items->k; kind:=NULL; closed:=NULL;
    num:=CASE WHEN p_numbers IS NULL THEN k+1 WHEN COALESCE(p_numbers->>k,'') ~ '^[1-9][0-9]{0,5}$' THEN (p_numbers->>k)::int END;
    d:=(r->>'voucherDate')::date; b:=(r->>'buildingId')::uuid; cb:=(r->>'cashbookId')::uuid;
    CONTINUE WHEN num IS NULL OR d IS NULL OR b IS NULL;
    -- Cùng thứ tự với trigger INSERT của phiếu: khoá lợi nhuận theo ngày phiếu báo trước, rồi sổ quỹ.
    IF app_private.profit_month_locked_v1(b,d) THEN kind:='profit'; month:=date_trunc('month',d)::date;
    ELSE
      IF cb IS NOT NULL THEN closed:=app_private.cashbook_closed_through_v1(cb); END IF;
      IF closed IS NOT NULL AND closed>=d THEN kind:='cashbook'; month:=date_trunc('month',d)::date;
      -- Kỳ: đúng phạm vi trigger dòng app_private.guard_ie_item_profit_period_v1 — chỉ dòng nhãn PNL (public.set_ie_item_accounting_class:
      -- hạng mục chuyển nội bộ ⇒ INTERNAL, hạng mục cọc ⇒ DEPOSIT, còn lại PNL; phiếu Hermes không gửi business_result_accounting).
      ELSIF p_period AND EXISTS(SELECT 1 FROM public.income_expense_types t WHERE t.id=(r->>'typeId')::uuid
          AND NOT COALESCE(t.internal_transfer,false) AND NOT COALESCE(t.is_deposit,false)) THEN
        month:=app_private.profit_line_locked_month_v1(b,d,(r->>'periodStart')::date,(r->>'periodEnd')::date);
        IF month IS NOT NULL THEN kind:='profit_period'; END IF;
      END IF;
    END IF;
    CONTINUE WHEN kind IS NULL;
    key:=concat_ws('|',kind,month::text,b::text,CASE WHEN kind='cashbook' THEN cb::text END);
    IF first IS NULL THEN
      first_key:=key;
      -- Tên cắt theo ký tự tới ≤ 100 đơn vị UTF-16 (ký tự ngoài BMP như emoji tính 2) ⇒ luôn hợp khuôn FACT_ROOM (1–120 đơn vị) của broker.
      FOREACH name_key IN ARRAY ARRAY['buildingName','cashbookName'] LOOP
        CONTINUE WHEN name_key='cashbookName' AND kind<>'cashbook';
        SELECT btrim(string_agg(x.c,'' ORDER BY x.i)) INTO label FROM (SELECT s.c,s.i,sum(CASE WHEN ascii(s.c)>65535 THEN 2 ELSE 1 END) OVER (ORDER BY s.i) w
          FROM string_to_table(regexp_replace(COALESCE(r->>name_key,''),'[[:cntrl:]]+',' ','g'),NULL) WITH ORDINALITY s(c,i)) x WHERE x.w<=100;
        first:=COALESCE(first,jsonb_build_object('lock',kind,'unit',p_unit,'month',to_char(month,'YYYY-MM')))
          ||jsonb_build_object(CASE name_key WHEN 'buildingName' THEN 'building' ELSE 'cashbook' END,COALESCE(NULLIF(label,''),'(chưa đặt tên)'));
      END LOOP;
      IF kind='cashbook' THEN first:=first||jsonb_build_object('through',to_char(closed,'YYYY-MM-DD')); END IF;
      -- Lập với ngày hôm nay cũng dính đúng khoá này ⇒ bot không được đưa lối ra "lập lại với ngày hôm nay".
      today_locked:=CASE kind WHEN 'profit' THEN app_private.profit_month_locked_v1(b,today) WHEN 'cashbook' THEN closed>=today ELSE false END;
      IF today_locked THEN first:=first||jsonb_build_object('today','locked'); END IF;
    END IF;
    IF key=first_key THEN hit:=hit||num; ELSE other:=other||num; END IF;
  END LOOP;
  IF first IS NULL THEN RETURN NULL; END IF;
  -- Số liền nhau gom thành dải "a-b".
  SELECT string_agg(CASE WHEN lo=hi THEN lo::text ELSE lo::text||'-'||hi::text END,', ' ORDER BY lo) INTO hit_text
    FROM (SELECT min(n) lo,max(n) hi FROM (SELECT n,n-row_number() OVER (ORDER BY n) g FROM unnest(hit) n) s GROUP BY g) t;
  SELECT string_agg(CASE WHEN lo=hi THEN lo::text ELSE lo::text||'-'||hi::text END,', ' ORDER BY lo) INTO other_text
    FROM (SELECT min(n) lo,max(n) hi FROM (SELECT n,n-row_number() OVER (ORDER BY n) g FROM unnest(other) n) s GROUP BY g) t;
  RETURN first||jsonb_build_object('rows',hit_text)||CASE WHEN other_text IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('otherRows',other_text) END;
END $fn$;
ALTER FUNCTION app_private.hermes_expense_lock_facts_v1(jsonb,jsonb,text,boolean) OWNER TO postgres;
REVOKE ALL ON FUNCTION app_private.hermes_expense_lock_facts_v1(jsonb,jsonb,text,boolean) FROM PUBLIC,anon,authenticated,service_role,hermes_store_executor;

DO $patch$
DECLARE
  step constant regprocedure := 'app_private.hermes_expense_write_step_v1(jsonb,text,text,uuid,jsonb,jsonb,text,jsonb)'::regprocedure;
  old_digest constant text := '7d8e72b0c313c86b3ccad6a327a21634';
  new_digest constant text := '74a10c35f041dd52197b579d54a8f8aa';
  old_vars constant text := $a$v_ceil_ratio numeric; v_sug jsonb;
BEGIN$a$;
  new_vars constant text := $a$v_ceil_ratio numeric; v_sug jsonb; v_lock jsonb;
BEGIN$a$;
  old_check constant text := $b$ORDER BY a.id FOR SHARE NOWAIT;

  IF p_phase<>'apply' THEN
    -- Lượt 1: CHẠY THỬ$b$;
  new_check constant text := $b$ORDER BY a.id FOR SHARE NOWAIT;
  -- 04/12/2026: kiểm trước khoá chốt lợi nhuận theo ngày phiếu và sổ quỹ đã chốt cho MỌI khoản (hai khoá áp cho mọi phiếu mới) ⇒ nêu đủ
  -- khoản, tháng, toà, sổ thay vì dừng ở khoản đầu tiên. Lượt ghi đã có biên nhận thì phát lại kết quả cũ (không kiểm lại).
  IF p_phase<>'apply' OR NOT EXISTS(SELECT 1 FROM app_private.hermes_action_receipts r
      WHERE r.organization_id=v_org AND r.user_id=auth.uid() AND r.request_id=p_request_id) THEN
    v_lock:=app_private.hermes_expense_lock_facts_v1(v_resolved->'items',NULL,'item',false);
    IF v_lock IS NOT NULL THEN RETURN jsonb_build_object('kind','rejected','reason','period_locked','facts',v_lock); END IF;
  END IF;

  IF p_phase<>'apply' THEN
    -- Lượt 1: CHẠY THỬ$b$;
  old_preview constant text := $c$GET STACKED DIAGNOSTICS v_constraint=CONSTRAINT_NAME,v_hint=PG_EXCEPTION_HINT;
        RETURN jsonb_strip_nulls(jsonb_build_object('kind','rejected','reason',app_private.hermes_expense_reason_v1(SQLSTATE,SQLERRM,NULLIF(v_constraint,'')),
          'item',CASE WHEN jsonb_array_length(p_params->'items')>1 THEN substring(v_hint FROM '^hermes_item=([1-9][0-9]?)$')::int END));$c$;
  new_preview constant text := $c$GET STACKED DIAGNOSTICS v_constraint=CONSTRAINT_NAME,v_hint=PG_EXCEPTION_HINT;
        -- 04/12/2026: hàm ghi web vẫn báo kỳ đã chốt (vd kỳ của phiếu được duyệt rơi vào tháng đã chốt) ⇒ đọc dữ kiện khoá của cả lô.
        IF app_private.hermes_expense_reason_v1(SQLSTATE,SQLERRM,NULLIF(v_constraint,''))='period_locked' THEN
          v_lock:=app_private.hermes_expense_lock_facts_v1(v_resolved->'items',NULL,'item',position('[PROFIT_LOCKED]' IN SQLERRM)>0);
          IF v_lock IS NOT NULL THEN RETURN jsonb_build_object('kind','rejected','reason','period_locked','facts',v_lock); END IF;
        END IF;
        RETURN jsonb_strip_nulls(jsonb_build_object('kind','rejected','reason',app_private.hermes_expense_reason_v1(SQLSTATE,SQLERRM,NULLIF(v_constraint,'')),
          'item',CASE WHEN jsonb_array_length(p_params->'items')>1 THEN substring(v_hint FROM '^hermes_item=([1-9][0-9]?)$')::int END));$c$;
  old_apply constant text := $d$-- Lượt 1 đã chạy thử cùng hàm ghi mà qua: lỗi ở đây nghĩa là dữ liệu đã đổi sau bản xem trước ⇒ không ghi gì, xem trước lại.
      RETURN jsonb_build_object('kind','rejected','reason','state_changed');$d$;
  new_apply constant text := $d$-- Lượt 1 đã chạy thử cùng hàm ghi mà qua: lỗi ở đây nghĩa là dữ liệu đã đổi sau bản xem trước ⇒ không ghi gì, xem trước lại.
      -- 04/12/2026: kỳ vừa bị chốt sau bản xem trước và đọc được dữ kiện khoá ⇒ nói rõ khoá; không thì vẫn state_changed.
      IF app_private.hermes_expense_reason_v1(SQLSTATE,SQLERRM,NULL)='period_locked' THEN
        v_lock:=app_private.hermes_expense_lock_facts_v1(v_resolved->'items',NULL,'item',position('[PROFIT_LOCKED]' IN SQLERRM)>0);
        IF v_lock IS NOT NULL THEN RETURN jsonb_build_object('kind','rejected','reason','period_locked','facts',v_lock); END IF;
      END IF;
      RETURN jsonb_build_object('kind','rejected','reason','state_changed');$d$;
  body text;
  current_digest text;
BEGIN
  SELECT md5(replace(prosrc,chr(13),'')) INTO STRICT current_digest FROM pg_catalog.pg_proc WHERE oid=step;
  IF current_digest=new_digest THEN RETURN; END IF;
  IF current_digest<>old_digest THEN RAISE EXCEPTION 'hermes_expense_lock_facts_body_drift' USING ERRCODE='55000'; END IF;
  body:=replace(pg_catalog.pg_get_functiondef(step),chr(13),'');
  IF array_length(string_to_array(body,old_vars),1)<>2 OR array_length(string_to_array(body,old_check),1)<>2
    OR array_length(string_to_array(body,old_preview),1)<>2 OR array_length(string_to_array(body,old_apply),1)<>2 THEN
    RAISE EXCEPTION 'hermes_expense_lock_facts_anchor_invalid' USING ERRCODE='55000'; END IF;
  EXECUTE replace(replace(replace(replace(body,old_vars,new_vars),old_check,new_check),old_preview,new_preview),old_apply,new_apply);
  IF (SELECT md5(replace(prosrc,chr(13),'')) FROM pg_catalog.pg_proc WHERE oid=step) IS DISTINCT FROM new_digest THEN
    RAISE EXCEPTION 'hermes_expense_lock_facts_body_mismatch' USING ERRCODE='55000'; END IF;
END
$patch$;

DO $check$
DECLARE v_fn pg_catalog.pg_proc;
BEGIN
  SELECT * INTO v_fn FROM pg_catalog.pg_proc WHERE oid='app_private.hermes_expense_write_step_v1(jsonb,text,text,uuid,jsonb,jsonb,text,jsonb)'::regprocedure;
  IF md5(replace(v_fn.prosrc,chr(13),''))<>'74a10c35f041dd52197b579d54a8f8aa' OR NOT v_fn.prosecdef OR v_fn.provolatile<>'v'
    OR COALESCE(array_to_string(v_fn.proconfig,','),'')<>'search_path=pg_catalog, public, app_private' OR pg_catalog.pg_get_userbyid(v_fn.proowner)<>'postgres' THEN
    RAISE EXCEPTION 'hermes_expense_lock_facts_step_invalid'; END IF;
  SELECT * INTO v_fn FROM pg_catalog.pg_proc WHERE oid='app_private.hermes_expense_lock_facts_v1(jsonb,jsonb,text,boolean)'::regprocedure;
  IF md5(replace(v_fn.prosrc,chr(13),''))<>'93734a77511f5796755690ddc8e39f53' OR NOT v_fn.prosecdef OR v_fn.provolatile<>'s'
    OR COALESCE(array_to_string(v_fn.proconfig,','),'')<>'search_path=pg_catalog, public, app_private' OR pg_catalog.pg_get_userbyid(v_fn.proowner)<>'postgres'
    OR has_function_privilege('authenticated','app_private.hermes_expense_lock_facts_v1(jsonb,jsonb,text,boolean)','EXECUTE')
    OR has_function_privilege('anon','app_private.hermes_expense_lock_facts_v1(jsonb,jsonb,text,boolean)','EXECUTE')
    OR has_function_privilege('service_role','app_private.hermes_expense_lock_facts_v1(jsonb,jsonb,text,boolean)','EXECUTE') THEN
    RAISE EXCEPTION 'hermes_expense_lock_facts_catalog_invalid'; END IF;
END $check$;
COMMIT;
