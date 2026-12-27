-- Huỷ lần trả phòng nhầm trước quyết toán. Chỉ hỗ trợ ca có dữ liệu trước khi trả.
-- Lưu hồ sơ nguyên vẹn trong sổ riêng, không đụng chứng từ, tiền, lịch sử sửa công tơ.
BEGIN;

CREATE TABLE IF NOT EXISTS app_private.contract_exit_pre_states (
 case_id uuid PRIMARY KEY,
 contract_id uuid NOT NULL,
 room_id uuid NOT NULL,
 contract_state public.contract_status NOT NULL,
 contract_fp text NOT NULL,
 room_state public.room_status NOT NULL,
 sale_note text,
 sale_key text,
 room_fp text NOT NULL,
 holding boolean NOT NULL,
 listings jsonb NOT NULL,
 captured_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE IF NOT EXISTS app_private.contract_exit_cancellations (
 case_id uuid PRIMARY KEY,
 organization_id uuid NOT NULL,
 contract_id uuid NOT NULL,
 actor_id uuid NOT NULL,
 reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 2000),
 recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 snapshot jsonb NOT NULL
);
CREATE TABLE IF NOT EXISTS app_private.contract_exit_cancel_gate (
 txid bigint PRIMARY KEY, case_id uuid NOT NULL, contract_id uuid NOT NULL, meter_set uuid NOT NULL
);
REVOKE ALL ON TABLE app_private.contract_exit_pre_states,app_private.contract_exit_cancellations,
 app_private.contract_exit_cancel_gate FROM PUBLIC,anon,authenticated,service_role;
ALTER TABLE app_private.contract_exit_pre_states ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_private.contract_exit_cancellations ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_private.contract_exit_cancel_gate ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION app_private.keep_exit_cancellation_v1()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $fn$
BEGIN
 RAISE EXCEPTION 'Sổ huỷ trả phòng chỉ được thêm' USING ERRCODE='55000';
END
$fn$;
DROP TRIGGER IF EXISTS keep_exit_cancellation ON app_private.contract_exit_cancellations;
CREATE TRIGGER keep_exit_cancellation BEFORE UPDATE OR DELETE OR TRUNCATE ON app_private.contract_exit_cancellations
 FOR EACH STATEMENT EXECUTE FUNCTION app_private.keep_exit_cancellation_v1();

CREATE OR REPLACE FUNCTION app_private.turnover_before_exit_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE
 c public.contracts%ROWTYPE;
 r public.rooms%ROWTYPE;
 links jsonb;
BEGIN
 IF NOT app_private.org_work_flag_v1(NEW.organization_id,'turnover') THEN RETURN NULL; END IF;
 SELECT * INTO STRICT c FROM public.contracts WHERE id=NEW.contract_id AND organization_id=NEW.organization_id FOR UPDATE;
 SELECT * INTO STRICT r FROM public.rooms WHERE id=c.room_id AND organization_id=c.organization_id FOR UPDATE;
 IF c.status NOT IN ('ACTIVE','EXTENDED') OR c.actual_end_date IS NOT NULL OR c.room_id<>NEW.room_at_handover_id THEN RETURN NULL; END IF;
 SELECT coalesce(jsonb_object_agg(a.id::text, md5((to_jsonb(a)-'{active,updated_at}'::text[])::text)), '{}') INTO links
   FROM (SELECT * FROM public.room_pass_listings WHERE room_id=c.room_id AND active AND
       (organization_id=c.organization_id OR (organization_id IS NULL AND user_id=c.user_id)) FOR UPDATE) a;
 INSERT INTO app_private.contract_exit_pre_states(case_id,contract_id,room_id,contract_state,contract_fp,
  room_state,sale_note,sale_key,room_fp,holding,listings)
 VALUES(NEW.id,c.id,r.id,c.status,md5((to_jsonb(c)-'{status,actual_end_date,updated_at,commission_change_reason}'::text[])::text),
  r.status,r.sale_status_note,r.sale_status_note_key,
  md5((to_jsonb(r)-'{status,updated_at,sale_status_note,sale_status_note_key}'::text[])::text),
  public.room_has_holding_deposit(r.id),links);
 RETURN NULL;
