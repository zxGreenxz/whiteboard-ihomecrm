-- Thời điểm giao dịch trên bill MB được đọc ngay trên thiết bị của chủ công ty.
-- Không tạo payment, phiếu hoặc bút toán. Luôn dùng lại đường xác nhận có khoá của sổ.
-- Khi phát hành chỉ có một công ty đã cấu hình, chính chủ đang dùng MB
-- và đã yêu cầu nâng cấp. Không kế thừa nếu phạm vi thay đổi. Mọi công ty
-- tạo cấu hình sau đó phải bật riêng. Chạy lại không thay đổi lựa chọn cũ.
DO $rollout$
BEGIN
  LOCK TABLE app_private.bank_settings IN ACCESS EXCLUSIVE MODE;
  IF (SELECT count(*) FROM app_private.bank_settings)=1 AND EXISTS (
    SELECT FROM app_private.bank_settings s JOIN app_private.bank_receivers r
      ON r.organization_id=s.organization_id AND r.bank_code='MB' AND r.valid @> now()
    WHERE s.enabled AND s.confirm_enabled AND s.ai_enabled AND s.ai_actor_id=s.updated_by
      AND app_private.bank_rec_ai_owner_v1(s.organization_id,s.ai_actor_id)
  ) THEN
    ALTER TABLE app_private.bank_settings ADD COLUMN IF NOT EXISTS auto_bill boolean NOT NULL DEFAULT true;
  ELSE
    ALTER TABLE app_private.bank_settings ADD COLUMN IF NOT EXISTS auto_bill boolean NOT NULL DEFAULT false;
  END IF;
  ALTER TABLE app_private.bank_settings ALTER COLUMN auto_bill SET DEFAULT false;
END
$rollout$;

