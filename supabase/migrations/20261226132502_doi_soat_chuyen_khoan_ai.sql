-- Bước 9. Kết quả AI tách khỏi bộ dò và các lệnh ghi tiền.
ALTER TABLE app_private.bank_settings ADD COLUMN IF NOT EXISTS ai_failures integer NOT NULL DEFAULT 0;
ALTER TABLE app_private.bank_settings ADD COLUMN IF NOT EXISTS ai_pause_until timestamptz;

CREATE TABLE IF NOT EXISTS app_private.bank_receipt_facts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id),
  content_hash bytea NOT NULL CHECK (octet_length(content_hash)=32),
  model text NOT NULL, prompt_rev text NOT NULL DEFAULT '1',
  mask_rev text NOT NULL DEFAULT 'user-1', masked_by uuid NOT NULL,
  state text NOT NULL CHECK (state IN ('reading','ready','failed','unknown')),
  facts jsonb, expires_at timestamptz NOT NULL,
  CHECK ((state='ready')=(facts IS NOT NULL)),
  UNIQUE (organization_id,id), UNIQUE (organization_id,content_hash,model,prompt_rev,mask_rev)
);
CREATE TABLE IF NOT EXISTS app_private.bank_receipt_images (
  organization_id uuid NOT NULL REFERENCES public.organizations(id),
  parent_id uuid NOT NULL, object_id uuid NOT NULL, object_version text NOT NULL,
  fact_id uuid NOT NULL, origin text NOT NULL CHECK (origin IN ('voucher','supplement','payment','collection')),
  proof_id text NOT NULL CHECK (proof_id ~ '^[0-9a-f]{64}$'),
  PRIMARY KEY (organization_id,parent_id,object_id,object_version),
  FOREIGN KEY (organization_id,fact_id) REFERENCES app_private.bank_receipt_facts(organization_id,id)
);
CREATE INDEX IF NOT EXISTS bank_receipt_fact_usage ON app_private.bank_receipt_images(organization_id,fact_id);

-- Ảnh chỉ ở bộ nhớ của trình duyệt và Edge. Không lưu URL, byte, lệnh, tin hay phản hồi thô.
CREATE TABLE IF NOT EXISTS app_private.bank_ai_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id),
  kind text NOT NULL CHECK (kind IN ('draft','receipt','rank')),
  subject_id uuid NOT NULL, actor_id uuid NOT NULL,
  input_hash bytea NOT NULL CHECK (octet_length(input_hash)=32),
  settings_rev bigint NOT NULL, auth_rev bigint NOT NULL, context jsonb NOT NULL, result jsonb,
  state text NOT NULL CHECK (state IN ('queued','running','done','failed','unknown','obsolete')),
  usage_id uuid UNIQUE, lease uuid UNIQUE, lease_until timestamptz, checked_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL, fact_id uuid, content_hash bytea,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (organization_id,fact_id) REFERENCES app_private.bank_receipt_facts(organization_id,id),
  CHECK ((lease IS NULL)=(lease_until IS NULL)), CHECK (content_hash IS NULL OR octet_length(content_hash)=32)
);
CREATE UNIQUE INDEX IF NOT EXISTS bank_ai_input ON app_private.bank_ai_jobs(organization_id,kind,input_hash)
  WHERE state<>'obsolete';
CREATE INDEX IF NOT EXISTS bank_ai_subject ON app_private.bank_ai_jobs(organization_id,subject_id);
CREATE INDEX IF NOT EXISTS bank_ai_expire ON app_private.bank_ai_jobs(expires_at);

