-- Bảng kê phiếu chi Zalo, Đợt 4 (05/12/2026): dòng THU HỒI / bù trừ của bảng kê (vd thợ mua lại máy lạnh cũ) thành phiếu THU trong CÙNG lệnh
-- bảng kê, CÙNG giao dịch với các phiếu chi, chỉ sau bản xem trước + «ok» thật do worker ghi nhận (Đợt 3). Đây là đường DUY NHẤT bot lập phiếu
-- thu; expense.create và mọi thao tác khác vẫn từ chối phiếu thu (hạng mục THU không qua app_private.hermes_expense_category_ok_v1).
--   1. Kế hoạch (app_private.hermes_statement_plan_v1, thay thân): khoá tuỳ chọn incomes = 1–30 dòng {sourceRow, buildingName, roomName?, amount,
--      content, category?} (không sổ, ngày, người nộp: sổ và ngày lập là của các phiếu chi trong bảng); số dòng chi + số dòng thu hồi ≤ 30;
--      sourceRow tăng dần, không trùng số dòng chi; tổng các dòng thu hồi = −totals.offset (chi − thu = totals.paid như cũ). Không có incomes ⇒
--      như cũ (totals.offset < 0 vẫn nhận: khoản thu hồi lập trên web).
--   2. Giải dòng thu hồi (app_private.hermes_statement_income_resolve_v1, INVOKER, search_path='', chỉ tham chiếu public.*, dưới RLS người hỏi
--      như lõi giải phiếu chi): toà / phòng bằng public.hermes_write_name_resolve_v2 (trong buildingIds của lệnh, nhận toà ảo); hạng mục THU
--      chỉ trong tập dùng được do vỏ truyền vào — app_private.hermes_statement_income_types_v1 (DEFINER, thành viên ACTIVE của công ty) = đúng
--      các hạng mục qua hàm kiểm của bước ghi app_private.hermes_statement_income_category_ok_v1 (THU, đúng công ty, không lưu trữ / system_only /
--      ẩn / hạn chế / cọc / chuyển nội bộ / gắn khoản phí, không thuộc luồng hệ thống theo public.hermes_expense_system_flow_v1, tên không phải
--      khoản phí cố định, chưa từng gắn với phiếu do hệ thống sinh ở BẤT KỲ toà nào của công ty — RLS phiếu theo toà không làm lệch). Nêu tên ⇒
--      khớp tên / chuỗi / đủ từ, đúng một mới nhận; không nêu ⇒ gợi ý dùng chung public.ie_category_suggest_v1(…, 'income') chỉ nhận khi khoá
--      cứng 'rule' (đúng MỘT hạng mục khớp cụm "hay nói" / luật), còn lại hỏi chọn trong các hạng mục THU dùng được. Không tên công ty nào viết cứng.
--   3. Vỏ public.hermes_expense_statement_v1 (thay thân, cùng chữ ký): gọi (2) sau lõi giải phiếu chi khi kế hoạch có incomes.
--   4. Bước ghi (app_private.hermes_statement_write_v1, thay thân). Kế hoạch có incomes ⇒ LUÔN bản xem trước + «ok» (kể cả lệnh đúng mẫu):
--      sổ = sổ (duy nhất) của các phiếu chi (nhiều sổ ⇒ hỏi một sổ cho cả bảng); ngày lập / kỳ = của các phiếu chi. Quyền lập phiếu thu soi
--      theo hàm ghi web (app_private.hermes_statement_income_right_v1: sổ của người gửi hoặc đang giữ CUSTODIAN / OPERATOR / KNOWER, và quyền
--      tạo phiếu ở toà của mọi dòng thu hồi — app_private.authorize_collaborative_income_expense_v1). Thiếu quyền ⇒ không chặn: incomeMode
--      'skipped', bản xem trước / dòng xác nhận / biên nhận nói rõ «ok» chỉ lập phiếu chi, khoản thu hồi lập trên web (không ghi một phần).
--      Đủ quyền ⇒ hạng mục THU kiểm lại bằng app_private.hermes_statement_income_category_ok_v1 (tập (2) là tập con của tập này; hạng mục
--      không qua ⇒ hỏi lại needs_input với ứng viên đã lọc, item = số dòng chi + thứ tự dòng thu hồi, không từ chối trống); khoá kỳ / sổ đã chốt
--      xét cả dòng thu hồi (nêu đúng số dòng bảng kê); nghi trùng 60 ngày trên phiếu THU đang hiệu lực (cùng toà, phòng, sổ, tiền, nội dung,
--      hạng mục; toà thuộc buildingIds của người gửi) hiện trong bản xem trước. Ảnh chụp thêm dòng thu hồi đã giải (toà / phòng / hạng mục theo
--      id), các dòng hiện ra và chế độ ⇒ đổi bất kỳ ⇒ mã mới. Sau «ok»: phiếu chi rồi phiếu thu, cùng một giao dịch, qua ĐÚNG
--      public.create_income_expense_v1('INCOME', …) (duyệt / ghi sổ / khoá kỳ / sổ chốt / mã như web; không khách, không hợp đồng ⇒ không
--      đụng sổ cọc, hoá đơn, công nợ khách), cùng sổ, cùng ngày lập, gắn cùng hai ảnh; khoá idempotency theo số dòng bảng kê; biên nhận tách
--      incomeVouchers. Một dòng lỗi ⇒ lùi cả lô. Kế hoạch không có incomes ⇒ thân như 20261205093000.
--   5. Không khoá chính sách mới, không công tắc riêng: cùng income_expenses.statement_create (+ create + add_photo) như bảng kê phiếu chi.
-- Ghim md5 thân đang chạy sau 20261205093000 hoặc thân của chính file ⇒ áp lại được (idempotent). THỨ TỰ ÁP: sau
-- 20261205093000_hermes_statement_confirm_v1. Không ghi dữ liệu nghiệp vụ.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='120s';

DO $requires$
DECLARE pins constant text[][]:=ARRAY[
  ARRAY['app_private.hermes_statement_plan_v1(jsonb)','d423bc15d029ae8d23f75893c2d2ed25','4361674cd22638453f5c8e1000493853'],
  ARRAY['app_private.hermes_statement_write_v1(jsonb,uuid,jsonb,uuid,jsonb,jsonb)','23af65f70e43baa961ed13b29e9633c8','51d42915c1ebe61cf3f8ec2190d9aa82'],
  ARRAY['app_private.hermes_statement_context_v1(jsonb,text,text,uuid,jsonb,jsonb,text,uuid,text)','9a672199347a3affc1b7c9b80a54301a','9a672199347a3affc1b7c9b80a54301a'],
  ARRAY['app_private.hermes_store_bind_expense_statement_v1(jsonb)','ce26da03382daa5d3b95d87400ba9d1d','ce26da03382daa5d3b95d87400ba9d1d'],
  ARRAY['public.hermes_zalo_expense_statement_preview_sent_v1(uuid,uuid,uuid,text,text,text,bigint)','7443192e535505a2b43c3d54a79e7fab','7443192e535505a2b43c3d54a79e7fab'],
  ARRAY['public.hermes_zalo_expense_statement_consent_v1(uuid,uuid,uuid,text,text,bigint,text,bigint,text,text)','05728f2e5826a19d928ad886b4c8f44f','05728f2e5826a19d928ad886b4c8f44f'],
  ARRAY['app_private.hermes_expense_lock_facts_v1(jsonb,jsonb,text,boolean)','9890c2eb5e36507484a79e466e2b4a0b','9890c2eb5e36507484a79e466e2b4a0b'],
  ARRAY['app_private.hermes_statement_date_said_v1(text,date,text)','2727a55f49dfbd34afe1948f28371336','2727a55f49dfbd34afe1948f28371336'],
  ARRAY['public.hermes_zalo_expense_statement_draft_v1(uuid,uuid,uuid,text,text,bigint,text,jsonb,jsonb)','9aa0a9dc4caccd548eab563f5e10271c','9aa0a9dc4caccd548eab563f5e10271c'],
  ARRAY['public.hermes_zalo_expense_statement_order_v1(uuid,uuid,uuid,text,text,bigint,text,jsonb)','2f3d93445c93ab0ce1e65b639aefaa07','2f3d93445c93ab0ce1e65b639aefaa07']];
  i int; wrapper text;
BEGIN
  IF to_regclass('app_private.hermes_expense_statement_orders') IS NULL OR to_regclass('app_private.hermes_expense_statement_consents') IS NULL
    OR to_regprocedure('app_private.hermes_expense_resolve_core_v1(uuid,uuid[],text,jsonb)') IS NULL
    OR to_regprocedure('app_private.hermes_expense_cashbook_ok_v1(uuid,uuid,uuid)') IS NULL
    OR to_regprocedure('app_private.authorize_collaborative_income_expense_v1(uuid,uuid,text,uuid)') IS NULL
    OR to_regprocedure('app_private.authorized_scope_v3(text,uuid)') IS NULL
    OR to_regprocedure('public.create_income_expense_v1(text,text,uuid,uuid,uuid,uuid,text,text,text,uuid,jsonb,boolean,text,date,jsonb,text)') IS NULL
    OR to_regprocedure('public.hermes_write_name_resolve_v2(uuid,uuid[],jsonb,boolean)') IS NULL
    OR to_regprocedure('public.ie_category_suggest_v1(uuid,jsonb,text,boolean)') IS NULL
    OR to_regprocedure('public.hermes_expense_system_flow_v1(text,text)') IS NULL OR to_regprocedure('public.hermes_name_fold_v1(text)') IS NULL THEN
    RAISE EXCEPTION 'hermes_statement_income_dependency_invalid'; END IF;
  FOR i IN 1..array_length(pins,1) LOOP
    IF COALESCE((SELECT md5(replace(p.prosrc,chr(13),'')) FROM pg_proc p WHERE p.oid=to_regprocedure(pins[i][1])),'') NOT IN (pins[i][2],pins[i][3])
      THEN RAISE EXCEPTION 'hermes_statement_income_body_drift'; END IF;
  END LOOP;
  -- Vỏ SQL-standard (thân ở prosqlbody): đúng vỏ của 20261203070952 (bối cảnh → lõi giải → bước ghi) hoặc vỏ của chính file.
  SELECT pg_get_functiondef(p.oid) INTO wrapper FROM pg_proc p
    WHERE p.oid=to_regprocedure('public.hermes_expense_statement_v1(jsonb,text,text,uuid,jsonb,jsonb,text,uuid,text)') AND p.prosqlbody IS NOT NULL AND NOT p.prosecdef;
  IF wrapper IS NULL OR position('hermes_statement_context_v1' IN wrapper)=0 OR position('hermes_expense_resolve_core_v1' IN wrapper)=0
    OR position('hermes_statement_write_v1' IN wrapper)=0 THEN RAISE EXCEPTION 'hermes_statement_income_body_drift'; END IF;