CREATE OR REPLACE FUNCTION public.bank_rec_settings_v1(o uuid,q uuid,x jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE
  actor uuid:=auth.uid(); s app_private.bank_settings; owner_ok boolean; again boolean:=false;
  h bytea:=sha256(convert_to(x::text,'UTF8')); old_request app_private.bank_audit;
BEGIN
  IF actor IS NULL OR o IS NULL THEN RAISE insufficient_privilege; END IF;
  IF (q IS NULL)<>(x IS NULL) THEN RAISE invalid_parameter_value; END IF;
  IF q IS NOT NULL THEN
    IF x ? 'autoBill' AND jsonb_typeof(x->'autoBill') IS DISTINCT FROM 'boolean' THEN RAISE invalid_parameter_value; END IF;
    PERFORM app_private.bank_rec_input_v1(x-'autoBill','{rev}','{enabled,confirmEnabled,aiEnabled,days,maxDelta,dailyLimit,visionModel,rankModel,retentionDays}');
    IF app_private.bank_rec_member_v1(o) IS NULL AND public.is_super_admin() IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
    IF app_private.lock_org_for_decision_v1(o) IS NULL THEN RAISE insufficient_privilege; END IF;
  END IF;
  owner_ok:=app_private.bank_rec_owner_v1(o);
  IF q IS NULL THEN
    IF app_private.bank_rec_member_v1(o) IS NULL THEN RAISE insufficient_privilege; END IF;
  ELSIF owner_ok IS NOT TRUE AND (public.is_super_admin() IS NOT TRUE OR x-'rev'<>'{"enabled":false}') THEN
    RAISE insufficient_privilege;
  END IF;
  SELECT * INTO s FROM app_private.bank_settings WHERE organization_id=o;
  -- Người thu chỉ cần biết có nên mở khối dò. Quyền ghép lấy từ từng dòng detail.
  IF q IS NULL AND owner_ok IS NOT TRUE AND public.is_super_admin() IS NOT TRUE THEN
    RETURN jsonb_build_object('ok',true,'data',jsonb_build_object('enabled',coalesce(s.enabled,false),'aiEnabled',coalesce(s.ai_enabled,false)));
  END IF;
  IF q IS NOT NULL THEN
    SELECT * INTO old_request FROM app_private.bank_audit WHERE organization_id=o AND action='settings' AND request_id=q;
    again:=FOUND;
    IF again THEN
      IF old_request.actor_id IS DISTINCT FROM actor OR old_request.input_hash IS DISTINCT FROM h THEN RAISE SQLSTATE 'PT409'; END IF;
    ELSE
      IF coalesce(s.rev,0)<>(x->>'rev')::bigint THEN RAISE SQLSTATE 'PT409'; END IF;
      IF x ?| ARRAY['visionModel','rankModel'] THEN RAISE invalid_parameter_value; END IF;
      -- Chỉ kế thừa cấu hình đang chạy khi nâng cấp. Bật lại AI/ghép không tự bật tính năng.
      s.auto_bill:=coalesce((x->>'autoBill')::boolean,s.auto_bill,false);
      s.enabled:=coalesce((x->>'enabled')::boolean,s.enabled,false);
      IF NOT s.enabled AND ((x->>'confirmEnabled')::boolean OR (x->>'aiEnabled')::boolean) THEN RAISE invalid_parameter_value; END IF;
      s.ai_enabled:=s.enabled AND coalesce((x->>'aiEnabled')::boolean,s.ai_enabled,false);
      IF NOT (s.ai_enabled AND coalesce((x->>'confirmEnabled')::boolean,s.confirm_enabled,false)) THEN
        IF (x->>'autoBill')::boolean THEN RAISE invalid_parameter_value; END IF;
        s.auto_bill:=false;
      END IF;
      s.daily_limit:=coalesce((x->>'dailyLimit')::integer,nullif(s.daily_limit,0),30);
      IF s.ai_enabled AND s.daily_limit<=0 THEN RAISE invalid_parameter_value; END IF;
      INSERT INTO app_private.bank_settings(organization_id,enabled,confirm_enabled,days,max_delta,daily_limit,retention_days,rev,updated_by,ai_enabled,ai_actor_id,vision_model,rank_model,auto_bill)
      VALUES (o,s.enabled,s.enabled AND coalesce((x->>'confirmEnabled')::boolean,s.confirm_enabled,false),
        coalesce((x->>'days')::int,s.days,1),coalesce((x->>'maxDelta')::int,s.max_delta,0),
        s.daily_limit,coalesce((x->>'retentionDays')::int,s.retention_days,90),
        coalesce(s.rev,0)+1,actor,s.ai_enabled,CASE WHEN s.ai_enabled THEN actor END,'cx/gpt-6-luna','cx/gpt-6-luna',s.auto_bill)
      ON CONFLICT (organization_id) DO UPDATE SET enabled=excluded.enabled,confirm_enabled=excluded.confirm_enabled,
        auto_bill=excluded.auto_bill,ai_enabled=excluded.ai_enabled,ai_actor_id=excluded.ai_actor_id,
        vision_model=excluded.vision_model,rank_model=excluded.rank_model,days=excluded.days,max_delta=excluded.max_delta,daily_limit=excluded.daily_limit,
        retention_days=excluded.retention_days,rev=excluded.rev,updated_at=clock_timestamp(),updated_by=actor
      RETURNING * INTO s;
      UPDATE app_private.bank_ai_jobs SET state='obsolete' WHERE organization_id=o AND state='queued';
      INSERT INTO app_private.bank_audit(organization_id,actor_id,action,target_id,request_id,input_hash,before_rev,after_rev)
      VALUES (o,actor,'settings',o,q,h,s.rev-1,s.rev);
    END IF;
  END IF;
  RETURN jsonb_build_object('ok',true,'data',jsonb_build_object(
    'canManage',owner_ok IS TRUE,'enabled',coalesce(s.enabled,false),'confirmEnabled',coalesce(s.confirm_enabled,false),'aiEnabled',coalesce(s.ai_enabled,false),
    'autoBill',coalesce(s.enabled AND s.confirm_enabled AND s.ai_enabled AND s.auto_bill,false),
    'days',coalesce(s.days,1),'maxDelta',coalesce(s.max_delta,0),'rev',coalesce(s.rev,0),'replayed',again)
    || CASE WHEN owner_ok THEN jsonb_build_object('dailyLimit',coalesce(s.daily_limit,0),'retentionDays',coalesce(s.retention_days,90),
      'visionModel',s.vision_model,'rankModel',s.rank_model) ELSE '{}'::jsonb END);
END
$fn$;


-- Mỗi nhóm chứa TẤT CẢ phiếu cùng sổ, ngày và số tiền. Nếu có phiếu chưa rõ,
-- thiếu quyền, dùng lại ảnh hoặc từng gỡ ghép, không được thu nhỏ nhóm để chọn.
-- Chỉ dùng dưới bank_rec_bill_v1. Máy khách không quyết định nhóm hay định danh báo có.
CREATE OR REPLACE FUNCTION app_private.bank_rec_bill_groups_v1(o uuid,anchor uuid,settings_rev bigint)
RETURNS TABLE(priority boolean, first_id uuid, bill_day date, version text, items jsonb, credits jsonb)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,pg_temp SET timezone='UTC' AS $fn$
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
  ), rights AS MATERIALIZED (
    SELECT k.book,k.building,app_private.bank_rec_access_v1(o,k.building,k.book,'confirm') AS allowed
    FROM (SELECT DISTINCT r.book,r.building FROM receipts r) k
  ), eligible AS MATERIALIZED (
    SELECT r.* FROM receipts r JOIN public.income_expenses v ON v.organization_id=o AND v.id=r.id
    JOIN rights p ON p.book=r.book AND p.building=r.building AND p.allowed
    WHERE r.id IN (SELECT id FROM visible) AND r.eligibility='eligible' AND r.kind IN ('TK','TT')
      AND v.approval_status='APPROVED' AND v.posting_status='POSTED' AND v.voucher_date=r.day
      AND v.contract_id IS NOT NULL AND v.total_amount=r.amount AND r.snapshot->>'image' IS NOT NULL
      AND NOT EXISTS (SELECT FROM app_private.bank_links l WHERE l.organization_id=o AND l.voucher_id=r.id)
      AND app_private.ie_supplement_can_read_v1(r.id)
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
    FROM objects i WHERE app_private.can_read_storage_object_v1(i.bucket_id,i.name)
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
      jsonb_agg(jsonb_build_object('id',r.id,'bucket',p.bucket_id,'path',p.name) ORDER BY r.id) AS items,
      jsonb_agg(jsonb_build_array(r.snapshot,p.proof_id,p.object_version,p.etag) ORDER BY r.id) AS revisions
    FROM receipts r LEFT JOIN single_proof p ON p.id=r.id
    GROUP BY r.book,r.day,r.amount
    HAVING count(*) BETWEEN 1 AND 5 AND count(*)=count(p.id)
  )
  SELECT t.first_pass,g.first_id,g.day,
    encode(sha256(convert_to(jsonb_build_array('bill-v1',o,auth.uid(),settings_rev,g.revisions,t.credits)::text,'UTF8')),'hex'),
    g.items,t.credits
  FROM grouped g JOIN incoming t USING (book,day,amount)
  WHERE jsonb_array_length(t.credits)>=jsonb_array_length(g.items)
    AND (anchor IS NULL OR g.first_id=anchor)
