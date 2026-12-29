-- Phiếu chuyển khoản MB đã được chủ công ty bật tự ghép. Máy chủ chỉ nhận
-- một nhóm ảnh mỗi lượt, không có phiên đăng nhập người dùng. Không tạo khoản
-- thu, payment hoặc bút toán. Thu hồi quyền hoặc tắt công tắc có hiệu lực ngay.
CREATE TABLE IF NOT EXISTS app_private.bank_bill_scans (
  organization_id uuid NOT NULL, account_id uuid NOT NULL, anchor uuid NOT NULL,
  version text NOT NULL CHECK (version ~ '^[a-f0-9]{64}$'),
  state text NOT NULL CHECK (state IN ('reading','review','linked','retry','stale')),
  lease uuid UNIQUE, seen jsonb NOT NULL DEFAULT '{}',
  next_try timestamptz NOT NULL, attempts integer NOT NULL CHECK (attempts>0),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (organization_id,account_id,anchor),
  FOREIGN KEY (organization_id,account_id) REFERENCES public.accounts(organization_id,id),
  CHECK ((state='reading')=(lease IS NOT NULL) AND jsonb_typeof(seen)='object')
);
ALTER TABLE app_private.bank_bill_scans ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE app_private.bank_bill_scans FROM PUBLIC,anon,authenticated,service_role;
CREATE OR REPLACE TRIGGER a00_bank_guard BEFORE INSERT OR UPDATE ON app_private.bank_bill_scans
  FOR EACH ROW EXECUTE FUNCTION app_private.bank_rec_guard_v1();
CREATE OR REPLACE TRIGGER autofill_org_strict BEFORE INSERT OR UPDATE ON app_private.bank_bill_scans
  FOR EACH ROW EXECUTE FUNCTION app_private.autofill_org_strict();
DROP POLICY IF EXISTS bank_bill_scans_hide_sandbox_admin ON app_private.bank_bill_scans;
CREATE POLICY bank_bill_scans_hide_sandbox_admin ON app_private.bank_bill_scans AS RESTRICTIVE FOR ALL TO authenticated
  USING (NOT coalesce(public.is_super_admin() AND organization_id=ANY(public.sandbox_org_ids()),false));
DROP POLICY IF EXISTS bank_bill_scans_hide_demo_admin ON app_private.bank_bill_scans;
CREATE POLICY bank_bill_scans_hide_demo_admin ON app_private.bank_bill_scans AS RESTRICTIVE FOR ALL TO authenticated
  USING (NOT coalesce((public.is_admin() OR public.is_super_admin()) AND organization_id IN
    (SELECT id FROM public.organizations WHERE is_demo),false));

-- Chỉ cho đường nội bộ sau khi đã khóa công ty. Quyền đọc sổ, tòa, đối soát,
-- xác nhận phải còn hiệu lực. Không dùng tên vai hoặc tài khoản do máy đọc gửi.
CREATE OR REPLACE FUNCTION app_private.bank_rec_bill_worker_access_v1(o uuid,actor uuid,b uuid,a uuid)
RETURNS boolean LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $fn$
  SELECT actor IS NOT NULL AND b IS NOT NULL AND a IS NOT NULL
    AND app_private.bank_rec_ai_owner_v1(o,actor)
    AND EXISTS (
      SELECT FROM public.organization_memberships m
      JOIN public.accounts ac ON ac.organization_id=m.organization_id AND ac.id=a
      JOIN public.buildings t ON t.organization_id=m.organization_id AND t.id=b
      WHERE m.organization_id=o AND m.user_id=actor AND m.status='ACTIVE'
        AND coalesce(m.valid_from,'-infinity')<=now() AND (m.valid_to IS NULL OR m.valid_to>now())
        AND NOT ac.is_virtual AND ac.deleted_at IS NULL AND ac.stopped_at IS NULL AND t.deleted_at IS NULL
        AND (ac.user_id=actor OR app_private.ie_has_cashbook_possession_v1(o,a,m.id)))
    AND NOT EXISTS (
      SELECT FROM (VALUES ('buildings.view',NULL::uuid),('bank_reconcile.view',a),
        ('bank_reconcile.confirm',a)) pairs(k,book)
      WHERE (SELECT allowed FROM app_private.authorize_tenant_action_v3(actor,o,k,b,book)) IS NOT TRUE)
$fn$;

-- Mọi giới hạn nhóm, chứng từ dùng lại và thời điểm ngân hàng dùng chung
-- cho cả giao diện và máy chủ. Không loại riêng một đối thủ thiếu quyền.
CREATE OR REPLACE FUNCTION app_private.bank_rec_bill_groups_for_v1(
  o uuid,anchor uuid,settings_rev bigint,worker_book uuid,worker_actor uuid)
