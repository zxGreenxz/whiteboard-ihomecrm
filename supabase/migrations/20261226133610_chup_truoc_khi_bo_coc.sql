-- Phần B. Cất dữ liệu cần lùi tại đúng giao dịch bỏ cọc. Không suy ngược số tiền cũ.
CREATE TABLE IF NOT EXISTS app_private.contract_forfeit_physical_states (
  case_id uuid PRIMARY KEY, organization_id uuid NOT NULL, contract_id uuid NOT NULL,
  room_state jsonb NOT NULL, listings jsonb NOT NULL, captured_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE IF NOT EXISTS app_private.contract_forfeit_snapshots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL, contract_id uuid NOT NULL, case_id uuid, actor_id uuid NOT NULL,
  source_key text NOT NULL, captured_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  before_state jsonb NOT NULL, after_state jsonb, writer_result jsonb,
  reversed_at timestamptz, reversal_data jsonb,
  UNIQUE(organization_id,contract_id,actor_id,source_key)
);
CREATE UNIQUE INDEX IF NOT EXISTS contract_forfeit_one_pending
ON app_private.contract_forfeit_snapshots(organization_id,contract_id) WHERE reversed_at IS NULL;
ALTER TABLE app_private.contract_forfeit_physical_states ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_private.contract_forfeit_snapshots ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON app_private.contract_forfeit_physical_states,app_private.contract_forfeit_snapshots FROM PUBLIC,anon,authenticated,service_role;

-- confirm_contract_return_v1 tắt tin ngay sau khi thêm hồ sơ. Chụp trước bước đó, kể cả IMMEDIATE.
CREATE OR REPLACE FUNCTION app_private.capture_forfeit_room_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog'
AS $function$
BEGIN
  IF NEW.settlement_mode='IMMEDIATE' AND NEW.initial_kind<>'FORFEIT' THEN RETURN NEW; END IF;
  INSERT INTO app_private.contract_forfeit_physical_states(case_id,organization_id,contract_id,room_state,listings)
  SELECT NEW.id,c.organization_id,c.id,to_jsonb(r),coalesce((
    SELECT jsonb_object_agg(p.id::text,to_jsonb(p)) FROM public.room_pass_listings p WHERE p.room_id=r.id AND p.active
       AND (p.organization_id=c.organization_id OR (p.organization_id IS NULL AND p.user_id=c.user_id))),'{}')
    FROM public.contracts c JOIN public.rooms r ON r.id=c.room_id AND r.organization_id=c.organization_id
   WHERE c.id=NEW.contract_id AND c.organization_id=NEW.organization_id AND r.id=NEW.room_at_handover_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Không ghi được tình trạng phòng trước khi trả.' USING ERRCODE='55000'; END IF;
  RETURN NEW;
END $function$;
REVOKE ALL ON FUNCTION app_private.capture_forfeit_room_v1() FROM PUBLIC,anon,authenticated,service_role;
DROP TRIGGER IF EXISTS a01_capture_forfeit_room ON public.contract_exit_cases;
CREATE TRIGGER a01_capture_forfeit_room AFTER INSERT ON public.contract_exit_cases FOR EACH ROW
EXECUTE FUNCTION app_private.capture_forfeit_room_v1();