$fn$;


-- Đối chiếu lại với nguồn có giờ ngân hàng và tên trên đúng hợp đồng. Khi nguồn
-- che số tài khoản, đuôi phải duy nhất và cần thêm tên. Không lưu chữ OCR.
CREATE OR REPLACE FUNCTION app_private.bank_rec_bill_fits_v1(o uuid,vid uuid,tid uuid,bill jsonb)
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $fn$
  SELECT EXISTS (
    SELECT FROM app_private.bank_transactions t
    JOIN app_private.bank_receivers r ON r.organization_id=t.organization_id AND r.id=t.receiver_id
    JOIN public.accounts a ON a.organization_id=o AND a.id=t.account_id
    JOIN public.income_expenses v ON v.organization_id=o AND v.id=vid AND v.account_id=t.account_id
    JOIN public.contracts h ON h.organization_id=o AND h.id=v.contract_id AND h.room_id=v.room_id AND h.deleted_at IS NULL
    JOIN public.rooms rm ON rm.organization_id=o AND rm.id=h.room_id AND rm.deleted_at IS NULL AND rm.building_id=v.building_id
    JOIN public.contract_customers cc ON cc.organization_id=o AND cc.contract_id=h.id
    JOIN public.customers c ON c.id=cc.customer_id AND c.organization_id=o AND c.deleted_at IS NULL
    WHERE t.organization_id=o AND t.id=tid AND t.amount=v.total_amount AND t.direction='in'
      AND t.state='active' AND t.dup_state='single' AND t.time_basis='bank' AND t.bank_at IS NOT NULL
      AND r.bank_code='MB' AND bill->>'bank'='MB' AND bill->>'status'='success'
      AND bill->>'amount'=trunc(t.amount)::text AND t.effective_day=v.voucher_date
      AND to_char(t.bank_at AT TIME ZONE 'Asia/Ho_Chi_Minh','YYYY-MM-DD"T"HH24:MI')=left(bill->>'at',16)
      AND (t.precision_code='minute' OR (t.precision_code='second' AND
        to_char(t.bank_at AT TIME ZONE 'Asia/Ho_Chi_Minh','YYYY-MM-DD"T"HH24:MI:SS')=bill->>'at'))
      AND app_private.bank_rec_tail_v1(r.tail4,bill->>'tail')
      AND (r.account_tag IS NULL OR encode(r.account_tag,'hex')=bill->>'accountTag')
      -- Tin có thể hiện 4 số trong khi sổ chỉ có 3. So trực tiếp với tin
      -- đã dựng snapshot, không kết luận từ hai phép so đuôi qua trung gian.
      AND EXISTS (
        SELECT FROM app_private.bank_rec_tx_v1(o,ARRAY[t.account_id],ARRAY[t.id]) snap
        JOIN app_private.bank_transaction_events e ON e.tx_id=snap.id AND e.event_id=(snap.snapshot->>'event')::uuid
        WHERE snap.id=t.id AND e.state='done'
          AND (e.tail4 IS NULL OR app_private.bank_rec_tail_v1(e.tail4,bill->>'tail'))
          AND (e.account_tag IS NULL OR encode(e.account_tag,'hex')=bill->>'accountTag')
      )
      AND (t.room_code IS NULL OR t.room_code=regexp_replace(upper(trim(rm.name)),'^P([0-9]{2,3})$','\1'))
      AND (nullif(btrim(a.account_number),'') IS NULL OR
        encode(sha256(convert_to('MB:'||regexp_replace(a.account_number,'[ .-]','','g'),'UTF8')),'hex')=bill->>'accountTag')
      AND NOT EXISTS (SELECT FROM app_private.bank_receivers z WHERE z.organization_id=o AND z.id<>r.id
        AND z.bank_code='MB' AND z.valid @> t.bank_at AND app_private.bank_rec_tail_v1(z.tail4,bill->>'tail'))
      AND encode(sha256(convert_to(app_private.bank_rec_name_v1(c.full_name),'UTF8')),'hex')=bill->>'payerTag'
      AND (t.payer_name IS NULL OR app_private.bank_rec_name_v1(t.payer_name)=app_private.bank_rec_name_v1(c.full_name))
  )
