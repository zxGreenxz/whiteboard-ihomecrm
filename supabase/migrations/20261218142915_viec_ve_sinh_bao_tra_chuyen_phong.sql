-- Báo trả chỉ giữ chỗ trong sổ. Chuyển phòng thực tế mới mở việc cho phòng cũ.
-- Sự kiện đọc lại trạng thái hiện tại. Chạy bù trong cùng lịch 15 phút với kiểm tra nhà.
BEGIN;

CREATE OR REPLACE FUNCTION app_private.turnover_notice_sync_v1(p_contract uuid)
RETURNS text LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $fn$
DECLARE
 c public.contracts%ROWTYPE;
 s public.job_sources%ROWTYPE;
 b uuid;
 k text := 'contract:' || p_contract::text;
 m jsonb;
BEGIN
 SELECT * INTO c FROM public.contracts WHERE id = p_contract FOR SHARE;
 IF NOT FOUND OR NOT (app_private.org_work_flag_v1(c.organization_id, 'autogen')
                     AND app_private.org_work_flag_v1(c.organization_id, 'turnover')) THEN RETURN 'off'; END IF;
 SELECT * INTO s FROM public.job_sources WHERE organization_id = c.organization_id
   AND source_type = 'CLEAN_ROOM' AND source_key = k FOR UPDATE;
 IF s.job_id IS NOT NULL OR s.state NOT IN ('PLANNED','CANCELLED') THEN RETURN 'used'; END IF;
 SELECT r.building_id INTO b FROM public.rooms r WHERE r.id = c.room_id AND r.organization_id = c.organization_id;
 IF s.state='PLANNED' AND EXISTS (
   SELECT 1 FROM public.contract_exit_cases e WHERE e.organization_id=c.organization_id AND e.contract_id=c.id
    AND (EXISTS(SELECT 1 FROM app_private.turnover_pending_events p
                 WHERE p.organization_id=c.organization_id AND p.kind='EXIT' AND p.ref_id=e.id)
      OR EXISTS(SELECT 1 FROM public.job_sources a WHERE a.organization_id=c.organization_id
                 AND a.source_type='ASK_CLEAN_PASS' AND a.source_ref_id=e.id AND a.state='OPEN'))
 ) THEN RETURN 'waiting'; END IF;
 IF c.status NOT IN ('ACTIVE','EXTENDED') OR c.actual_end_date IS NOT NULL OR c.expected_move_out_date IS NULL
    OR b IS NULL OR app_private.building_excluded_v1(b)
    OR EXISTS (SELECT 1 FROM public.contract_exit_cases e WHERE e.contract_id=c.id AND e.state <> 'CANCELLED') THEN
   IF s.state = 'PLANNED' THEN
     UPDATE public.job_sources SET state='CANCELLED', close_reason='Không còn báo trả phòng' WHERE id=s.id;
   END IF;
   RETURN 'inactive';
 END IF;
 m := jsonb_build_object('contract_id', c.id, 'building_id', b, 'room_id', c.room_id);
 IF s.id IS NULL THEN
   PERFORM app_private.job_source_claim_v1(c.organization_id,'CLEAN_ROOM',k,c.id,c.expected_move_out_date,m);
 ELSIF s.state <> 'PLANNED' OR s.planned_on IS DISTINCT FROM c.expected_move_out_date OR NOT (s.meta @> m) THEN
   UPDATE public.job_sources SET state='PLANNED', planned_on=c.expected_move_out_date, close_reason=NULL,
     meta=m, source_ref_id=c.id WHERE id=s.id;
 END IF;
 RETURN 'planned';
END
$fn$;

CREATE OR REPLACE FUNCTION app_private.turnover_transfer_ensure_v1(p_transfer uuid, p_now timestamptz)
RETURNS text LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $fn$
DECLARE
 t public.contract_transfers%ROWTYPE;
 b uuid;
 d date;
