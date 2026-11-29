-- Append the same privately staged photos to each voucher as a single web supplement transaction.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';

INSERT INTO app_private.hermes_action_policies(action,capability,crm_permission,action_class,confirm,private_only)
VALUES ('expense.attach_photos','income_expenses.add_photo','income_expenses.view','reversible','never',true)
ON CONFLICT (action) DO NOTHING;

CREATE OR REPLACE FUNCTION app_private.hermes_voucher_photo_batch_step_v1(
  p_binding jsonb,p_action text,p_phase text,p_request_id uuid,p_params jsonb,
  p_resolved jsonb,p_expected_basis text,p_upload_id uuid,p_resolutions jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE
  ctx jsonb; org uuid; actor uuid:=auth.uid(); receipt jsonb; outcome jsonb;
  refs jsonb:='[]'; ids uuid[]:='{}'; codes text[]:='{}'; photo jsonb; target jsonb;
  picked jsonb; voucher public.income_expenses; item integer:=0; wanted text;
  issuer text:=auth.jwt()->>'iss'; object_name text; ext text; stored storage.objects;
  resolved jsonb; basis text; wrote jsonb; rejected text;
BEGIN
  IF p_action IS DISTINCT FROM 'expense.attach_photos' OR p_phase IS NULL OR p_phase NOT IN ('auto','preview','apply')
    OR p_request_id IS NULL OR jsonb_typeof(p_params) IS DISTINCT FROM 'object'
    OR (p_params - ARRAY['vouchers','photos']) <> '{}'::jsonb
    OR jsonb_typeof(p_params->'vouchers') IS DISTINCT FROM 'array' OR jsonb_typeof(p_params->'photos') IS DISTINCT FROM 'array'
    OR jsonb_array_length(p_params->'vouchers') NOT BETWEEN 1 AND 10 OR jsonb_array_length(p_params->'photos') NOT BETWEEN 1 AND 6
    OR jsonb_typeof(p_resolutions) IS DISTINCT FROM 'array' OR jsonb_array_length(p_resolutions) <> jsonb_array_length(p_params->'vouchers')
    OR (p_phase='preview') IS DISTINCT FROM (p_upload_id IS NULL) THEN
    RAISE EXCEPTION 'hermes_photo_invalid' USING ERRCODE='22023';
  END IF;
  ctx:=app_private.hermes_action_guard_v1(p_binding,p_action);
  org:=(ctx->>'organizationId')::uuid;
  IF p_phase<>'preview' AND EXISTS(SELECT 1 FROM app_private.hermes_action_receipts
     WHERE organization_id=org AND user_id=actor AND request_id=p_request_id) THEN
    receipt:=app_private.hermes_action_receipt_begin_v1(p_binding,p_action,p_request_id,p_params);
    IF receipt->>'state'='replay' THEN RETURN receipt->'result'; END IF;
    IF receipt->>'state'='conflict' THEN RETURN jsonb_build_object('kind','rejected','reason','request_conflict'); END IF;
    RAISE EXCEPTION 'hermes_photo_outcome_unknown' USING ERRCODE='PT409';
  END IF;

  FOR picked IN SELECT value FROM jsonb_array_elements(p_resolutions) LOOP
    wanted:=btrim(p_params->'vouchers'->item->>'voucherCode');
    item:=item+1;
    IF picked->>'status'='unresolved' THEN
      RETURN jsonb_build_object('kind','needs_input','reason','name_unresolved','item',item,'field',picked->'field',
        'wanted',picked->'wanted','why',picked->'why','candidates',COALESCE(picked->'candidates','[]'),'more',COALESCE(picked->'more','false'));
    END IF;
    target:=picked->'resolved';
    IF picked->>'status' IS DISTINCT FROM 'resolved' OR wanted IS NULL THEN
      RETURN jsonb_build_object('kind','rejected','reason','not_allowed','item',item);
    END IF;
    SELECT * INTO voucher FROM public.income_expenses ie WHERE ie.id=(target->>'voucherId')::uuid
      AND ie.organization_id=org AND ie.deleted_at IS NULL AND ie.code=target->>'voucherCode'
      AND ie.building_id=(target->>'buildingId')::uuid AND (ctx->'buildingIds') ? ie.building_id::text
      AND (upper(wanted)=upper(ie.code) OR lower(wanted)=ie.id::text) FOR UPDATE NOWAIT;
    IF NOT FOUND THEN RETURN jsonb_build_object('kind','rejected','reason','not_allowed','item',item); END IF;
    IF voucher.id=ANY(ids) THEN RETURN jsonb_build_object('kind','rejected','reason','invalid_params','item',item); END IF;
    ids:=array_append(ids,voucher.id); codes:=array_append(codes,voucher.code);
  END LOOP;
  resolved:=jsonb_build_object('voucherIds',ids);
  basis:=md5(jsonb_build_array(p_request_id,p_params,resolved)::text);
  IF p_phase='apply' AND (p_resolved IS DISTINCT FROM resolved OR p_expected_basis IS DISTINCT FROM basis) THEN
    RETURN jsonb_build_object('kind','rejected','reason','state_changed');
  END IF;

  IF EXISTS(SELECT 1 FROM jsonb_array_elements(p_params->'photos') f GROUP BY f->>'sha256' HAVING count(*)>1) THEN
    RAISE EXCEPTION 'hermes_photo_duplicate' USING ERRCODE='22023';
  END IF;
  IF issuer IS NULL OR issuer !~ '^https://[a-z0-9-]+[.]supabase[.]co/auth/v1$' THEN
    RAISE EXCEPTION 'hermes_photo_storage_origin_invalid' USING ERRCODE='22023';
  END IF;
  FOR photo IN SELECT value FROM jsonb_array_elements(p_params->'photos') LOOP
    IF jsonb_typeof(photo) IS DISTINCT FROM 'object' OR (photo - ARRAY['photoRef','sha256','mime','bytes']) <> '{}'::jsonb
      OR COALESCE(photo->>'photoRef','') !~ '^zimg_[a-f0-9]{32}$' OR COALESCE(photo->>'sha256','') !~ '^[a-f0-9]{64}$'
      OR COALESCE(photo->>'mime','') NOT IN ('image/png','image/jpeg','image/webp') OR jsonb_typeof(photo->'bytes') IS DISTINCT FROM 'number'
      OR COALESCE(photo->>'bytes','') !~ '^[1-9][0-9]{0,6}$' OR (photo->>'bytes')::int>5242880 THEN
      RAISE EXCEPTION 'hermes_photo_invalid' USING ERRCODE='22023';
    END IF;
    IF p_upload_id IS NOT NULL THEN
      ext:=CASE photo->>'mime' WHEN 'image/jpeg' THEN 'jpg' WHEN 'image/png' THEN 'png' ELSE 'webp' END;
      object_name:=actor::text||'/hermes-'||p_request_id::text||'-'||p_upload_id::text||'-'||(photo->>'sha256')||'.'||ext;
      SELECT * INTO stored FROM storage.objects WHERE bucket_id='income-expense-attachments' AND name=object_name FOR UPDATE NOWAIT;
      IF NOT FOUND OR COALESCE(stored.owner_id,stored.owner::text) IS DISTINCT FROM actor::text
        OR stored.archived_at IS NOT NULL OR COALESCE(stored.is_delete_marker,false)
        OR stored.metadata->>'size' IS DISTINCT FROM photo->>'bytes' OR stored.metadata->>'mimetype' IS DISTINCT FROM photo->>'mime'
        OR stored.user_metadata->>'sha256' IS DISTINCT FROM photo->>'sha256' THEN
        RETURN jsonb_build_object('kind','rejected','reason','evidence_required');
      END IF;
      refs:=refs||jsonb_build_array(left(issuer,-8)||'/storage/v1/object/public/income-expense-attachments/'||object_name);
    END IF;
  END LOOP;
  IF p_phase='preview' OR (p_phase='auto' AND (ctx->>'confirm') IS DISTINCT FROM 'never') THEN
    RETURN jsonb_build_object('kind','preview','basis',basis,'resolved',resolved,'confirm','required',
      'preview',jsonb_build_object('voucherCodes',codes,'photos',p_params->'photos'),'warnings','[]'::jsonb);
  END IF;
  receipt:=app_private.hermes_action_receipt_begin_v1(p_binding,p_action,p_request_id,p_params);
  IF receipt->>'state'='replay' THEN RETURN receipt->'result'; END IF;
  IF receipt->>'state'='conflict' THEN RETURN jsonb_build_object('kind','rejected','reason','request_conflict'); END IF;
  IF receipt->>'state' IS DISTINCT FROM 'new' THEN RAISE EXCEPTION 'hermes_photo_outcome_unknown' USING ERRCODE='PT409'; END IF;
  BEGIN
    FOR item IN 1..cardinality(ids) LOOP
      wrote:=public.append_income_expense_supplement_v1(ids[item],NULL,refs,'hermes-photo:'||p_request_id::text);
      IF wrote->>'income_expense_id' IS DISTINCT FROM ids[item]::text OR wrote->>'id' IS NULL THEN
        RAISE EXCEPTION 'hermes_photo_annotation_incomplete' USING ERRCODE='HP001';
      END IF;
    END LOOP;
    outcome:=jsonb_build_object('kind','applied','result',jsonb_build_object('voucherCodes',codes,
      'photoCount',jsonb_array_length(refs),'voucherCount',cardinality(ids),'uploadId',p_upload_id));
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE IN ('40001','40P01','55P03','57014','PT409') THEN RAISE; END IF;
    rejected:=CASE WHEN SQLSTATE='HP001' THEN 'evidence_required' ELSE app_private.hermes_expense_reason_v1(SQLSTATE,SQLERRM,NULL) END;
    outcome:=jsonb_build_object('kind','rejected','reason',rejected);
    RETURN app_private.hermes_action_receipt_finish_v1(p_binding,p_action,p_request_id,outcome,SQLSTATE,SQLERRM);
  END;
  RETURN app_private.hermes_action_receipt_finish_v1(p_binding,p_action,p_request_id,outcome);
END $fn$;

CREATE OR REPLACE FUNCTION public.hermes_voucher_photo_batch_v1(p_binding jsonb,p_action text,p_phase text,p_request_id uuid,p_params jsonb,
  p_resolved jsonb DEFAULT NULL,p_expected_basis text DEFAULT NULL,p_upload_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,public
BEGIN ATOMIC
  WITH g AS MATERIALIZED (SELECT app_private.hermes_action_guard_v1(p_binding,p_action) ctx),
  s AS MATERIALIZED (SELECT (ctx->>'organizationId')::uuid org,ARRAY(SELECT jsonb_array_elements_text(ctx->'buildingIds')::uuid) ids FROM g),
  targets AS MATERIALIZED (SELECT org,ids,v.value AS voucher,v.n,
    CASE WHEN NULLIF(btrim(v.value->>'buildingName'),'') IS NOT NULL THEN
      public.hermes_write_name_resolve_v2(org,ids,jsonb_build_object('building',v.value->>'buildingName'),true)
    END AS building
    FROM s CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(p_params->'vouchers')='array' AND
      jsonb_array_length(p_params->'vouchers') BETWEEN 1 AND 10 THEN p_params->'vouchers' ELSE '[]'::jsonb END)
      WITH ORDINALITY v(value,n)),
  r AS MATERIALIZED (SELECT jsonb_agg(CASE WHEN building IS NOT NULL AND building->>'status' IS DISTINCT FROM 'resolved'
    THEN building ELSE app_private.hermes_expense_resolve_core_v1(org,CASE WHEN building IS NULL THEN ids
      ELSE ARRAY[(building#>>'{building,id}')::uuid] END,'expense.note',jsonb_build_object('voucherCode',voucher->'voucherCode'))
    END ORDER BY n) AS resolutions FROM targets)
  SELECT app_private.hermes_voucher_photo_batch_step_v1(p_binding,p_action,p_phase,p_request_id,p_params,p_resolved,p_expected_basis,p_upload_id,r.resolutions) FROM r;
END;
ALTER FUNCTION app_private.hermes_voucher_photo_batch_step_v1(jsonb,text,text,uuid,jsonb,jsonb,text,uuid,jsonb) OWNER TO postgres;
ALTER FUNCTION public.hermes_voucher_photo_batch_v1(jsonb,text,text,uuid,jsonb,jsonb,text,uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION app_private.hermes_voucher_photo_batch_step_v1(jsonb,text,text,uuid,jsonb,jsonb,text,uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role,hermes_store_executor;
REVOKE ALL ON FUNCTION public.hermes_voucher_photo_batch_v1(jsonb,text,text,uuid,jsonb,jsonb,text,uuid) FROM PUBLIC,anon,authenticated,service_role,hermes_store_executor;
GRANT EXECUTE ON FUNCTION app_private.hermes_voucher_photo_batch_step_v1(jsonb,text,text,uuid,jsonb,jsonb,text,uuid,jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.hermes_voucher_photo_batch_v1(jsonb,text,text,uuid,jsonb,jsonb,text,uuid) TO authenticated;
COMMIT;