$fn$;

CREATE OR REPLACE FUNCTION app_private.bank_rec_bill_v1(o uuid,x jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET timezone='UTC' AS $fn$
DECLARE
  actor uuid:=auth.uid(); s app_private.bank_settings; anchor uuid; g record; head record;
  rows_json jsonb; claim jsonb; credit jsonb; matched jsonb; candidate jsonb; answer jsonb; per_item uuid;
  picked uuid[]:='{}'; receipts uuid[]; groups_in uuid[]; i integer; tid uuid; vid uuid;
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
  FOR i IN 1..cardinality(receipts) LOOP
    vid:=receipts[i]; claim:=x->'bills'->(i-1);
    PERFORM app_private.bank_rec_input_v1(claim,'{voucherId,bank,status,amount,at,tail,payerTag,accountTag,photo}','{}');
    IF claim->>'voucherId' IS DISTINCT FROM vid::text OR claim->>'tail' !~ '^[0-9]{4}$'
      OR claim->>'at' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9])?$'
      OR claim->>'accountTag' !~ '^[a-f0-9]{64}$' OR claim->>'payerTag' !~ '^[a-f0-9]{64}$'
      OR claim->>'photo' !~ '^[a-f0-9]{64}$' THEN RAISE invalid_parameter_value;
    END IF;
    -- Phải có đúng một tin cho từng bill, không lấy tin đầu danh sách.
    SELECT CASE WHEN count(*)=1 THEN (array_agg(c))[1] END INTO credit
      FROM jsonb_array_elements(g.credits) c
      WHERE to_char((c->>'at')::timestamptz AT TIME ZONE 'Asia/Ho_Chi_Minh','YYYY-MM-DD"T"HH24:MI')=left(claim->>'at',16);
    tid:=(credit->>'id')::uuid;
    IF tid IS NULL OR tid=ANY(picked)
      OR (SELECT count(*) FROM jsonb_array_elements(x->'bills') b WHERE b->>'photo'=claim->>'photo')<>1
      OR EXISTS (SELECT FROM app_private.bank_audit a WHERE a.organization_id=o AND a.action='auto_bill'
        AND a.meta->>'photo'=claim->>'photo')
      OR app_private.bank_rec_bill_fits_v1(o,vid,tid,claim) IS NOT TRUE THEN
      RETURN jsonb_build_object('ok',true,'data',jsonb_build_object('state','review'));
    END IF;
    picked:=array_append(picked,tid);
  END LOOP;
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