BEGIN
 SELECT * INTO t FROM public.contract_transfers WHERE id=p_transfer FOR SHARE;
 IF NOT FOUND OR t.transfer_type NOT IN ('ROOM_CHANGE','BOTH_CHANGE') OR t.status NOT IN ('APPROVED','COMPLETED')
   OR t.old_room_id IS NULL OR t.old_room_id=t.new_room_id OR t.organization_id IS NULL THEN RETURN 'ignored'; END IF;
 IF NOT (app_private.org_work_flag_v1(t.organization_id, 'autogen')
       AND app_private.org_work_flag_v1(t.organization_id, 'turnover')) THEN RETURN 'off'; END IF;
 SELECT building_id INTO b FROM public.rooms WHERE id=t.old_room_id AND organization_id=t.organization_id;
 IF b IS NULL OR app_private.building_excluded_v1(b) THEN RETURN 'excluded'; END IF;
 d := (p_now AT TIME ZONE app_private.org_timezone_v1(t.organization_id))::date;
 IF NOT app_private.org_is_workday_v1(t.organization_id,d) THEN
   INSERT INTO app_private.turnover_pending_events(organization_id,kind,ref_id,event_day)
     VALUES(t.organization_id,'TRANSFER',t.id,d) ON CONFLICT DO NOTHING;
   RETURN 'next_workday';
 END IF;
 d := greatest(coalesce(t.move_out_date,t.transfer_date),d);
 RETURN app_private.turnover_clean_open_v1(t.organization_id, 'transfer:' || t.id::text, t.id,
   t.old_room_id, b, d, p_now, jsonb_build_object('transfer_id',t.id,'contract_id',t.contract_id,
   'room_id',t.old_room_id,'building_id',b),'Khách chuyển phòng. Dọn phòng cũ, chụp ảnh khi xong.');
END
$fn$;

CREATE OR REPLACE FUNCTION app_private.turnover_event_jobs_v1()
RETURNS trigger LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $fn$
DECLARE
 label text;
BEGIN
 IF TG_TABLE_NAME = 'contract_move_out_notice_events' THEN
   label := 'TURNOVER_NOTICE';
   PERFORM app_private.turnover_notice_sync_v1(NEW.contract_id);
 ELSE
   label := 'TURNOVER_TRANSFER';
   PERFORM app_private.turnover_transfer_ensure_v1(NEW.id, now());
 END IF;
 RETURN NULL;
EXCEPTION WHEN OTHERS THEN
 PERFORM app_private.job_autogen_log_error_v1(NEW.organization_id, label, now(), SQLSTATE, SQLERRM,
    TG_TABLE_NAME || ' ' || NEW.id::text);
 RETURN NULL;
END
$fn$;

DROP TRIGGER IF EXISTS z60_turnover_notice_jobs ON public.contract_move_out_notice_events;
CREATE TRIGGER z60_turnover_notice_jobs AFTER INSERT ON public.contract_move_out_notice_events
FOR EACH ROW EXECUTE FUNCTION app_private.turnover_event_jobs_v1();
DROP TRIGGER IF EXISTS z60_turnover_transfer_jobs ON public.contract_transfers;
CREATE TRIGGER z60_turnover_transfer_jobs AFTER INSERT ON public.contract_transfers FOR EACH ROW
WHEN (NEW.transfer_type IN ('ROOM_CHANGE','BOTH_CHANGE') AND NEW.status IN ('APPROVED','COMPLETED'))
EXECUTE FUNCTION app_private.turnover_event_jobs_v1();
DROP TRIGGER IF EXISTS z60_turnover_transfer_approved ON public.contract_transfers;
CREATE TRIGGER z60_turnover_transfer_approved AFTER UPDATE OF status ON public.contract_transfers FOR EACH ROW
WHEN (NEW.transfer_type IN ('ROOM_CHANGE','BOTH_CHANGE') AND NEW.status IN ('APPROVED','COMPLETED')
  AND OLD.status NOT IN ('APPROVED','COMPLETED'))
EXECUTE FUNCTION app_private.turnover_event_jobs_v1();

CREATE OR REPLACE FUNCTION app_private.job_autogen_turnover_v1(p_org uuid, p_now timestamptz)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $fn$
DECLARE
 r record;
 since_on timestamptz;
 outcome text;
 workday boolean;
 scanned integer := 0;
 errors integer := 0;
