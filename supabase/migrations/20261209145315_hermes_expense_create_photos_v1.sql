-- Bot Zalo lập phiếu chi Đợt 4 (09/12/2026): expense.create đúng MỘT khoản kèm 1–6 ảnh Zalo trong CÙNG một lần ghi.
--   Vỏ mới public.hermes_expense_create_photos_v1 (INVOKER SQL-standard, cùng khuôn với hermes_expense_write_v1: phạm vi → lõi giải tên dưới
--   RLS người hỏi → bước DEFINER). Bước DEFINER mới chỉ BAO bước ghi đang chạy app_private.hermes_expense_write_step_v1 (không thay, không
--   ghim thân nó): mọi kiểm quyền / khoá kỳ / luật duyệt / hạng mục / sổ / basis / biên nhận của expense.create giữ nguyên.
--   Xem trước: đúng bản xem trước của expense.create (chạy thử rồi lùi) + câu «kèm N ảnh»; basis = basis của bước ghi + ':' + sha256 tập ảnh
--   (review #611 Ni1: lượt ghi với tập ảnh khác bản xem trước ⇒ state_changed, lưới thứ hai sau token của connector).
--   Review #611 N1: ảnh chỉ đi kèm lô ĐÚNG MỘT khoản (cổng chi của bot chỉ xét phiếu có ảnh hay không; gắn chung một ảnh vào mọi phiếu của lô
--   làm phiếu không có hoá đơn của mình vẫn qua cổng). Lô nhiều khoản kèm photos ⇒ 22023 (connector đã chặn trước, đây là kiểm phòng thủ).
--   Ghi (sau «ok»): connector tải ảnh lên kho chứng từ TRƯỚC (applyVoucherPhoto), rồi MỘT giao dịch: kiểm từng tệp vừa tải → lập phiếu bằng
--   bước ghi → gắn ảnh vào phiếu bằng hàm web annotate_income_expense_v1 (APPEND, như expense.add_photo) → biên nhận ghi cả ảnh.
--   Hỏng ở bất kỳ bước nào ⇒ cả lần ghi lùi (không phiếu nào, không ảnh nào), connector xoá tệp đã tải. Không bao giờ có "phiếu đã lập, ảnh mất".
--   Quyền ảnh: đúng khoá của expense.attach_photos (guard). Connector cũ không gửi ảnh, vẫn gọi hermes_expense_write_v1 như trước.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='120s';

DO $verify$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM app_private.hermes_action_policies WHERE action='expense.create')
    OR NOT EXISTS (SELECT 1 FROM app_private.hermes_action_policies WHERE action='expense.attach_photos' AND capability='income_expenses.add_photo')
    THEN RAISE EXCEPTION 'hermes_expense_create_photos_requires_policies'; END IF;
  IF to_regprocedure('app_private.hermes_expense_write_step_v1(jsonb,text,text,uuid,jsonb,jsonb,text,jsonb)') IS NULL
    OR to_regprocedure('public.annotate_income_expense_v1(uuid,jsonb,jsonb,text,text,text)') IS NULL
    THEN RAISE EXCEPTION 'hermes_expense_create_photos_requires_functions'; END IF;
END $verify$;