EXCEPTION WHEN OTHERS THEN
 PERFORM app_private.job_autogen_log_error_v1(NEW.organization_id,'EXIT_PRE_STATE',now(),SQLSTATE,SQLERRM,NEW.id::text);
 RETURN NULL;
END
$fn$;
DROP TRIGGER IF EXISTS a60_turnover_before_exit ON public.contract_exit_cases;
CREATE TRIGGER a60_turnover_before_exit AFTER INSERT ON public.contract_exit_cases FOR EACH ROW
 WHEN (NEW.settlement_mode='DEFERRED') EXECUTE FUNCTION app_private.turnover_before_exit_v1();

-- Chỉ đúng giao dịch đã lưu trữ đầy đủ mới được gỡ các dòng cản trở lần trả phòng sau.
CREATE OR REPLACE FUNCTION app_private.exit_cancel_allowed_v1(p_case uuid, p_contract uuid, p_meter_set uuid)
RETURNS boolean LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $fn$
 SELECT EXISTS (
   SELECT 1 FROM app_private.contract_exit_cancel_gate g
   JOIN app_private.contract_exit_cancellations a ON a.case_id=g.case_id AND a.contract_id=g.contract_id
   WHERE g.txid=txid_current() AND a.actor_id=auth.uid()
     AND p_contract=g.contract_id AND (p_case=g.case_id OR p_meter_set=g.meter_set)
 )
$fn$;

DO $check$
BEGIN
 IF (SELECT md5(replace(prosrc,chr(13),'')) FROM pg_proc WHERE oid='app_private.guard_contract_exit_case_v1()'::regprocedure)
    NOT IN ('20e339733de163a4d236c639435bc218','bcde4ab7cbc366d87711e91b3f72e0cf') THEN
   RAISE EXCEPTION 'guard_contract_exit_case_v1 đã đổi' USING ERRCODE='55000';
 END IF;
END
$check$;
CREATE OR REPLACE FUNCTION app_private.guard_contract_exit_case_v1()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $function$
BEGIN

  IF TG_OP='DELETE' AND OLD.state='CANCELLED' AND OLD.settlement_mode='DEFERRED'
     AND app_private.exit_cancel_allowed_v1(OLD.id,OLD.contract_id,NULL) THEN
    RETURN OLD;
  END IF;
  IF TG_OP='UPDATE' AND OLD.state='CANCELLED' THEN
    RAISE EXCEPTION 'Hồ sơ đã huỷ' USING ERRCODE='55000';
  END IF;
  IF TG_OP IN ('INSERT','UPDATE') AND NEW.state='CANCELLED' THEN
    IF TG_OP<>'UPDATE' OR OLD.state<>'PENDING' OR OLD.settlement_mode<>'DEFERRED'
       OR NOT app_private.exit_cancel_allowed_v1(OLD.id,OLD.contract_id,NULL) THEN
      RAISE EXCEPTION 'Chỉ huỷ qua thao tác của chủ' USING ERRCODE='42501';
    END IF;
  END IF;

  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Exit cases cannot be deleted' USING ERRCODE='42501'; END IF;
  IF TG_OP='INSERT' THEN
    IF NOT EXISTS(SELECT 1 FROM public.contracts c JOIN public.rooms r ON r.id=c.room_id JOIN public.buildings b ON b.id=r.building_id
      WHERE c.id=NEW.contract_id AND c.organization_id=NEW.organization_id AND r.organization_id=NEW.organization_id
      AND b.organization_id=NEW.organization_id AND r.id=NEW.room_at_handover_id AND b.id=NEW.building_id) THEN
      RAISE EXCEPTION 'Exit subject scope mismatch' USING ERRCODE='42501';
    END IF;
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW)-ARRAY['current_kind','state','version','updated_at','settlement_actor','settlement_idempotency_key','settlement_payload_hash','settlement_result','legacy_termination_id','finalized_at'])
    IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['current_kind','state','version','updated_at','settlement_actor','settlement_idempotency_key','settlement_payload_hash','settlement_result','legacy_termination_id','finalized_at']) THEN
    RAISE EXCEPTION 'Physical exit facts are immutable' USING ERRCODE='42501';
  END IF;
  IF OLD.state='FINALIZED' THEN RAISE EXCEPTION 'Exit settlement is immutable' USING ERRCODE='55000'; END IF;
  IF NEW.version<>OLD.version+1 THEN RAISE EXCEPTION 'Invalid exit version' USING ERRCODE='PT409'; END IF;
  IF NEW.current_kind IS DISTINCT FROM OLD.current_kind AND NOT EXISTS (
    SELECT 1 FROM app_private.contract_exit_kind_history h WHERE h.case_id=OLD.id AND h.version=NEW.version
      AND h.before_kind=OLD.current_kind AND h.after_kind=NEW.current_kind AND h.actor_id=auth.uid()) THEN
    RAISE EXCEPTION 'Kind change requires history' USING ERRCODE='42501';
  END IF;
  RETURN NEW;
