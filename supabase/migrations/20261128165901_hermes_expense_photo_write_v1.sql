-- Attach one verified Zalo image to an existing voucher using the web writer.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='120s';

INSERT INTO app_private.hermes_capabilities(capability,mode,enabled)
VALUES ('income_expenses.add_photo','action',true) ON CONFLICT (capability) DO NOTHING;
INSERT INTO app_private.hermes_action_policies(action,capability,crm_permission,action_class,confirm,private_only)
VALUES ('expense.add_photo','income_expenses.add_photo','income_expenses.view','reversible','always',true)
ON CONFLICT (action) DO NOTHING;
DO $verify$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM app_private.hermes_capabilities WHERE capability='income_expenses.add_photo' AND mode='action')
    OR NOT EXISTS (SELECT 1 FROM app_private.hermes_action_policies WHERE action='expense.add_photo'
      AND capability='income_expenses.add_photo' AND crm_permission='income_expenses.view' AND action_class='reversible' AND confirm='always' AND private_only)
    THEN RAISE EXCEPTION 'hermes_photo_policy_conflict'; END IF;
END $verify$;

CREATE OR REPLACE FUNCTION app_private.hermes_expense_photo_step_v1(
  p_binding jsonb,p_action text,p_phase text,p_request_id uuid,p_params jsonb,p_resolved jsonb,p_expected_basis text,p_resolution jsonb,p_upload_id uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE
  ctx jsonb; target jsonb; actor uuid:=auth.uid(); org uuid; voucher public.income_expenses;
  object_name text; issuer text; attachment text; ext text; basis text; building_name text; receipt jsonb; receipt_input jsonb;
  stored storage.objects; outcome jsonb; wrote jsonb; err_constraint text;
BEGIN
  PERFORM set_config('lock_timeout','3s',true);
  IF p_action IS DISTINCT FROM 'expense.add_photo' OR p_request_id IS NULL
    OR p_phase IS NULL OR p_phase NOT IN ('preview','auto','apply') OR jsonb_typeof(p_params) IS DISTINCT FROM 'object'
    OR (p_params - ARRAY['voucherCode','buildingName','photoRef','sha256','mime','bytes']) <> '{}'::jsonb
    OR jsonb_typeof(p_params->'voucherCode') IS DISTINCT FROM 'string' OR length(btrim(p_params->>'voucherCode')) NOT BETWEEN 1 AND 200
    OR (p_params ? 'buildingName' AND (jsonb_typeof(p_params->'buildingName') IS DISTINCT FROM 'string' OR length(btrim(p_params->>'buildingName')) NOT BETWEEN 1 AND 200))
    OR COALESCE(p_params->>'photoRef','') !~ '^zimg_[a-f0-9]{32}$' OR COALESCE(p_params->>'sha256','') !~ '^[a-f0-9]{64}$'
    OR jsonb_typeof(p_params->'sha256') IS DISTINCT FROM 'string'
    OR COALESCE(p_params->>'mime','') NOT IN ('image/jpeg','image/png','image/webp')
    OR jsonb_typeof(p_params->'bytes') IS DISTINCT FROM 'number' OR COALESCE(p_params->>'bytes','') !~ '^[1-9][0-9]{0,6}$'
    OR (p_phase='apply' AND (jsonb_typeof(p_resolved) IS DISTINCT FROM 'object' OR p_expected_basis IS NULL OR p_upload_id IS NULL))
    OR (p_phase<>'apply' AND p_upload_id IS NOT NULL) THEN
    RAISE EXCEPTION 'hermes_photo_invalid' USING ERRCODE='22023';
  END IF;
  IF (p_params->>'bytes')::int>5242880 THEN RAISE EXCEPTION 'hermes_photo_invalid' USING ERRCODE='22023'; END IF;
  ctx:=app_private.hermes_action_guard_v1(p_binding,p_action);
  org:=(ctx->>'organizationId')::uuid;

  -- Replays can recover the persisted result even if the object has since expired.
  IF p_phase='apply' THEN
    receipt_input:=jsonb_build_object('params',p_params,'resolved',p_resolved);
    IF EXISTS (SELECT 1 FROM app_private.hermes_action_receipts r WHERE r.organization_id=org AND r.user_id=actor AND r.request_id=p_request_id) THEN
      receipt:=app_private.hermes_action_receipt_begin_v1(p_binding,p_action,p_request_id,receipt_input);
      IF receipt->>'state'='replay' THEN RETURN receipt->'result'; END IF;
      IF receipt->>'state'='conflict' THEN RETURN jsonb_build_object('kind','rejected','reason','request_conflict'); END IF;
      RAISE EXCEPTION 'hermes_photo_outcome_unknown' USING ERRCODE='PT409';
    END IF;
  END IF;
  IF p_resolution->>'status' IS DISTINCT FROM 'resolved' THEN
    IF p_phase='apply' THEN RETURN jsonb_build_object('kind','rejected','reason','state_changed'); END IF;
    IF p_resolution->>'status'='unresolved' THEN
      RETURN jsonb_build_object('kind','needs_input','reason','name_unresolved','field',p_resolution->'field',
        'wanted',p_resolution->'wanted','why',p_resolution->'why','candidates',COALESCE(p_resolution->'candidates','[]'::jsonb),'more',COALESCE(p_resolution->'more','false'::jsonb));
    END IF;
    RETURN jsonb_build_object('kind','rejected','reason','not_allowed');
  END IF;
  target:=p_resolution->'resolved';
  SELECT ie.* INTO voucher FROM public.income_expenses ie WHERE ie.id=(target->>'voucherId')::uuid AND ie.organization_id=org AND ie.deleted_at IS NULL
    AND ie.code=target->>'voucherCode' AND ie.building_id=(target->>'buildingId')::uuid AND (ctx->'buildingIds') ? ie.building_id::text FOR UPDATE NOWAIT;
  IF NOT FOUND THEN RETURN jsonb_build_object('kind','rejected','reason','not_allowed'); END IF;
  SELECT b.name INTO building_name FROM public.buildings b WHERE b.id=voucher.building_id AND b.organization_id=org AND b.deleted_at IS NULL;
  IF building_name IS NULL THEN RETURN jsonb_build_object('kind','rejected','reason','not_allowed'); END IF;
  basis:=md5(jsonb_build_array(p_action,p_request_id,target,p_params)::text);
  IF p_phase='apply' AND (p_resolved IS DISTINCT FROM target OR p_expected_basis IS DISTINCT FROM basis) THEN
    RETURN jsonb_build_object('kind','rejected','reason','state_changed');
  END IF;

  ext:=CASE p_params->>'mime' WHEN 'image/jpeg' THEN 'jpg' WHEN 'image/png' THEN 'png' ELSE 'webp' END;
  -- A fresh upload attempt owns a distinct object. A replay returns the original upload ID from its receipt.
  object_name:=actor::text||'/hermes-'||p_request_id::text||'-'||COALESCE(p_upload_id,p_request_id)::text||'-'||(p_params->>'sha256')||'.'||ext;
  issuer:=auth.jwt()->>'iss';
  IF issuer IS NULL OR issuer !~ '^https://[a-z0-9-]+[.]supabase[.]co/auth/v1$' THEN
    RAISE EXCEPTION 'hermes_photo_storage_origin_invalid' USING ERRCODE='22023'; END IF;
  attachment:=left(issuer,-8)||'/storage/v1/object/public/income-expense-attachments/'||object_name;

  IF p_phase<>'apply' THEN
    -- Exercise the exact web permission checks, protected voucher rules and attachment limit.
    BEGIN
      PERFORM public.annotate_income_expense_v1(voucher.id,jsonb_build_array(attachment),NULL,NULL,'APPEND',NULL);
      RAISE EXCEPTION 'hermes_photo_preview' USING ERRCODE='HD001';
    EXCEPTION
      WHEN SQLSTATE 'HD001' THEN NULL;
      WHEN OTHERS THEN
        IF SQLSTATE IN ('40001','40P01','55P03','PT409') THEN RAISE; END IF;
        GET STACKED DIAGNOSTICS err_constraint=CONSTRAINT_NAME;
        RETURN jsonb_build_object('kind','rejected','reason',app_private.hermes_expense_reason_v1(SQLSTATE,SQLERRM,NULLIF(err_constraint,'')));
    END;
    RETURN jsonb_build_object('kind','preview','basis',basis,'resolved',target,'confirm','required','warnings','[]'::jsonb,
      'preview',jsonb_build_object('summary','Đính ảnh '||(p_params->>'photoRef')||' vào phiếu '||voucher.code||' tại '||building_name,
        'code',voucher.code,'building',building_name,'photoRef',p_params->>'photoRef'));
  END IF;

  receipt:=app_private.hermes_action_receipt_begin_v1(p_binding,p_action,p_request_id,receipt_input);
  IF receipt->>'state'='replay' THEN RETURN receipt->'result'; END IF;
  IF receipt->>'state'='conflict' THEN RETURN jsonb_build_object('kind','rejected','reason','request_conflict'); END IF;
  IF receipt->>'state' IS DISTINCT FROM 'new' THEN RAISE EXCEPTION 'hermes_photo_outcome_unknown' USING ERRCODE='PT409'; END IF;
  BEGIN
    SELECT o.* INTO stored FROM storage.objects o WHERE o.bucket_id='income-expense-attachments' AND o.name=object_name FOR UPDATE NOWAIT;
    IF NOT FOUND OR COALESCE(stored.owner_id,stored.owner::text) IS DISTINCT FROM actor::text
      OR stored.archived_at IS NOT NULL OR COALESCE(stored.is_delete_marker,false)
      OR stored.metadata->>'size' IS DISTINCT FROM p_params->>'bytes'
      OR stored.metadata->>'mimetype' IS DISTINCT FROM p_params->>'mime'
      OR stored.user_metadata->>'sha256' IS DISTINCT FROM p_params->>'sha256' THEN
      RAISE EXCEPTION 'hermes_photo_object_invalid' USING ERRCODE='HP001';
    END IF;
    -- An uploader belonging to several organizations initially has a quarantined object.
    -- Bind it to this voucher's organization only within the successful annotation transaction.
    UPDATE app_private.storage_object_links AS l SET organization_id=org,derivation='HERMES_VOUCHER_PHOTO'
      WHERE l.bucket_id=stored.bucket_id AND l.object_name=stored.name AND l.owner_user_id=actor AND l.organization_id IS NULL;
    PERFORM 1 FROM app_private.storage_object_links AS l WHERE l.bucket_id=stored.bucket_id AND l.object_name=stored.name
      AND l.owner_user_id=actor AND l.organization_id=org FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'hermes_photo_object_invalid' USING ERRCODE='HP001'; END IF;
    wrote:=public.annotate_income_expense_v1(voucher.id,jsonb_build_array(attachment),NULL,NULL,'APPEND','hermes-photo:'||p_request_id::text);
    IF wrote->>'id' IS DISTINCT FROM voucher.id::text OR jsonb_typeof(wrote->'changed') IS DISTINCT FROM 'boolean'
      OR NOT EXISTS(SELECT 1 FROM public.income_expenses ie WHERE ie.id=voucher.id AND ie.attachments @> jsonb_build_array(attachment)) THEN
      RAISE EXCEPTION 'hermes_photo_annotation_incomplete' USING ERRCODE='HP001'; END IF;
    outcome:=jsonb_build_object('kind','applied','link','/income-expense/voucher/'||voucher.id,
      'result',jsonb_build_object('code',voucher.code,'attached',true,'uploadId',p_upload_id));
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE IN ('40001','40P01','55P03','PT409') THEN RAISE; END IF;
    GET STACKED DIAGNOSTICS err_constraint=CONSTRAINT_NAME;
    outcome:=jsonb_build_object('kind','rejected','reason',CASE WHEN SQLSTATE='HP001' THEN 'evidence_required'
      ELSE app_private.hermes_expense_reason_v1(SQLSTATE,SQLERRM,NULLIF(err_constraint,'')) END);
    RETURN app_private.hermes_action_receipt_finish_v1(p_binding,p_action,p_request_id,outcome,SQLSTATE,SQLERRM);
  END;
  RETURN app_private.hermes_action_receipt_finish_v1(p_binding,p_action,p_request_id,outcome);
END $fn$;

-- Resolve the optional building first, then resolve the voucher under JWT/RLS inside that scope.
CREATE OR REPLACE FUNCTION public.hermes_expense_photo_write_v1(p_binding jsonb,p_action text,p_phase text,p_request_id uuid,p_params jsonb,
  p_resolved jsonb DEFAULT NULL,p_expected_basis text DEFAULT NULL,p_upload_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,public
BEGIN ATOMIC
  WITH g AS MATERIALIZED (SELECT app_private.hermes_action_guard_v1(p_binding,p_action) ctx),
  s AS MATERIALIZED (SELECT (ctx->>'organizationId')::uuid org,ARRAY(SELECT jsonb_array_elements_text(ctx->'buildingIds')::uuid) ids FROM g),
  b AS MATERIALIZED (SELECT s.*,CASE WHEN NULLIF(btrim(p_params->>'buildingName'),'') IS NOT NULL THEN
    public.hermes_write_name_resolve_v2(org,ids,jsonb_build_object('building',p_params->>'buildingName'),true) END building FROM s),
  r AS MATERIALIZED (SELECT CASE WHEN building IS NOT NULL AND building->>'status' IS DISTINCT FROM 'resolved' THEN building ELSE
    app_private.hermes_expense_resolve_core_v1(org,CASE WHEN building IS NULL THEN ids ELSE ARRAY[(building#>>'{building,id}')::uuid] END,
      'expense.note',jsonb_build_object('voucherCode',p_params->'voucherCode')) END resolution FROM b)
  SELECT app_private.hermes_expense_photo_step_v1(p_binding,p_action,p_phase,p_request_id,p_params,p_resolved,p_expected_basis,r.resolution,p_upload_id) FROM r;
END;
ALTER FUNCTION app_private.hermes_expense_photo_step_v1(jsonb,text,text,uuid,jsonb,jsonb,text,jsonb,uuid) OWNER TO postgres;
ALTER FUNCTION public.hermes_expense_photo_write_v1(jsonb,text,text,uuid,jsonb,jsonb,text,uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION app_private.hermes_expense_photo_step_v1(jsonb,text,text,uuid,jsonb,jsonb,text,jsonb,uuid) FROM PUBLIC,anon,authenticated,service_role,hermes_store_executor;
REVOKE ALL ON FUNCTION public.hermes_expense_photo_write_v1(jsonb,text,text,uuid,jsonb,jsonb,text,uuid) FROM PUBLIC,anon,authenticated,service_role,hermes_store_executor;
GRANT EXECUTE ON FUNCTION app_private.hermes_expense_photo_step_v1(jsonb,text,text,uuid,jsonb,jsonb,text,jsonb,uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.hermes_expense_photo_write_v1(jsonb,text,text,uuid,jsonb,jsonb,text,uuid) TO authenticated;
COMMIT;