BEGIN
 IF NOT (app_private.org_work_flag_v1(p_org,'autogen') AND app_private.org_work_flag_v1(p_org,'turnover')) THEN
   RETURN jsonb_build_object('enabled',false);
 END IF;
 workday := app_private.org_is_workday_v1(p_org,(p_now AT TIME ZONE app_private.org_timezone_v1(p_org))::date);
 SELECT coalesce(max(created_at),p_now-interval '3 days') INTO since_on FROM public.org_work_setting_events
 WHERE organization_id=p_org AND after_settings #>> '{flags,turnover}'='true'
   AND before_settings #>> '{flags,turnover}' IS DISTINCT FROM 'true';
 FOR r IN
   SELECT pending.kind, pending.ref_id AS id FROM app_private.turnover_pending_events pending
     WHERE workday AND pending.organization_id=p_org
   UNION
   SELECT 'EXIT' AS kind, e.id FROM public.contract_exit_cases e
     WHERE workday AND e.organization_id=p_org AND e.created_at>=since_on
       AND (e.state='PENDING' OR (e.state='FINALIZED' AND e.created_at>=p_now-interval '3 days'))
   UNION
   SELECT 'TRANSFER', t.id FROM public.contract_transfers t
     WHERE workday AND t.organization_id=p_org AND t.transfer_type IN ('ROOM_CHANGE','BOTH_CHANGE')
       AND t.status IN ('APPROVED','COMPLETED')
       AND coalesce(t.approved_at,t.created_at)>=greatest(since_on,p_now-interval '3 days')
   UNION ALL
   SELECT 'NOTICE', c.id FROM public.contracts c WHERE c.organization_id=p_org AND (
     (c.expected_move_out_date IS NOT NULL AND c.status IN ('ACTIVE','EXTENDED')) OR EXISTS (
        SELECT 1 FROM public.job_sources s WHERE s.organization_id=p_org AND s.source_type='CLEAN_ROOM'
         AND s.source_key='contract:' || c.id::text AND s.state='PLANNED'))
 LOOP
   scanned := scanned+1;
   BEGIN
     CASE r.kind
       WHEN 'EXIT' THEN outcome := app_private.turnover_exit_ensure_v1(r.id,p_now);
       WHEN 'TRANSFER' THEN outcome := app_private.turnover_transfer_ensure_v1(r.id,p_now);
       ELSE PERFORM app_private.turnover_notice_sync_v1(r.id);
     END CASE;
     IF r.kind IN ('EXIT','TRANSFER') AND outcome NOT IN ('next_workday','no_type','off') THEN
       DELETE FROM app_private.turnover_pending_events WHERE organization_id=p_org AND kind=r.kind AND ref_id=r.id;
     END IF;
   EXCEPTION WHEN OTHERS THEN
     errors := errors+1;
     PERFORM app_private.job_autogen_log_error_v1(p_org,'TURNOVER_'||r.kind,p_now,SQLSTATE,SQLERRM,r.kind||' '||r.id::text);
   END;
 END LOOP;
 RETURN jsonb_build_object('scanned',scanned,'errors',errors);
END
$fn$;

DO $check$
BEGIN
 IF (SELECT md5(replace(prosrc,chr(13),'')) FROM pg_proc
      WHERE oid='app_private.job_autogen_run_v1(uuid,timestamptz)'::regprocedure) NOT IN ('42a78bf87ce0cfc6e0f9dc710bf98b55','8455be100e4b6b94646e1804e5893148') THEN
   RAISE EXCEPTION 'job_autogen_run_v1 đã thay đổi' USING ERRCODE='55000';
 END IF;
END
$check$;

CREATE OR REPLACE FUNCTION app_private.job_autogen_run_v1(p_org uuid, p_now timestamptz DEFAULT now())
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
SET lock_timeout = '200ms'
AS $fn$
DECLARE
  v_out jsonb;
  v_step jsonb;
  v_state text;
  v_msg text;
  v_ctx text;