CREATE OR REPLACE FUNCTION app_private.contract_forfeit_state_v1(p_org uuid,p_contract uuid)
RETURNS jsonb LANGUAGE plpgsql SET search_path TO 'pg_catalog'
AS $function$
DECLARE state_row jsonb;
BEGIN
  SELECT jsonb_build_object(
    'contract',to_jsonb(c),'room',to_jsonb(r),'exit_case',to_jsonb(e),
    'listings',coalesce((SELECT jsonb_object_agg(p.id::text,to_jsonb(p)) FROM public.room_pass_listings p
      WHERE p.room_id=r.id AND (p.organization_id=p_org OR (p.organization_id IS NULL AND p.user_id=c.user_id))),'{}'),
    'invoices',coalesce((SELECT jsonb_object_agg(i.id::text,to_jsonb(i)) FROM public.invoices i
      WHERE i.organization_id=p_org AND i.contract_id=p_contract AND i.deleted_at IS NULL),'{}'),
    'termination',(SELECT to_jsonb(x) FROM public.contract_terminations x
      WHERE x.contract_id=p_contract AND x.termination_type='FORFEIT'),
    'pair',(SELECT to_jsonb(f) FROM app_private.termination_forfeit_authorizations f
      WHERE f.organization_id=p_org AND f.contract_id=p_contract),
    'vouchers',coalesce((SELECT jsonb_object_agg(v.id::text,to_jsonb(v)) FROM public.income_expenses v
      WHERE v.organization_id=p_org AND (v.contract_id=p_contract OR EXISTS (
        SELECT 1 FROM public.contract_deposit_links l WHERE l.contract_id=p_contract AND l.income_expense_id=v.id))
        AND (v.system_source IN ('termination.forfeit_revenue','termination.forfeit_offset')
          OR EXISTS (SELECT 1 FROM public.income_expense_items i WHERE i.income_expense_id=v.id AND i.accounting_class='DEPOSIT'))),'{}'),
    'lots',coalesce((SELECT jsonb_object_agg(l.id::text,to_jsonb(l)) FROM public.customer_credit_lots l
      WHERE l.organization_id=p_org AND l.contract_id=p_contract),'{}'),
    'readings',coalesce((SELECT jsonb_object_agg(m.id::text,to_jsonb(m)) FROM public.meter_readings m
      WHERE m.contract_id=p_contract AND m.reading_code LIKE 'TLY%'),'{}'),
    'meter',to_jsonb(s),
    'boundaries',coalesce((SELECT jsonb_object_agg(b.id::text,to_jsonb(b)) FROM public.contract_meter_boundaries b WHERE b.set_id=s.id),'{}'),
    'revisions',coalesce((SELECT jsonb_object_agg(h.revision::text,to_jsonb(h)) FROM app_private.contract_meter_boundary_history h WHERE h.set_id=s.id),'{}'),
    'kind_history',coalesce((SELECT jsonb_object_agg(h.version::text,to_jsonb(h)) FROM app_private.contract_exit_kind_history h WHERE h.case_id=e.id),'{}')
  ) INTO STRICT state_row
  FROM public.contracts c JOIN public.rooms r ON r.id=c.room_id AND r.organization_id=p_org
  LEFT JOIN public.contract_exit_cases e ON e.contract_id=c.id AND e.organization_id=p_org
  LEFT JOIN public.contract_meter_boundary_sets s ON s.contract_id=c.id AND s.organization_id=p_org AND s.kind='MOVE_OUT'
  WHERE c.organization_id=p_org AND c.id=p_contract;
  RETURN state_row;