END $function$;

DO $check$
BEGIN
 IF (SELECT md5(replace(prosrc,chr(13),'')) FROM pg_proc WHERE oid='app_private.guard_meter_boundary_immutable_v1()'::regprocedure)
    NOT IN ('06ad68fd332e084bec7c065067a51d1b','227a1488693805210cc4923a148bed23') THEN
   RAISE EXCEPTION 'guard_meter_boundary_immutable_v1 đã đổi' USING ERRCODE='55000';
 END IF;
END
$check$;
CREATE OR REPLACE FUNCTION app_private.guard_meter_boundary_immutable_v1()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $function$
BEGIN

  IF TG_OP='DELETE' AND TG_TABLE_NAME IN ('contract_meter_boundary_sets','contract_meter_boundaries') THEN
    IF (to_jsonb(OLD)->>'kind')='MOVE_OUT' AND (to_jsonb(OLD)->>'state')='MISSING'
       AND (to_jsonb(OLD)->>'revision')='1'
       AND app_private.exit_cancel_allowed_v1(NULL,(to_jsonb(OLD)->>'contract_id')::uuid,
          coalesce(to_jsonb(OLD)->>'set_id',to_jsonb(OLD)->>'id')::uuid) THEN
      RETURN OLD;
    END IF;
  END IF;

  IF TG_TABLE_NAME<>'contract_meter_boundary_sets' OR TG_OP='DELETE' THEN RAISE EXCEPTION 'Physical meter history is append-only' USING ERRCODE='42501'; END IF;
  IF (to_jsonb(NEW)-ARRAY['revision','state','reason','affected_invoice_ids','updated_at']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['revision','state','reason','affected_invoice_ids','updated_at'])
    OR NEW.revision<>OLD.revision+1 OR NOT EXISTS(SELECT 1 FROM app_private.contract_meter_boundary_history h WHERE h.set_id=OLD.id AND h.revision=NEW.revision AND h.actor_id=auth.uid()) THEN
    RAISE EXCEPTION 'Physical meter correction requires immutable subject and history' USING ERRCODE='42501'; END IF;
  RETURN NEW;
END $function$;

DO $check$
BEGIN
 IF (SELECT md5(replace(prosrc,chr(13),'')) FROM pg_proc WHERE oid='app_private.guard_customer_residence_events_v1()'::regprocedure)
    NOT IN ('c037a032c924c2e37b30f51aa48aa86d','b8d69eb2829943c9c580b0051a684064') THEN
   RAISE EXCEPTION 'guard_customer_residence_events_v1 đã đổi' USING ERRCODE='55000';
 END IF;
END
$check$;
CREATE OR REPLACE FUNCTION app_private.guard_customer_residence_events_v1()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN

  IF TG_OP='DELETE' AND OLD.source_key ~ '^contract_exit_cases:[0-9a-f-]{36}:[0-9a-f-]{36}$' THEN
    IF app_private.exit_cancel_allowed_v1(split_part(OLD.source_key,':',2)::uuid,OLD.contract_id,NULL) THEN
      RETURN OLD;
    END IF;
  END IF;
 RAISE EXCEPTION 'Residence evidence is immutable' USING ERRCODE='55000';
 END $function$;