RETURNS TABLE(priority boolean, first_id uuid, bill_day date, version text, items jsonb, credits jsonb)
LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,pg_temp SET timezone='UTC' AS $fn$
  WITH receipt_anchor AS MATERIALIZED (
    SELECT r.book,r.amount,r.day FROM app_private.bank_rec_receipts_v1(o,NULL,'-infinity','infinity',ARRAY[anchor]) r
    WHERE anchor IS NOT NULL AND r.id=anchor
  ), span AS MATERIALIZED (
    SELECT (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date AS last_day
  ), books AS MATERIALIZED (
    SELECT DISTINCT r.account_id AS book FROM app_private.bank_receivers r
    JOIN public.accounts a ON a.organization_id=o AND a.id=r.account_id AND NOT a.is_virtual
      AND a.stopped_at IS NULL AND a.deleted_at IS NULL
    WHERE r.organization_id=o AND r.bank_code='MB' AND r.tail4 ~ '^[0-9]{3,4}$'
      AND (worker_book IS NULL OR (r.account_id=worker_book AND worker_actor IS NOT NULL))
      AND (anchor IS NULL OR r.account_id IN (SELECT z.book FROM receipt_anchor z))
  ), tx AS MATERIALIZED (
    SELECT t.id,t.account_id AS book,t.effective_day AS day,t.amount,t.bank_at,t.group_id,
      t.receiver_id,t.precision_code,t.rev,t.dup_state,t.state,t.received_at
    FROM app_private.bank_transactions t CROSS JOIN span s
    WHERE t.organization_id=o AND t.account_id IN (SELECT b.book FROM books b)
      AND t.direction='in' AND t.state<>'retired' AND t.effective_day BETWEEN s.last_day-89 AND s.last_day
      AND (anchor IS NULL OR t.amount IN (SELECT z.amount FROM receipt_anchor z))
  ), reports AS MATERIALIZED (
    SELECT t.*,r.snapshot FROM tx t JOIN app_private.bank_rec_tx_v1(o,NULL,ARRAY(SELECT z.id FROM tx z)) r ON r.id=t.id
    JOIN app_private.bank_receivers b ON b.organization_id=o AND b.id=t.receiver_id AND b.bank_code='MB'
    JOIN app_private.bank_transaction_events e ON e.tx_id=t.id AND e.event_id=(r.snapshot->>'event')::uuid
    JOIN app_private.bank_event_sources src ON src.id=e.source_id AND src.enabled AND src.revoked_at IS NULL
    WHERE t.bank_at IS NOT NULL AND t.precision_code IN ('minute','second') AND t.state='active'
      AND t.dup_state='single' AND b.tail4 ~ '^[0-9]{3,4}$' AND e.state='done'
      AND NOT EXISTS (SELECT FROM app_private.bank_links l WHERE l.organization_id=o
        AND (l.tx_id=t.id OR l.group_id=t.group_id))
      AND NOT EXISTS (SELECT FROM tx z WHERE z.book=t.book AND z.amount=t.amount AND z.day=t.day AND z.id<>t.id
        AND (z.bank_at IS NULL OR date_trunc('minute',z.bank_at)=date_trunc('minute',t.bank_at)))
  ), incoming AS MATERIALIZED (
    SELECT t.book,t.amount,t.day,
      jsonb_agg(jsonb_build_object('id',t.id,'group',t.group_id,'at',t.bank_at,'snapshot',t.snapshot)
        ORDER BY t.bank_at,t.id) AS credits,
      count(*)>1 OR EXISTS (SELECT FROM tx z WHERE z.book=t.book AND z.amount=t.amount
        AND abs(z.day-t.day)=1) AS first_pass
    FROM reports t GROUP BY t.book,t.amount,t.day
    HAVING count(*) BETWEEN 1 AND 12 AND count(DISTINCT t.id)=count(*)
  ), range_receipts AS MATERIALIZED (
    SELECT r.* FROM span s CROSS JOIN LATERAL app_private.bank_rec_receipts_v1(
      o,ARRAY(SELECT b.book FROM books b),s.last_day-89,s.last_day,NULL,
      CASE WHEN anchor IS NOT NULL THEN ARRAY(SELECT z.amount FROM receipt_anchor z) END) r
    WHERE EXISTS (SELECT FROM incoming) AND r.kind IN ('TK','TT','manual')
      AND (anchor IS NULL OR r.day IN (SELECT z.day FROM receipt_anchor z))
  ), receipts AS MATERIALIZED (
    SELECT r.* FROM range_receipts r JOIN incoming t ON (t.book,t.amount,t.day)=(r.book,r.amount,r.day)
  ), visible AS MATERIALIZED (
    SELECT app_private.bank_rec_visible_v1(o,ARRAY(SELECT r.id FROM receipts r),false) AS id
    WHERE worker_book IS NULL
  ), rights AS MATERIALIZED (
    SELECT k.book,k.building,CASE WHEN worker_book IS NULL
      THEN app_private.bank_rec_access_v1(o,k.building,k.book,'confirm')
      ELSE app_private.bank_rec_bill_worker_access_v1(o,worker_actor,k.building,k.book) END AS allowed
    FROM (SELECT DISTINCT r.book,r.building FROM receipts r) k
  ), eligible AS MATERIALIZED (
    SELECT r.* FROM receipts r JOIN public.income_expenses v ON v.organization_id=o AND v.id=r.id
    JOIN rights p ON p.book=r.book AND p.building=r.building AND p.allowed
    WHERE r.eligibility='eligible' AND r.kind IN ('TK','TT')
      AND v.approval_status='APPROVED' AND v.posting_status='POSTED' AND v.voucher_date=r.day
      AND v.contract_id IS NOT NULL AND v.total_amount=r.amount AND r.snapshot->>'image' IS NOT NULL
      AND NOT EXISTS (SELECT FROM app_private.bank_links l WHERE l.organization_id=o AND l.voucher_id=r.id)
      AND CASE WHEN worker_book IS NULL
        THEN r.id IN (SELECT id FROM visible) AND app_private.ie_supplement_can_read_v1(r.id)
        ELSE r.book=worker_book AND v.has_restricted_item IS FALSE AND v.deleted_at IS NULL END
  ), voucher_refs AS MATERIALIZED (
    -- Cùng một đường dẫn có thể được dán lại vào phiếu khác sổ, khác ngày
    -- hoặc đã hủy. Hai trường trên cùng một phiếu có thể chỉ cùng một ảnh.
    SELECT v.id,v.attachments,v.payment_id,v.payment_collection_id
    FROM public.income_expenses v WHERE v.organization_id=o AND EXISTS (SELECT FROM eligible)
  ), raw_refs AS (
    SELECT v.id,jsonb_array_elements_text(v.attachments) AS ref,NULL::uuid AS supplement,true AS valid FROM voucher_refs v
    UNION ALL SELECT s.income_expense_id,jsonb_array_elements_text(s.attachments),s.id,true
      FROM public.income_expense_supplements s WHERE s.organization_id=o
    UNION ALL SELECT v.id,p.receipt_image_url,NULL,p.reversed_at IS NULL FROM voucher_refs v JOIN public.payments p
      ON p.organization_id=o AND p.id=v.payment_id
    UNION ALL SELECT v.id,c.receipt_image_url,NULL,c.reversed_at IS NULL FROM voucher_refs v JOIN public.invoice_payment_collections c
      ON c.organization_id=o AND c.id=v.payment_collection_id
  ), refs AS MATERIALIZED (
    SELECT DISTINCT id,split_part(split_part(split_part(ref,'?',1),'#',1),'/object/',2) AS object_path,ref,supplement,valid
    FROM raw_refs WHERE nullif(btrim(ref),'') IS NOT NULL
  ), paths AS MATERIALIZED (
    -- Tách đường dẫn trước để tra đúng khóa (bucket, name). Giữ các chốt
    -- của bank_rec_ai_proofs_v1 mà không quét lại kho ảnh cho từng phiếu.
    SELECT z.id,z.ref,z.supplement,split_part(z.object_path,'/',2) AS bucket_id,
      split_part(z.object_path,'/'||split_part(z.object_path,'/',2)||'/',2) AS name
    FROM refs z JOIN eligible r ON r.id=z.id
    WHERE z.valid AND z.object_path ~ '^(public|authenticated)/(income-expense-attachments|payment-receipts)/'
      AND z.ref ~* '[.](png|jpe?g|webp)$' AND z.ref !~* 'xac-nhan-noi-bo-'
  ), objects AS MATERIALIZED (
    SELECT DISTINCT p.id,p.ref,s.bucket_id,s.name,s.metadata->>'eTag' AS etag,
      encode(sha256(convert_to(jsonb_build_array(s.id,to_jsonb(s)->'updated_at',to_jsonb(s)->'version')::text,'UTF8')),'hex') AS object_version
    FROM paths p JOIN app_private.storage_object_links l ON l.organization_id=o AND l.bucket_id=p.bucket_id AND l.object_name=p.name
    JOIN storage.objects s ON s.bucket_id=l.bucket_id AND s.name=l.object_name
    WHERE s.archived_at IS NULL AND NOT coalesce(s.is_delete_marker,false)
      AND (p.supplement IS NULL OR EXISTS (SELECT FROM app_private.ie_supplement_objects z
        WHERE z.supplement_id=p.supplement AND z.bucket_id=s.bucket_id AND z.object_name=s.name AND z.object_id=s.id))
  ), proof AS MATERIALIZED (
    SELECT i.id,encode(sha256(convert_to(i.ref,'UTF8')),'hex') AS proof_id,i.object_version,i.bucket_id,i.name,i.etag
    -- Máy chủ chỉ đọc đối tượng gắn đúng công ty, phiếu và nguồn ở trên.
    FROM objects i WHERE worker_book IS NOT NULL OR app_private.can_read_storage_object_v1(i.bucket_id,i.name)
  ), reused AS MATERIALIZED (
    SELECT o2.metadata->>'eTag' AS etag
    FROM storage.objects o2 JOIN app_private.storage_object_links l
      ON l.organization_id=o AND l.bucket_id=o2.bucket_id AND l.object_name=o2.name
    WHERE o2.bucket_id IN ('income-expense-attachments','payment-receipts')
      AND EXISTS (SELECT FROM proof) AND o2.metadata->>'eTag' IS NOT NULL
    GROUP BY o2.metadata->>'eTag' HAVING count(*)>1
  ), single_proof AS MATERIALIZED (
    SELECT f.* FROM proof f
    WHERE f.etag IS NOT NULL AND f.etag<>'' AND f.name !~ '(^|/)\.\.?(/|$)'
      AND f.name !~ '[\\?#%]' AND f.name !~ '(^/|//)' AND length(f.name)<=1024
      AND (SELECT count(*) FROM proof f2 WHERE f2.id=f.id)=1
      AND NOT EXISTS (SELECT FROM proof f2 WHERE f2.id<>f.id AND f2.proof_id=f.proof_id)
      AND NOT EXISTS (SELECT FROM refs z WHERE z.id=f.id AND encode(sha256(convert_to(z.ref,'UTF8')),'hex')<>f.proof_id)
      AND NOT EXISTS (SELECT FROM refs z WHERE z.id<>f.id
        AND split_part(z.object_path,'/'||f.bucket_id||'/',2)=f.name)
      AND NOT EXISTS (SELECT FROM reused u WHERE u.etag=f.etag)
  ), grouped AS (
    SELECT r.book,r.day,r.amount,(array_agg(r.id ORDER BY r.id))[1] AS first_id,
      jsonb_agg(jsonb_build_object('id',r.id,'bucket',p.bucket_id,'path',p.name) ||
        CASE WHEN worker_book IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('etag',p.etag) END ORDER BY r.id) AS items,
      jsonb_agg(jsonb_build_array(r.snapshot,p.proof_id,p.object_version,p.etag) ORDER BY r.id) AS revisions
    FROM receipts r LEFT JOIN single_proof p ON p.id=r.id
    GROUP BY r.book,r.day,r.amount
    HAVING count(*) BETWEEN 1 AND 5 AND count(*)=count(p.id)
  )
  SELECT t.first_pass,g.first_id,g.day,
    encode(sha256(convert_to(jsonb_build_array(CASE WHEN worker_book IS NULL THEN 'bill-v1' ELSE 'bill-server-v1' END,
      o,coalesce(worker_actor,auth.uid()),settings_rev,g.revisions,t.credits)::text,'UTF8')),'hex'),
    g.items,t.credits
  FROM grouped g JOIN incoming t USING (book,day,amount)
  WHERE jsonb_array_length(t.credits)>=jsonb_array_length(g.items)
    AND (anchor IS NULL OR g.first_id=anchor)
$fn$;

CREATE OR REPLACE FUNCTION app_private.bank_rec_bill_groups_v1(o uuid,anchor uuid,settings_rev bigint)
RETURNS TABLE(priority boolean, first_id uuid, bill_day date, version text, items jsonb, credits jsonb)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,pg_temp SET timezone='UTC' AS $fn$
  SELECT * FROM app_private.bank_rec_bill_groups_for_v1(o,anchor,settings_rev,NULL,NULL)
$fn$;

-- Một bộ kiểm cho cả hai đường ghi. Máy đọc không được chỉ định giao dịch.
CREATE OR REPLACE FUNCTION app_private.bank_rec_bill_choose_v1(o uuid,receipts uuid[],credits jsonb,bills jsonb)
RETURNS uuid[] LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE picked uuid[]:='{}'; vid uuid; tid uuid; credit jsonb; claim jsonb;
BEGIN
  IF cardinality(receipts) NOT BETWEEN 1 AND 5 OR jsonb_array_length(bills) IS DISTINCT FROM cardinality(receipts)
    THEN RAISE invalid_parameter_value; END IF;
  FOR i IN 1..cardinality(receipts) LOOP
    vid:=receipts[i]; claim:=bills->(i-1);
    PERFORM app_private.bank_rec_input_v1(claim,'{voucherId,bank,status,amount,at,tail,payerTag,accountTag,photo}','{}');
    IF claim->>'voucherId' IS DISTINCT FROM vid::text OR claim->>'tail' !~ '^[0-9]{4}$'
      OR claim->>'at' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9])?$'
      OR claim->>'accountTag' !~ '^[a-f0-9]{64}$' OR claim->>'payerTag' !~ '^[a-f0-9]{64}$'
      OR claim->>'photo' !~ '^[a-f0-9]{64}$' THEN RAISE invalid_parameter_value;
    END IF;
    -- Phải có đúng một tin cho từng bill, không lấy tin đầu danh sách.
    SELECT CASE WHEN count(*)=1 THEN (array_agg(c))[1] END INTO credit
      FROM jsonb_array_elements(credits) c
      WHERE to_char((c->>'at')::timestamptz AT TIME ZONE 'Asia/Ho_Chi_Minh','YYYY-MM-DD"T"HH24:MI')=left(claim->>'at',16);
    tid:=(credit->>'id')::uuid;
    IF tid IS NULL OR tid=ANY(picked)
      OR (SELECT count(*) FROM jsonb_array_elements(bills) b WHERE b->>'photo'=claim->>'photo')<>1
      OR EXISTS (SELECT FROM app_private.bank_audit a WHERE a.organization_id=o AND a.action='auto_bill'
        AND a.meta->>'photo'=claim->>'photo')
      OR app_private.bank_rec_bill_fits_v1(o,vid,tid,claim) IS NOT TRUE THEN
      RETURN NULL;
    END IF;
    picked:=array_append(picked,tid);
  END LOOP;
  RETURN picked;