END $requires$;

-- 1. Kế hoạch: thêm dòng thu hồi (incomes). Không có incomes ⇒ đúng như 20261204065232.
CREATE OR REPLACE FUNCTION app_private.hermes_statement_plan_v1(p jsonb)
RETURNS jsonb LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER SET search_path=pg_catalog AS $fn$
DECLARE rows jsonb:=p->'items'; incomes jsonb:=p->'incomes'; sums jsonb:=p->'totals'; photos jsonb; row jsonb; photo jsonb; k text;
  last_no int:=0; total numeric:=0; recovered numeric:=0; expense_nos int[]:='{}';
  table_keys constant text[]:=ARRAY['voucherDate','period'];
  row_keys constant text[]:=ARRAY['sourceRow','buildingName','roomName','amount','content','category','payee','cashbook'];
  income_keys constant text[]:=ARRAY['sourceRow','buildingName','roomName','amount','content','category'];
BEGIN
  IF jsonb_typeof(p) IS DISTINCT FROM 'object' OR p-(ARRAY['orderId','items','incomes','photos','totals']||table_keys)<>'{}'::jsonb
     OR COALESCE(p->>'orderId','') !~ '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$'
     OR jsonb_typeof(rows) IS DISTINCT FROM 'array' OR jsonb_array_length(rows) NOT BETWEEN 1 AND 30
     OR jsonb_typeof(p->'photos') IS DISTINCT FROM 'array' OR jsonb_array_length(p->'photos')<>2
     OR jsonb_typeof(sums) IS DISTINCT FROM 'object' OR sums-ARRAY['count','expense','offset','paid']<>'{}'::jsonb
     OR p ? 'period' AND (jsonb_typeof(p->'period') IS DISTINCT FROM 'string' OR p->>'period' !~ '^20[0-9]{2}-(0[1-9]|1[0-2])$')
     OR p ? 'voucherDate' AND (jsonb_typeof(p->'voucherDate') IS DISTINCT FROM 'string' OR p->>'voucherDate' !~ '^20[0-9]{2}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$')
     THEN RETURN NULL; END IF;
  IF p ? 'incomes' THEN
    IF jsonb_typeof(incomes) IS DISTINCT FROM 'array' THEN RETURN NULL; END IF;
    IF jsonb_array_length(incomes) NOT BETWEEN 1 AND 30 OR jsonb_array_length(rows)+jsonb_array_length(incomes)>30 THEN RETURN NULL; END IF;
  END IF;
  IF p ? 'voucherDate' THEN
    BEGIN
      IF to_char((p->>'voucherDate')::date,'YYYY-MM-DD')<>p->>'voucherDate' THEN RETURN NULL; END IF;
    EXCEPTION WHEN OTHERS THEN RETURN NULL;
    END;
  END IF;
  FOREACH k IN ARRAY ARRAY['count','expense','offset','paid'] LOOP
    IF jsonb_typeof(sums->k) IS DISTINCT FROM 'number' OR COALESCE(sums->>k,'') !~ '^-?(0|[1-9][0-9]{0,14})$' THEN RETURN NULL; END IF;
  END LOOP;
  FOR row IN SELECT value FROM jsonb_array_elements(rows) LOOP
    IF jsonb_typeof(row) IS DISTINCT FROM 'object' OR row-row_keys<>'{}'::jsonb
       OR jsonb_typeof(row->'sourceRow') IS DISTINCT FROM 'number' OR COALESCE(row->>'sourceRow','') !~ '^[1-9][0-9]{0,5}$'
       OR jsonb_typeof(row->'amount') IS DISTINCT FROM 'number' OR COALESCE(row->>'amount','') !~ '^[1-9][0-9]{0,12}$'
       OR jsonb_typeof(row->'content') IS DISTINCT FROM 'string' OR length(btrim(row->>'content')) NOT BETWEEN 1 AND 200
       OR jsonb_typeof(row->'buildingName') IS DISTINCT FROM 'string' OR length(btrim(row->>'buildingName')) NOT BETWEEN 1 AND 120
       THEN RETURN NULL; END IF;
    FOREACH k IN ARRAY ARRAY['roomName','category','payee','cashbook'] LOOP
      IF row ? k AND (jsonb_typeof(row->k) IS DISTINCT FROM 'string' OR length(btrim(row->>k)) NOT BETWEEN 1 AND 200) THEN RETURN NULL; END IF;
    END LOOP;
    IF (row->>'sourceRow')::int<=last_no THEN RETURN NULL; END IF;
    last_no:=(row->>'sourceRow')::int; total:=total+(row->>'amount')::numeric; expense_nos:=expense_nos||last_no;
  END LOOP;
  -- Dòng thu hồi: cùng khuôn ô với dòng chi (không sổ / người nộp), số dòng tăng dần và không trùng số dòng chi.
  last_no:=0;
  FOR row IN SELECT value FROM jsonb_array_elements(COALESCE(incomes,'[]'::jsonb)) LOOP
    IF jsonb_typeof(row) IS DISTINCT FROM 'object' OR row-income_keys<>'{}'::jsonb
       OR jsonb_typeof(row->'sourceRow') IS DISTINCT FROM 'number' OR COALESCE(row->>'sourceRow','') !~ '^[1-9][0-9]{0,5}$'
       OR jsonb_typeof(row->'amount') IS DISTINCT FROM 'number' OR COALESCE(row->>'amount','') !~ '^[1-9][0-9]{0,12}$'
       OR jsonb_typeof(row->'content') IS DISTINCT FROM 'string' OR length(btrim(row->>'content')) NOT BETWEEN 1 AND 200
       OR jsonb_typeof(row->'buildingName') IS DISTINCT FROM 'string' OR length(btrim(row->>'buildingName')) NOT BETWEEN 1 AND 120
       THEN RETURN NULL; END IF;
    FOREACH k IN ARRAY ARRAY['roomName','category'] LOOP
      IF row ? k AND (jsonb_typeof(row->k) IS DISTINCT FROM 'string' OR length(btrim(row->>k)) NOT BETWEEN 1 AND 200) THEN RETURN NULL; END IF;
    END LOOP;
    IF (row->>'sourceRow')::int<=last_no OR (row->>'sourceRow')::int=ANY(expense_nos) THEN RETURN NULL; END IF;
    last_no:=(row->>'sourceRow')::int; recovered:=recovered+(row->>'amount')::numeric;
  END LOOP;
  IF (sums->>'count')::numeric<>jsonb_array_length(rows) OR (sums->>'expense')::numeric<>total
     OR (sums->>'offset')::numeric>0 OR (sums->>'paid')::numeric<>total+(sums->>'offset')::numeric
     THEN RETURN NULL; END IF;
  -- Thu hồi lớn hơn chi (thực trả âm): bot không lập bảng này, lập trên web (mặc định của điều phối 05/12/2026, chờ chủ chốt). Connector đã
  -- nói đúng lý do trước khi tới đây; hàm gắn kế hoạch chỉ trả lý do invalid_params nên ở SQL chỉ còn từ chối.
  IF (sums->>'paid')::numeric<0 THEN RETURN NULL; END IF;
  -- Có dòng thu hồi ⇒ tổng các dòng = −totals.offset (chi − thu = totals.paid).
  IF p ? 'incomes' AND recovered<>-(sums->>'offset')::numeric THEN RETURN NULL; END IF;
  photos:='[]'::jsonb;
  FOR photo IN SELECT value FROM jsonb_array_elements(p->'photos') ORDER BY value->>'sha256' LOOP
    IF COALESCE(photo->>'photoRef','') !~ '^zimg_[a-f0-9]{32}$' THEN RETURN NULL; END IF;
    photos:=photos||jsonb_build_array(photo-'photoRef');
  END LOOP;
  IF NOT app_private.hermes_statement_photos_ok_v1(photos) OR p#>>'{photos,0,photoRef}'=p#>>'{photos,1,photoRef}' THEN RETURN NULL; END IF;
  RETURN jsonb_set(p,'{photos}',photos);
END $fn$;