-- Chỉ mở rộng đúng hai ràng buộc đã đối chiếu. Không đổi điều kiện quyết toán.
DO $state$
DECLARE
  h1 text;
  h2 text;
BEGIN
  SELECT md5(pg_get_constraintdef(oid)) INTO STRICT h1 FROM pg_constraint
   WHERE conrelid='public.contract_exit_cases'::regclass AND conname='contract_exit_cases_state_check';
  SELECT md5(pg_get_constraintdef(oid)) INTO STRICT h2 FROM pg_constraint
   WHERE conrelid='public.contract_exit_cases'::regclass AND conname='contract_exit_cases_check';
  IF h1='eebc65b84b2fbd4088d8befc19de5c64' AND h2='e1f4b983655e01e0f195ed67c4129d9f' THEN
    ALTER TABLE public.contract_exit_cases
     DROP CONSTRAINT contract_exit_cases_state_check,
     DROP CONSTRAINT contract_exit_cases_check,
     ADD CONSTRAINT contract_exit_cases_state_check CHECK (state IN ('PENDING','FINALIZED','CANCELLED')),
     ADD CONSTRAINT contract_exit_cases_check CHECK (
       (state IN ('PENDING','CANCELLED') AND settlement_result IS NULL AND legacy_termination_id IS NULL AND finalized_at IS NULL)
       OR (state='FINALIZED' AND settlement_result IS NOT NULL AND legacy_termination_id IS NOT NULL
           AND settlement_actor IS NOT NULL AND settlement_idempotency_key IS NOT NULL AND settlement_payload_hash IS NOT NULL
           AND finalized_at IS NOT NULL));
  ELSIF h1<>'e0b2f7986a0a37eef89ed8584f03d59a' OR h2<>'43fd9e5b4c770b45f91c79ebf56b52f1' THEN
    RAISE EXCEPTION 'Ràng buộc hồ sơ trả phòng đã thay đổi % %',h1,h2 USING ERRCODE='55000';
  END IF;