CREATE OR REPLACE FUNCTION app_private.hermes_expense_create_photos_step_v1(
  p_binding jsonb,p_action text,p_phase text,p_request_id uuid,p_params jsonb,p_resolved jsonb,p_expected_basis text,p_upload_id uuid,p_resolution jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE
  actor uuid:=auth.uid(); org uuid; photos jsonb:=p_params->'photos'; plain jsonb:=p_params-'photos'; n int;
  issuer text:=auth.jwt()->>'iss'; receipt_input jsonb; receipt jsonb; outcome jsonb; refs jsonb:='[]'::jsonb; photo jsonb;
  object_name text; stored storage.objects; voucher jsonb; voucher_id uuid; i int:=0; wrote jsonb; err_constraint text; photo_digest text;
BEGIN
  PERFORM set_config('lock_timeout','3s',true);
  IF p_action IS DISTINCT FROM 'expense.create' OR p_request_id IS NULL OR p_phase IS NULL OR p_phase NOT IN ('preview','apply')
    OR jsonb_typeof(p_params) IS DISTINCT FROM 'object' OR jsonb_typeof(photos) IS DISTINCT FROM 'array'
    OR jsonb_array_length(photos) NOT BETWEEN 1 AND 6
    OR (CASE WHEN jsonb_typeof(plain->'items')='array' THEN jsonb_array_length(plain->'items')<>1 ELSE true END)
    OR (p_phase='apply') IS DISTINCT FROM (p_upload_id IS NOT NULL)
    OR (p_phase='apply' AND (jsonb_typeof(p_resolved) IS DISTINCT FROM 'object' OR p_expected_basis IS NULL))
    OR EXISTS(SELECT 1 FROM jsonb_array_elements(photos) e(x) WHERE jsonb_typeof(x) IS DISTINCT FROM 'object'
      OR (x - ARRAY['photoRef','sha256','mime','bytes']) <> '{}'::jsonb
      OR jsonb_typeof(x->'photoRef') IS DISTINCT FROM 'string' OR x->>'photoRef' !~ '^zimg_[a-f0-9]{32}$'
      OR jsonb_typeof(x->'sha256') IS DISTINCT FROM 'string' OR x->>'sha256' !~ '^[a-f0-9]{64}$'
      OR jsonb_typeof(x->'mime') IS DISTINCT FROM 'string' OR x->>'mime' NOT IN ('image/jpeg','image/png','image/webp')
      OR jsonb_typeof(x->'bytes') IS DISTINCT FROM 'number'
      OR CASE WHEN x->>'bytes' ~ '^[1-9][0-9]{0,6}$' THEN (x->>'bytes')::int>5242880 ELSE true END)
    OR (SELECT count(DISTINCT x->>'sha256') FROM jsonb_array_elements(photos) e(x))<>jsonb_array_length(photos) THEN
    RAISE EXCEPTION 'hermes_expense_photos_invalid' USING ERRCODE='22023';
  END IF;
  n:=jsonb_array_length(photos);
  photo_digest:=encode(sha256(convert_to(photos::text,'UTF8')),'hex');
  -- Ảnh đi theo đúng khoá gắn ảnh của expense.attach_photos (registry, trần công ty, quyền CRM, phạm vi kết nối); thiếu ⇒ 42501.
  org:=(app_private.hermes_action_guard_v1(p_binding,'expense.attach_photos')->>'organizationId')::uuid;
  IF issuer IS NULL OR issuer !~ '^https://[a-z0-9-]+[.]supabase[.]co/auth/v1$' THEN
    RAISE EXCEPTION 'hermes_photo_storage_origin_invalid' USING ERRCODE='22023'; END IF;

  IF p_phase='preview' THEN
    outcome:=app_private.hermes_expense_write_step_v1(p_binding,p_action,'preview',p_request_id,plain,NULL,NULL,p_resolution);
    IF outcome->>'kind' IS DISTINCT FROM 'preview' OR jsonb_typeof(outcome->'preview') IS DISTINCT FROM 'object' THEN RETURN outcome; END IF;
    IF jsonb_typeof(outcome->'basis')='string' THEN outcome:=jsonb_set(outcome,'{basis}',to_jsonb((outcome->>'basis')||':'||photo_digest)); END IF;
    RETURN jsonb_set(outcome,'{preview}',(outcome->'preview')||jsonb_build_object(
      'summary',left(regexp_replace(COALESCE(outcome#>>'{preview,summary}',''),'^Ghi ([0-9]+) phiếu chi,','Ghi \1 phiếu chi kèm '||n||' ảnh,'),1000),
      'items',CASE WHEN jsonb_typeof(outcome#>'{preview,items}')='array' THEN (SELECT COALESCE(jsonb_agg(CASE WHEN jsonb_typeof(x->'willBe')='string'
          THEN jsonb_set(x,'{willBe}',to_jsonb(replace(x->>'willBe','; muốn chi được thì thêm ảnh chứng từ ở trang phiếu','; kèm '||n||' ảnh chứng từ')))
          ELSE x END ORDER BY k),'[]'::jsonb) FROM jsonb_array_elements(outcome#>'{preview,items}') WITH ORDINALITY e(x,k)) ELSE outcome#>'{preview,items}' END,
      'photoCount',n,
      'note',format('Kèm %s ảnh Zalo: ảnh gắn vào phiếu trong cùng lần ghi; không gắn được ảnh thì không lập phiếu nào.',n)));
  END IF;

  -- Phát lại trước mọi kiểm tệp / basis / bước ghi (như bước ghi và expense.add_photo): cùng requestId + cùng đầu vào (cả ảnh) ⇒ đúng kết quả
  -- đã chốt, không lập phiếu hay gắn ảnh lần hai; đầu vào khác (kể cả biên nhận expense.create không ảnh của connector cũ) ⇒ request_conflict.
  -- Review #611 Ni2: guard khoá ảnh ở trên và phạm vi của vỏ vẫn chạy TRƯỚC phát lại ⇒ kết nối mất khoá ảnh sau khi ghi thì gọi lặp ra 42501
  -- (không ghi gì); crm_action_status vẫn trả applied.
  receipt_input:=jsonb_build_object('params',p_params,'resolved',p_resolved);
  IF EXISTS(SELECT 1 FROM app_private.hermes_action_receipts r WHERE r.organization_id=org AND r.user_id=actor AND r.request_id=p_request_id) THEN
    receipt:=app_private.hermes_action_receipt_begin_v1(p_binding,p_action,p_request_id,receipt_input);
    IF receipt->>'state'='replay' THEN RETURN receipt->'result'; END IF;
    IF receipt->>'state'='conflict' THEN RETURN jsonb_build_object('kind','rejected','reason','request_conflict'); END IF;
    RAISE EXCEPTION 'hermes_action_outcome_unknown' USING ERRCODE='PT409';
  END IF;
  -- Tập ảnh phải đúng tập của bản xem trước (đuôi basis); phần đầu là basis của bước ghi, bước ghi tự so lại như cũ.
  IF right(p_expected_basis,65) IS DISTINCT FROM ':'||photo_digest THEN RETURN jsonb_build_object('kind','rejected','reason','state_changed'); END IF;

  BEGIN
    -- 1. Đúng các tệp connector vừa tải cho lần ghi này (người lập, requestId, uploadId, sha256, cỡ, loại); ràng tệp về công ty trong giao dịch.
    FOR photo IN SELECT value FROM jsonb_array_elements(photos) LOOP
      object_name:=actor::text||'/hermes-'||p_request_id::text||'-'||p_upload_id::text||'-'||(photo->>'sha256')||'.'||
        CASE photo->>'mime' WHEN 'image/jpeg' THEN 'jpg' WHEN 'image/png' THEN 'png' ELSE 'webp' END;
      SELECT o.* INTO stored FROM storage.objects o WHERE o.bucket_id='income-expense-attachments' AND o.name=object_name FOR UPDATE NOWAIT;
      IF NOT FOUND OR COALESCE(stored.owner_id,stored.owner::text) IS DISTINCT FROM actor::text
        OR stored.archived_at IS NOT NULL OR COALESCE(stored.is_delete_marker,false)
        OR stored.metadata->>'size' IS DISTINCT FROM photo->>'bytes'
        OR stored.metadata->>'mimetype' IS DISTINCT FROM photo->>'mime'
        OR stored.user_metadata->>'sha256' IS DISTINCT FROM photo->>'sha256' THEN
        RAISE EXCEPTION 'hermes_photo_object_invalid' USING ERRCODE='HP001';
      END IF;
      UPDATE app_private.storage_object_links AS l SET organization_id=org,derivation='HERMES_VOUCHER_PHOTO'
        WHERE l.bucket_id=stored.bucket_id AND l.object_name=stored.name AND l.owner_user_id=actor AND l.organization_id IS NULL;
      PERFORM 1 FROM app_private.storage_object_links AS l WHERE l.bucket_id=stored.bucket_id AND l.object_name=stored.name
        AND l.owner_user_id=actor AND l.organization_id=org FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'hermes_photo_object_invalid' USING ERRCODE='HP001'; END IF;
      refs:=refs||to_jsonb(left(issuer,-8)||'/storage/v1/object/public/income-expense-attachments/'||object_name);
    END LOOP;
    -- 2. Lập phiếu bằng đúng bước ghi của expense.create (params không ảnh, bản đã giải + basis của bản xem trước).
    outcome:=app_private.hermes_expense_write_step_v1(p_binding,p_action,'apply',p_request_id,plain,p_resolved,left(p_expected_basis,-65),NULL);
    IF outcome->>'kind' IS DISTINCT FROM 'applied' THEN RAISE EXCEPTION 'hermes_expense_photos_not_applied' USING ERRCODE='HD001'; END IF;
    -- 3. Gắn đủ ảnh vào phiếu vừa lập bằng hàm web (dán thêm, như expense.add_photo); phiếu tìm theo mã + người lập + toà của khoản.
    FOR voucher IN SELECT value FROM jsonb_array_elements(outcome#>'{result,vouchers}') LOOP
      i:=i+1;
      SELECT ie.id INTO voucher_id FROM public.income_expenses ie WHERE ie.organization_id=org AND ie.user_id=actor AND ie.code=voucher->>'code'
        AND ie.type='EXPENSE' AND ie.deleted_at IS NULL AND ie.building_id=(p_resolved->'items'->(i-1)->>'buildingId')::uuid FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'hermes_expense_photos_voucher_missing' USING ERRCODE='HS001'; END IF;
      wrote:=public.annotate_income_expense_v1(voucher_id,refs,NULL,NULL,'APPEND','hermes-photo:'||p_request_id::text);
      IF wrote->>'id' IS DISTINCT FROM voucher_id::text
        OR NOT EXISTS(SELECT 1 FROM public.income_expenses ie WHERE ie.id=voucher_id AND ie.attachments @> refs) THEN
        RAISE EXCEPTION 'hermes_photo_annotation_incomplete' USING ERRCODE='HS001'; END IF;
    END LOOP;
    IF i<1 OR i IS DISTINCT FROM jsonb_array_length(p_resolved->'items') THEN
      RAISE EXCEPTION 'hermes_expense_photos_voucher_missing' USING ERRCODE='HS001'; END IF;
    -- 4. Kết quả nói đã kèm ảnh; biên nhận giữ đầu vào CÓ ảnh (phát lại / xung đột so cả ảnh) và uploadId của lần tải đã dùng.
    outcome:=jsonb_set(outcome,'{result}',(outcome->'result')||jsonb_build_object(
      'vouchers',(SELECT jsonb_agg(CASE WHEN x->>'statusText'='Chờ duyệt; thêm ảnh chứng từ ở trang phiếu để chi được'
          THEN jsonb_set(x,'{statusText}',to_jsonb('Chờ duyệt (đã kèm '||n||' ảnh chứng từ)')) ELSE x END ORDER BY k)
        FROM jsonb_array_elements(outcome#>'{result,vouchers}') WITH ORDINALITY e(x,k)),
      'photoCount',n,'uploadId',p_upload_id));
    UPDATE app_private.hermes_action_receipts r SET input=receipt_input,result=outcome
      WHERE r.organization_id=org AND r.user_id=actor AND r.request_id=p_request_id AND r.action=p_action AND r.state='applied';
    IF NOT FOUND THEN RAISE EXCEPTION 'hermes_action_receipt_invalid' USING ERRCODE='HS001'; END IF;
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE IN ('40001','40P01','55P03','PT409') THEN RAISE; END IF;
    -- Bước ghi không lập (state_changed, request_conflict, web_only …): trả nguyên kết cục, ràng tệp ở bước 1 cũng lùi.
    IF SQLSTATE='HD001' THEN RETURN outcome; END IF;
    GET STACKED DIAGNOSTICS err_constraint=CONSTRAINT_NAME;
    RETURN jsonb_build_object('kind','rejected','reason',CASE SQLSTATE WHEN 'HP001' THEN 'photo_upload_failed' WHEN 'HS001' THEN 'state_changed'
      ELSE app_private.hermes_expense_reason_v1(SQLSTATE,SQLERRM,NULLIF(err_constraint,'')) END);
  END;
  RETURN outcome;
END $fn$;

CREATE OR REPLACE FUNCTION public.hermes_expense_create_photos_v1(p_binding jsonb,p_action text,p_phase text,p_request_id uuid,p_params jsonb,
  p_resolved jsonb DEFAULT NULL,p_expected_basis text DEFAULT NULL,p_upload_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,public
BEGIN ATOMIC
  WITH g AS MATERIALIZED (SELECT app_private.hermes_expense_scope_v1(p_binding,p_action) AS ctx),
  r AS MATERIALIZED (SELECT CASE WHEN p_phase='preview' AND jsonb_typeof(p_params)='object' THEN
      app_private.hermes_expense_resolve_core_v1((g.ctx->>'organizationId')::uuid,ARRAY(SELECT jsonb_array_elements_text(g.ctx->'buildingIds')::uuid),
        p_action,p_params-'photos') END AS resolution FROM g)
  SELECT app_private.hermes_expense_create_photos_step_v1(p_binding,p_action,p_phase,p_request_id,p_params,p_resolved,p_expected_basis,p_upload_id,r.resolution) FROM r;
END;
ALTER FUNCTION app_private.hermes_expense_create_photos_step_v1(jsonb,text,text,uuid,jsonb,jsonb,text,uuid,jsonb) OWNER TO postgres;
ALTER FUNCTION public.hermes_expense_create_photos_v1(jsonb,text,text,uuid,jsonb,jsonb,text,uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION app_private.hermes_expense_create_photos_step_v1(jsonb,text,text,uuid,jsonb,jsonb,text,uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role,hermes_store_executor;
REVOKE ALL ON FUNCTION public.hermes_expense_create_photos_v1(jsonb,text,text,uuid,jsonb,jsonb,text,uuid) FROM PUBLIC,anon,authenticated,service_role,hermes_store_executor;
GRANT EXECUTE ON FUNCTION app_private.hermes_expense_create_photos_step_v1(jsonb,text,text,uuid,jsonb,jsonb,text,uuid,jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.hermes_expense_create_photos_v1(jsonb,text,text,uuid,jsonb,jsonb,text,uuid) TO authenticated;
COMMIT;