DO $isolate$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['bank_receipt_facts','bank_receipt_images','bank_ai_jobs'] LOOP
    EXECUTE format('ALTER TABLE app_private.%I ENABLE ROW LEVEL SECURITY',t);
    EXECUTE format('REVOKE ALL ON app_private.%I FROM PUBLIC,anon,authenticated,service_role',t);
    EXECUTE format('CREATE OR REPLACE TRIGGER a00_bank_guard BEFORE INSERT OR UPDATE ON app_private.%I
      FOR EACH ROW EXECUTE FUNCTION app_private.bank_rec_guard_v1()',t);
    EXECUTE format('CREATE OR REPLACE TRIGGER autofill_org_strict BEFORE INSERT OR UPDATE ON app_private.%I
      FOR EACH ROW EXECUTE FUNCTION app_private.autofill_org_strict()',t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON app_private.%I',t||'_hide_sandbox_admin',t);
    EXECUTE format('CREATE POLICY %I ON app_private.%I AS RESTRICTIVE FOR ALL TO authenticated
      USING (NOT coalesce(public.is_super_admin() AND organization_id=ANY(public.sandbox_org_ids()),false))',
      t||'_hide_sandbox_admin',t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON app_private.%I',t||'_hide_demo_admin',t);
    EXECUTE format('CREATE POLICY %I ON app_private.%I AS RESTRICTIVE FOR ALL TO authenticated
      USING (NOT coalesce((public.is_admin() OR public.is_super_admin()) AND organization_id IN
        (SELECT id FROM public.organizations WHERE is_demo),false))',t||'_hide_demo_admin',t);
  END LOOP;
END
$isolate$;

CREATE OR REPLACE FUNCTION public.bank_rec_settings_v1(o uuid,q uuid,x jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE
  actor uuid:=auth.uid(); s app_private.bank_settings; owner_ok boolean; again boolean:=false;
  h bytea:=sha256(convert_to(x::text,'UTF8')); old_request app_private.bank_audit;
BEGIN
  IF actor IS NULL OR o IS NULL THEN RAISE insufficient_privilege; END IF;
  IF (q IS NULL)<>(x IS NULL) THEN RAISE invalid_parameter_value; END IF;
  IF q IS NOT NULL THEN
    PERFORM app_private.bank_rec_input_v1(x,'{rev}','{enabled,confirmEnabled,aiEnabled,days,maxDelta,dailyLimit,visionModel,rankModel,retentionDays}');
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
      s.enabled:=coalesce((x->>'enabled')::boolean,s.enabled,false);
      IF NOT s.enabled AND ((x->>'confirmEnabled')::boolean OR (x->>'aiEnabled')::boolean) THEN RAISE invalid_parameter_value; END IF;
      s.ai_enabled:=s.enabled AND coalesce((x->>'aiEnabled')::boolean,s.ai_enabled,false);
      s.daily_limit:=coalesce((x->>'dailyLimit')::integer,nullif(s.daily_limit,0),30);
      IF s.ai_enabled AND s.daily_limit<=0 THEN RAISE invalid_parameter_value; END IF;
      INSERT INTO app_private.bank_settings(organization_id,enabled,confirm_enabled,days,max_delta,daily_limit,retention_days,rev,updated_by,ai_enabled,ai_actor_id,vision_model,rank_model)
      VALUES (o,s.enabled,s.enabled AND coalesce((x->>'confirmEnabled')::boolean,s.confirm_enabled,false),
        coalesce((x->>'days')::int,s.days,1),coalesce((x->>'maxDelta')::int,s.max_delta,0),
        s.daily_limit,coalesce((x->>'retentionDays')::int,s.retention_days,90),
        coalesce(s.rev,0)+1,actor,s.ai_enabled,CASE WHEN s.ai_enabled THEN actor END,'cx/gpt-6-luna','cx/gpt-6-luna')
      ON CONFLICT (organization_id) DO UPDATE SET enabled=excluded.enabled,confirm_enabled=excluded.confirm_enabled,
        ai_enabled=excluded.ai_enabled,ai_actor_id=excluded.ai_actor_id,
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
    'days',coalesce(s.days,1),'maxDelta',coalesce(s.max_delta,0),'rev',coalesce(s.rev,0),'replayed',again)
    || CASE WHEN owner_ok THEN jsonb_build_object('dailyLimit',coalesce(s.daily_limit,0),'retentionDays',coalesce(s.retention_days,90),
      'visionModel',s.vision_model,'rankModel',s.rank_model) ELSE '{}'::jsonb END);
END
$fn$;

CREATE OR REPLACE FUNCTION app_private.bank_rec_ai_owner_v1(o uuid,actor uuid)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $fn$
  SELECT app_private.ie_actor_is_company_owner_v1(o,actor) AND EXISTS (
    SELECT FROM public.organization_memberships m JOIN public.organizations g ON g.id=m.organization_id
    JOIN public.role_bindings rb ON rb.membership_id=m.id AND rb.organization_id=o
    JOIN public.organization_roles r ON r.id=rb.role_id AND r.organization_id=o
    WHERE m.user_id=actor AND m.organization_id=o AND m.status='ACTIVE' AND g.status='ACTIVE'
      AND coalesce(m.valid_from,'-infinity')<=now() AND (m.valid_to IS NULL OR m.valid_to>now())
      AND r.status='ACTIVE' AND r.system_key='TENANT_OWNER' AND coalesce(rb.valid_from,'-infinity')<=now()
      AND (rb.valid_to IS NULL OR rb.valid_to>now()))
$fn$;

-- Xác định theo cha và phiên bản đối tượng, tránh dựa trên thứ tự ảnh.
CREATE OR REPLACE FUNCTION app_private.bank_rec_ai_proofs_v1(o uuid,v uuid)
RETURNS TABLE(proof_id text,origin text,object_id uuid,object_version text)
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $fn$
  WITH parent AS (
    SELECT * FROM public.income_expenses WHERE id=v AND organization_id=o AND deleted_at IS NULL
  ), images AS (
    SELECT 'voucher' AS source,jsonb_array_elements_text(p.attachments) AS ref,NULL::uuid AS supplement FROM parent p
    UNION ALL SELECT 'supplement',jsonb_array_elements_text(s.attachments),s.id FROM parent p
      JOIN public.income_expense_supplements s ON s.organization_id=o AND s.income_expense_id=p.id
    UNION ALL SELECT 'payment',t.receipt_image_url,NULL FROM parent p
      JOIN public.payments t ON t.organization_id=o AND t.id=p.payment_id AND t.reversed_at IS NULL
    UNION ALL SELECT 'collection',c.receipt_image_url,NULL FROM parent p
      JOIN public.invoice_payment_collections c ON c.organization_id=o AND c.id=p.payment_collection_id AND c.reversed_at IS NULL
  )
  SELECT DISTINCT ON (i.ref) encode(sha256(convert_to(i.ref,'UTF8')),'hex'),i.source,s.id,
    encode(sha256(convert_to(jsonb_build_array(s.id,to_jsonb(s)->'updated_at',to_jsonb(s)->'version')::text,'UTF8')),'hex')
  FROM images i JOIN app_private.storage_object_links l ON l.organization_id=o
    AND l.bucket_id IN ('income-expense-attachments','payment-receipts')
    AND i.ref LIKE '%/'||l.bucket_id||'/%' AND split_part(i.ref,'/'||l.bucket_id||'/',2)=l.object_name
  JOIN storage.objects s ON s.bucket_id=l.bucket_id AND s.name=l.object_name
  WHERE s.archived_at IS NULL AND NOT coalesce(s.is_delete_marker,false)
    AND i.ref ~* '[.](png|jpe?g|webp)$' AND i.ref !~* 'xac-nhan-noi-bo-'
    AND app_private.can_read_storage_object_v1(l.bucket_id,l.object_name)
    AND (i.supplement IS NULL OR EXISTS (SELECT FROM app_private.ie_supplement_objects z
      WHERE z.supplement_id=i.supplement AND z.bucket_id=s.bucket_id AND z.object_name=s.name AND z.object_id=s.id))
  ORDER BY i.ref,i.source
$fn$;

-- Chỉ cảnh báo ảnh trùng khi còn xem được cả phiếu lẫn phiên bản ảnh kia.
CREATE OR REPLACE FUNCTION app_private.bank_rec_ai_reused_v1(o uuid,subject uuid,fact uuid,visible uuid[])
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $fn$
  SELECT EXISTS (
    SELECT FROM app_private.bank_receipt_images i
    CROSS JOIN LATERAL app_private.bank_rec_receipts_v1(o,NULL,'-infinity','infinity',ARRAY[i.parent_id]) r
    CROSS JOIN LATERAL app_private.bank_rec_ai_proofs_v1(o,i.parent_id) p
    WHERE i.organization_id=o AND i.fact_id=fact AND i.parent_id<>subject AND i.parent_id=ANY(visible)
      AND r.eligibility='eligible' AND app_private.bank_rec_access_v1(o,r.building,r.book,'view')
      AND p.object_id=i.object_id AND p.object_version=i.object_version AND p.proof_id=i.proof_id)
$fn$;

-- Dọn riêng, không phụ thuộc việc có tin ngân hàng hay không. Mất lease sau khi giữ suất = chưa rõ.
CREATE OR REPLACE FUNCTION app_private.bank_rec_ai_clean_v1()
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE t timestamptz:=clock_timestamp(); org uuid; failures integer;
BEGIN
  FOR org IN SELECT DISTINCT organization_id FROM app_private.bank_ai_jobs
    WHERE state='running' AND usage_id IS NOT NULL AND (lease_until<=t OR expires_at<=t) ORDER BY 1
  LOOP
    PERFORM app_private.lock_org_for_decision_v1(org);
    WITH lost AS (
      UPDATE app_private.bank_ai_jobs SET state='unknown'
        WHERE organization_id=org AND state='running' AND usage_id IS NOT NULL AND (lease_until<=t OR expires_at<=t)
        RETURNING usage_id,fact_id
    ), logged AS (
      UPDATE public.ai_usage_logs l SET status='error',error_detail='unknown'
        FROM lost j WHERE l.organization_id=org AND l.id=j.usage_id
    ), expired AS (
      UPDATE app_private.bank_receipt_facts f SET state='unknown'
        FROM lost j WHERE f.organization_id=org AND f.id=j.fact_id AND f.state='reading'
    )
    SELECT count(*) INTO failures FROM lost;
    IF failures>0 THEN
      UPDATE app_private.bank_settings SET
        ai_pause_until=CASE WHEN ai_failures+failures>=5 THEN clock_timestamp()+interval '10 minutes' ELSE ai_pause_until END,
        ai_failures=(ai_failures+failures)%5 WHERE organization_id=org;
    END IF;
  END LOOP;
  DELETE FROM app_private.bank_ai_jobs WHERE expires_at<=t AND (state<>'running' OR usage_id IS NULL);
  DELETE FROM app_private.bank_receipt_images i USING app_private.bank_receipt_facts f
    WHERE f.id=i.fact_id AND f.organization_id=i.organization_id AND f.expires_at<=t;
  DELETE FROM app_private.bank_receipt_facts f WHERE f.expires_at<=t AND NOT EXISTS (
    SELECT FROM app_private.bank_ai_jobs j WHERE j.organization_id=f.organization_id AND j.fact_id=f.id);
END
$fn$;

-- Chỉ so mã với định danh do bộ dò trả về cho người xem. Không đưa mã hoặc loại mã ra web.
CREATE OR REPLACE FUNCTION app_private.bank_rec_ai_evidence_v1(o uuid,m jsonb,f jsonb)
RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $fn$
  SELECT jsonb_build_object('facts',f-ARRAY['refCode','refType'],'refMatch',
    CASE WHEN count(DISTINCT t.id)=1 THEN min(t.id::text) END)
  FROM jsonb_array_elements(m->'candidates') c
  JOIN app_private.bank_transactions t ON t.organization_id=o AND t.id=(c->>'txId')::uuid AND t.state='active'
    AND upper(regexp_replace(t.ref_code,'[[:space:]]','','g'))=f->>'refCode'
$fn$;

-- detail, RLS, quyền trên ảnh và dữ kiện dùng cùng snapshot của SELECT. Không tạo vé.
CREATE OR REPLACE FUNCTION app_private.bank_rec_ai_read_v1(o uuid,x jsonb,answer jsonb,visible uuid[])
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE
  s app_private.bank_settings; subject uuid:=(x#>>'{target,voucherId}')::uuid;
  m jsonb:=answer#>'{data,lines,0,match}'; proofs jsonb;
BEGIN
  IF auth.uid() IS NULL OR app_private.bank_rec_member_v1(o) IS NULL THEN RAISE insufficient_privilege; END IF;
  IF x->>'kind' IS DISTINCT FROM 'read' OR x-ARRAY['kind','target']<>'{}' OR subject IS NULL
    OR octet_length(x::text)>2048 THEN RAISE invalid_parameter_value; END IF;
  s:=app_private.bank_rec_enabled_v1(o);
  IF s.ai_enabled IS NOT TRUE OR app_private.bank_rec_ai_owner_v1(o,s.ai_actor_id) IS NOT TRUE
    OR answer->>'ok' IS DISTINCT FROM 'true' OR answer#>>'{data,lines,0,voucherId}' IS DISTINCT FROM subject::text
    OR m IS NULL OR m->>'state'='not_applicable'
    OR NOT EXISTS (SELECT FROM app_private.bank_rec_receipts_v1(o,NULL,'-infinity','infinity',ARRAY[subject]) r
      WHERE r.eligibility='eligible' AND r.kind IN ('TK','TT')) THEN RAISE insufficient_privilege; END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object('proofId',p.proof_id,
    'reused',app_private.bank_rec_ai_reused_v1(o,subject,f.id,visible)) ||
    app_private.bank_rec_ai_evidence_v1(o,m,f.facts)), '[]') INTO proofs
  FROM app_private.bank_rec_ai_proofs_v1(o,subject) p
  LEFT JOIN app_private.bank_receipt_images i ON i.organization_id=o AND i.parent_id=subject
    AND i.object_id=p.object_id AND i.object_version=p.object_version AND i.proof_id=p.proof_id
  LEFT JOIN app_private.bank_receipt_facts f ON f.id=i.fact_id AND f.organization_id=o
    AND f.state='ready' AND f.expires_at>now() AND f.model=s.vision_model AND f.prompt_rev='1' AND f.mask_rev='user-1';
  RETURN jsonb_build_object('ok',true,'data',jsonb_build_object('state','done','proofs',proofs));
END
$fn$;

-- Chụp phiên bản trước khi dò. xmin và ctid chỉ so trong một RPC, không lưu hay trả ra web.
-- Gồm cả đối thủ mới, hàng bị xóa và quyền qua vai (DENY có thể không tăng authorization_version).
CREATE OR REPLACE FUNCTION app_private.bank_rec_ai_revision_v1(o uuid,x jsonb)
RETURNS bytea LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $fn$
  WITH scope AS MATERIALIZED (
    SELECT coalesce((x#>>'{target,accountId}')::uuid,
      (SELECT account_id FROM public.income_expenses WHERE organization_id=o AND id=(x#>>'{target,voucherId}')::uuid)) AS book
    WHERE auth.uid() IS NOT NULL AND app_private.bank_rec_member_v1(o) IS NOT NULL
  ), versions AS (
    SELECT v.tableoid,v.ctid,v.xmin FROM public.income_expenses v WHERE v.organization_id=o AND v.account_id=(SELECT book FROM scope)
    UNION ALL SELECT tableoid,ctid,xmin FROM public.payments WHERE organization_id=o AND id IN
      (SELECT payment_id FROM public.income_expenses WHERE organization_id=o AND account_id=(SELECT book FROM scope))
    UNION ALL SELECT tableoid,ctid,xmin FROM public.invoice_payment_tenders WHERE organization_id=o AND account_id=(SELECT book FROM scope)
    UNION ALL SELECT tableoid,ctid,xmin FROM public.invoices WHERE organization_id=o AND id=(x#>>'{target,invoiceId}')::uuid
    UNION ALL SELECT tableoid,ctid,xmin FROM app_private.bank_transactions WHERE organization_id=o AND account_id=(SELECT book FROM scope)
    UNION ALL SELECT tableoid,ctid,xmin FROM app_private.bank_links WHERE organization_id=o AND account_id=(SELECT book FROM scope)
    UNION ALL SELECT tableoid,ctid,xmin FROM app_private.bank_source_mappings WHERE organization_id=o
    UNION ALL SELECT tableoid,ctid,xmin FROM app_private.bank_receivers WHERE organization_id=o
    UNION ALL SELECT tableoid,ctid,xmin FROM app_private.bank_settings WHERE organization_id=o
    UNION ALL SELECT tableoid,ctid,xmin FROM public.organizations WHERE id=o
    UNION ALL SELECT tableoid,ctid,xmin FROM public.accounts WHERE organization_id=o AND id=(SELECT book FROM scope)
    UNION ALL SELECT tableoid,ctid,xmin FROM public.buildings WHERE organization_id=o
    UNION ALL SELECT tableoid,ctid,xmin FROM public.organization_memberships WHERE organization_id=o
    UNION ALL SELECT tableoid,ctid,xmin FROM public.role_permissions WHERE organization_id=o
    UNION ALL SELECT tableoid,ctid,xmin FROM public.role_bindings WHERE organization_id=o
    UNION ALL SELECT tableoid,ctid,xmin FROM public.organization_roles WHERE organization_id=o
    UNION ALL SELECT tableoid,ctid,xmin FROM public.role_binding_scopes WHERE organization_id=o
    UNION ALL SELECT tableoid,ctid,xmin FROM public.member_permission_overrides WHERE organization_id=o
    UNION ALL SELECT tableoid,ctid,xmin FROM public.member_override_scopes WHERE organization_id=o
    UNION ALL SELECT tableoid,ctid,xmin FROM public.authorization_scopes WHERE organization_id=o
    UNION ALL SELECT tableoid,ctid,xmin FROM public.staff_assignments WHERE organization_id=o
    UNION ALL SELECT tableoid,ctid,xmin FROM public.cashbook_possession_bindings WHERE organization_id=o
    UNION ALL SELECT tableoid,ctid,xmin FROM public.customers WHERE organization_id=o AND x->>'kind'='rank'
    UNION ALL SELECT tableoid,ctid,xmin FROM public.contract_customers WHERE organization_id=o AND x->>'kind'='rank'
    UNION ALL SELECT tableoid,ctid,xmin FROM public.contracts WHERE organization_id=o AND x->>'kind'='rank'
  )
  SELECT sha256(convert_to(string_agg(tableoid::text||':'||ctid::text||':'||xmin::text,',' ORDER BY tableoid,ctid),'UTF8'))
    FROM versions WHERE (SELECT book FROM scope) IS NOT NULL
$fn$;

-- Vỏ INVOKER gọi đúng đường đọc của người dùng. Không nhận ứng viên hay tên từ client.
CREATE OR REPLACE FUNCTION app_private.bank_rec_ai_core_v1(o uuid,x jsonb,stamp bytea,answer jsonb,parties uuid[],contracts uuid[],visible uuid[])
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET timezone='UTC' AS $fn$
DECLARE
  s app_private.bank_settings; actor uuid:=auth.uid(); k text:=x->>'kind'; target jsonb:=x->'target';
  m jsonb; subject uuid; payload jsonb:='{}'; h bytea; job app_private.bank_ai_jobs;
  revision bigint; info jsonb; candidates jsonb; proof jsonb; contract uuid; snap jsonb;
  t timestamptz; is_draft boolean:=target ? 'invoiceId'; incoming boolean:=target ? 'txId';
BEGIN
  IF actor IS NULL OR app_private.bank_rec_member_v1(o) IS NULL THEN RAISE insufficient_privilege; END IF;
  s:=app_private.bank_rec_enabled_v1(o);
  IF NOT s.ai_enabled OR app_private.bank_rec_ai_owner_v1(o,s.ai_actor_id) IS NOT TRUE
    OR answer->>'ok' IS DISTINCT FROM 'true' THEN RAISE insufficient_privilege; END IF;
  IF k IS NULL OR k NOT IN ('draft','receipt','rank') OR jsonb_typeof(target) IS DISTINCT FROM 'object'
    OR num_nonnulls(target->>'voucherId',target->>'invoiceId',target->>'txId')<>1
    OR x-ARRAY['kind','target','proofId','requestId']<>'{}'
    OR (k='draft' AND NOT is_draft) OR (k='receipt' AND NOT target ? 'voucherId')
    OR (k='receipt')<>(x ? 'proofId') OR (k IN ('receipt','draft'))<>(x ? 'requestId')
    OR (x ? 'requestId' AND (x->>'requestId')::uuid IS NULL) OR octet_length(x::text)>2048 THEN
    RAISE invalid_parameter_value;
  END IF;
  IF is_draft THEN
    subject:=(target->>'invoiceId')::uuid; m:=answer#>'{data,match}';
    SELECT i.contract_id INTO contract FROM public.invoices i WHERE i.id=subject AND i.organization_id=o;
    IF NOT FOUND OR m->>'state'='not_applicable' THEN RAISE insufficient_privilege; END IF;
  ELSIF incoming THEN
    subject:=(target->>'txId')::uuid;
    IF answer#>>'{data,rows,0,txId}' IS DISTINCT FROM subject::text THEN RAISE insufficient_privilege; END IF;
    m:=answer#>'{data,rows,0,match}';
  ELSE
    subject:=(target->>'voucherId')::uuid;
    IF answer#>>'{data,lines,0,voucherId}' IS DISTINCT FROM subject::text THEN RAISE insufficient_privilege; END IF;
    m:=answer#>'{data,lines,0,match}';
    SELECT r.snapshot INTO snap FROM app_private.bank_rec_receipts_v1(o,NULL,'-infinity','infinity',ARRAY[subject]) r
      WHERE r.eligibility='eligible' AND r.kind IN ('TK','TT');
    IF snap IS NULL OR m->>'state'='not_applicable' THEN RAISE insufficient_privilege; END IF;
    contract:=(snap->>'contract')::uuid;
    IF k='receipt' THEN
      SELECT jsonb_build_object('proofId',p.proof_id,'origin',p.origin,'objectId',p.object_id,
        'objectVersion',p.object_version) INTO proof FROM app_private.bank_rec_ai_proofs_v1(o,subject) p
      WHERE p.proof_id=x->>'proofId';
      IF proof IS NULL THEN RAISE insufficient_privilege; END IF;
      payload:=proof;
    END IF;
  END IF;
  IF m IS NULL THEN RAISE insufficient_privilege; END IF;
  IF k='rank' THEN
    IF m->>'state' IS DISTINCT FROM 'review' OR jsonb_array_length(m->'candidates') NOT BETWEEN 2 AND 5
      OR EXISTS (SELECT FROM jsonb_array_elements(m->'candidates') c WHERE c->>'used' IS DISTINCT FROM 'false'
        OR c->>'version' IS NULL OR c->>'txId' IS NULL
        OR (incoming AND NOT ((c->>'voucherId')::uuid=ANY(visible)))) THEN RAISE invalid_parameter_value; END IF;
    SELECT jsonb_agg(jsonb_build_object('code','c'||a.pos,'amount',c->>'amount','at',c->>'at',
      'delta',c->>'delta','payer',app_private.bank_rec_payer_v1(c->>'payerName'),'customer',linked.name)
      ORDER BY a.pos) INTO candidates
    FROM jsonb_array_elements(m->'candidates') WITH ORDINALITY a(c,pos)
    LEFT JOIN public.income_expenses v ON incoming AND v.organization_id=o AND v.id=(c->>'voucherId')::uuid
    LEFT JOIN LATERAL (
      SELECT app_private.bank_rec_name_v1(p.full_name) AS name
      FROM public.contract_customers cc JOIN public.customers p ON p.id=cc.customer_id AND p.organization_id=o
      WHERE cc.organization_id=o AND cc.id=ANY(parties) AND cc.contract_id=ANY(contracts)
        AND cc.contract_id=coalesce(v.contract_id,contract) AND cc.is_representative AND p.deleted_at IS NULL
      ORDER BY cc.id LIMIT 1
    ) linked ON true;
    payload:=jsonb_build_object('candidates',candidates);
  END IF;
  IF is_draft THEN
    payload:=payload||jsonb_build_object('accountId',target->>'accountId','method',target->>'method',
      'buildingId',(SELECT i.building_id FROM public.invoices i WHERE i.organization_id=o AND i.id=subject));
  ELSIF incoming THEN
    payload:=payload||jsonb_build_object('accountId',target->>'accountId');
  ELSE
    payload:=payload||jsonb_build_object('buildingId',snap->>'building','accountId',snap->>'book');
  END IF;
  -- Chỉ khóa khi sắp tạo/cập nhật vé. So lại trên snapshot sau khi chờ.
  revision:=app_private.lock_org_for_decision_v1(o);
  IF revision IS NULL OR app_private.bank_rec_member_v1(o) IS NULL THEN RAISE insufficient_privilege; END IF;
  s:=app_private.bank_rec_enabled_v1(o);
  IF s.ai_enabled IS NOT TRUE OR app_private.bank_rec_ai_owner_v1(o,s.ai_actor_id) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
  IF stamp IS NULL OR stamp IS DISTINCT FROM app_private.bank_rec_ai_revision_v1(o,x) THEN RAISE SQLSTATE 'PT409'; END IF;
  IF k='receipt' AND NOT EXISTS (SELECT FROM app_private.bank_rec_ai_proofs_v1(o,subject) p
    WHERE p.proof_id=proof->>'proofId' AND p.object_id=(proof->>'objectId')::uuid AND p.object_version=proof->>'objectVersion')
    THEN RAISE SQLSTATE 'PT409'; END IF;
  -- Độ phủ có mốc thời gian thay đổi. Băm phiên bản mọi cạnh để kiểm tra lại.
  h:=sha256(convert_to(jsonb_build_array(o,actor,s.rev,revision,x,m-'coverage',snap,payload)::text,'UTF8'));
  t:=clock_timestamp();
  UPDATE app_private.bank_ai_jobs SET state='obsolete' WHERE organization_id=o AND kind=k
    AND input_hash=h AND expires_at<=t AND state<>'obsolete' AND (state<>'running' OR usage_id IS NULL);
  SELECT * INTO job FROM app_private.bank_ai_jobs WHERE organization_id=o AND kind=k
    AND input_hash=h AND state<>'obsolete' FOR UPDATE;
  IF FOUND AND job.expires_at<=t THEN RETURN '{"ok":true,"data":{"state":"unknown"}}'; END IF;
  IF NOT FOUND THEN
    IF s.ai_pause_until>t THEN RETURN '{"ok":true,"data":{"state":"paused"}}'; END IF;
    INSERT INTO app_private.bank_ai_jobs(organization_id,kind,subject_id,actor_id,input_hash,settings_rev,auth_rev,
      context,state,checked_at,expires_at)
    VALUES(o,k,subject,actor,h,s.rev,revision,payload,'queued',t,t+CASE WHEN k='rank' THEN interval '24 hours' ELSE interval '10 minutes' END)
    RETURNING * INTO job;
  ELSE
    UPDATE app_private.bank_ai_jobs SET checked_at=t WHERE id=job.id;
  END IF;
  info:=jsonb_build_object('actorId',actor,'jobId',job.id,'state',job.state,'version',encode(h,'hex'),'expiresAt',job.expires_at);
  IF k='rank' THEN
    info:=info||jsonb_build_object('versions',
      (SELECT jsonb_agg(c->'version' ORDER BY pos) FROM jsonb_array_elements(m->'candidates') WITH ORDINALITY a(c,pos)));
  END IF;
  IF job.state='done' THEN
    IF k='rank' THEN info:=info||jsonb_build_object('rank',job.result);
    ELSE
      SELECT app_private.bank_rec_ai_evidence_v1(o,m,f.facts)||jsonb_build_object('reused',app_private.bank_rec_ai_reused_v1(o,subject,f.id,visible))
      INTO proof FROM app_private.bank_receipt_facts f
      WHERE f.organization_id=o AND f.id=job.fact_id AND f.state='ready' AND f.expires_at>t;
      IF proof IS NULL THEN RAISE SQLSTATE 'PT409'; END IF;
      info:=info||proof;
    END IF;
  END IF;
  RETURN jsonb_build_object('ok',true,'data',info);
END
$fn$;

CREATE OR REPLACE FUNCTION app_private.bank_rec_ai_scope_v1(o uuid,x jsonb)
RETURNS jsonb LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,public
BEGIN ATOMIC
  SELECT app_private.bank_rec_ai_core_v1(o,x,app_private.bank_rec_ai_revision_v1(o,x),
    CASE WHEN x->'target' ? 'invoiceId' THEN public.bank_rec_preview_v1(o,x->'target')
      WHEN x->'target' ? 'voucherId' THEN public.bank_rec_detail_v1(o,x->'target')
      WHEN x->'target' ? 'txId' THEN public.bank_rec_incoming_v1(o,x->'target',NULL,1) END,
    ARRAY(SELECT cc.id FROM public.contract_customers cc JOIN public.customers p ON p.id=cc.customer_id
      WHERE x->>'kind'='rank' AND cc.organization_id=o AND p.organization_id=o AND p.deleted_at IS NULL),
    ARRAY(SELECT c.id FROM public.contracts c WHERE x->>'kind'='rank' AND c.organization_id=o AND c.deleted_at IS NULL),
    ARRAY(SELECT v.id FROM public.income_expenses v WHERE v.organization_id=o AND v.deleted_at IS NULL
      AND (x->'target' ? 'txId' OR x->>'kind' IN ('draft','receipt'))));
END;

CREATE OR REPLACE FUNCTION public.bank_rec_ai_v1(o uuid,x jsonb)
RETURNS jsonb LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,public
BEGIN ATOMIC
  SELECT (CASE WHEN x->>'kind'='read' THEN app_private.bank_rec_ai_read_v1(o,x,
    app_private.bank_rec_detail_core_v1(o,x->'target',
      ARRAY(SELECT v.id FROM public.income_expenses v WHERE v.organization_id=o AND v.id::text=x#>>'{target,voucherId}'),
      ARRAY(SELECT a.id FROM public.accounts a WHERE a.organization_id=o),false),
    ARRAY(SELECT v.id FROM public.income_expenses v WHERE v.organization_id=o AND v.deleted_at IS NULL))
    ELSE app_private.bank_rec_ai_scope_v1(o,x) END);
END;

-- Quyền vai có thể thay đổi mà không tăng authorization_version. Kiểm bằng actor gốc
-- dưới khóa công ty, ngoài việc Edge kiểm lại RLS qua JWT ngay trước và sau khi gọi.
CREATE OR REPLACE FUNCTION app_private.bank_rec_ai_access_v1(j app_private.bank_ai_jobs)
RETURNS boolean LANGUAGE plpgsql VOLATILE SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE
  o uuid:=j.organization_id; a uuid:=(j.context->>'accountId')::uuid; b uuid; buildings uuid[];
  membership uuid; method text:=j.context->>'method';
BEGIN
  SELECT m.id INTO membership FROM public.organization_memberships m
    WHERE m.organization_id=o AND m.user_id=j.actor_id AND m.status='ACTIVE'
      AND coalesce(m.valid_from,'-infinity')<=now() AND (m.valid_to IS NULL OR m.valid_to>now());
  IF membership IS NULL OR a IS NULL OR NOT EXISTS (
    SELECT FROM public.accounts ac WHERE ac.organization_id=o AND ac.id=a AND NOT ac.is_virtual
      AND ac.deleted_at IS NULL AND (method IS NULL OR ac.stopped_at IS NULL)) THEN RETURN false; END IF;
  IF app_private.ie_has_cashbook_possession_v1(o,a,membership) IS NOT TRUE AND
    (method IS NOT NULL OR app_private.bank_rec_ai_owner_v1(o,j.actor_id) IS NOT TRUE) THEN RETURN false; END IF;
  buildings:=CASE WHEN j.context ? 'buildingId' THEN ARRAY[(j.context->>'buildingId')::uuid]
    ELSE ARRAY(SELECT app_private.bank_rec_buildings_v1(o,a)) END;
  IF cardinality(buildings)=0 THEN RETURN false; END IF;
  FOREACH b IN ARRAY buildings LOOP
    IF b IS NULL THEN RETURN false; END IF;
    IF method IS NOT NULL AND (
      (SELECT allowed FROM app_private.authorize_tenant_action_v3(j.actor_id,o,'thu_tien.collect',b,NULL)) IS NOT TRUE
      OR (SELECT allowed FROM app_private.authorize_tenant_action_v3(j.actor_id,o,'thu_tien.collect',b,a)) IS NOT TRUE
      OR app_private.receiving_cashbook_allowed_v1(o,b,method,membership,a) IS NOT TRUE) THEN RETURN false; END IF;
    IF j.kind<>'draft' AND (SELECT allowed FROM app_private.authorize_tenant_action_v3(
      j.actor_id,o,'bank_reconcile.view',b,a)) IS NOT TRUE THEN RETURN false; END IF;
  END LOOP;
  RETURN true;
END
$fn$;

-- Edge lấy vé sau khi gọi lại ai bằng JWT. Mọi lần lấy khóa đều theo thứ tự công ty → việc.
CREATE OR REPLACE FUNCTION public.bank_rec_draft_v1(preview_id uuid,actor_id uuid,content_hash text,version text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE j app_private.bank_ai_jobs; s app_private.bank_settings; o uuid; t timestamptz;
BEGIN
  SELECT organization_id INTO o FROM app_private.bank_ai_jobs WHERE id=$1;
  IF NOT FOUND OR app_private.lock_org_for_decision_v1(o) IS NULL THEN RETURN NULL; END IF;
  SELECT * INTO s FROM app_private.bank_settings WHERE organization_id=o;
  SELECT * INTO j FROM app_private.bank_ai_jobs a WHERE a.id=$1 AND a.actor_id=$2
    AND encode(a.input_hash,'hex')=$4 AND a.settings_rev=s.rev
    AND a.auth_rev=(SELECT authorization_version FROM public.organizations WHERE organizations.id=o) FOR UPDATE;
  t:=clock_timestamp();
  IF NOT FOUND OR NOT s.ai_enabled OR j.expires_at<=t OR j.checked_at<t-interval '30 seconds'
    OR app_private.bank_rec_ai_owner_v1(o,s.ai_actor_id) IS NOT TRUE
    OR app_private.bank_rec_ai_access_v1(j) IS NOT TRUE
    OR (CASE WHEN j.kind='rank' THEN $3 IS NOT NULL ELSE coalesce($3,'') !~ '^[0-9a-f]{64}$' END)
    OR (j.content_hash IS NOT NULL AND j.content_hash IS DISTINCT FROM decode($3,'hex')) THEN RETURN NULL; END IF;
  IF j.state='running' AND j.lease_until<=t AND j.usage_id IS NULL THEN j.state:='queued'; END IF;
  IF j.state<>'queued' THEN RETURN jsonb_build_object('state',j.state); END IF;
  IF s.ai_pause_until>t THEN RETURN '{"state":"paused"}'; END IF;
  UPDATE app_private.bank_ai_jobs SET state='running',lease=gen_random_uuid(),lease_until=t+interval '90 seconds',
    content_hash=decode($3,'hex') WHERE id=j.id RETURNING * INTO j;
  RETURN jsonb_build_object('id',j.id,'lease',j.lease,'draftHandle',j.id,'state','claimed','expiresAt',j.expires_at);
END
$fn$;

CREATE OR REPLACE FUNCTION app_private.bank_rec_ai_attach_v1(j app_private.bank_ai_jobs,f uuid)
RETURNS void LANGUAGE plpgsql VOLATILE SET search_path=pg_catalog,pg_temp AS $fn$
BEGIN
  IF j.kind='receipt' THEN
    INSERT INTO app_private.bank_receipt_images(organization_id,parent_id,object_id,object_version,proof_id,origin,fact_id)
    VALUES(j.organization_id,j.subject_id,(j.context->>'objectId')::uuid,j.context->>'objectVersion',
      j.context->>'proofId',j.context->>'origin',f)
    ON CONFLICT (organization_id,parent_id,object_id,object_version) DO UPDATE SET fact_id=excluded.fact_id,
      proof_id=excluded.proof_id,origin=excluded.origin;
  END IF;
END
$fn$;

-- Chữ ký riêng cho AI. Không giữ khóa SQL trong lúc gọi mạng.
CREATE OR REPLACE FUNCTION public.bank_rec_prepare_v1(id uuid,lease uuid,version text,actor_id uuid,purpose text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE
  j app_private.bank_ai_jobs; s app_private.bank_settings; f app_private.bank_receipt_facts;
  o uuid; t timestamptz; selected_model text; usage uuid; boundary timestamptz;
BEGIN
  SELECT a.organization_id INTO o FROM app_private.bank_ai_jobs a WHERE a.id=$1 AND a.actor_id=$4;
  IF NOT FOUND OR app_private.lock_org_for_decision_v1(o) IS NULL THEN RETURN NULL; END IF;
  SELECT * INTO s FROM app_private.bank_settings WHERE organization_id=o;
  SELECT * INTO j FROM app_private.bank_ai_jobs a WHERE a.id=$1 AND a.lease=$2 AND a.state='running'
    AND a.actor_id=$4 AND encode(a.input_hash,'hex')=$3 AND a.settings_rev=s.rev
    AND a.auth_rev=(SELECT authorization_version FROM public.organizations WHERE organizations.id=o) FOR UPDATE;
  t:=clock_timestamp();
  IF purpose IS DISTINCT FROM 'ai' OR NOT FOUND OR j.usage_id IS NOT NULL OR NOT s.ai_enabled OR j.lease_until<=t OR j.expires_at<=t
    OR j.checked_at<t-interval '30 seconds' OR app_private.bank_rec_ai_owner_v1(o,s.ai_actor_id) IS NOT TRUE
    OR app_private.bank_rec_ai_access_v1(j) IS NOT TRUE THEN RETURN NULL; END IF;
  selected_model:=CASE WHEN j.kind='rank' THEN s.rank_model ELSE s.vision_model END;
  IF selected_model IS DISTINCT FROM 'cx/gpt-6-luna' THEN RETURN NULL; END IF;
  IF j.kind<>'rank' THEN
    SELECT * INTO f FROM app_private.bank_receipt_facts a WHERE a.organization_id=o AND a.content_hash=j.content_hash
      AND a.model=selected_model AND a.prompt_rev='1' AND a.mask_rev='user-1' FOR UPDATE;
    IF FOUND THEN
      IF f.state='ready' AND f.expires_at>t THEN
        PERFORM app_private.bank_rec_ai_attach_v1(j,f.id);
        UPDATE app_private.bank_ai_jobs a SET state='done',fact_id=f.id WHERE a.id=j.id;
        RETURN '{"state":"done"}';
      END IF;
      UPDATE app_private.bank_ai_jobs a SET state=CASE f.state WHEN 'reading' THEN 'queued'
        WHEN 'unknown' THEN 'unknown' ELSE 'failed' END,lease=NULL,lease_until=NULL WHERE a.id=j.id;
      RETURN jsonb_build_object('state',CASE WHEN f.state='reading' THEN 'running' WHEN f.state='unknown' THEN 'unknown' ELSE 'failed' END);
    END IF;
  END IF;
  boundary:=date_trunc('day',t AT TIME ZONE 'Asia/Ho_Chi_Minh') AT TIME ZONE 'Asia/Ho_Chi_Minh';
  IF s.ai_pause_until>t OR (SELECT count(*) FROM public.ai_usage_logs a WHERE a.organization_id=o
      AND a.feature IN ('bank_receipt','bank_rank') AND a.created_at>=boundary)>=s.daily_limit THEN
    UPDATE app_private.bank_ai_jobs a SET state='queued',lease=NULL,lease_until=NULL WHERE a.id=j.id;
    RETURN jsonb_build_object('state',CASE WHEN s.ai_pause_until>t THEN 'paused' ELSE 'quota' END);
  END IF;
  IF j.kind<>'rank' THEN
    INSERT INTO app_private.bank_receipt_facts(organization_id,content_hash,model,masked_by,state,expires_at)
      VALUES(o,j.content_hash,selected_model,j.actor_id,'reading',t+make_interval(days=>s.retention_days))
      RETURNING * INTO f;
  END IF;
  INSERT INTO public.ai_usage_logs(organization_id,user_id,provider,feature,model,status,created_at)
    VALUES(o,s.ai_actor_id,'9router',CASE WHEN j.kind='rank' THEN 'bank_rank' ELSE 'bank_receipt' END,selected_model,'pending',t)
    RETURNING ai_usage_logs.id INTO usage;
  UPDATE app_private.bank_ai_jobs a SET usage_id=usage,fact_id=f.id WHERE a.id=j.id;
  RETURN jsonb_build_object('state','send','usageId',usage,'model',selected_model,'candidates',j.context->'candidates');
END
$fn$;

CREATE OR REPLACE FUNCTION public.bank_rec_finish_v1(id uuid,lease uuid,version text,actor_id uuid,x jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE
  j app_private.bank_ai_jobs; s app_private.bank_settings; o uuid; t timestamptz;
  outcome text:=x->>'state'; rank jsonb:=x->'rank'; evidence jsonb:=x->'facts';
BEGIN
  SELECT a.organization_id INTO o FROM app_private.bank_ai_jobs a WHERE a.id=$1 AND a.actor_id=$4;
  IF NOT FOUND OR app_private.lock_org_for_decision_v1(o) IS NULL THEN RETURN NULL; END IF;
  SELECT * INTO s FROM app_private.bank_settings WHERE organization_id=o;
  SELECT * INTO j FROM app_private.bank_ai_jobs a WHERE a.id=$1 AND a.lease=$2 AND a.state='running'
    AND a.actor_id=$4 AND encode(a.input_hash,'hex')=$3 AND a.usage_id=(x->>'usageId')::uuid FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  t:=clock_timestamp();
  IF NOT s.ai_enabled OR s.rev<>j.settings_rev OR j.auth_rev IS DISTINCT FROM
    (SELECT authorization_version FROM public.organizations WHERE organizations.id=o) OR j.lease_until<=t OR j.expires_at<=t
    OR j.checked_at<t-interval '30 seconds' OR app_private.bank_rec_ai_owner_v1(o,s.ai_actor_id) IS NOT TRUE
    OR app_private.bank_rec_ai_access_v1(j) IS NOT TRUE THEN
    outcome:='obsolete';
  END IF;
  IF outcome IS NULL OR outcome NOT IN ('done','failed','obsolete','unknown') THEN RAISE invalid_parameter_value; END IF;
  IF outcome='done' AND j.kind='rank' THEN
    IF jsonb_typeof(rank) IS DISTINCT FROM 'object' OR rank-ARRAY['candidate','reason']<>'{}'
      OR NOT rank ?& ARRAY['candidate','reason'] OR NOT coalesce((
        (rank->>'reason'='INSUFFICIENT' AND rank->'candidate'='null') OR
        (rank->>'reason'='POSSIBLE_NAME_MATCH' AND EXISTS (
          SELECT FROM jsonb_array_elements(j.context->'candidates') c WHERE c->>'code'=rank->>'candidate'
          AND c->>'payer' IS NOT NULL AND c->>'customer' IS NOT NULL))),false) THEN RAISE invalid_parameter_value; END IF;
  ELSIF outcome='done' THEN
    IF jsonb_typeof(evidence) IS DISTINCT FROM 'object' OR octet_length(evidence::text)>1024
      OR evidence-ARRAY['status','amount','currency','at','precision','bank','beneficiaryLast4','payer','refType','refCode']<>'{}'
      OR coalesce(evidence->>'status','') NOT IN ('success','failed','pending','unreadable','not_receipt')
      OR evidence->>'amount' !~ '^[1-9][0-9]{0,17}$' OR evidence->>'currency'<>'VND'
      OR EXISTS (SELECT FROM jsonb_each(evidence) e WHERE jsonb_typeof(e.value) NOT IN ('null','string'))
      OR (evidence->>'amount' IS NOT NULL AND evidence->>'currency' IS DISTINCT FROM 'VND')
      OR evidence->>'bank' !~ '^[A-Z][A-Z0-9]{1,14}$'
      OR evidence->>'at' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]{1,9})?(Z|[+-][0-9]{2}:[0-9]{2})$'
      OR (evidence->>'at' IS NULL)<>(evidence->>'precision' IS NULL)
      OR evidence->>'precision' NOT IN ('minute','second')
      OR evidence->>'refCode' !~ '^[A-Z0-9._/-]{6,64}$' OR evidence->>'refCode' !~ '[A-Z]' OR evidence->>'refCode' !~ '[0-9]'
      OR evidence->>'refType' NOT IN ('transaction','reference')
      OR (evidence->>'refCode' IS NULL AND evidence->>'refType' IS NOT NULL)
      OR evidence->>'beneficiaryLast4' !~ '^[0-9]{4}$'
      OR app_private.bank_rec_payer_v1(evidence->>'payer') IS DISTINCT FROM evidence->>'payer'
    THEN RAISE invalid_parameter_value; END IF;
    PERFORM app_private.bank_rec_ai_attach_v1(j,j.fact_id);
  END IF;
  UPDATE app_private.bank_receipt_facts f SET state=CASE outcome WHEN 'done' THEN 'ready'
    WHEN 'failed' THEN 'failed' ELSE 'unknown' END,facts=CASE WHEN outcome='done' THEN evidence END,
    expires_at=CASE WHEN outcome='failed' THEN least(f.expires_at,t+interval '10 minutes') ELSE f.expires_at END
    WHERE f.id=j.fact_id AND f.organization_id=o AND f.state='reading';
  UPDATE app_private.bank_ai_jobs a SET state=outcome,result=CASE WHEN j.kind='rank' AND outcome='done' THEN rank END
    WHERE a.id=j.id;
  UPDATE public.ai_usage_logs a SET status=CASE WHEN outcome='done' THEN 'success' ELSE 'error' END,
    error_detail=CASE WHEN outcome<>'done' THEN outcome END,latency_ms=(x->>'latency')::integer,
    prompt_tokens=coalesce((x->>'inputTokens')::integer,0),completion_tokens=coalesce((x->>'outputTokens')::integer,0),
    total_tokens=coalesce((x->>'inputTokens')::integer,0)+coalesce((x->>'outputTokens')::integer,0)
    WHERE a.id=j.usage_id AND a.organization_id=o;
  IF outcome<>'obsolete' THEN
    UPDATE app_private.bank_settings SET
      ai_failures=CASE WHEN outcome='done' OR ai_failures>=4 THEN 0 ELSE ai_failures+1 END,
      ai_pause_until=CASE WHEN outcome<>'done' AND ai_failures>=4 THEN t+interval '10 minutes' ELSE ai_pause_until END
    WHERE organization_id=o;
  END IF;
  RETURN jsonb_build_object('accepted',outcome='done','state',outcome);
END
$fn$;

DO $cron$
BEGIN
  IF to_regnamespace('cron') IS NOT NULL THEN
    PERFORM cron.schedule('bank-rec-ai-clean','*/5 * * * *','SELECT app_private.bank_rec_ai_clean_v1()');
  END IF;
END
$cron$;

ALTER FUNCTION public.bank_rec_settings_v1(uuid,uuid,jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.bank_rec_settings_v1(uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.bank_rec_settings_v1(uuid,uuid,jsonb) TO authenticated;
ALTER FUNCTION app_private.bank_rec_ai_owner_v1(uuid,uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION app_private.bank_rec_ai_owner_v1(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
ALTER FUNCTION app_private.bank_rec_ai_proofs_v1(uuid,uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION app_private.bank_rec_ai_proofs_v1(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
ALTER FUNCTION app_private.bank_rec_ai_reused_v1(uuid,uuid,uuid,uuid[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION app_private.bank_rec_ai_reused_v1(uuid,uuid,uuid,uuid[]) FROM PUBLIC,anon,authenticated,service_role;
ALTER FUNCTION app_private.bank_rec_ai_clean_v1() OWNER TO postgres;
REVOKE ALL ON FUNCTION app_private.bank_rec_ai_clean_v1() FROM PUBLIC,anon,authenticated,service_role;
ALTER FUNCTION app_private.bank_rec_ai_evidence_v1(uuid,jsonb,jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION app_private.bank_rec_ai_evidence_v1(uuid,jsonb,jsonb) FROM PUBLIC,anon,authenticated,service_role;
ALTER FUNCTION app_private.bank_rec_ai_read_v1(uuid,jsonb,jsonb,uuid[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION app_private.bank_rec_ai_read_v1(uuid,jsonb,jsonb,uuid[]) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION app_private.bank_rec_ai_read_v1(uuid,jsonb,jsonb,uuid[]) TO authenticated;
ALTER FUNCTION app_private.bank_rec_ai_core_v1(uuid,jsonb,bytea,jsonb,uuid[],uuid[],uuid[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION app_private.bank_rec_ai_core_v1(uuid,jsonb,bytea,jsonb,uuid[],uuid[],uuid[]) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION app_private.bank_rec_ai_core_v1(uuid,jsonb,bytea,jsonb,uuid[],uuid[],uuid[]) TO authenticated;
ALTER FUNCTION app_private.bank_rec_ai_revision_v1(uuid,jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION app_private.bank_rec_ai_revision_v1(uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION app_private.bank_rec_ai_revision_v1(uuid,jsonb) TO authenticated;
ALTER FUNCTION app_private.bank_rec_ai_scope_v1(uuid,jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION app_private.bank_rec_ai_scope_v1(uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION app_private.bank_rec_ai_scope_v1(uuid,jsonb) TO authenticated;
ALTER FUNCTION public.bank_rec_ai_v1(uuid,jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.bank_rec_ai_v1(uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.bank_rec_ai_v1(uuid,jsonb) TO authenticated;
ALTER FUNCTION app_private.bank_rec_ai_access_v1(app_private.bank_ai_jobs) OWNER TO postgres;
REVOKE ALL ON FUNCTION app_private.bank_rec_ai_access_v1(app_private.bank_ai_jobs) FROM PUBLIC,anon,authenticated,service_role;
ALTER FUNCTION public.bank_rec_draft_v1(uuid,uuid,text,text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.bank_rec_draft_v1(uuid,uuid,text,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.bank_rec_draft_v1(uuid,uuid,text,text) TO service_role;
ALTER FUNCTION app_private.bank_rec_ai_attach_v1(app_private.bank_ai_jobs,uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION app_private.bank_rec_ai_attach_v1(app_private.bank_ai_jobs,uuid) FROM PUBLIC,anon,authenticated,service_role;
ALTER FUNCTION public.bank_rec_prepare_v1(uuid,uuid,text,uuid,text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.bank_rec_prepare_v1(uuid,uuid,text,uuid,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.bank_rec_prepare_v1(uuid,uuid,text,uuid,text) TO service_role;
ALTER FUNCTION public.bank_rec_finish_v1(uuid,uuid,text,uuid,jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.bank_rec_finish_v1(uuid,uuid,text,uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.bank_rec_finish_v1(uuid,uuid,text,uuid,jsonb) TO service_role;
DO $verify$
DECLARE t text; spec record;
BEGIN
  IF has_schema_privilege('authenticated','app_private','USAGE') OR has_schema_privilege('anon','app_private','USAGE') THEN
    RAISE EXCEPTION 'Bank AI schema exposed';
  END IF;
  FOREACH t IN ARRAY ARRAY['bank_ai_jobs','bank_receipt_facts','bank_receipt_images'] LOOP
    IF NOT EXISTS (SELECT FROM pg_class c WHERE c.oid=('app_private.'||t)::regclass AND c.relrowsecurity
        AND c.relowner='postgres'::regrole AND NOT EXISTS (
          SELECT FROM unnest(ARRAY['anon','authenticated','service_role']) r
          WHERE has_table_privilege(r,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER'))) THEN
      RAISE EXCEPTION 'Bank AI table ACL';
    END IF;
  END LOOP;
  FOR spec IN SELECT * FROM (VALUES
    ('public.bank_rec_settings_v1(uuid,uuid,jsonb)'::regprocedure,'authenticated'),
    ('app_private.bank_rec_ai_owner_v1(uuid,uuid)'::regprocedure,''),
    ('app_private.bank_rec_ai_proofs_v1(uuid,uuid)'::regprocedure,''),
    ('app_private.bank_rec_ai_reused_v1(uuid,uuid,uuid,uuid[])'::regprocedure,''),
    ('app_private.bank_rec_ai_clean_v1()'::regprocedure,''),
    ('app_private.bank_rec_ai_evidence_v1(uuid,jsonb,jsonb)'::regprocedure,''),
    ('app_private.bank_rec_ai_read_v1(uuid,jsonb,jsonb,uuid[])'::regprocedure,'authenticated'),
    ('app_private.bank_rec_ai_core_v1(uuid,jsonb,bytea,jsonb,uuid[],uuid[],uuid[])'::regprocedure,'authenticated'),
    ('app_private.bank_rec_ai_revision_v1(uuid,jsonb)'::regprocedure,'authenticated'),
    ('app_private.bank_rec_ai_scope_v1(uuid,jsonb)'::regprocedure,'authenticated'),
    ('public.bank_rec_ai_v1(uuid,jsonb)'::regprocedure,'authenticated'),
    ('app_private.bank_rec_ai_access_v1(app_private.bank_ai_jobs)'::regprocedure,''),
    ('public.bank_rec_draft_v1(uuid,uuid,text,text)'::regprocedure,'service_role'),
    ('app_private.bank_rec_ai_attach_v1(app_private.bank_ai_jobs,uuid)'::regprocedure,''),
    ('public.bank_rec_prepare_v1(uuid,uuid,text,uuid,text)'::regprocedure,'service_role'),
    ('public.bank_rec_finish_v1(uuid,uuid,text,uuid,jsonb)'::regprocedure,'service_role')
  ) AS expected(fn,grantee) LOOP
    IF NOT EXISTS (SELECT FROM pg_proc p WHERE p.oid=spec.fn AND p.proowner='postgres'::regrole
      AND NOT has_function_privilege('anon',p.oid,'EXECUTE')
      AND has_function_privilege('authenticated',p.oid,'EXECUTE')=(spec.grantee='authenticated')
      AND has_function_privilege('service_role',p.oid,'EXECUTE')=(spec.grantee='service_role')) THEN
      RAISE EXCEPTION 'Bank AI function ACL';
    END IF;
  END LOOP;
END
$verify$;