END
$state$;
-- Chuyển PENDING sang CANCELLED trong giao dịch huỷ, giữ bản gốc và trạng thái huỷ ở sổ bất biến.
-- Hợp đồng không còn hồ sơ đang hiệu lực, nên các bộ đọc cũ vẫn cho trả lại sau này.
CREATE OR REPLACE FUNCTION public.cancel_contract_exit_case_v1(p_case uuid,p_expected_version bigint,p_reason text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' SET lock_timeout = '2s'
AS $fn$
DECLARE
 uid uuid := auth.uid();
 org uuid;
 e public.contract_exit_cases%ROWTYPE;
 c public.contracts%ROWTYPE;
 r public.rooms%ROWTYPE;
 before_exit app_private.contract_exit_pre_states%ROWTYPE;
 meter public.contract_meter_boundary_sets%ROWTYPE;
 original_listings jsonb;
 residents jsonb;
 rec record;
BEGIN
 SELECT organization_id INTO org FROM public.contract_exit_cases WHERE id=p_case;
 IF uid IS NULL OR org IS NULL OR NOT coalesce(org=ANY(public.my_org_ids()),false)
    OR NOT coalesce(app_private.ie_actor_is_company_owner_v1(org,uid),false) THEN
   RAISE EXCEPTION 'Chỉ chủ công ty được huỷ thanh lý.' USING ERRCODE='42501';
 END IF;
 IF p_reason IS NULL OR length(btrim(p_reason)) NOT BETWEEN 1 AND 2000 OR p_reason !~ '[^[:space:]]' THEN
   RAISE EXCEPTION 'Cần ghi lý do huỷ.' USING ERRCODE='22023';
 END IF;
 PERFORM app_private.lock_org_for_decision_v1(org);
 IF NOT coalesce(app_private.org_work_flag_v1(org,'turnover'),false) THEN
   RAISE EXCEPTION 'Chưa bật xử lý trả phòng.' USING ERRCODE='42501';
 END IF;
 SELECT * INTO e FROM public.contract_exit_cases WHERE organization_id=org AND id=p_case FOR UPDATE;
 IF NOT FOUND OR e.version IS DISTINCT FROM p_expected_version THEN
   RAISE EXCEPTION 'Hồ sơ đã thay đổi, cần xem lại.' USING ERRCODE='PT409';
 END IF;
 PERFORM app_private.assert_contract_exit_writer_v1(org,e.building_id);
 PERFORM app_private.require_building_perm_v1(e.building_id,'huỷ thanh lý','contracts.terminate');
 IF e.state<>'PENDING' OR e.settlement_mode<>'DEFERRED' OR e.version<>1 OR e.settlement_actor IS NOT NULL
   OR e.settlement_idempotency_key IS NOT NULL OR e.settlement_payload_hash IS NOT NULL THEN
   RAISE EXCEPTION 'Chỉ huỷ được hồ sơ chưa quyết toán và chưa chỉnh sửa.' USING ERRCODE='55000';
 END IF;
 SELECT * INTO before_exit FROM app_private.contract_exit_pre_states
   WHERE case_id=e.id AND contract_id=e.contract_id AND room_id=e.room_at_handover_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Thiếu dữ liệu trước khi trả phòng.' USING ERRCODE='55000'; END IF;
 SELECT * INTO c FROM public.contracts WHERE organization_id=org AND id=e.contract_id FOR UPDATE;
 IF NOT FOUND OR c.status<>'TERMINATED' OR c.room_id IS DISTINCT FROM e.room_at_handover_id
   OR c.actual_end_date IS DISTINCT FROM e.actual_move_out_on OR
   md5((to_jsonb(c)-'{status,actual_end_date,updated_at,commission_change_reason}'::text[])::text)<>before_exit.contract_fp THEN
   RAISE EXCEPTION 'Hợp đồng đã đổi sau khi trả.' USING ERRCODE='55000';
 END IF;
 SELECT * INTO r FROM public.rooms WHERE id=c.room_id AND building_id=e.building_id AND organization_id=org FOR UPDATE;
 IF NOT FOUND OR r.status NOT IN ('AVAILABLE','RESERVED') OR r.sale_status_note IS NOT NULL OR r.sale_status_note_key IS NOT NULL
   OR md5((to_jsonb(r)-'{status,updated_at,sale_status_note,sale_status_note_key}'::text[])::text)<>before_exit.room_fp
   OR public.room_has_holding_deposit(r.id) IS DISTINCT FROM before_exit.holding THEN
   RAISE EXCEPTION 'Phòng đã thay đổi, không thể khôi phục tự động.' USING ERRCODE='55000';
 END IF;
 IF EXISTS(SELECT 1 FROM public.contracts x WHERE x.room_id=r.id AND x.id<>c.id AND
      (x.status IN ('ACTIVE','EXTENDED') OR x.created_at>=e.created_at))
   OR EXISTS(SELECT 1 FROM public.room_turnovers t WHERE t.room_id=r.id AND t.updated_at>=e.created_at)
   OR EXISTS(SELECT 1 FROM public.contract_terminations x WHERE x.contract_id=c.id)
   OR EXISTS(SELECT 1 FROM public.contract_exit_early_terms x WHERE x.exit_case_id=e.id)
   OR EXISTS(SELECT 1 FROM app_private.contract_exit_kind_history x WHERE x.case_id=e.id)
   OR EXISTS(SELECT 1 FROM app_private.contract_exit_settlement_drafts x WHERE x.case_id=e.id)
   OR EXISTS(SELECT 1 FROM public.contract_transfer_links x WHERE x.old_exit_case_id=e.id)
   OR EXISTS(SELECT 1 FROM app_private.contract_exit_writer_context x WHERE x.case_id=e.id)
   OR EXISTS(SELECT 1 FROM public.contract_transfers x WHERE (x.contract_id=c.id OR x.old_room_id=r.id OR x.new_room_id=r.id)
     AND greatest(x.created_at,x.updated_at)>=before_exit.captured_at)
   OR EXISTS(SELECT 1 FROM public.income_expenses x WHERE (x.contract_id=c.id OR x.room_id=r.id)
     AND greatest(x.created_at,x.updated_at)>=e.created_at)
   OR EXISTS(SELECT 1 FROM public.deposits x WHERE (x.contract_id=c.id OR x.room_id=r.id)
     AND greatest(x.created_at,x.updated_at)>=e.created_at)
   OR EXISTS(SELECT 1 FROM public.invoices x WHERE x.contract_id=c.id AND greatest(x.created_at,x.updated_at)>=e.created_at) THEN
   RAISE EXCEPTION 'Có nghiệp vụ liên quan, cần đối chiếu trước.' USING ERRCODE='55000';
 END IF;
 SELECT * INTO meter FROM public.contract_meter_boundary_sets WHERE organization_id=org AND contract_id=c.id
   AND kind='MOVE_OUT' AND room_id=r.id FOR UPDATE;
 IF NOT FOUND OR meter.state<>'MISSING' OR meter.revision<>1 OR meter.effective_on<>e.actual_move_out_on
   OR coalesce(cardinality(meter.affected_invoice_ids),0)>0
   OR EXISTS(SELECT 1 FROM app_private.contract_meter_boundary_history h WHERE h.set_id=meter.id) THEN
   RAISE EXCEPTION 'Mốc điện nước không đủ điều kiện huỷ.' USING ERRCODE='55000';
 END IF;
 PERFORM 1 FROM public.contract_meter_boundaries WHERE set_id=meter.id FOR UPDATE;
 IF EXISTS(SELECT 1 FROM public.contract_meter_boundaries b WHERE b.set_id=meter.id
   AND (b.state<>'MISSING' OR b.revision<>1 OR b.kind<>'MOVE_OUT' OR b.reading IS NOT NULL OR b.contract_id<>c.id
    OR EXISTS(SELECT 1 FROM public.meter_readings m WHERE m.boundary_id=b.id))) THEN
   RAISE EXCEPTION 'Đã có số đồng hồ.' USING ERRCODE='55000';
 END IF;
 PERFORM 1 FROM public.room_pass_listings WHERE room_id=r.id FOR UPDATE;
 SELECT coalesce(jsonb_object_agg(a.id::text,md5((to_jsonb(a)-'{active,updated_at}'::text[])::text)),'{}') INTO original_listings
   FROM public.room_pass_listings a WHERE a.room_id=r.id AND NOT active AND before_exit.listings ? a.id::text;
 IF original_listings<>before_exit.listings OR EXISTS(SELECT 1 FROM public.room_pass_listings a
   WHERE a.room_id=r.id AND NOT (before_exit.listings ? a.id::text) AND greatest(a.created_at,a.updated_at)>=e.created_at) THEN
   RAISE EXCEPTION 'Tin sang nhượng đã thay đổi.' USING ERRCODE='55000';
 END IF;
 SELECT coalesce(jsonb_agg(to_jsonb(x)),'[]') INTO residents FROM app_private.customer_residence_events x
  WHERE x.source_key LIKE 'contract_exit_cases:'||e.id||':%' AND x.contract_id=c.id AND x.organization_id=org;
 IF EXISTS(SELECT 1 FROM app_private.customer_residence_events x WHERE x.source_key LIKE 'contract_exit_cases:'||e.id||':%'
   AND (x.contract_id IS DISTINCT FROM c.id OR x.organization_id IS DISTINCT FROM org)) THEN
   RAISE EXCEPTION 'Thông tin cư trú không khớp.' USING ERRCODE='55000';
 END IF;
 INSERT INTO app_private.contract_exit_cancellations(case_id,organization_id,contract_id,actor_id,reason,snapshot)
   VALUES(e.id,org,c.id,uid,btrim(p_reason),jsonb_build_object('state','CANCELLED','original_case',to_jsonb(e),
    'before_exit',to_jsonb(before_exit),'meter_set',to_jsonb(meter),'residents',residents,
    'boundaries',(SELECT coalesce(jsonb_agg(to_jsonb(b)),'[]') FROM public.contract_meter_boundaries b WHERE b.set_id=meter.id)));
 INSERT INTO app_private.contract_exit_cancel_gate VALUES(txid_current(),e.id,c.id,meter.id);
 UPDATE public.contract_exit_cases SET state='CANCELLED',version=version+1,updated_at=clock_timestamp()
   WHERE id=e.id AND version=p_expected_version AND state='PENDING';
 IF NOT FOUND THEN RAISE EXCEPTION 'Hồ sơ vừa thay đổi.' USING ERRCODE='PT409'; END IF;
 DELETE FROM app_private.customer_residence_events WHERE contract_id=c.id AND organization_id=org
    AND source_key LIKE 'contract_exit_cases:'||e.id||':%';
 DELETE FROM public.contract_meter_boundaries WHERE set_id=meter.id;
 DELETE FROM public.contract_meter_boundary_sets WHERE id=meter.id;
 DELETE FROM public.contract_exit_cases WHERE id=e.id AND state='CANCELLED';
 IF NOT FOUND THEN RAISE EXCEPTION 'Chưa huỷ được hồ sơ.' USING ERRCODE='55000'; END IF;
 DELETE FROM app_private.contract_exit_cancel_gate WHERE txid=txid_current();
 DELETE FROM app_private.contract_exit_pre_states WHERE case_id=e.id;
 UPDATE public.contracts SET status=before_exit.contract_state, actual_end_date=NULL,updated_at=clock_timestamp() WHERE id=c.id;
 UPDATE public.rooms SET status=before_exit.room_state WHERE id=r.id AND status<>before_exit.room_state;
 UPDATE public.rooms SET sale_status_note=before_exit.sale_note,sale_status_note_key=before_exit.sale_key
   WHERE id=r.id AND (sale_status_note IS DISTINCT FROM before_exit.sale_note OR sale_status_note_key IS DISTINCT FROM before_exit.sale_key);
 UPDATE public.room_pass_listings a SET active=true,updated_at=clock_timestamp() WHERE room_id=r.id AND before_exit.listings ? a.id::text;
 FOR rec IN SELECT DISTINCT (x->>'customer_id')::uuid AS customer_id FROM jsonb_array_elements(residents) x LOOP
   PERFORM app_private.refresh_residence_customer_v1(rec.customer_id);
 END LOOP;
 FOR rec IN SELECT * FROM public.job_sources WHERE organization_id=org AND
   ((source_type='CLEAN_ROOM' AND source_key='contract:'||c.id) OR
    (source_type='ASK_CLEAN_PASS' AND source_key='exit_case:'||e.id) OR meta->>'exit_case_id'=e.id::text)
   ORDER BY id FOR UPDATE LOOP
   PERFORM app_private.turnover_close_source_v1(rec.id,'EXIT_CANCELLED','CANCELLED','Chủ huỷ thanh lý nhầm');
   UPDATE public.job_sources SET source_key=rec.source_key||':huy:'||e.id WHERE id=rec.id;
 END LOOP;
 PERFORM app_private.turnover_notice_sync_v1(c.id);
 RETURN jsonb_build_object('case_id',e.id,'contract_id',c.id,'state','CANCELLED');
END
$fn$;
ALTER FUNCTION app_private.keep_exit_cancellation_v1() OWNER TO postgres;
REVOKE ALL ON FUNCTION app_private.keep_exit_cancellation_v1() FROM PUBLIC, anon, authenticated, service_role;
ALTER FUNCTION app_private.turnover_before_exit_v1() OWNER TO postgres;
REVOKE ALL ON FUNCTION app_private.turnover_before_exit_v1() FROM PUBLIC, anon, authenticated, service_role;
ALTER FUNCTION app_private.exit_cancel_allowed_v1(uuid,uuid,uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION app_private.exit_cancel_allowed_v1(uuid,uuid,uuid) FROM PUBLIC, anon, authenticated, service_role;
ALTER FUNCTION public.cancel_contract_exit_case_v1(uuid,bigint,text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.cancel_contract_exit_case_v1(uuid,bigint,text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.cancel_contract_exit_case_v1(uuid,bigint,text) TO authenticated;
NOTIFY pgrst, 'reload schema';
COMMIT;