BEGIN
  IF p_org IS NULL OR p_now IS NULL THEN
    RAISE EXCEPTION 'job_autogen_run_args' USING ERRCODE = '22023';
  END IF;
  IF NOT app_private.org_work_flag_v1(p_org, 'autogen') THEN
    RETURN jsonb_build_object('organization_id', p_org, 'enabled', false);
  END IF;
  -- Một lượt / công ty tại một thời điểm: lượt khác đang chạy ⇒ bỏ qua công ty này, lượt sau làm (không đợi).
  IF NOT pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtextextended('job_autogen_v1:' || p_org::text, 0)) THEN
    RETURN jsonb_build_object('organization_id', p_org, 'enabled', true, 'skipped', 'busy');
  END IF;
  v_out := jsonb_build_object('organization_id', p_org, 'enabled', true,
    'day', (p_now AT TIME ZONE app_private.org_timezone_v1(p_org))::date);

  BEGIN
    v_out := v_out || jsonb_build_object('HOLIDAY_SHIFT',
      jsonb_build_object('shifted', app_private.job_holiday_shift_v1(p_org, p_now)));
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT, v_ctx = PG_EXCEPTION_CONTEXT;
    PERFORM app_private.job_autogen_log_error_v1(p_org, 'HOLIDAY_SHIFT', p_now, v_state, v_msg, v_ctx);
    v_out := v_out || jsonb_build_object('HOLIDAY_SHIFT', jsonb_build_object('error', v_state));
  END;

  IF app_private.org_work_flag_v1(p_org, 'inspection_jobs') THEN
    BEGIN
      v_out := v_out || jsonb_build_object('INSPECTION_DUE', app_private.job_autogen_inspection_due_v1(p_org, p_now));
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT, v_ctx = PG_EXCEPTION_CONTEXT;
      PERFORM app_private.job_autogen_log_error_v1(p_org, 'INSPECTION_DUE', p_now, v_state, v_msg, v_ctx);
      v_out := v_out || jsonb_build_object('INSPECTION_DUE', jsonb_build_object('error', v_state));
    END;
  END IF;

  IF app_private.org_work_flag_v1(p_org, 'turnover') THEN
    BEGIN
      v_out := v_out || jsonb_build_object('TURNOVER', app_private.job_autogen_turnover_v1(p_org, p_now));
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT, v_ctx = PG_EXCEPTION_CONTEXT;
      PERFORM app_private.job_autogen_log_error_v1(p_org, 'TURNOVER', p_now, v_state, v_msg, v_ctx);
      v_out := v_out || jsonb_build_object('TURNOVER', jsonb_build_object('error', v_state));
    END;
  END IF;

  BEGIN
    v_out := v_out || jsonb_build_object('LEAVE', app_private.job_leave_sweep_v1(p_org, p_now));
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT, v_ctx = PG_EXCEPTION_CONTEXT;
    PERFORM app_private.job_autogen_log_error_v1(p_org, 'LEAVE', p_now, v_state, v_msg, v_ctx);
    v_out := v_out || jsonb_build_object('LEAVE', jsonb_build_object('error', v_state));
  END;

  IF app_private.org_work_flag_v1(p_org, 'morning_digest') THEN
    BEGIN
      v_out := v_out || jsonb_build_object('MORNING_DIGEST', app_private.job_morning_digest_v1(p_org, p_now));
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT, v_ctx = PG_EXCEPTION_CONTEXT;
      PERFORM app_private.job_autogen_log_error_v1(p_org, 'MORNING_DIGEST', p_now, v_state, v_msg, v_ctx);
      v_out := v_out || jsonb_build_object('MORNING_DIGEST', jsonb_build_object('error', v_state));
    END;
  END IF;

  RETURN v_out;
END
$fn$;

ALTER FUNCTION app_private.turnover_notice_sync_v1(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION app_private.turnover_notice_sync_v1(uuid) FROM PUBLIC, anon, authenticated, service_role;
ALTER FUNCTION app_private.turnover_transfer_ensure_v1(uuid, timestamptz) OWNER TO postgres;
REVOKE ALL ON FUNCTION app_private.turnover_transfer_ensure_v1(uuid, timestamptz) FROM PUBLIC, anon, authenticated, service_role;
ALTER FUNCTION app_private.turnover_event_jobs_v1() OWNER TO postgres;
REVOKE ALL ON FUNCTION app_private.turnover_event_jobs_v1() FROM PUBLIC, anon, authenticated, service_role;
ALTER FUNCTION app_private.job_autogen_turnover_v1(uuid, timestamptz) OWNER TO postgres;
REVOKE ALL ON FUNCTION app_private.job_autogen_turnover_v1(uuid, timestamptz) FROM PUBLIC, anon, authenticated, service_role;
ALTER FUNCTION app_private.job_autogen_run_v1(uuid, timestamptz) OWNER TO postgres;
REVOKE ALL ON FUNCTION app_private.job_autogen_run_v1(uuid, timestamptz) FROM PUBLIC, anon, authenticated, service_role;

COMMIT;