END
$fn$;

CREATE OR REPLACE FUNCTION app_private.bank_rec_bill_v1(o uuid,x jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET timezone='UTC' AS $fn$
DECLARE
  actor uuid:=auth.uid(); s app_private.bank_settings; anchor uuid; g record; head record;
  rows_json jsonb; claim jsonb; matched jsonb; candidate jsonb; answer jsonb; per_item uuid;
  picked uuid[]; receipts uuid[]; groups_in uuid[]; i integer; tid uuid; vid uuid;
BEGIN
  IF actor IS NULL OR o IS NULL OR x->>'actorId' IS DISTINCT FROM actor::text
    OR app_private.bank_rec_owner_v1(o) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
  s:=app_private.bank_rec_enabled_v1(o);
  IF (s.confirm_enabled AND s.ai_enabled AND s.auto_bill) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
  IF x->>'kind'='bill_queue' THEN
    PERFORM app_private.bank_rec_input_v1(x,'{kind,actorId}','{}');
    SELECT coalesce(jsonb_agg(jsonb_build_object('key',d.version,'day',d.bill_day,
      'amount',d.credits#>>'{0,snapshot,amount}','items',d.items,
      'minutes',(SELECT jsonb_agg(to_char((cr->>'at')::timestamptz AT TIME ZONE 'Asia/Ho_Chi_Minh','HH24:MI'))
        FROM jsonb_array_elements(d.credits) cr)) ORDER BY d.priority DESC,d.bill_day DESC,d.first_id),'[]')
    INTO rows_json FROM app_private.bank_rec_bill_groups_v1(o,NULL,s.rev) d;
    RETURN jsonb_build_object('ok',true,'data',jsonb_build_object('rows',rows_json));
  END IF;
  IF x->>'kind' IS DISTINCT FROM 'bill_confirm' OR jsonb_typeof(x->'bills') IS DISTINCT FROM 'array'
    OR jsonb_array_length(x->'bills') NOT BETWEEN 1 AND 5 OR octet_length(x::text)>8192 THEN
    RAISE invalid_parameter_value;
  END IF;
  PERFORM app_private.bank_rec_input_v1(x-'bills','{kind,actorId,version,voucherId}','{}');
  anchor:=(x->>'voucherId')::uuid;
  SELECT * INTO head FROM app_private.bank_rec_bill_groups_v1(o,anchor,s.rev);
  IF NOT FOUND OR head.version IS DISTINCT FROM x->>'version' THEN RAISE SQLSTATE 'PT409'; END IF;
  SELECT array_agg((v->>'id')::uuid ORDER BY ord) INTO receipts FROM jsonb_array_elements(head.items) WITH ORDINALITY e(v,ord);
  SELECT array_agg((c->>'group')::uuid) INTO groups_in FROM jsonb_array_elements(head.credits) c;
  IF cardinality(receipts)<>jsonb_array_length(x->'bills') THEN RAISE invalid_parameter_value; END IF;
  -- Cùng thứ tự khoá với thao tác xác nhận bằng tay.
  PERFORM app_private.lock_org_for_decision_v1(o);
  IF auth.uid() IS DISTINCT FROM actor OR app_private.bank_rec_owner_v1(o) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
  s:=app_private.bank_rec_enabled_v1(o);
  IF (s.confirm_enabled AND s.ai_enabled AND s.auto_bill) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
  PERFORM app_private.bank_rec_lock_v1(o,receipts,groups_in);
  SELECT * INTO g FROM app_private.bank_rec_bill_groups_v1(o,anchor,s.rev);
  IF NOT FOUND OR g.version IS DISTINCT FROM x->>'version' THEN RAISE SQLSTATE 'PT409'; END IF;
  picked:=app_private.bank_rec_bill_choose_v1(o,receipts,g.credits,x->'bills');
  IF picked IS NULL THEN
    RETURN jsonb_build_object('ok',true,'data',jsonb_build_object('state','review'));
  END IF;
  -- Nếu bất kỳ xác nhận nào thất bại, cả nhóm rollback. Phiên bản ghép được
  -- tính lại sau mỗi liên kết vì số đối thủ còn lại vừa thay đổi.
  FOR i IN 1..cardinality(receipts) LOOP
    vid:=receipts[i]; tid:=picked[i]; claim:=x->'bills'->(i-1);
    SELECT m.match INTO matched FROM app_private.bank_rec_match_v1(o,'voucher',ARRAY[vid],NULL,s.days,s.max_delta) m;
    SELECT c INTO candidate FROM jsonb_array_elements(matched->'candidates') c WHERE c->>'txId'=tid::text;
    IF (candidate->>'selectable')::boolean IS NOT TRUE OR (candidate->>'used')::boolean IS NOT FALSE
      OR candidate->>'basis' IS DISTINCT FROM 'bank' OR candidate->>'delta' IS DISTINCT FROM '0'
      OR matched->>'state' NOT IN ('review','suggested') OR ((matched->'conflicts')-'crm:ambiguous') IS DISTINCT FROM '[]'::jsonb
      OR EXISTS (SELECT FROM app_private.bank_links l WHERE l.organization_id=o AND (l.voucher_id=vid OR l.tx_id=tid))
    THEN RAISE SQLSTATE 'PT409'; END IF;
    per_item:=gen_random_uuid();
    answer:=app_private.bank_rec_decide_v1(o,per_item,jsonb_build_object('voucherId',vid,'txId',tid,
      'version',candidate->>'version','days',s.days,'delta',s.max_delta,'reason','receipt_checked'),'confirm');
    IF answer#>>'{data,state}' IS DISTINCT FROM 'linked' THEN RAISE SQLSTATE 'PT409'; END IF;
    INSERT INTO app_private.bank_audit(organization_id,actor_id,action,target_id,request_id,reason,meta)
      VALUES(o,actor,'auto_bill',(answer#>>'{data,linkId}')::uuid,per_item,'receipt_checked',
        jsonb_build_object('photo',claim->>'photo','version',g.version,'method','local-ocr-v1',
          'billClock',substr(claim->>'at',12)));
  END LOOP;
  RETURN jsonb_build_object('ok',true,'data',jsonb_build_object('state','linked'));
EXCEPTION WHEN unique_violation OR lock_not_available THEN RAISE SQLSTATE 'PT409';
END
$fn$;

-- Máy chủ chỉ được chốt cặp hoàn toàn khớp, không có nhánh thay thế hoặc gỡ.
-- Khóa công ty, cấu hình và cả nhóm đã được giữ trong cùng giao dịch.
CREATE OR REPLACE FUNCTION app_private.bank_rec_bill_worker_post_v1(
  s app_private.bank_settings,book_id uuid,receipts uuid[],credits jsonb,bills jsonb,ver text)
RETURNS text LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,pg_temp SET timezone='UTC' AS $fn$
DECLARE
  actor uuid:=s.ai_actor_id; o uuid:=s.organization_id; picked uuid[]; ids uuid[];
  vid uuid; tid uuid; v public.income_expenses; r record; evidence record;
  matched jsonb; candidate jsonb; q uuid; h bytea; l app_private.bank_links; payer text; representative uuid;
BEGIN
  picked:=app_private.bank_rec_bill_choose_v1(o,receipts,credits,bills);
  IF picked IS NULL THEN RETURN 'review'; END IF;
  -- Collector chỉ cho thấy các phiếu đã kiểm quyền. Giữ đối thủ trong khoảng
  -- dò ở hai phía, kể cả ngày liền kề. Đối thủ ẩn vẫn chặn cạnh đang xét.
  WITH related AS MATERIALIZED (
    SELECT z.id,z.building FROM app_private.bank_rec_receipts_v1(o,ARRAY[book_id],
      (bills->0->>'at')::timestamp::date-2*s.days,(bills->0->>'at')::timestamp::date+2*s.days,NULL,
      CASE WHEN s.max_delta=0 THEN ARRAY[(bills->0->>'amount')::numeric] END) z
    JOIN public.income_expenses ie ON ie.id=z.id AND ie.organization_id=o AND ie.account_id=book_id
    WHERE ie.has_restricted_item IS FALSE AND ie.deleted_at IS NULL
  ), allowed AS MATERIALIZED (
    SELECT t.building FROM (SELECT DISTINCT building FROM related) t
    WHERE app_private.bank_rec_bill_worker_access_v1(o,actor,t.building,book_id)
  )
  SELECT array_agg(z.id) INTO ids FROM related z JOIN allowed a USING(building);
  IF (receipts <@ ids) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
  FOR i IN 1..cardinality(receipts) LOOP
    vid:=receipts[i]; tid:=picked[i]; q:=gen_random_uuid();
    SELECT * INTO STRICT v FROM public.income_expenses ie WHERE ie.id=vid AND ie.organization_id=o
      AND ie.account_id=book_id AND ie.type='INCOME' AND ie.has_restricted_item IS FALSE;
    SELECT m.match INTO matched FROM app_private.bank_rec_match_v1(o,'collector',ids,NULL,s.days,s.max_delta) m
      WHERE m.subject_id=vid;
    SELECT c INTO candidate FROM jsonb_array_elements(matched->'candidates') c WHERE c->>'txId'=tid::text;
    IF (candidate->>'selectable')::boolean IS NOT TRUE OR (candidate->>'used')::boolean IS NOT FALSE
      OR candidate->>'basis' IS DISTINCT FROM 'bank' OR candidate->>'delta' IS DISTINCT FROM '0'
      OR (matched->>'state' IN ('review','suggested')) IS NOT TRUE
      OR (matched->>'state'='review' AND (matched->'conflicts' ? 'crm:ambiguous') IS NOT TRUE)
      OR ((matched->'conflicts')-'crm:ambiguous') IS DISTINCT FROM '[]'::jsonb
      OR EXISTS (SELECT FROM app_private.bank_links l2 WHERE l2.organization_id=o AND (l2.voucher_id=vid OR l2.tx_id=tid))
    THEN RAISE SQLSTATE 'PT409'; END IF;
    SELECT * INTO r FROM app_private.bank_rec_receipts_v1(o,ARRAY[book_id],'-infinity','infinity',ARRAY[vid]) WHERE id=vid;
    SELECT * INTO evidence FROM app_private.bank_rec_tx_v1(o,ARRAY[book_id],ARRAY[tid]) WHERE id=tid;
    IF r.eligibility IS DISTINCT FROM 'eligible' OR evidence.id IS NULL OR evidence.conflict
      OR r.amount<>evidence.amount OR r.day<>evidence.day
      OR EXISTS (SELECT FROM app_private.bank_links x WHERE x.organization_id=o AND x.group_id=evidence.gid)
      THEN RAISE SQLSTATE 'PT409'; END IF;
    h:=sha256(convert_to(jsonb_build_array(vid,tid,ver,candidate->>'version','receipt_checked')::text,'UTF8'));
    -- Học theo hợp đồng và phòng tại ngày chuyển. Đại diện chỉ để lưu dấu.
    SELECT evidence.payer,p.id INTO payer,representative
    FROM public.contracts h JOIN public.rooms rm ON rm.id=h.room_id AND rm.organization_id=o
    LEFT JOIN public.contract_customers cc ON cc.contract_id=h.id AND cc.organization_id=o AND cc.is_representative
    LEFT JOIN public.customers p ON p.id=cc.customer_id AND p.organization_id=o AND p.deleted_at IS NULL
    WHERE h.id=v.contract_id AND h.organization_id=o AND h.room_id=v.room_id AND h.deleted_at IS NULL
      AND rm.building_id=v.building_id AND rm.deleted_at IS NULL AND h.status<>'DRAFT'
      AND evidence.day BETWEEN h.start_date AND coalesce(h.actual_end_date,h.end_date);
    INSERT INTO app_private.bank_links(organization_id,tx_id,group_id,voucher_id,tender_id,payment_id,account_id,snapshot,
      confirmed_by,request_id,input_hash,payer_name,payer_source,contract_id,customer_id,room_id)
    VALUES(o,tid,evidence.gid,vid,(r.snapshot->>'tender')::uuid,v.payment_id,v.account_id,
      jsonb_build_object('voucher',r.snapshot,'tx',evidence.snapshot),actor,q,h,payer,
      CASE WHEN payer IS NOT NULL THEN 'bank' END,v.contract_id,representative,v.room_id)
    RETURNING * INTO l;
    IF (SELECT state FROM app_private.bank_rec_link_state_v1(o,ARRAY[l.id])) IS DISTINCT FROM 'linked' THEN
      RAISE SQLSTATE 'PT409';
    END IF;
    INSERT INTO app_private.bank_audit(organization_id,actor_id,action,target_id,request_id,input_hash,reason,after_rev,meta)
      VALUES(o,actor,'confirm',l.id,q,h,'receipt_checked',l.rev,
        jsonb_build_object('action','confirm','method','server-ocr-v1'));
    INSERT INTO app_private.bank_audit(organization_id,actor_id,action,target_id,request_id,reason,meta)
      VALUES(o,actor,'auto_bill',l.id,q,'receipt_checked',
        jsonb_build_object('photo',bills->(i-1)->>'photo','version',ver,'method','server-ocr-v1',
          'billClock',substr(bills->(i-1)->>'at',12)));
  END LOOP;
  RETURN 'linked';
END
$fn$;

-- Chỉ Edge gọi. Máy đọc không biết mã công ty, mã giao dịch hay đường dẫn.
-- Mỗi lượt chỉ cấp một vé có hạn cho một nhóm.
CREATE OR REPLACE FUNCTION public.bank_rec_bill_job_v1(o uuid,a uuid,x jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET timezone='UTC' AS $fn$
DECLARE
  op text:=x->>'op'; owner_id uuid; s app_private.bank_settings; j app_private.bank_bill_scans;
  g record; idx integer; entry jsonb; outcome text; receipts uuid[]; group_ids uuid[]; bills jsonb;
BEGIN
  IF auth.uid() IS NOT NULL OR o IS NULL OR a IS NULL THEN RAISE insufficient_privilege; END IF;
  IF (op IN ('claim','image','seen','review','retry','finish')) IS NOT TRUE OR octet_length(x::text)>8192 THEN
    RAISE invalid_parameter_value;
  END IF;
  IF op='claim' THEN
    PERFORM app_private.bank_rec_input_v1(x,'{op}','{}');
  ELSIF op IN ('image','seen') THEN
    PERFORM app_private.bank_rec_input_v1(x,'{op,lease,n}',CASE WHEN op='seen' THEN '{photo}' ELSE '{}' END::text[]);
    IF x->>'n' !~ '^[0-4]$' OR (op='seen' AND (x->>'photo' ~ '^[a-f0-9]{64}$') IS NOT TRUE) THEN
      RAISE invalid_parameter_value;
    END IF;
    idx:=(x->>'n')::integer;
  ELSIF op='finish' THEN
    PERFORM app_private.bank_rec_input_v1(x-'bills','{op,lease}','{}');
    IF jsonb_typeof(x->'bills') IS DISTINCT FROM 'array' OR jsonb_array_length(x->'bills') NOT BETWEEN 1 AND 5
      THEN RAISE invalid_parameter_value; END IF;
  ELSE
    PERFORM app_private.bank_rec_input_v1(x,'{op,lease}','{}');
  END IF;

  IF app_private.lock_org_for_decision_v1(o) IS NULL THEN RETURN '{"state":"off"}'; END IF;
  SELECT * INTO s FROM app_private.bank_settings st WHERE st.organization_id=o FOR SHARE;
  owner_id:=s.ai_actor_id;
  IF (s.enabled AND s.confirm_enabled AND s.ai_enabled AND s.auto_bill AND s.updated_by=owner_id
      AND app_private.bank_rec_ai_owner_v1(o,owner_id)) IS NOT TRUE THEN RETURN '{"state":"off"}'; END IF;
  IF op='claim' THEN
    -- Không giữ khóa trong lúc đọc ảnh. Một máy khác không được xử lý lại
    -- nhóm còn vé. Máy dừng giữa chừng thì cấp lại sau khi vé hết hạn.
    IF NOT pg_try_advisory_xact_lock(hashtextextended('bill-worker:'||o::text||a::text,0))
      OR EXISTS (SELECT FROM app_private.bank_bill_scans b WHERE b.organization_id=o AND b.account_id=a
        AND b.state='reading' AND b.next_try>clock_timestamp()) THEN RETURN '{"state":"busy"}'; END IF;
    DELETE FROM app_private.bank_bill_scans b WHERE b.organization_id=o AND b.account_id=a
      AND b.updated_at<now()-interval '95 days';
    SELECT z.* INTO g FROM app_private.bank_rec_bill_groups_for_v1(o,NULL,s.rev,a,owner_id) z
    LEFT JOIN app_private.bank_bill_scans b ON b.organization_id=o AND b.account_id=a AND b.anchor=z.first_id
    WHERE b.version IS DISTINCT FROM z.version OR b.next_try<=clock_timestamp()
    ORDER BY z.bill_day DESC,z.priority DESC,b.updated_at NULLS FIRST,z.first_id LIMIT 1;
    IF NOT FOUND THEN RETURN '{"state":"idle"}'; END IF;
    INSERT INTO app_private.bank_bill_scans AS b(organization_id,account_id,anchor,version,state,lease,next_try,attempts)
      VALUES(o,a,g.first_id,g.version,'reading',gen_random_uuid(),clock_timestamp()+interval '12 minutes',1)
    ON CONFLICT(organization_id,account_id,anchor) DO UPDATE SET version=excluded.version,state=excluded.state,
      lease=excluded.lease,seen='{}',next_try=excluded.next_try,updated_at=clock_timestamp(),
      attempts=CASE WHEN b.version=excluded.version THEN b.attempts+1 ELSE 1 END RETURNING * INTO j;
    RETURN jsonb_build_object('state','reading','lease',j.lease,'count',jsonb_array_length(g.items),
      'day',g.bill_day,'amount',g.credits#>>'{0,snapshot,amount}');
  END IF;

  SELECT * INTO j FROM app_private.bank_bill_scans b WHERE b.organization_id=o AND b.account_id=a
    AND b.lease=(x->>'lease')::uuid AND b.state='reading' FOR UPDATE;
  IF NOT FOUND OR j.next_try<=clock_timestamp() THEN RETURN '{"state":"stale"}'; END IF;
  IF op='retry' THEN
    outcome:='retry';
  ELSE
    SELECT * INTO g FROM app_private.bank_rec_bill_groups_for_v1(o,j.anchor,s.rev,a,owner_id);
    IF NOT FOUND OR g.version IS DISTINCT FROM j.version THEN
      outcome:='stale';
    ELSIF op IN ('image','seen') THEN
      entry:=g.items->idx;
      IF entry IS NULL OR j.seen ? (idx::text) THEN RETURN '{"state":"stale"}'; END IF;
      IF op='image' THEN
        RETURN jsonb_build_object('state','image','bucket',entry->>'bucket','path',entry->>'path','etag',entry->>'etag');
      END IF;
      -- Chỉ Edge cung cấp mã băm tính trên đúng các byte đã đọc từ kho.
      UPDATE app_private.bank_bill_scans SET seen=seen||jsonb_build_object(idx::text,x->>'photo') WHERE lease=j.lease;
      RETURN '{"state":"seen"}';
    ELSIF op='review' THEN
      IF j.seen='{}' THEN RAISE invalid_parameter_value; END IF;
      outcome:='review';
    ELSE
      IF jsonb_array_length(g.items)<>jsonb_array_length(x->'bills') OR EXISTS (
        SELECT FROM jsonb_array_elements(x->'bills') WITH ORDINALITY e(v,k)
        WHERE jsonb_typeof(e.v)<>'object' OR e.v ? 'voucherId' OR e.v->>'photo' IS NULL
          OR e.v->>'photo' IS DISTINCT FROM j.seen->>((e.k-1)::text)
      ) THEN RAISE invalid_parameter_value; END IF;
      SELECT array_agg((v->>'id')::uuid ORDER BY k),
        jsonb_agg((x->'bills'->((k-1)::integer))||jsonb_build_object('voucherId',v->>'id') ORDER BY k)
        INTO receipts,bills FROM jsonb_array_elements(g.items) WITH ORDINALITY e(v,k);
      SELECT array_agg((c->>'group')::uuid) INTO group_ids FROM jsonb_array_elements(g.credits) c;
      BEGIN
        PERFORM app_private.bank_rec_lock_v1(o,receipts,group_ids);
        SELECT * INTO g FROM app_private.bank_rec_bill_groups_for_v1(o,j.anchor,s.rev,a,owner_id);
        IF NOT FOUND OR g.version IS DISTINCT FROM j.version OR j.next_try<=clock_timestamp() THEN
          RAISE SQLSTATE 'PT409';
        END IF;
        outcome:=app_private.bank_rec_bill_worker_post_v1(s,a,receipts,g.credits,bills,j.version);
        IF j.next_try<=clock_timestamp() THEN RAISE SQLSTATE 'PT409'; END IF;
      EXCEPTION
        WHEN SQLSTATE 'PT409' OR unique_violation THEN outcome:='stale';
        WHEN lock_not_available THEN outcome:='retry';
      END;
    END IF;
  END IF;
  UPDATE app_private.bank_bill_scans SET state=outcome,lease=NULL,seen='{}',updated_at=clock_timestamp(),
    next_try=CASE WHEN outcome IN ('review','linked') THEN 'infinity'::timestamptz
      WHEN j.attempts>=3 THEN clock_timestamp()+interval '1 hour'
      ELSE clock_timestamp()+interval '2 minutes' END
    WHERE lease=j.lease;
  RETURN jsonb_build_object('state',outcome);
END
$fn$;

ALTER FUNCTION app_private.bank_rec_bill_worker_access_v1(uuid,uuid,uuid,uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION app_private.bank_rec_bill_worker_access_v1(uuid,uuid,uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
ALTER FUNCTION app_private.bank_rec_bill_groups_for_v1(uuid,uuid,bigint,uuid,uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION app_private.bank_rec_bill_groups_for_v1(uuid,uuid,bigint,uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
ALTER FUNCTION app_private.bank_rec_bill_groups_v1(uuid,uuid,bigint) OWNER TO postgres;
REVOKE ALL ON FUNCTION app_private.bank_rec_bill_groups_v1(uuid,uuid,bigint) FROM PUBLIC,anon,authenticated,service_role;
ALTER FUNCTION app_private.bank_rec_bill_choose_v1(uuid,uuid[],jsonb,jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION app_private.bank_rec_bill_choose_v1(uuid,uuid[],jsonb,jsonb) FROM PUBLIC,anon,authenticated,service_role;
ALTER FUNCTION app_private.bank_rec_bill_v1(uuid,jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION app_private.bank_rec_bill_v1(uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role;
ALTER FUNCTION app_private.bank_rec_bill_worker_post_v1(app_private.bank_settings,uuid,uuid[],jsonb,jsonb,text) OWNER TO postgres;
REVOKE ALL ON FUNCTION app_private.bank_rec_bill_worker_post_v1(app_private.bank_settings,uuid,uuid[],jsonb,jsonb,text) FROM PUBLIC,anon,authenticated,service_role;
ALTER FUNCTION public.bank_rec_bill_job_v1(uuid,uuid,jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.bank_rec_bill_job_v1(uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION app_private.bank_rec_bill_v1(uuid,jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.bank_rec_bill_job_v1(uuid,uuid,jsonb) TO service_role;