ALTER FUNCTION app_private.bank_rec_bill_groups_v1(uuid,uuid,bigint) OWNER TO postgres;
ALTER FUNCTION app_private.bank_rec_bill_fits_v1(uuid,uuid,uuid,jsonb) OWNER TO postgres;
ALTER FUNCTION app_private.bank_rec_bill_v1(uuid,jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION app_private.bank_rec_bill_groups_v1(uuid,uuid,bigint) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION app_private.bank_rec_bill_fits_v1(uuid,uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION app_private.bank_rec_bill_v1(uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION app_private.bank_rec_bill_v1(uuid,jsonb) TO authenticated;

CREATE OR REPLACE FUNCTION app_private.bank_rec_detail_core_v1(o uuid,x jsonb,ids uuid[],books uuid[],own_batch boolean)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE
  s app_private.bank_settings; lines jsonb;
  m jsonb; d integer; spread numeric; line record; comparison jsonb;
BEGIN
  IF auth.uid() IS NULL THEN RAISE insufficient_privilege; END IF;
  s:=app_private.bank_rec_enabled_v1(o);
  IF x ? 'voucherId' THEN
    PERFORM app_private.bank_rec_input_v1(x,'{voucherId}','{days,delta}');
  ELSE
    PERFORM app_private.bank_rec_input_v1(x,'{collectionId,invoiceId}','{}');
    IF own_batch IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
  END IF;
  d:=coalesce((x->>'days')::integer,s.days); spread:=coalesce((x->>'delta')::numeric,s.max_delta);
  lines:='[]';
  FOR line IN
    WITH selected AS MATERIALIZED (
      SELECT ie.id,ie.account_id,ie.building_id,t.id AS tender,t.line_index,t.payment_method::text AS method
      FROM public.income_expenses ie LEFT JOIN public.invoice_payment_tenders t ON t.voucher_id=ie.id AND t.organization_id=o
      WHERE ie.organization_id=o AND ie.type='INCOME' AND ie.deleted_at IS NULL AND ie.id=ANY(ids)
        AND ie.account_id=ANY(books) AND ie.id IN (SELECT app_private.bank_rec_visible_v1(o,ids,false))
        AND (ie.id=(x->>'voucherId')::uuid OR (ie.payment_collection_id=(x->>'collectionId')::uuid
          AND ie.invoice_id=(x->>'invoiceId')::uuid AND t.collection_id=ie.payment_collection_id AND t.payment_method::text IN ('TK','TT')))
    ), pairs AS MATERIALIZED (
      SELECT p.*,app_private.bank_rec_access_v1(o,p.building_id,p.account_id,'view') AS full_view
      FROM (SELECT DISTINCT building_id,account_id FROM selected) p
    ), rights AS MATERIALIZED (
      SELECT p.*,p.full_view AND s.confirm_enabled
        AND app_private.bank_rec_can_v1(o,'bank_reconcile.confirm',p.building_id,p.account_id) AS can_act
      FROM pairs p
    ), methods AS MATERIALIZED (
      SELECT k.*,own_batch AND NOT x ? 'voucherId' AND
        app_private.bank_rec_access_v1(o,k.building_id,k.account_id,k.method) AS can_collect
      FROM (SELECT DISTINCT building_id,account_id,method FROM selected JOIN pairs USING(building_id,account_id)
        WHERE NOT full_view) k
    ), authorized AS MATERIALIZED (
      SELECT v.*,p.full_view,p.can_act,p.full_view OR k.can_collect AS allowed
      FROM selected v JOIN rights p USING(building_id,account_id)
      LEFT JOIN methods k USING(building_id,account_id,method)
    ), batches AS MATERIALIZED (
      SELECT full_view,array_agg(id) AS vouchers FROM authorized WHERE allowed GROUP BY full_view
    ), matches AS MATERIALIZED (
      SELECT r.* FROM batches b CROSS JOIN LATERAL app_private.bank_rec_match_v1(o,
        CASE WHEN b.full_view THEN 'voucher' ELSE 'collector' END,b.vouchers,NULL,d,CASE WHEN b.full_view THEN spread ELSE 0 END,
        (SELECT jsonb_object_agg(account_id::text||building_id::text,full_view) FROM pairs)) r
    )
    SELECT v.*,r.match FROM authorized v LEFT JOIN matches r ON r.subject_id=v.id ORDER BY v.line_index,v.id
  LOOP
    IF line.allowed IS NOT TRUE OR line.match IS NULL THEN RAISE insufficient_privilege; END IF;
    m:=CASE WHEN line.full_view THEN line.match ELSE app_private.bank_rec_redact_v1(line.match) END;
    -- Chỉ trả nguồn ghép nếu người này đã thấy chính liên kết đó.
    IF line.full_view AND m->>'state'='linked' AND m#>>'{link,id}' IS NOT NULL AND m#>>'{link,forgotten}'='false' THEN
      SELECT jsonb_build_object('day',t.effective_day,'slip',a.meta->>'billClock',
        'bank',to_char(t.bank_at AT TIME ZONE 'Asia/Ho_Chi_Minh',
          CASE WHEN t.precision_code='second' THEN 'HH24:MI:SS' ELSE 'HH24:MI' END))
      INTO comparison FROM app_private.bank_audit a
      JOIN app_private.bank_transactions t ON t.organization_id=o AND t.id=(m#>>'{link,txId}')::uuid
      WHERE a.organization_id=o AND a.action='auto_bill' AND a.target_id=(m#>>'{link,id}')::uuid
        AND a.meta->>'billClock' IS NOT NULL AND t.bank_at IS NOT NULL;
      IF FOUND THEN m:=jsonb_set(m,'{byBillTime}',comparison); END IF;
    END IF;
    -- Chỉ trả nhóm và phiên bản từng tin cho G có quyền cả sổ.
    IF x ? 'voucherId' AND line.can_act AND jsonb_array_length(m->'candidates')>0
      AND EXISTS (SELECT FROM app_private.bank_rec_buildings_v1(o,line.account_id))
      AND NOT EXISTS (SELECT FROM app_private.bank_rec_buildings_v1(o,line.account_id) b
        WHERE app_private.bank_rec_access_v1(o,b,line.account_id,'confirm') IS NOT TRUE) THEN
      SELECT jsonb_set(m,'{candidates}',jsonb_agg(e.item||jsonb_build_object(
        'groupId',t.group_id,'members',(SELECT jsonb_agg(jsonb_build_object(
          'txId',u.id,'rev',u.rev,'dupState',u.dup_state,'at',u.effective_at) ORDER BY u.id)
          FROM app_private.bank_transactions u WHERE u.organization_id=o AND u.account_id=line.account_id
            AND u.group_id=t.group_id AND u.state='active')) ORDER BY e.pos)) INTO m
      FROM jsonb_array_elements(m->'candidates') WITH ORDINALITY e(item,pos)
      JOIN app_private.bank_transactions t ON t.organization_id=o AND t.account_id=line.account_id AND t.id=(e.item->>'txId')::uuid;
    END IF;
    lines:=lines||(CASE WHEN line.full_view THEN jsonb_build_object('voucherId',line.id,'tenderId',line.tender) ELSE '{}'::jsonb END
      || CASE WHEN x ? 'voucherId' AND line.full_view THEN jsonb_build_object(
        'defaults',jsonb_build_object('days',s.days,'delta',s.max_delta)) ELSE '{}'::jsonb END
      || jsonb_build_object('match',m,'proofIds','[]'::jsonb,
        'canConfirm',line.can_act AND EXISTS (SELECT FROM jsonb_array_elements(m->'candidates') e WHERE (e->>'selectable')::boolean),
        'canUnlink',line.can_act AND m#>>'{link,id}' IS NOT NULL,'canForget',line.can_act AND m#>>'{link,forgotten}'='false'));
  END LOOP;
  IF lines='[]' THEN RAISE insufficient_privilege; END IF;
  RETURN jsonb_build_object('ok',true,'data',jsonb_build_object('lines',lines));
END
$fn$;

CREATE OR REPLACE FUNCTION public.bank_rec_ai_v1(o uuid,x jsonb)
RETURNS jsonb LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,public
BEGIN ATOMIC
  SELECT (CASE WHEN x->>'kind' IN ('bill_queue','bill_confirm') THEN app_private.bank_rec_bill_v1(o,x)
    WHEN x->>'kind'='read' THEN app_private.bank_rec_ai_read_v1(o,x,
    app_private.bank_rec_detail_core_v1(o,x->'target',
      ARRAY(SELECT v.id FROM public.income_expenses v WHERE v.organization_id=o AND v.id::text=x#>>'{target,voucherId}'),
      ARRAY(SELECT a.id FROM public.accounts a WHERE a.organization_id=o),false),
    ARRAY(SELECT v.id FROM public.income_expenses v WHERE v.organization_id=o AND v.deleted_at IS NULL))
    ELSE app_private.bank_rec_ai_scope_v1(o,x) END);
END;