END $function$;
REVOKE ALL ON FUNCTION app_private.contract_forfeit_state_v1(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;

-- Sau khi chốt hồ sơ, đồng hồ mới có thể đổi MISSING sang VERIFIED.
-- Đọc lần cuối ở cuối cửa ngoài. Lời gọi trực tiếp vẫn có bản sau ở cửa tiền.
CREATE OR REPLACE FUNCTION app_private.finish_forfeit_snapshot_v1(p_case uuid)
RETURNS void LANGUAGE plpgsql SET search_path TO 'pg_catalog'
AS $function$
BEGIN
  UPDATE app_private.contract_forfeit_snapshots f SET after_state=app_private.contract_forfeit_state_v1(f.organization_id,f.contract_id)
  WHERE f.case_id=p_case AND f.reversed_at IS NULL AND f.actor_id=auth.uid();
  IF NOT FOUND THEN RAISE EXCEPTION 'Không có bản ghi bỏ cọc để đối chiếu.' USING ERRCODE='55000'; END IF;
END $function$;
REVOKE ALL ON FUNCTION app_private.finish_forfeit_snapshot_v1(uuid) FROM PUBLIC,anon,authenticated,service_role;

DO $va_than_ham$
DECLARE
  r record; v_oid oid; v_md5 text; v_def text; i int;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.terminate_contract_forfeit_with_credit_v1(uuid,date,jsonb,text)', '94268cc7758e2b4cb3df0995a2865357', '6d2cf572563d81110b46eaec80f10a91', ARRAY[
ARRAY[$v0a$  v_response jsonb;$v0a$, $v0b$  v_response jsonb;
  v_before jsonb; v_after jsonb; v_snapshot uuid; v_case uuid;
  v_room_before app_private.contract_forfeit_physical_states%ROWTYPE;$v0b$],
ARRAY[$v1a$  INSERT INTO app_private.canonical_write_operations ($v1a$, $v1b$  -- Dưới khoá công ty và hợp đồng. Chụp trước lệnh ghi đầu tiên, bỏ qua lượt phát lại.
  IF NOT EXISTS(SELECT 1 FROM app_private.canonical_write_operations w
       WHERE w.organization_id=v_org AND w.operation='contract.terminate.forfeit.credit.v1'
         AND w.subject_scope=p_contract_id::text AND w.actor_id=v_actor AND w.idempotency_key=v_key AND w.completed_at IS NOT NULL) THEN
    PERFORM i.id FROM public.invoices i WHERE i.organization_id=v_org AND i.contract_id=p_contract_id
      AND i.deleted_at IS NULL AND i.status IN ('APPROVED','OVERDUE','PARTIAL_PAID') ORDER BY i.id FOR UPDATE;
    v_before:=app_private.contract_forfeit_state_v1(v_org,p_contract_id);
  END IF;
  INSERT INTO app_private.canonical_write_operations ($v1b$],
ARRAY[$v2a$  v_credit_balance := app_private.contract_customer_credit_balance_v1($v2a$, $v2b$  v_case:=(v_before#>>'{exit_case,id}')::uuid;
  IF v_before#>>'{exit_case,settlement_mode}'='IMMEDIATE' THEN
    SELECT * INTO STRICT v_room_before FROM app_private.contract_forfeit_physical_states
     WHERE case_id=v_case AND organization_id=v_org AND contract_id=p_contract_id;
    v_before:=v_before||jsonb_build_object('room',v_room_before.room_state,
       'listings',(v_before->'listings')||v_room_before.listings);
  END IF;
  -- Để hàm thanh lý báo đúng lỗi tư cách hoặc hợp đồng đã thanh lý.
  IF NOT EXISTS (SELECT 1 FROM public.contract_terminations t WHERE t.contract_id=p_contract_id) THEN
    INSERT INTO app_private.contract_forfeit_snapshots(organization_id,contract_id,case_id,actor_id,source_key,before_state)
    VALUES(v_org,p_contract_id,v_case,v_actor,v_key,v_before) RETURNING id INTO v_snapshot;
  END IF;
  v_credit_balance := app_private.contract_customer_credit_balance_v1($v2b$],
ARRAY[$v3a$  UPDATE app_private.canonical_write_operations$v3a$, $v3b$  v_after:=app_private.contract_forfeit_state_v1(v_org,p_contract_id);
  IF v_after#>>'{termination,id}' IS NULL OR (coalesce((v_termination->>'forfeit_amount')::numeric,0)>0 AND
    (v_after#>>'{pair,revenue_voucher_id}' IS DISTINCT FROM v_termination->>'pending_income_voucher_id' OR
     v_after#>>'{pair,offset_voucher_id}' IS DISTINCT FROM v_termination->>'pending_expense_voucher_id' OR
     v_after#>>'{pair,revenue_voucher_id}' IS NULL)) THEN
    RAISE EXCEPTION 'Chưa ghi đủ hồ sơ và phiếu bỏ cọc.' USING ERRCODE='55000';
  END IF;
  UPDATE app_private.contract_forfeit_snapshots SET after_state=v_after, writer_result=v_response WHERE id=v_snapshot;
  IF NOT FOUND THEN RAISE EXCEPTION 'Không lưu được bản đối chiếu bỏ cọc.' USING ERRCODE='55000'; END IF;
  UPDATE app_private.canonical_write_operations$v3b$]
    ]),
    ('public.confirm_contract_return_v1(uuid,uuid,timestamp with time zone,text,date,text,text,jsonb,jsonb,text)', '87e23180d079136fb30d331f002fe049', '1df01c251002f6051fd52296db11793f', ARRAY[
ARRAY[$v0a$  RETURN app_private.contract_exit_case_response_v1(e.id);
END $v0a$, $v0b$  IF p_initial_kind='FORFEIT' AND p_settlement_mode='IMMEDIATE' THEN
    PERFORM app_private.finish_forfeit_snapshot_v1(e.id);
  END IF;
  RETURN app_private.contract_exit_case_response_v1(e.id);
END $v0b$]
    ]),
    ('public.finalize_contract_exit_case_v1(uuid,uuid,bigint,text,text,text,jsonb)', '6f0f8f1e2c579ec01bfafbc465ae3344', '7ac69eb759c69112279325c1482575ec', ARRAY[
ARRAY[$v0a$  RETURN app_private.contract_exit_case_response_v1(e.id);
END $v0a$, $v0b$  IF p_current_kind='FORFEIT' THEN PERFORM app_private.finish_forfeit_snapshot_v1(e.id); END IF;
  RETURN app_private.contract_exit_case_response_v1(e.id);
END $v0b$]
    ])
  ) AS t(ham, md5_cu, md5_moi, cap) LOOP
    v_oid := pg_catalog.to_regprocedure(r.ham);
    IF v_oid IS NULL THEN RAISE EXCEPTION 'Thiếu hàm %', r.ham USING ERRCODE = '55000'; END IF;
    SELECT md5(replace(p.prosrc, chr(13), '')) INTO v_md5 FROM pg_catalog.pg_proc p WHERE p.oid = v_oid;
    CONTINUE WHEN v_md5 = r.md5_moi;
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

-- Hàm ba tham số không tạo bản chụp. Chỉ cửa có bản chụp được gọi vào lõi này.
REVOKE EXECUTE ON FUNCTION public.terminate_contract_forfeit(uuid,date,jsonb) FROM PUBLIC,anon,authenticated;