-- 2a. Hạng mục THU dùng được của bot (DEFINER, thấy mọi phiếu của công ty): nguồn DUY NHẤT của tập dùng được — bộ giải (2c) chỉ chọn / mời
-- chọn trong tập này (qua 2a'), bước ghi kiểm lại từng hạng mục bằng chính hàm này. Không bao giờ: hạng mục CHI, của công ty khác, lưu trữ, system_only, ẩn, hạn chế, cọc, chuyển nội bộ, gắn khoản phí
-- (fee_category), luồng hệ thống theo tên / nhóm / rule_key (cọc, thanh lý, hoa hồng, lương, chia lợi nhuận, nội bộ, "thu tiền phòng / hoá
-- đơn …"), tên khoản phí cố định (tiền nhà / phòng / điện / nước / cọc, internet, quản lý, vệ sinh, rác, thang máy, gửi xe, hoá đơn), hay
-- hạng mục đã từng gắn với phiếu do hệ thống sinh (system_source) của công ty.
CREATE OR REPLACE FUNCTION app_private.hermes_statement_income_category_ok_v1(p_org uuid,p_type uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,app_private AS $fn$
 SELECT EXISTS(SELECT 1 FROM public.income_expense_types t WHERE t.id=p_type AND t.organization_id=p_org
   AND lower(t.type)='income' AND t.archived_at IS NULL AND NOT COALESCE(t.system_only,false)
   AND NOT COALESCE(t.manual_hidden,false) AND NOT COALESCE(t.quick_entry_hidden,false)
   AND NOT COALESCE(t.is_restricted,false) AND NOT COALESCE(t.is_deposit,false) AND NOT COALESCE(t.internal_transfer,false)
   AND t.fee_category IS NULL
   AND public.hermes_expense_system_flow_v1(t.name||' '||COALESCE(t.category,''),t.rule_key) IS NULL
   AND public.hermes_name_fold_v1(t.name||' '||COALESCE(t.category,'')) !~ '(^| )(tien (nha|phong|dien|nuoc|coc)|coc|internet|wifi|quan ly|ve sinh|rac|thang may|gui xe|giu xe|hoa don)( |$)'
   AND NOT EXISTS(SELECT 1 FROM public.income_expense_items it JOIN public.income_expenses ie ON ie.id=it.income_expense_id
     WHERE it.income_expense_type_id=t.id AND ie.organization_id=p_org AND ie.system_source IS NOT NULL))
$fn$;

-- 2a'. Tập hạng mục THU dùng được (id) cho bộ giải: đúng các hạng mục qua (2a), tính DEFINER để RLS phiếu theo toà của người gửi không làm
-- lọt hạng mục đã gắn phiếu hệ thống ở toà khác (review #588 N1). Chỉ khi người gọi là thành viên ACTIVE của công ty được hỏi (không thành
-- kênh dò công ty khác); vỏ gọi theo OID với công ty của bối cảnh đã xác thực.
CREATE OR REPLACE FUNCTION app_private.hermes_statement_income_types_v1(p_org uuid)
RETURNS uuid[] LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,app_private AS $fn$
 SELECT COALESCE(array_agg(t.id ORDER BY t.id),'{}'::uuid[]) FROM public.income_expense_types t
  WHERE p_org IS NOT NULL AND auth.uid() IS NOT NULL AND t.organization_id=p_org
    AND EXISTS(SELECT 1 FROM public.organization_memberships m WHERE m.user_id=auth.uid() AND m.organization_id=p_org AND m.status='ACTIVE')
    AND app_private.hermes_statement_income_category_ok_v1(p_org,t.id)
$fn$;

-- 2b. Quyền lập phiếu THU của người gửi theo đúng hàm ghi web: sổ của chính người gửi hoặc đang giữ (CUSTODIAN / OPERATOR / KNOWER — KNOWER
-- chỉ được lập phiếu thu), và quyền tạo phiếu ở toà của MỌI dòng thu hồi. Sai ⇒ bước ghi chỉ lập phiếu chi (incomeMode 'skipped').
CREATE OR REPLACE FUNCTION app_private.hermes_statement_income_right_v1(p_org uuid,p_user uuid,p_cashbook uuid,p_buildings uuid[])
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,app_private AS $fn$
 SELECT p_org IS NOT NULL AND p_user IS NOT NULL AND p_cashbook IS NOT NULL AND COALESCE(cardinality(p_buildings),0)>0
   AND EXISTS(SELECT 1 FROM public.accounts a WHERE a.id=p_cashbook AND a.organization_id=p_org AND a.deleted_at IS NULL
     AND NOT COALESCE(a.is_virtual,false) AND (a.user_id=p_user OR EXISTS(SELECT 1 FROM public.cashbook_possession_bindings b
       JOIN public.organization_memberships m ON m.id=b.membership_id
       WHERE b.cashbook_id=a.id AND b.organization_id=p_org AND m.user_id=p_user AND m.status='ACTIVE'
         AND b.valid_to IS NULL AND b.possession_kind IN ('CUSTODIAN','OPERATOR','KNOWER'))))
   AND NOT EXISTS(SELECT 1 FROM unnest(p_buildings) g(b)
     WHERE g.b IS NULL OR NOT COALESCE(app_private.authorize_collaborative_income_expense_v1(p_user,p_org,'create',g.b),false))
$fn$;

-- 2c. Giải dòng thu hồi dưới RLS người hỏi (khuôn lõi giải phiếu chi: INVOKER, search_path='', chỉ public.*). Trả bản giải của phiếu chi
-- kèm resolved.incomes = [{sourceRow, buildingId, buildingName, roomId?, roomName?, typeId?, typeName?, typeAuto?, pick?}] — pick: câu hỏi
-- hạng mục (field/wanted/why/candidates/more) khi chưa chọn được; bước ghi chỉ hỏi khi người gửi có quyền lập phiếu thu. Toà / phòng không
-- giải được ⇒ trả ngay câu hỏi tên kèm item = số dòng chi + k. Hạng mục THU chỉ trong p_usable (tập của 2a' do vỏ truyền vào): mọi hạng mục
-- được tự chọn, nhận tên hay mời chọn đều nằm trong tập bước ghi nhận.
CREATE OR REPLACE FUNCTION app_private.hermes_statement_income_resolve_v1(p_organization_id uuid,p_building_ids uuid[],p_resolution jsonb,p_incomes jsonb,
  p_usable uuid[])
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $fn$
DECLARE
  -- Từ không phân biệt hạng mục (đã bỏ dấu): như public.hermes_expense_category_pick_v1, thay chi / phi bằng thu / hoi.
  c_stop CONSTANT text[]:=ARRAY['tien','mua','cho','phong','toa','nha','va','cai','cua','o','bi','lai','moi','cac','nhung','the','nay','do','kia',
    'hom','qua','ngay','thang','nam','k','tr','trieu','nghin','ngan','dong','thu','hoi','khoan'];
  v_rows jsonb; v_item jsonb; v_name jsonb; v_out jsonb:='[]'; v_k int:=0; v_n int; v_building uuid; v_wanted text; v_words text[];
  v_hits jsonb; v_suggest jsonb; v_sid text; v_pick jsonb; v_type text; v_type_name text; v_auto boolean; v_total int; v_found int;
BEGIN
  IF current_user<>'authenticated' OR auth.uid() IS NULL THEN RAISE EXCEPTION 'hermes_statement_income_resolve_denied' USING ERRCODE='42501'; END IF;
  IF p_resolution->>'status' IS DISTINCT FROM 'resolved' THEN RETURN p_resolution; END IF;
  IF p_organization_id IS NULL OR jsonb_typeof(p_incomes) IS DISTINCT FROM 'array' OR jsonb_array_length(p_incomes) NOT BETWEEN 1 AND 30
    OR jsonb_typeof(p_resolution#>'{resolved,items}') IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'hermes_statement_income_resolve_invalid' USING ERRCODE='22023'; END IF;
  v_n:=jsonb_array_length(p_resolution#>'{resolved,items}');
  -- Tập hạng mục THU dùng được = p_usable (tính DEFINER bằng hàm kiểm của bước ghi, không bị RLS phiếu theo toà làm lệch), lọc công ty và loại
  -- THU tường minh. nt = từ của tên + nhóm; ft = nt + từ của cụm "hay nói" (bỏ dấu, bỏ từ dừng).
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id',y.id,'name',y.name,'fold',public.hermes_name_fold_v1(y.name),'ord',y.ord,
      'nt',(SELECT COALESCE(jsonb_agg(DISTINCT w),'[]'::jsonb) FROM regexp_split_to_table(public.hermes_name_fold_v1(y.name||' '||COALESCE(y.category,'')),'[^a-z0-9]+') w
        WHERE char_length(w)>=2 AND NOT w=ANY(c_stop) AND w!~'^[0-9]+$'),
      'ft',(SELECT COALESCE(jsonb_agg(DISTINCT w),'[]'::jsonb) FROM regexp_split_to_table(public.hermes_name_fold_v1(y.name||' '||COALESCE(y.category,'')||' '
          ||array_to_string(COALESCE(y.keywords,'{}'::text[]),' ')),'[^a-z0-9]+') w WHERE char_length(w)>=2 AND NOT w=ANY(c_stop) AND w!~'^[0-9]+$'))
      ORDER BY y.ord),'[]'::jsonb) INTO v_rows
    FROM (SELECT t.id,t.name,t.category,t.keywords,row_number() OVER (ORDER BY t.sort_order NULLS LAST,t.name,t.id) ord FROM public.income_expense_types t
      WHERE t.organization_id=p_organization_id AND lower(t.type)='income' AND t.id=ANY(COALESCE(p_usable,'{}'::uuid[]))) y;
  v_total:=jsonb_array_length(v_rows);
  FOR v_item IN SELECT value FROM jsonb_array_elements(p_incomes) LOOP
    v_k:=v_k+1;
    IF jsonb_typeof(v_item) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'hermes_statement_income_resolve_invalid' USING ERRCODE='22023'; END IF;
    -- Toà / phòng (D7), nhận toà ảo như dòng chi; chỉ trong buildingIds của lệnh.
    v_name:=public.hermes_write_name_resolve_v2(p_organization_id,p_building_ids,
      jsonb_strip_nulls(jsonb_build_object('building',v_item->>'buildingName','room',v_item->>'roomName')),true);
    IF v_name->>'status'<>'resolved' THEN RETURN v_name||jsonb_build_object('item',v_n+v_k); END IF;
    v_building:=(v_name#>>'{building,id}')::uuid;
    IF v_building IS NULL THEN RETURN jsonb_build_object('status','unresolved','field','building','wanted',COALESCE(v_item->>'buildingName',''),
      'why','not_visible','candidates','[]'::jsonb,'more',false,'item',v_n+v_k); END IF;
    v_pick:=NULL; v_type:=NULL; v_type_name:=NULL; v_auto:=NULL; v_sid:=NULL; v_hits:=NULL;
    SELECT array_agg(DISTINCT w) INTO v_words FROM regexp_split_to_table(public.hermes_name_fold_v1(COALESCE(NULLIF(btrim(v_item->>'category'),''),v_item->>'content')),'[^a-z0-9]+') w
      WHERE char_length(w)>=2 AND NOT w=ANY(c_stop) AND w!~'^[0-9]+$';
    IF NULLIF(btrim(v_item->>'category'),'') IS NOT NULL THEN
      -- Người gửi nêu hạng mục: trùng hẳn tên; rồi tên chứa chuỗi đã nêu; rồi mọi từ đã nêu có trong tên + nhóm. Đúng một ⇒ nhận.
      v_wanted:=public.hermes_name_fold_v1(v_item->>'category');
      SELECT jsonb_agg(r ORDER BY (r->>'ord')::int) INTO v_hits FROM jsonb_array_elements(v_rows) r WHERE r->>'fold'=v_wanted;
      IF jsonb_array_length(COALESCE(v_hits,'[]'))<>1 THEN
        SELECT jsonb_agg(r ORDER BY (r->>'ord')::int) INTO v_hits FROM jsonb_array_elements(v_rows) r
          WHERE char_length(v_wanted)>=2 AND strpos(r->>'fold',v_wanted)>0;
      END IF;
      IF jsonb_array_length(COALESCE(v_hits,'[]'))=0 AND cardinality(v_words)>0 THEN
        SELECT jsonb_agg(r ORDER BY (r->>'ord')::int) INTO v_hits FROM jsonb_array_elements(v_rows) r
          WHERE NOT EXISTS(SELECT 1 FROM unnest(v_words) w WHERE NOT (r->'nt') ? w);
      END IF;
      v_found:=jsonb_array_length(COALESCE(v_hits,'[]'));
      IF v_found=1 THEN
        v_type:=v_hits#>>'{0,id}'; v_type_name:=v_hits#>>'{0,name}'; v_auto:=false;
      ELSE
        -- Không khớp trọn: hạng mục trùng ít nhất nửa số từ đã nêu, rồi mọi hạng mục THU dùng được — chỉ để hỏi lại, không tự chọn.
        IF v_found=0 AND cardinality(v_words)>0 THEN
          SELECT jsonb_agg(x.r ORDER BY x.score DESC,(x.r->>'ord')::int) INTO v_hits FROM (
            SELECT r,(SELECT count(*) FROM unnest(v_words) w WHERE (r->'ft') ? w) score FROM jsonb_array_elements(v_rows) r) x
            WHERE x.score>0 AND x.score*2>=cardinality(v_words);
        END IF;
        IF jsonb_array_length(COALESCE(v_hits,'[]'))=0 THEN v_hits:=v_rows; END IF;
        v_pick:=jsonb_build_object('field','category','wanted',left(btrim(v_item->>'category'),200),
          'why',CASE WHEN v_found>1 THEN 'ambiguous' ELSE 'not_visible' END,
          'candidates',(SELECT COALESCE(jsonb_agg(jsonb_build_object('name',left(h->>'name',120))),'[]'::jsonb) FROM (SELECT h FROM jsonb_array_elements(COALESCE(v_hits,'[]')) h LIMIT 8) x),
          'more',jsonb_array_length(COALESCE(v_hits,'[]'))>8);
      END IF;
    ELSE
      -- Không nêu hạng mục: gợi ý dùng chung của CRM theo nội dung, chỉ nhận khi KHOÁ CỨNG 'rule' (đúng MỘT hạng mục khớp) và trong tập dùng
      -- được; trùng chữ tên / cụm phí / mã nhà cung cấp không bao giờ tự nhận cho phiếu thu.
      v_suggest:=public.ie_category_suggest_v1(p_organization_id,jsonb_build_array(jsonb_build_object('text',COALESCE(v_item->>'content',''))),'income',false)->0;
      IF EXISTS(SELECT 1 FROM jsonb_array_elements(v_rows) r WHERE r->>'id'=v_suggest->>'typeId') THEN v_sid:=v_suggest->>'typeId'; END IF;
      IF v_sid IS NOT NULL AND v_suggest->>'reason'='rule' THEN
        v_type:=v_sid; v_type_name:=(SELECT r->>'name' FROM jsonb_array_elements(v_rows) r WHERE r->>'id'=v_sid); v_auto:=true;
      ELSE
        -- Hỏi chọn trong các hạng mục THU dùng được: gợi ý (nếu có) đứng đầu, rồi nhiều từ trùng nội dung trước, tối đa 8.
        v_pick:=jsonb_build_object('field','category','wanted','','why','unspecified',
          'candidates',(SELECT COALESCE(jsonb_agg(jsonb_build_object('name',left(x.name,120)) ORDER BY x.first DESC,x.score DESC,x.ord),'[]'::jsonb) FROM (
            SELECT s.* FROM (SELECT r->>'name' name,COALESCE(r->>'id'=v_sid,false) first,(r->>'ord')::int ord,
                (SELECT count(*) FROM unnest(COALESCE(v_words,'{}'::text[])) w WHERE (r->'ft') ? w) score FROM jsonb_array_elements(v_rows) r) s
              ORDER BY s.first DESC,s.score DESC,s.ord LIMIT 8) x),
          'more',v_total>8);
      END IF;
    END IF;
    v_out:=v_out||jsonb_build_array(jsonb_strip_nulls(jsonb_build_object('sourceRow',v_item->'sourceRow','buildingId',v_building,
      'buildingName',v_name#>>'{building,name}','roomId',v_name#>>'{room,id}','roomName',v_name#>>'{room,name}',
      'typeId',v_type,'typeName',v_type_name,'typeAuto',v_auto,'pick',v_pick)));
  END LOOP;
  RETURN jsonb_set(p_resolution,'{resolved,incomes}',v_out);
END $fn$;

-- 3. Bước ghi (thay thân 20261205093000). Kế hoạch không có incomes ⇒ y như cũ (cùng ảnh chụp, dòng xác nhận, kết quả).
CREATE OR REPLACE FUNCTION app_private.hermes_statement_write_v1(p_binding jsonb,p_request_id uuid,p_params jsonb,p_upload_id uuid,context jsonb,resolution jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE org uuid:=(context->>'organizationId')::uuid; actor uuid:=auth.uid(); action constant text:='expense.statement_create';
  plan jsonb; item jsonb; target jsonb; f jsonb; saved public.income_expenses; stored storage.objects; stage_name text; issuer text;
  verified_refs jsonb:='[]'; vouchers jsonb:='[]'; result jsonb; receipt jsonb; n int; failed_item int; amount numeric; con text;
  source_rows jsonb; lock_facts jsonb; why text; o app_private.hermes_expense_statement_orders; prior record; dups jsonb:='[]';
  shown jsonb; shown_rows jsonb:='[]'; label_key text; label_value text; snapshot jsonb; new_code text; new_line text; voucher_day date;
  has_incomes boolean:=false; income_mode text; n_items int; base jsonb; cashbook_id uuid; income_items jsonb:='[]'; income_rows jsonb:='[]';
  income_vouchers jsonb:='[]'; income_total numeric:=0; lock_items jsonb; usable_names jsonb; asked jsonb;
BEGIN
  IF context->>'kind' IS DISTINCT FROM 'ready' THEN RETURN context; END IF;
  -- MỌI nhánh từ chối / hỏi lại TRƯỚC khi ghi đặt needs_resolution (lô chưa có phiếu nào) ⇒ lệnh mới kèm cùng hai ảnh làm mới được lệnh.
  -- Bất biến: lệnh đã có biên nhận không bao giờ được làm mới (hàm nhận lệnh kiểm biên nhận), nên lô đã ghi không gắn được kế hoạch mới.
  IF resolution->>'status' IS DISTINCT FROM 'resolved' THEN
    UPDATE app_private.hermes_expense_statement_orders SET needs_resolution=true WHERE order_id=p_request_id;
    IF resolution->>'status'='unresolved' THEN
      RETURN (resolution-'status')||jsonb_build_object('kind','needs_input','reason','name_unresolved'); END IF;
    RETURN jsonb_build_object('kind','rejected','reason',COALESCE(resolution->>'reason','not_allowed'));
  END IF;
  plan:=app_private.hermes_statement_plan_v1(p_params);
  has_incomes:=COALESCE(plan ? 'incomes',false);
  -- Đợt 4: dòng thu hồi đã giải phải khớp ĐÚNG kế hoạch (cùng số dòng, cùng số dòng bảng kê theo thứ tự); kế hoạch không có dòng thu hồi thì
  -- bản giải không được có.
  IF plan IS NULL OR jsonb_typeof(resolution#>'{resolved,items}') IS DISTINCT FROM 'array'
    OR jsonb_array_length(resolution#>'{resolved,items}')<>jsonb_array_length(plan->'items')
    OR EXISTS(SELECT 1 FROM jsonb_array_elements(resolution#>'{resolved,items}') v
      WHERE v->>'voucherDate' IS DISTINCT FROM resolution#>>'{resolved,items,0,voucherDate}')
    OR (COALESCE((resolution->'resolved') ? 'incomes',false) IS DISTINCT FROM has_incomes)
    OR (has_incomes AND (jsonb_typeof(resolution#>'{resolved,incomes}') IS DISTINCT FROM 'array'
      OR jsonb_array_length(resolution#>'{resolved,incomes}')<>jsonb_array_length(plan->'incomes')
      OR EXISTS(SELECT 1 FROM jsonb_array_elements(plan->'incomes') WITH ORDINALITY x(v,i)
        WHERE (resolution#>'{resolved,incomes}')->(x.i::int-1)->'sourceRow' IS DISTINCT FROM x.v->'sourceRow'))) THEN
    UPDATE app_private.hermes_expense_statement_orders SET needs_resolution=true WHERE order_id=p_request_id;
    RETURN jsonb_build_object('kind','rejected','reason','invalid_params');
  END IF;
  FOR n IN 0..jsonb_array_length(plan->'items')-1 LOOP
    target:=resolution#>'{resolved,items}'->n; item:=context->'items'->n;
    IF NOT COALESCE((context->'buildingIds') ? (target->>'buildingId'),false) OR target->>'typeId' IS NULL
      OR NOT COALESCE(app_private.hermes_expense_category_ok_v1(org,(target->>'typeId')::uuid),false)
      OR ((target ? 'roomId') AND NOT EXISTS(SELECT 1 FROM public.rooms r WHERE r.id=(target->>'roomId')::uuid AND r.building_id=(target->>'buildingId')::uuid
        AND r.organization_id=org AND r.deleted_at IS NULL))
      OR target->>'cashbookId' IS NULL OR target->>'voucherDate' IS NULL OR target->>'periodStart' IS NULL OR target->>'periodEnd' IS NULL THEN
      UPDATE app_private.hermes_expense_statement_orders SET needs_resolution=true WHERE order_id=p_request_id;
      RETURN jsonb_build_object('kind','rejected','reason','not_allowed');
    END IF;
    IF NOT COALESCE(app_private.hermes_expense_cashbook_ok_v1(org,actor,(target->>'cashbookId')::uuid),false) THEN
      UPDATE app_private.hermes_expense_statement_orders SET needs_resolution=true WHERE order_id=p_request_id;
      RETURN jsonb_build_object('kind','rejected','reason','cashbook_not_held');
    END IF;
    IF item ? 'category' AND public.hermes_name_fold_v1(item->>'category') IS DISTINCT FROM public.hermes_name_fold_v1(target->>'typeName') THEN
      UPDATE app_private.hermes_expense_statement_orders SET needs_resolution=true WHERE order_id=p_request_id;
      RETURN jsonb_build_object('kind','needs_input','reason','name_unresolved','field','category','wanted',item->>'category',
        'why','ambiguous','candidates',jsonb_build_array(jsonb_build_object('name',target->>'typeName')),'more',false); END IF;
    -- Nghi trùng (05/12/2026, Đợt 3): phiếu đang hiệu lực LẬP trong 60 ngày qua (created_at) của MỌI người lập trong công ty, ở đúng toà của
    -- dòng (toà thuộc buildingIds của người gửi), cùng phòng, sổ, số tiền, nội dung, hạng mục. Không chặn: nêu trong bản xem trước, người gửi
    -- trả lời «ok» là vẫn lập. Mã phiếu và ngày lập chỉ nêu khi người gửi là người lập phiếu cũ hoặc được xem phiếu ở phạm vi đó (quyền
    -- income_expenses.view của CRM theo toà / sổ / toàn công ty); không thì chỉ nêu số dòng nghi trùng.
    SELECT ie.code,ie.voucher_date,ie.created_at,ie.user_id,ie.building_id,ie.account_id INTO prior FROM public.income_expenses ie
      WHERE ie.organization_id=org AND ie.type='EXPENSE' AND ie.deleted_at IS NULL AND ie.approval_status<>'CANCELLED'
        AND ie.created_at>=now()-interval '60 days' AND (context->'buildingIds') ? ie.building_id::text
        AND ie.building_id=(target->>'buildingId')::uuid AND ie.room_id IS NOT DISTINCT FROM (target->>'roomId')::uuid
        AND ie.account_id=(target->>'cashbookId')::uuid
        AND ie.total_amount=(item->>'amount')::numeric AND public.hermes_name_fold_v1(ie.name)=public.hermes_name_fold_v1(item->>'content')
        AND EXISTS(SELECT 1 FROM public.income_expense_items line WHERE line.income_expense_id=ie.id AND line.income_expense_type_id=(target->>'typeId')::uuid
          AND line.amount=(item->>'amount')::numeric)
      ORDER BY ie.created_at DESC,ie.id LIMIT 1;
    IF FOUND THEN
      IF prior.user_id=actor OR EXISTS(SELECT 1 FROM app_private.authorized_scope_v3('income_expenses.view',org) s
          WHERE s.org_wide OR prior.building_id=ANY(s.building_ids) OR prior.account_id=ANY(s.cashbook_ids)) THEN
        dups:=dups||jsonb_build_array(jsonb_build_object('sourceRow',item->'sourceRow','code',COALESCE(NULLIF(left(btrim(prior.code),120),''),'(chưa có mã)'),
          'voucherDate',to_char(COALESCE(prior.voucher_date,(prior.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date),'YYYY-MM-DD')));
      ELSE
        dups:=dups||jsonb_build_array(jsonb_build_object('sourceRow',item->'sourceRow'));
      END IF;
    END IF;
    -- Dòng của bản xem trước: tên đã giải (không ký tự điều khiển, ≤ 200 ký tự).
    shown:=jsonb_build_object('sourceRow',item->'sourceRow','amount',item->'amount');
    FOREACH label_key IN ARRAY ARRAY['building','room','content','category','cashbook'] LOOP
      label_value:=CASE label_key WHEN 'building' THEN target->>'buildingName'
        WHEN 'room' THEN CASE WHEN target->>'roomId' IS NOT NULL THEN COALESCE(target->>'roomName','') END
        WHEN 'content' THEN item->>'content' WHEN 'category' THEN target->>'typeName' ELSE target->>'cashbookName' END;
      CONTINUE WHEN label_value IS NULL AND label_key='room';
      shown:=shown||jsonb_build_object(label_key,COALESCE(NULLIF(btrim(left(regexp_replace(COALESCE(label_value,''),'[[:cntrl:]]+',' ','g'),200)),''),'(chưa đặt tên)'));
    END LOOP;
    shown_rows:=shown_rows||jsonb_build_array(shown);
  END LOOP;
  n_items:=jsonb_array_length(plan->'items');
  -- Đợt 4: dòng thu hồi ⇒ phiếu THU vào ĐÚNG sổ (một sổ) và ngày lập / kỳ của các phiếu chi trong bảng.
  IF has_incomes THEN
    IF (SELECT count(DISTINCT v->>'cashbookId') FROM jsonb_array_elements(resolution#>'{resolved,items}') v)<>1 THEN
      UPDATE app_private.hermes_expense_statement_orders SET needs_resolution=true WHERE order_id=p_request_id;
      RETURN jsonb_build_object('kind','needs_input','reason','name_unresolved','field','cashbook','wanted','','why','unspecified',
        'candidates',(SELECT COALESCE(jsonb_agg(jsonb_build_object('name',x.name) ORDER BY x.name),'[]'::jsonb) FROM (
          SELECT DISTINCT COALESCE(NULLIF(btrim(left(regexp_replace(COALESCE(v->>'cashbookName',''),'[[:cntrl:]]+',' ','g'),120)),''),'(chưa đặt tên)') name
            FROM jsonb_array_elements(resolution#>'{resolved,items}') v ORDER BY 1 LIMIT 8) x),
        'more',(SELECT count(DISTINCT v->>'cashbookId') FROM jsonb_array_elements(resolution#>'{resolved,items}') v)>8);
    END IF;
    base:=resolution#>'{resolved,items,0}'; cashbook_id:=(base->>'cashbookId')::uuid;
    FOR n IN 0..jsonb_array_length(plan->'incomes')-1 LOOP
      target:=resolution#>'{resolved,incomes}'->n;
      IF NOT COALESCE((context->'buildingIds') ? (target->>'buildingId'),false)
        OR ((target ? 'roomId') AND NOT EXISTS(SELECT 1 FROM public.rooms r WHERE r.id=(target->>'roomId')::uuid AND r.building_id=(target->>'buildingId')::uuid
          AND r.organization_id=org AND r.deleted_at IS NULL)) THEN
        UPDATE app_private.hermes_expense_statement_orders SET needs_resolution=true WHERE order_id=p_request_id;
        RETURN jsonb_build_object('kind','rejected','reason','not_allowed');
      END IF;
    END LOOP;
    -- Thiếu quyền lập phiếu thu ở sổ / toà (theo hàm ghi web) ⇒ không chặn: «ok» chỉ lập phiếu chi, khoản thu hồi lập trên web.
    income_mode:=CASE WHEN COALESCE(app_private.hermes_statement_income_right_v1(org,actor,cashbook_id,
      ARRAY(SELECT DISTINCT (v->>'buildingId')::uuid FROM jsonb_array_elements(resolution#>'{resolved,incomes}') v)),false) THEN 'create' ELSE 'skipped' END;
    FOR n IN 0..jsonb_array_length(plan->'incomes')-1 LOOP
      target:=resolution#>'{resolved,incomes}'->n; item:=plan->'incomes'->n;
      income_total:=income_total+(item->>'amount')::numeric;
      IF income_mode='create' THEN
        -- Hỏi hạng mục THU, hoặc hạng mục đã giải không qua hàm kiểm (bản giải lệch tập bước ghi) ⇒ hỏi lại ĐÚNG dòng thu hồi, chỉ với hạng mục
        -- THU dùng được của công ty (review #588 N1): ứng viên của bộ giải lọc qua hàm kiểm, không còn ứng viên thì các hạng mục dùng được.
        IF target ? 'pick' OR target->>'typeId' IS NULL
          OR NOT COALESCE(app_private.hermes_statement_income_category_ok_v1(org,(target->>'typeId')::uuid),false) THEN
          UPDATE app_private.hermes_expense_statement_orders SET needs_resolution=true WHERE order_id=p_request_id;
          SELECT COALESCE(jsonb_agg(left(t.name,120) ORDER BY t.sort_order NULLS LAST,t.name,t.id),'[]'::jsonb) INTO usable_names
            FROM public.income_expense_types t WHERE t.organization_id=org AND app_private.hermes_statement_income_category_ok_v1(org,t.id);
          IF target ? 'pick' THEN
            SELECT COALESCE(jsonb_agg(x.c ORDER BY x.i),'[]'::jsonb) INTO asked
              FROM jsonb_array_elements(COALESCE(target#>'{pick,candidates}','[]'::jsonb)) WITH ORDINALITY x(c,i) WHERE usable_names ? (x.c->>'name');
            IF jsonb_array_length(asked)=jsonb_array_length(COALESCE(target#>'{pick,candidates}','[]'::jsonb)) THEN
              RETURN (target->'pick')||jsonb_build_object('kind','needs_input','reason','name_unresolved','item',n_items+n+1);
            END IF;
          ELSE
            asked:='[]'::jsonb;
          END IF;
          IF jsonb_array_length(asked)=0 THEN
            SELECT COALESCE(jsonb_agg(jsonb_build_object('name',x.v) ORDER BY x.i),'[]'::jsonb) INTO asked
              FROM jsonb_array_elements_text(usable_names) WITH ORDINALITY x(v,i) WHERE x.i<=8;
          END IF;
          RETURN jsonb_build_object('kind','needs_input','reason','name_unresolved','field','category',
            'wanted',COALESCE(target#>>'{pick,wanted}',left(btrim(item->>'category'),200),''),
            'why',COALESCE(target#>>'{pick,why}',CASE WHEN item ? 'category' THEN 'not_visible' ELSE 'unspecified' END),
            'candidates',asked,'more',jsonb_array_length(usable_names)>jsonb_array_length(asked),'item',n_items+n+1);
        END IF;
        IF item ? 'category' AND public.hermes_name_fold_v1(item->>'category') IS DISTINCT FROM public.hermes_name_fold_v1(target->>'typeName') THEN
          UPDATE app_private.hermes_expense_statement_orders SET needs_resolution=true WHERE order_id=p_request_id;
          RETURN jsonb_build_object('kind','needs_input','reason','name_unresolved','field','category','wanted',item->>'category',
            'why','ambiguous','candidates',jsonb_build_array(jsonb_build_object('name',left(target->>'typeName',120))),'more',false,'item',n_items+n+1); END IF;
        -- Nghi trùng như dòng chi, trên phiếu THU đang hiệu lực (cùng toà, phòng, sổ, số tiền, nội dung, hạng mục; 60 ngày theo created_at).
        SELECT ie.code,ie.voucher_date,ie.created_at,ie.user_id,ie.building_id,ie.account_id INTO prior FROM public.income_expenses ie
          WHERE ie.organization_id=org AND ie.type='INCOME' AND ie.deleted_at IS NULL AND ie.approval_status<>'CANCELLED'
            AND ie.created_at>=now()-interval '60 days' AND (context->'buildingIds') ? ie.building_id::text
            AND ie.building_id=(target->>'buildingId')::uuid AND ie.room_id IS NOT DISTINCT FROM (target->>'roomId')::uuid
            AND ie.account_id=cashbook_id
            AND ie.total_amount=(item->>'amount')::numeric AND public.hermes_name_fold_v1(ie.name)=public.hermes_name_fold_v1(item->>'content')
            AND EXISTS(SELECT 1 FROM public.income_expense_items line WHERE line.income_expense_id=ie.id AND line.income_expense_type_id=(target->>'typeId')::uuid
              AND line.amount=(item->>'amount')::numeric)
          ORDER BY ie.created_at DESC,ie.id LIMIT 1;
        IF FOUND THEN
          IF prior.user_id=actor OR EXISTS(SELECT 1 FROM app_private.authorized_scope_v3('income_expenses.view',org) s
              WHERE s.org_wide OR prior.building_id=ANY(s.building_ids) OR prior.account_id=ANY(s.cashbook_ids)) THEN
            dups:=dups||jsonb_build_array(jsonb_build_object('sourceRow',item->'sourceRow','code',COALESCE(NULLIF(left(btrim(prior.code),120),''),'(chưa có mã)'),
              'voucherDate',to_char(COALESCE(prior.voucher_date,(prior.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date),'YYYY-MM-DD')));
          ELSE
            dups:=dups||jsonb_build_array(jsonb_build_object('sourceRow',item->'sourceRow'));
          END IF;
        END IF;
        income_items:=income_items||jsonb_build_array(jsonb_build_object('voucherDate',base->'voucherDate','periodStart',base->'periodStart',
          'periodEnd',base->'periodEnd','buildingId',target->'buildingId','buildingName',target->'buildingName','roomId',target->'roomId',
          'typeId',target->'typeId','cashbookId',base->'cashbookId','cashbookName',base->'cashbookName'));
      END IF;
      shown:=jsonb_build_object('sourceRow',item->'sourceRow','amount',item->'amount');
      FOREACH label_key IN ARRAY ARRAY['building','room','content','category','cashbook'] LOOP
        CONTINUE WHEN label_key='category' AND income_mode<>'create';
        label_value:=CASE label_key WHEN 'building' THEN target->>'buildingName'
          WHEN 'room' THEN CASE WHEN target->>'roomId' IS NOT NULL THEN COALESCE(target->>'roomName','') END
          WHEN 'content' THEN item->>'content' WHEN 'category' THEN target->>'typeName' ELSE base->>'cashbookName' END;
        CONTINUE WHEN label_value IS NULL AND label_key='room';
        shown:=shown||jsonb_build_object(label_key,COALESCE(NULLIF(btrim(left(regexp_replace(COALESCE(label_value,''),'[[:cntrl:]]+',' ','g'),200)),''),'(chưa đặt tên)'));
      END LOOP;
      income_rows:=income_rows||jsonb_build_array(shown);
    END LOOP;
  END IF;
  -- Kiểm trước khoá chốt lợi nhuận theo ngày phiếu và sổ quỹ đã chốt cho MỌI dòng sẽ ghi (kể cả dòng thu hồi sẽ thành phiếu thu), nêu theo số
  -- dòng bảng kê (từ chối cứng, kể cả lệnh chờ xác nhận).
  SELECT jsonb_agg(x.value->'sourceRow' ORDER BY x.ordinality) INTO source_rows FROM jsonb_array_elements(plan->'items') WITH ORDINALITY x;
  lock_items:=resolution#>'{resolved,items}';
  IF income_mode='create' THEN
    lock_items:=lock_items||income_items;
    source_rows:=source_rows||(SELECT jsonb_agg(x.value->'sourceRow' ORDER BY x.ordinality) FROM jsonb_array_elements(plan->'incomes') WITH ORDINALITY x);
  END IF;
  lock_facts:=app_private.hermes_expense_lock_facts_v1(lock_items,source_rows,'row',false);
  IF lock_facts IS NOT NULL THEN
    UPDATE app_private.hermes_expense_statement_orders SET needs_resolution=true WHERE order_id=p_request_id;
    RETURN jsonb_build_object('kind','rejected','reason','period_locked','facts',lock_facts);
  END IF;
  -- 05/12/2026 (Đợt 3): lệnh chờ xác nhận, hoặc lô có dòng nghi trùng, chỉ ghi khi đã có lời xác nhận của ĐÚNG mã đang hiệu lực, chưa quá
  -- 15 phút. Mỗi lần gọi dựng lại ảnh chụp (kế hoạch, từng dòng đã giải gồm ngày lập kể cả mặc định hôm nay, kỳ, toà / phòng / hạng mục / sổ
  -- theo id, các dòng hiện ra, tập nghi trùng). Ảnh chụp khác bản đã lưu ⇒ mã mới, dòng xác nhận mới, xoá tin xem trước đã ghi nhận và lời
  -- xác nhận (mã cũ hết hiệu lực); như cũ ⇒ giữ mã. Lô đúng mẫu đã gặp nghi trùng chuyển hẳn sang chờ xác nhận.
  -- Đợt 4: kế hoạch có dòng thu hồi LUÔN qua bản xem trước + «ok» (kể cả lệnh đúng mẫu); ảnh chụp thêm dòng thu hồi đã giải (toà / phòng /
  -- hạng mục theo id), các dòng hiện ra và chế độ (lập phiếu thu / thiếu quyền).
  SELECT * INTO o FROM app_private.hermes_expense_statement_orders WHERE order_id=p_request_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('kind','rejected','reason','not_allowed'); END IF;
  IF o.confirm_required OR jsonb_array_length(dups)>0 OR has_incomes THEN
    snapshot:=jsonb_build_object('plan',plan,'rows',shown_rows,'duplicates',dups,'items',(SELECT jsonb_agg(jsonb_build_object('voucherDate',v->'voucherDate',
      'periodStart',v->'periodStart','periodEnd',v->'periodEnd','buildingId',v->'buildingId','roomId',v->'roomId','typeId',v->'typeId',
      'cashbookId',v->'cashbookId') ORDER BY x.i) FROM jsonb_array_elements(resolution#>'{resolved,items}') WITH ORDINALITY x(v,i)));
    IF has_incomes THEN
      snapshot:=snapshot||jsonb_build_object('incomeMode',income_mode,'incomeRows',income_rows,'incomes',(SELECT jsonb_agg(jsonb_build_object(
        'buildingId',v->'buildingId','roomId',v->'roomId','typeId',CASE WHEN income_mode='create' THEN v->'typeId' END) ORDER BY x.i)
        FROM jsonb_array_elements(resolution#>'{resolved,incomes}') WITH ORDINALITY x(v,i)));
    END IF;
    IF o.preview_code IS NULL OR o.preview_line IS NULL OR o.preview_snapshot IS DISTINCT FROM snapshot THEN
      -- Mã: "XT-" + 6 ký tự ngẫu nhiên từ bảng không nhầm lẫn (bỏ 0/O, 1/I/L, 2/Z, 5/S, 8/B, G).
      SELECT 'XT-'||string_agg(substr('ACDEFHJKMNPQRTUVWXY34679',1+get_byte(g.r,s.k)%24,1),'' ORDER BY s.k) INTO new_code
        FROM (SELECT decode(replace(gen_random_uuid()::text,'-',''),'hex') r) g CROSS JOIN generate_series(0,5) s(k);
      voucher_day:=(resolution#>>'{resolved,items,0,voucherDate}')::date;
      -- Dòng xác nhận do máy chủ dựng (mô hình chép NGUYÊN VĂN vào cuối tin xem trước; worker ghi nhận tin có đúng dòng này). Đợt 4: có dòng thu
      -- hồi ⇒ thêm số phiếu thu, tổng thu và số thực trả (lập phiếu thu), hoặc số khoản thu hồi lập trên web (thiếu quyền).
      new_line:='Trả lời "ok" vào tin này để lập '||jsonb_array_length(plan->'items')||' phiếu chi, tổng '
        ||regexp_replace(plan#>>'{totals,expense}','(\d)(?=(\d{3})+$)','\1.','g')||' đ'
        ||CASE WHEN income_mode='create' THEN ' và '||jsonb_array_length(plan->'incomes')||' phiếu thu, tổng '
          ||regexp_replace(income_total::text,'(\d)(?=(\d{3})+$)','\1.','g')||' đ, thực trả '
          ||regexp_replace(plan#>>'{totals,paid}','(\d)(?=(\d{3})+$)','\1.','g')||' đ' ELSE '' END
        ||', ngày lập '||to_char(voucher_day,'DD/MM/YYYY')
        ||CASE WHEN plan ? 'period' THEN ', kỳ '||substr(plan->>'period',6,2)||'/'||substr(plan->>'period',1,4) ELSE '' END
        ||CASE WHEN jsonb_array_length(dups)>0 THEN ', kể cả '||jsonb_array_length(dups)||' dòng nghi trùng' ELSE '' END
        ||CASE WHEN income_mode='skipped' THEN ', '||jsonb_array_length(plan->'incomes')||' khoản thu hồi lập trên web' ELSE '' END||' · mã '||new_code;
      UPDATE app_private.hermes_expense_statement_orders SET confirm_required=true,needs_resolution=false,preview_snapshot=snapshot,preview_code=new_code,
        preview_line=new_line,previewed_at=clock_timestamp(),preview_message=NULL,preview_sent_ms=NULL,consent_message=NULL,consent_ms=NULL,
        consented_at=NULL,consent_code=NULL WHERE order_id=o.order_id;
    ELSIF o.consent_code IS DISTINCT FROM o.preview_code OR o.consented_at IS NULL OR o.consented_at<=clock_timestamp()-interval '15 minutes' THEN
      -- Cùng ảnh chụp, chưa có lời xác nhận còn hạn ⇒ cùng mã, cùng dòng. Lời xác nhận quá 15 phút bị xoá cùng tin xem trước đã ghi nhận
      -- (người dùng phải thấy lại bản xem trước và trả lời lại).
      new_line:=o.preview_line;
      UPDATE app_private.hermes_expense_statement_orders SET needs_resolution=false,
        preview_message=CASE WHEN o.consent_code IS NULL THEN preview_message END,
        preview_sent_ms=CASE WHEN o.consent_code IS NULL THEN preview_sent_ms END,
        consent_message=NULL,consent_ms=NULL,consented_at=NULL,consent_code=NULL WHERE order_id=o.order_id;
    END IF;
    IF new_line IS NOT NULL THEN
      RETURN jsonb_build_object('kind','preview','preview',jsonb_build_object('voucherCount',jsonb_array_length(plan->'items'),'totals',plan->'totals',
        'voucherDate',to_char((resolution#>>'{resolved,items,0,voucherDate}')::date,'YYYY-MM-DD'),'rows',shown_rows,'duplicates',dups,'line',new_line)
        ||CASE WHEN has_incomes THEN jsonb_build_object('incomes',income_rows,'incomeTotal',income_total,'incomeMode',income_mode) ELSE '{}'::jsonb END);
    END IF;
  END IF;
  PERFORM 1 FROM public.rooms r WHERE r.id IN (SELECT (v->>'roomId')::uuid FROM jsonb_array_elements(lock_items) v) ORDER BY r.id FOR SHARE NOWAIT;
  PERFORM 1 FROM public.accounts a WHERE a.id IN (SELECT (v->>'cashbookId')::uuid FROM jsonb_array_elements(lock_items) v) ORDER BY a.id FOR SHARE NOWAIT;
  issuer:=auth.jwt()->>'iss';
  IF issuer IS NULL OR issuer !~ '^https://[a-z0-9-]+[.]supabase[.]co/auth/v1$' THEN RAISE EXCEPTION 'hermes_storage_origin_invalid' USING ERRCODE='22023'; END IF;
  BEGIN
    FOR f IN SELECT value FROM jsonb_array_elements(plan->'photos') LOOP
      stage_name:=actor::text||'/hermes-'||p_request_id::text||'-'||p_upload_id::text||'-'||(f->>'sha256')||
        CASE f->>'mime' WHEN 'image/jpeg' THEN '.jpg' WHEN 'image/png' THEN '.png' ELSE '.webp' END;
      SELECT obj.* INTO stored FROM storage.objects obj WHERE obj.bucket_id='income-expense-attachments' AND obj.name=stage_name FOR UPDATE NOWAIT;
      IF NOT FOUND OR COALESCE(stored.owner_id,stored.owner::text) IS DISTINCT FROM actor::text OR stored.archived_at IS NOT NULL
        OR COALESCE(stored.is_delete_marker,false) OR stored.metadata->>'mimetype' IS DISTINCT FROM f->>'mime'
        OR stored.metadata->>'size' IS DISTINCT FROM f->>'bytes' OR stored.user_metadata->>'sha256' IS DISTINCT FROM f->>'sha256'
        THEN RAISE EXCEPTION 'hermes_statement_bad_media' USING ERRCODE='HP001'; END IF;
      UPDATE app_private.storage_object_links l SET organization_id=org,derivation='HERMES_VOUCHER_PHOTO'
        WHERE l.bucket_id=stored.bucket_id AND l.object_name=stage_name AND l.owner_user_id=actor AND l.organization_id IS NULL;
      PERFORM 1 FROM app_private.storage_object_links l WHERE l.bucket_id=stored.bucket_id AND l.object_name=stage_name
        AND l.owner_user_id=actor AND l.organization_id=org FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'hermes_statement_bad_media' USING ERRCODE='HP001'; END IF;
      verified_refs:=verified_refs||jsonb_build_array(left(issuer,-8)||'/storage/v1/object/public/income-expense-attachments/'||stage_name);
    END LOOP;
    receipt:=app_private.hermes_action_receipt_begin_v1(p_binding,action,p_request_id,plan);
    IF receipt->>'state'='replay' THEN RETURN receipt->'result'; END IF;
    IF receipt->>'state' IS DISTINCT FROM 'new' THEN RAISE EXCEPTION 'hermes_statement_outcome_unknown' USING ERRCODE='PT409'; END IF;
    FOR n IN 0..jsonb_array_length(plan->'items')-1 LOOP
      failed_item:=n+1;
      target:=resolution#>'{resolved,items}'->n; item:=plan->'items'->n; amount:=(item->>'amount')::numeric;
      saved:=public.create_income_expense_v1('EXPENSE',item->>'content',(target->>'buildingId')::uuid,(target->>'roomId')::uuid,NULL,NULL,
        item->>'payee',NULL,NULL,(target->>'cashbookId')::uuid,verified_refs,NULL,NULL,(target->>'voucherDate')::date,
        jsonb_build_array(jsonb_build_object('income_expense_type_id',target->>'typeId','description',NULL,'quantity',1,'unit_price',amount,
          'start_date',target->>'periodStart','end_date',target->>'periodEnd')),
        'hermes-statement:'||p_request_id::text||':'||(item->>'sourceRow'));
      SELECT ie.* INTO saved FROM public.income_expenses ie WHERE ie.id=saved.id AND ie.organization_id=org AND ie.user_id=actor
        AND ie.type='EXPENSE' AND ie.deleted_at IS NULL AND ie.building_id=(target->>'buildingId')::uuid AND ie.room_id IS NOT DISTINCT FROM (target->>'roomId')::uuid
        AND ie.total_amount=amount AND ie.attachments=verified_refs AND ie.code IS NOT NULL AND ie.approval_status IS NOT NULL AND ie.posting_status IS NOT NULL;
      IF NOT FOUND OR EXISTS(SELECT 1 FROM jsonb_array_elements(vouchers) v WHERE v->>'voucherId'=saved.id::text)
        THEN RAISE EXCEPTION 'hermes_statement_incomplete' USING ERRCODE='HS002'; END IF;
      vouchers:=vouchers||jsonb_build_array(jsonb_build_object('sourceRow',item->'sourceRow','voucherId',saved.id,'code',saved.code,'amount',amount,
        'building',target->>'buildingName','approvalStatus',saved.approval_status,'postingStatus',saved.posting_status,'photoCount',2));
    END LOOP;
    -- Đợt 4: phiếu THU của dòng thu hồi, cùng giao dịch, qua ĐÚNG hàm ghi web (duyệt / ghi sổ / khoá kỳ / sổ chốt / mã như web), không khách,
    -- không hợp đồng, cùng sổ, cùng ngày lập / kỳ, cùng hai ảnh; khoá idempotency theo số dòng bảng kê (không trùng số dòng chi).
    IF income_mode='create' THEN
      FOR n IN 0..jsonb_array_length(plan->'incomes')-1 LOOP
        failed_item:=n_items+n+1; -- dòng thu hồi đánh số tiếp sau các dòng chi ⇒ connector nêu đúng incomes#k
        target:=income_items->n; item:=plan->'incomes'->n; amount:=(item->>'amount')::numeric;
        saved:=public.create_income_expense_v1('INCOME',item->>'content',(target->>'buildingId')::uuid,(target->>'roomId')::uuid,NULL,NULL,
          NULL,NULL,NULL,cashbook_id,verified_refs,NULL,NULL,(target->>'voucherDate')::date,
          jsonb_build_array(jsonb_build_object('income_expense_type_id',target->>'typeId','description',NULL,'quantity',1,'unit_price',amount,
            'start_date',target->>'periodStart','end_date',target->>'periodEnd')),
          'hermes-statement:'||p_request_id::text||':'||(item->>'sourceRow'));
        SELECT ie.* INTO saved FROM public.income_expenses ie WHERE ie.id=saved.id AND ie.organization_id=org AND ie.user_id=actor
          AND ie.type='INCOME' AND ie.deleted_at IS NULL AND ie.building_id=(target->>'buildingId')::uuid AND ie.room_id IS NOT DISTINCT FROM (target->>'roomId')::uuid
          AND ie.account_id=cashbook_id AND ie.contract_id IS NULL AND ie.tenant_id IS NULL
          AND ie.total_amount=amount AND ie.attachments=verified_refs AND ie.code IS NOT NULL AND ie.approval_status IS NOT NULL AND ie.posting_status IS NOT NULL;
        IF NOT FOUND OR EXISTS(SELECT 1 FROM jsonb_array_elements(vouchers||income_vouchers) v WHERE v->>'voucherId'=saved.id::text)
          THEN RAISE EXCEPTION 'hermes_statement_incomplete' USING ERRCODE='HS002'; END IF;
        income_vouchers:=income_vouchers||jsonb_build_array(jsonb_build_object('sourceRow',item->'sourceRow','voucherId',saved.id,'code',saved.code,
          'amount',amount,'building',target->>'buildingName','approvalStatus',saved.approval_status,'postingStatus',saved.posting_status,'photoCount',2));
      END LOOP;
    END IF;
    result:=jsonb_build_object('kind','applied','link','/income-expense','result',jsonb_build_object('uploadId',p_upload_id,
      'voucherCount',jsonb_array_length(vouchers),'photoCount',2,'totals',plan->'totals','vouchers',vouchers)
      ||CASE income_mode WHEN 'create' THEN jsonb_build_object('incomeMode','create','incomeVouchers',income_vouchers)
        WHEN 'skipped' THEN jsonb_build_object('incomeMode','skipped','incomesSkipped',jsonb_array_length(plan->'incomes')) ELSE '{}'::jsonb END);
    RETURN app_private.hermes_action_receipt_finish_v1(p_binding,action,p_request_id,result);
  EXCEPTION WHEN SQLSTATE 'HP001' THEN
      UPDATE app_private.hermes_expense_statement_orders SET needs_resolution=true WHERE order_id=p_request_id;
      RETURN jsonb_build_object('kind','rejected','reason','evidence_required');
    WHEN SQLSTATE 'HS002' THEN RAISE EXCEPTION 'hermes_statement_incomplete' USING ERRCODE='PT409';
    WHEN OTHERS THEN
      IF SQLSTATE IN ('40001','40P01','55P03','57014','PT409') THEN RAISE; END IF;
      GET STACKED DIAGNOSTICS con=CONSTRAINT_NAME;
      why:=app_private.hermes_expense_reason_v1(SQLSTATE,SQLERRM,NULLIF(con,''));
      -- Hàm ghi web vẫn báo kỳ đã chốt ⇒ đọc lại dữ kiện khoá của cả bảng (kỳ của phiếu được duyệt chỉ xét khi lỗi là khoá lợi nhuận).
      IF why='period_locked' THEN
        lock_facts:=app_private.hermes_expense_lock_facts_v1(lock_items,source_rows,'row',position('[PROFIT_LOCKED]' IN SQLERRM)>0);
      END IF;
      UPDATE app_private.hermes_expense_statement_orders SET needs_resolution=true WHERE order_id=p_request_id;
      IF lock_facts IS NOT NULL THEN RETURN jsonb_build_object('kind','rejected','reason','period_locked','facts',lock_facts); END IF;
      RETURN jsonb_strip_nulls(jsonb_build_object('kind','rejected','reason',why,'item',failed_item));
  END;
END $fn$;

-- 4. Vỏ INVOKER SQL-standard (cùng chữ ký): bối cảnh → lõi giải phiếu chi → giải dòng thu hồi trong tập hạng mục THU dùng được (khi kế
-- hoạch có incomes) → bước ghi, gắn OID lúc tạo (authenticated không có USAGE trên app_private).
CREATE OR REPLACE FUNCTION public.hermes_expense_statement_v1(p_binding jsonb,p_action text,p_phase text,p_request_id uuid,p_params jsonb,
  p_resolved jsonb DEFAULT NULL,p_expected_basis text DEFAULT NULL,p_upload_id uuid DEFAULT NULL,p_grant text DEFAULT NULL)
RETURNS jsonb LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,public
BEGIN ATOMIC
  WITH c AS MATERIALIZED (SELECT app_private.hermes_statement_context_v1(p_binding,p_action,p_phase,p_request_id,p_params,p_resolved,p_expected_basis,p_upload_id,p_grant) ctx),
  r AS MATERIALIZED (SELECT ctx,CASE WHEN ctx->>'kind'='ready' THEN app_private.hermes_expense_resolve_core_v1((ctx->>'organizationId')::uuid,
    ARRAY(SELECT jsonb_array_elements_text(ctx->'buildingIds')::uuid),'expense.create',jsonb_build_object('items',ctx->'items')) END resolution FROM c),
  i AS MATERIALIZED (SELECT ctx,CASE WHEN ctx->>'kind'='ready' AND resolution->>'status'='resolved' AND jsonb_typeof(p_params->'incomes')='array'
    THEN app_private.hermes_statement_income_resolve_v1((ctx->>'organizationId')::uuid,ARRAY(SELECT jsonb_array_elements_text(ctx->'buildingIds')::uuid),
      resolution,p_params->'incomes',app_private.hermes_statement_income_types_v1((ctx->>'organizationId')::uuid)) ELSE resolution END resolution FROM r)
  SELECT app_private.hermes_statement_write_v1(p_binding,p_request_id,p_params,p_upload_id,i.ctx,i.resolution) FROM i;
END;

ALTER FUNCTION app_private.hermes_statement_plan_v1(jsonb) OWNER TO postgres;
ALTER FUNCTION app_private.hermes_statement_income_category_ok_v1(uuid,uuid) OWNER TO postgres;
ALTER FUNCTION app_private.hermes_statement_income_types_v1(uuid) OWNER TO postgres;
ALTER FUNCTION app_private.hermes_statement_income_right_v1(uuid,uuid,uuid,uuid[]) OWNER TO postgres;
ALTER FUNCTION app_private.hermes_statement_income_resolve_v1(uuid,uuid[],jsonb,jsonb,uuid[]) OWNER TO postgres;
ALTER FUNCTION app_private.hermes_statement_write_v1(jsonb,uuid,jsonb,uuid,jsonb,jsonb) OWNER TO postgres;
ALTER FUNCTION public.hermes_expense_statement_v1(jsonb,text,text,uuid,jsonb,jsonb,text,uuid,text) OWNER TO postgres;
REVOKE ALL ON FUNCTION app_private.hermes_statement_plan_v1(jsonb),app_private.hermes_statement_income_category_ok_v1(uuid,uuid),
  app_private.hermes_statement_income_types_v1(uuid),app_private.hermes_statement_income_right_v1(uuid,uuid,uuid,uuid[]),
  app_private.hermes_statement_income_resolve_v1(uuid,uuid[],jsonb,jsonb,uuid[]),
  app_private.hermes_statement_write_v1(jsonb,uuid,jsonb,uuid,jsonb,jsonb),public.hermes_expense_statement_v1(jsonb,text,text,uuid,jsonb,jsonb,text,uuid,text)
  FROM PUBLIC,anon,authenticated,service_role,hermes_store_executor;
GRANT EXECUTE ON FUNCTION app_private.hermes_statement_income_types_v1(uuid),app_private.hermes_statement_income_resolve_v1(uuid,uuid[],jsonb,jsonb,uuid[]),
  app_private.hermes_statement_write_v1(jsonb,uuid,jsonb,uuid,jsonb,jsonb),public.hermes_expense_statement_v1(jsonb,text,text,uuid,jsonb,jsonb,text,uuid,text) TO authenticated;

DO $check$
DECLARE pins constant text[][]:=ARRAY[
  ARRAY['app_private.hermes_statement_plan_v1(jsonb)','4361674cd22638453f5c8e1000493853','i','f','search_path=pg_catalog',''],
  ARRAY['app_private.hermes_statement_write_v1(jsonb,uuid,jsonb,uuid,jsonb,jsonb)','51d42915c1ebe61cf3f8ec2190d9aa82','v','t','search_path=pg_catalog','authenticated'],
  ARRAY['app_private.hermes_statement_income_resolve_v1(uuid,uuid[],jsonb,jsonb,uuid[])','fae36f26d48fd8e66849e3cd6c579dce','s','f','search_path=','authenticated'],
  ARRAY['app_private.hermes_statement_income_category_ok_v1(uuid,uuid)','3629cdd191c054becd55639258dc3855','s','t','search_path=pg_catalog, public, app_private',''],
  ARRAY['app_private.hermes_statement_income_types_v1(uuid)','dcffee954b7ec908bf8689754577c2b7','s','t','search_path=pg_catalog, public, app_private','authenticated'],
  ARRAY['app_private.hermes_statement_income_right_v1(uuid,uuid,uuid,uuid[])','209423439ac48e2f599237ca96011c4e','s','t','search_path=pg_catalog, public, app_private','']];
  roles constant text[]:=ARRAY['anon','authenticated','service_role','hermes_store_executor'];
  v_fn pg_catalog.pg_proc; i int; r text; wrapper text;
BEGIN
  FOR i IN 1..array_length(pins,1) LOOP
    SELECT * INTO v_fn FROM pg_catalog.pg_proc WHERE oid=pins[i][1]::regprocedure;
    IF md5(replace(v_fn.prosrc,chr(13),''))<>pins[i][2] OR v_fn.provolatile<>pins[i][3] OR v_fn.prosecdef<>(pins[i][4]='t')
      OR replace(COALESCE(array_to_string(v_fn.proconfig,','),''),'"','')<>pins[i][5] OR pg_catalog.pg_get_userbyid(v_fn.proowner)<>'postgres' THEN
      RAISE EXCEPTION 'hermes_statement_income_catalog_invalid'; END IF;
    FOREACH r IN ARRAY roles LOOP
      IF has_function_privilege(r,pins[i][1],'EXECUTE')<>(r=pins[i][6]) THEN RAISE EXCEPTION 'hermes_statement_income_acl_invalid'; END IF;
    END LOOP;
  END LOOP;
  SELECT * INTO v_fn FROM pg_catalog.pg_proc WHERE oid='public.hermes_expense_statement_v1(jsonb,text,text,uuid,jsonb,jsonb,text,uuid,text)'::regprocedure;
  wrapper:=pg_get_functiondef(v_fn.oid);
  IF v_fn.prosqlbody IS NULL OR v_fn.prosecdef OR pg_catalog.pg_get_userbyid(v_fn.proowner)<>'postgres'
    OR position('hermes_statement_income_resolve_v1' IN wrapper)=0 OR position('hermes_statement_income_types_v1' IN wrapper)=0
    OR position('hermes_statement_write_v1' IN wrapper)=0 THEN
    RAISE EXCEPTION 'hermes_statement_income_catalog_invalid'; END IF;
  FOREACH r IN ARRAY roles LOOP
    IF has_function_privilege(r,'public.hermes_expense_statement_v1(jsonb,text,text,uuid,jsonb,jsonb,text,uuid,text)','EXECUTE')<>(r='authenticated') THEN
      RAISE EXCEPTION 'hermes_statement_income_acl_invalid'; END IF;
  END LOOP;
  IF has_schema_privilege('authenticated','app_private','USAGE') OR has_schema_privilege('anon','app_private','USAGE') THEN
    RAISE EXCEPTION 'hermes_statement_income_catalog_invalid'; END IF;
END $check$;
COMMIT;
NOTIFY pgrst,'reload schema';
