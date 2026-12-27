-- A change to the public list freezes pending work, never authorizes undo.
-- Preserve exact job IDs across scheduled, event and one-shot replacements.
SET LOCAL lock_timeout = '5s';
ALTER TABLE app_private.zalo_sale_batches
  ADD COLUMN IF NOT EXISTS retained_jobs uuid[],
  ADD COLUMN IF NOT EXISTS replacement_key text,
  ADD COLUMN IF NOT EXISTS reviewed_fingerprint text,
  ADD COLUMN IF NOT EXISTS priority_rooms text[];

CREATE UNIQUE INDEX IF NOT EXISTS zalo_sale_replacement_key_idx
  ON app_private.zalo_sale_batches(organization_id,replacement_key) WHERE replacement_key IS NOT NULL;

-- An old worker cannot repost a retained message even if it ignores the skip list.
-- A divider/contact may depend on text or photos retained from an earlier run.
CREATE OR REPLACE FUNCTION app_private.zalo_check_retained_parts()
RETURNS trigger LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,app_private AS $$
DECLARE k text; part text; kept text[];
BEGIN
  k:=app_private.zalo_batch_key(NEW.payload,NEW.conversation_id);
  IF k IS NULL THEN RETURN NEW; END IF;
  part:=split_part(NEW.payload->>'automation_request_key',':'||NEW.conversation_id::text||':',2);
  SELECT array_agg(split_part(q.payload->>'automation_request_key',':'||q.conversation_id::text||':',2))
    INTO kept FROM app_private.zalo_sale_batches parent
    JOIN public.zalo_send_queue q ON q.id=ANY(parent.retained_jobs) AND q.organization_id=parent.organization_id
    WHERE parent.organization_id=NEW.organization_id AND parent.replacement_key=k AND q.conversation_id=NEW.conversation_id;
  IF kept IS NULL THEN RETURN NEW; END IF;
  IF part=ANY(kept) THEN RAISE EXCEPTION 'Tin phòng này đã có ở lượt trước' USING ERRCODE='PT409'; END IF;
  IF part='contact' OR part LIKE '%:divider' THEN
    NEW.payload:=NEW.payload||jsonb_build_object('sale_retained_parts',kept);
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION app_private.zalo_check_retained_parts() FROM PUBLIC,anon,authenticated,service_role;
DROP TRIGGER IF EXISTS zalo_check_retained_parts ON public.zalo_send_queue;
CREATE TRIGGER zalo_check_retained_parts BEFORE INSERT ON public.zalo_send_queue
  FOR EACH ROW WHEN (NEW.payload ? 'automation_request_key') EXECUTE FUNCTION app_private.zalo_check_retained_parts();

-- Finish the comparison phase with a versioned selection of job IDs. The existing
-- worker RPC still accepts plain text only to finish the rebuilding phase.
CREATE OR REPLACE FUNCTION public.zalo_worker_advance_sale_batch_v1(p_instance uuid,p_batch uuid,p_finish text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,app_private AS $$
DECLARE b app_private.zalo_sale_batches; a public.zalo_automations; shot public.zalo_automation_oneshots; why text;
  watch_job public.zalo_send_queue; missing boolean; t timestamptz:=clock_timestamp(); remaining integer;
  inherited uuid[]; posted uuid[]; selected uuid[]:='{}'; published jsonb; review jsonb; kept jsonb;
  needed integer; duration_sec integer; last_due timestamptz;
  selecting boolean:=COALESCE(starts_with(p_finish,'select-v1:'),false);
BEGIN
  PERFORM app_private.zalo_batch_lease(p_instance);
  SELECT * INTO STRICT b FROM app_private.zalo_sale_batches WHERE id=p_batch;
  PERFORM pg_advisory_xact_lock(hashtextextended('zalo_automation:'||b.organization_id::text,0));
  SELECT * INTO STRICT b FROM app_private.zalo_sale_batches WHERE id=p_batch FOR UPDATE;
  IF b.phase='active' THEN
    SELECT q.* INTO watch_job FROM public.zalo_send_queue q WHERE q.organization_id=b.organization_id AND q.status IN ('queued','processing')
      AND q.payload ? 'sale_batch_id' AND q.payload->>'sale_batch_id'=b.id::text ORDER BY q.created_at,q.id LIMIT 1;
    IF FOUND THEN
      SELECT * INTO a FROM public.zalo_automations WHERE organization_id=b.organization_id AND kind='broadcast_vacant';
      RETURN jsonb_build_object('phase','watching','job',watch_job.id,'org',b.organization_id,'fingerprint',b.fingerprint,'config',a.config);
    END IF;
  END IF;
  IF b.phase NOT IN ('recalling','rebuilding') THEN RETURN jsonb_build_object('phase',b.phase); END IF;
  IF EXISTS(SELECT 1 FROM public.zalo_automation_runs WHERE organization_id=b.organization_id AND kind='broadcast_vacant'
    AND mode='stopped' AND created_at>=b.created_at) THEN
    UPDATE public.zalo_send_queue SET status='failed',processed_at=t,last_error='CANCELLED_AUTOMATION: đã dừng thu hồi'
      WHERE organization_id=b.organization_id AND payload->>'sale_recall_batch'=b.id::text
        AND (status='queued' OR (status='processing' AND provider_started_at IS NULL));
    why:='Đợt đã dừng khẩn cấp.';
  ELSIF b.phase='rebuilding' AND EXISTS(SELECT 1 FROM app_private.zalo_sale_batches child
      WHERE child.organization_id=b.organization_id AND child.run_key='refresh:'||b.id::text AND child.phase<>'active') THEN
    why:='Đợt mới lại đổi nội dung và đã chuyển sang thu hồi.';
  ELSIF b.phase='recalling' AND (b.retained_jobs IS NULL OR
      (cardinality(b.retained_jobs)>0 AND NOT EXISTS(SELECT 1 FROM public.zalo_send_queue q
       WHERE q.organization_id=b.organization_id AND q.payload->>'sale_recall_batch'=b.id::text AND q.status<>'sent'))) THEN
    IF EXISTS(SELECT 1 FROM public.zalo_send_queue q WHERE q.organization_id=b.organization_id
      AND app_private.zalo_batch_key(q.payload,q.conversation_id)=b.run_key AND q.status IN ('queued','processing')) THEN
      RETURN jsonb_build_object('phase','draining');
    END IF;
    SELECT * INTO a FROM public.zalo_automations WHERE organization_id=b.organization_id AND kind='broadcast_vacant';
    SELECT * INTO shot FROM public.zalo_automation_oneshots WHERE organization_id=b.organization_id AND id=b.oneshot_id;
    IF b.retained_jobs IS NULL AND EXISTS(SELECT 1 FROM public.zalo_send_queue WHERE organization_id=b.organization_id
      AND payload->>'sale_recall_batch'=b.id::text) THEN
      -- Upgrade during a legacy blanket recall: never resume it or replay everything.
      UPDATE public.zalo_send_queue SET status='failed',processed_at=t,last_error='CANCELLED_AUTOMATION: dừng thu hồi cả đợt'
        WHERE organization_id=b.organization_id AND payload->>'sale_recall_batch'=b.id::text
          AND status IN ('queued','processing') AND provider_started_at IS NULL;
      why:='Đã dừng đợt thu hồi cũ, cần đối soát trước khi gửi tiếp.';
    ELSIF (b.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date<>(t AT TIME ZONE 'Asia/Ho_Chi_Minh')::date
       OR NOT app_private.zalo_in_allowed_hours_v1(t,a.config)
       OR (b.oneshot_id IS NULL AND a.enabled IS DISTINCT FROM true)
       OR (b.oneshot_id IS NOT NULL AND (shot.id IS NULL OR shot.status='cancelled'))
       OR EXISTS(SELECT 1 FROM public.zalo_automation_runs r WHERE r.organization_id=b.organization_id AND r.kind='broadcast_vacant'
          AND r.mode='failed' AND r.detail->>'sale_batch'=b.id::text AND r.detail->>'auto_halt'='true') THEN
      why:='Đợt đã dừng hoặc hết khung giờ. Giữ nguyên tin đã đăng.';
    ELSE
      -- A second edit during provider calls must compare against the survivors,
      -- never against posts already withdrawn, including across worker restarts.
      posted:=b.retained_jobs;
      IF posted IS NULL THEN
        SELECT retained_jobs INTO inherited FROM app_private.zalo_sale_batches
          WHERE organization_id=b.organization_id AND replacement_key=b.run_key;
        SELECT COALESCE(array_agg(q.id ORDER BY q.id),'{}'::uuid[]) INTO posted
          FROM public.zalo_send_queue q WHERE q.organization_id=b.organization_id AND
          (q.id=ANY(inherited) OR (app_private.zalo_batch_key(q.payload,q.conversation_id)=b.run_key AND
            (q.status='sent' OR (q.status='failed' AND (q.provider_started_at IS NOT NULL OR q.result->>'outcome'='unknown')))));
        IF inherited IS NOT NULL AND NOT (inherited <@ posted) THEN RAISE EXCEPTION 'Thiếu tin đã giữ từ lượt trước'; END IF;
      END IF;
      IF b.priority_rooms IS NULL THEN
        UPDATE app_private.zalo_sale_batches SET priority_rooms=ARRAY(
          SELECT DISTINCT split_part(split_part(q.payload->>'automation_request_key',':room:',2),':',1)
          FROM public.zalo_send_queue q WHERE q.organization_id=b.organization_id AND q.id=ANY(posted)
            AND q.payload->>'automation_request_key' LIKE '%:room:%')
          WHERE id=b.id RETURNING * INTO b;
      END IF;
      IF p_finish IS NULL AND cardinality(posted)>0 THEN
        SELECT jsonb_agg(jsonb_build_object('id',q.id,'conv',q.conversation_id,'account',q.account_id,
          'part',split_part(q.payload->>'automation_request_key',':'||q.conversation_id::text||':',2),
          'body',q.payload->>'body','paths',jsonb_path_query_array(q.payload,'$.attachments[*].path'),
          'uncertain',q.status<>'sent') ORDER BY q.id) INTO published
          FROM public.zalo_send_queue q WHERE q.organization_id=b.organization_id AND q.id=ANY(posted);
        RETURN jsonb_build_object('phase','comparing','org',b.organization_id,'mode',b.mode,'recipients',b.recipients,
          'rooms',b.event_rooms,'oneshot',b.oneshot_id,'config',a.config,'posted',published,'reviewed',b.reviewed_fingerprint,'priority_rooms',b.priority_rooms);
      END IF;
      IF p_finish IS NOT NULL THEN
        IF NOT selecting THEN RAISE EXCEPTION 'Thiếu kết quả so sánh tin phòng'; END IF;
        review:=substr(p_finish,length('select-v1:')+1)::jsonb;
        IF review->>'stop'='true' THEN
          why:='Chưa xác minh được nội dung thay thế an toàn. Giữ nguyên các tin đã đăng.';
        ELSE
          IF jsonb_typeof(review->'replace') IS DISTINCT FROM 'array' OR COALESCE(review->>'fingerprint','') !~ '^[a-f0-9]{64}$'
            THEN RAISE EXCEPTION 'Danh sách tin cần sửa không hợp lệ'; END IF;
          selected:=ARRAY(SELECT DISTINCT value::uuid FROM jsonb_array_elements_text(review->'replace'));
          IF NOT (selected <@ posted) OR EXISTS(SELECT 1 FROM public.zalo_send_queue q
            WHERE q.id=ANY(selected) AND (q.status<>'sent' OR q.organization_id<>b.organization_id
              OR NOT (q.conversation_id=ANY(b.recipients)) OR (b.oneshot_id IS NULL AND NOT COALESCE(a.config->'recipients' ? q.conversation_id::text,false))
              OR (b.oneshot_id IS NOT NULL AND NOT (q.conversation_id=ANY(shot.recipients))))) THEN
            RAISE EXCEPTION 'Tin cần sửa ngoài phạm vi đợt đăng' USING ERRCODE='PT409';
          END IF;
          -- Capacity and hours are checked while holding the organization lock,
          -- before deleting even one confirmed post. Include the final summary.
          IF cardinality(selected)>0 THEN
            needed:=(review->>'needed')::integer;
            duration_sec:=(review->>'duration')::integer;
            IF needed IS NULL OR needed<0 OR duration_sec IS NULL OR duration_sec NOT BETWEEN 0 AND 86400 THEN
              RAISE EXCEPTION 'Thiếu dự tính số tin và thời gian đăng lại';
            END IF;
            remaining:=app_private.zalo_config_int_v1(a.config#>'{antiSpam,dailyCap}',120,2000)-
              app_private.zalo_oneshot_tin_hom_nay_v1(b.organization_id,t);
            last_due:=greatest(t,to_timestamp(app_private.zalo_batch_next_start(b.organization_id,t,a.config)/1000.0))
              +make_interval(secs=>duration_sec);
            IF needed>remaining OR (last_due AT TIME ZONE 'Asia/Ho_Chi_Minh')::date<>(t AT TIME ZONE 'Asia/Ho_Chi_Minh')::date
              OR NOT app_private.zalo_in_allowed_hours_v1(last_due,a.config) THEN
              why:='Không đủ hạn mức hoặc thời gian để đăng lại. Giữ nguyên các tin đã đăng.';
            END IF;
          END IF;
          -- Reject a blanket deletion of multiple rooms even on a bad comparison.
          IF EXISTS(SELECT 1 FROM public.zalo_send_queue q WHERE q.id=ANY(posted)
              AND q.payload->>'automation_request_key' LIKE '%:room:%' GROUP BY q.conversation_id
              HAVING bool_and(q.id=ANY(selected)) AND
                count(DISTINCT split_part(split_part(q.payload->>'automation_request_key',':room:',2),':',1))>1) THEN
            why:='Dừng để đối soát vì thay đổi sẽ thu hồi toàn bộ các phòng đã đăng.';
          END IF;
        END IF;
      END IF;
      IF why IS NULL THEN
        WITH targets AS (
          SELECT q.user_id,q.account_id,q.conversation_id,x.id FROM public.zalo_send_queue q
          CROSS JOIN LATERAL (SELECT q.message_id AS id UNION SELECT value::uuid FROM jsonb_array_elements_text(q.payload->'message_ids')) x
          WHERE q.organization_id=b.organization_id AND q.id=ANY(selected) AND q.status='sent'
        ), receipts AS MATERIALIZED (
          SELECT x.*,m.zalo_msg_id,m.cli_msg_id FROM targets x LEFT JOIN public.zalo_messages m
            ON m.id=x.id AND m.organization_id=b.organization_id AND m.account_id=x.account_id
              AND m.conversation_id=x.conversation_id AND m.direction='out' AND m.msg_type<>'sys'
        ), enqueue_recalls AS (
          INSERT INTO public.zalo_send_queue(user_id,organization_id,account_id,conversation_id,channel,status,payload)
            SELECT r.user_id,b.organization_id,r.account_id,r.conversation_id,'personal','queued',jsonb_build_object(
              'action','recall','sale_recall_batch',b.id,'sale_recall_message',r.id,'sale_edit_v1',true,
              'target_msg_id',r.zalo_msg_id,'target_cli_msg_id',r.cli_msg_id)
              FROM receipts r WHERE NOT EXISTS(SELECT 1 FROM receipts m WHERE NULLIF(m.zalo_msg_id,'') IS NULL)
        )
        SELECT EXISTS(SELECT 1 FROM receipts m WHERE NULLIF(m.zalo_msg_id,'') IS NULL) INTO missing;
        IF missing THEN why:='Chưa đủ biên nhận cho tin cần sửa, giữ nguyên tin đã đăng.';
        ELSE
          UPDATE app_private.zalo_sale_batches SET retained_jobs=ARRAY(SELECT unnest(posted) EXCEPT SELECT unnest(selected)),
            reviewed_fingerprint=review->>'fingerprint' WHERE id=b.id RETURNING * INTO b;
        END IF;
      END IF;
    END IF;
  ELSIF selecting THEN
    RETURN jsonb_build_object('phase',CASE WHEN b.phase='rebuilding' THEN 'retry' ELSE b.phase END);
  ELSIF p_finish IS NOT NULL THEN
    IF b.phase<>'rebuilding' THEN RAISE EXCEPTION 'Đợt chưa sẵn sàng gửi lại'; END IF;
    why:=p_finish;
  END IF;
  IF why IS NULL AND b.phase='recalling' THEN
    IF EXISTS(SELECT 1 FROM public.zalo_send_queue r WHERE r.organization_id=b.organization_id
      AND r.payload->>'sale_recall_batch'=b.id::text AND r.status IN ('queued','processing')) THEN
      RETURN jsonb_build_object('phase','recalling');
    END IF;
    IF EXISTS(SELECT 1 FROM public.zalo_send_queue r WHERE r.organization_id=b.organization_id
      AND r.payload->>'sale_recall_batch'=b.id::text AND r.status<>'sent') THEN why:='Cần đối soát tin thu hồi thiếu biên nhận Zalo.'; END IF;
  END IF;
  IF why IS NULL AND b.retained_jobs IS NULL THEN why:='Đợt cũ thiếu kết quả so sánh, không tự đăng lại.'; END IF;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('conv',q.conversation_id,'part',
    split_part(q.payload->>'automation_request_key',':'||q.conversation_id::text||':',2),'uncertain',q.status<>'sent') ORDER BY q.id),'[]'::jsonb)
    INTO kept FROM public.zalo_send_queue q WHERE q.organization_id=b.organization_id AND q.id=ANY(b.retained_jobs);
  IF why IS NULL AND jsonb_array_length(kept)<>cardinality(b.retained_jobs) THEN
    why:='Thiếu tin đã giữ. Dừng gửi bổ sung để tránh đăng trùng.';
  END IF;
  SELECT * INTO a FROM public.zalo_automations WHERE organization_id=b.organization_id AND kind='broadcast_vacant';
  IF a.enabled AND (b.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date=(t AT TIME ZONE 'Asia/Ho_Chi_Minh')::date THEN
    UPDATE public.zalo_automations SET stats=COALESCE(stats,'{}')||jsonb_build_object(
      'sentDate',to_char(t AT TIME ZONE 'Asia/Ho_Chi_Minh','YYYY-MM-DD'),'sentToday',app_private.zalo_oneshot_tin_hom_nay_v1(b.organization_id,t),
      'nextScheduledStart',app_private.zalo_batch_next_start(b.organization_id,t,a.config))
      WHERE id=a.id AND enabled;
  END IF;
  SELECT * INTO shot FROM public.zalo_automation_oneshots WHERE organization_id=b.organization_id AND id=b.oneshot_id;
  IF why IS NULL THEN
    IF (t AT TIME ZONE 'Asia/Ho_Chi_Minh')::date<>(b.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date
      OR NOT app_private.zalo_in_allowed_hours_v1(t,a.config) THEN why:='Đợt gửi đã hết khung giờ.';
    ELSIF b.oneshot_id IS NULL AND a.enabled IS DISTINCT FROM true THEN why:='Đã tắt lịch gửi.';
    ELSIF b.oneshot_id IS NOT NULL AND (shot.id IS NULL OR shot.status='cancelled') THEN why:='Lượt gửi một lần đã bị huỷ.';
    END IF;
  END IF;
  IF why IS NULL AND b.oneshot_id IS NOT NULL THEN
    INSERT INTO public.zalo_automation_oneshots(organization_id,mode,recipients,run_at,send_now,origin,created_by,request_id,request_fingerprint,result)
      VALUES(b.organization_id,shot.mode,shot.recipients,t,true,shot.origin,shot.created_by,'refresh:'||b.id,md5(b.id::text),
        jsonb_build_object('sale_refresh_parent',b.id,'retained',kept,'priority_rooms',b.priority_rooms,'earliest_start',app_private.zalo_batch_next_start(b.organization_id,t,a.config)))
      ON CONFLICT(organization_id,request_id) DO NOTHING;
    IF NOT EXISTS(SELECT 1 FROM public.zalo_automation_oneshots WHERE organization_id=b.organization_id
      AND request_id='refresh:'||b.id AND result->>'sale_refresh_parent'=b.id::text) THEN
      RAISE EXCEPTION 'Mã lượt gửi mới đã thuộc yêu cầu khác';
    END IF;
    UPDATE app_private.zalo_sale_batches SET replacement_key='oneshot:'||(SELECT id::text FROM public.zalo_automation_oneshots
        WHERE organization_id=b.organization_id AND request_id='refresh:'||b.id) WHERE id=b.id;
    why:='Đã đối chiếu và tạo lượt bổ sung một lần.';
  END IF;
  IF why IS NULL THEN
    remaining:=greatest(0,app_private.zalo_config_int_v1(a.config#>'{antiSpam,dailyCap}',120,2000)-
      app_private.zalo_oneshot_tin_hom_nay_v1(b.organization_id,t));
    remaining:=COALESCE(b.rebuild_budget,remaining);
    IF remaining>0 THEN
      UPDATE app_private.zalo_sale_batches SET phase='rebuilding',replacement_key='refresh:'||b.id,rebuild_budget=remaining,
        rebuild_start=COALESCE(b.rebuild_start,app_private.zalo_batch_next_start(b.organization_id,t,a.config))
        WHERE id=b.id RETURNING * INTO b;
      RETURN jsonb_build_object('phase','rebuilding','org',b.organization_id,'run_key','refresh:'||b.id,
        'earliest_start',b.rebuild_start,'mode',b.mode,'recipients',b.recipients,'rooms',b.event_rooms,'config',a.config,'remaining',remaining,'retained',kept,'priority_rooms',b.priority_rooms);
    END IF;
    why:='Đã chạm trần gửi trong ngày.';
  END IF;
  UPDATE app_private.zalo_sale_batches SET phase='closed' WHERE id=b.id;
  INSERT INTO public.zalo_automation_runs(organization_id,kind,mode,reason,detail)
    VALUES(b.organization_id,'broadcast_vacant',CASE WHEN why LIKE 'Đã đối chiếu%' THEN 'event' ELSE 'failed' END,
      why,jsonb_build_object('sale_batch',b.id));
  RETURN jsonb_build_object('phase','closed','reason',why);
END $$;


CREATE OR REPLACE FUNCTION public.zalo_worker_stop_sale_batch_v1(p_instance uuid,p_job uuid) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,app_private AS $$
DECLARE job public.zalo_send_queue; batch app_private.zalo_sale_batches; k text; ids uuid[]; room_ids uuid[]; m text; shot uuid;
BEGIN
  PERFORM app_private.zalo_batch_lease(p_instance);
  SELECT * INTO job FROM public.zalo_send_queue WHERE id=p_job;
  k:=app_private.zalo_batch_key(job.payload,job.conversation_id);
  IF k IS NULL THEN RETURN false; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('zalo_automation:'||job.organization_id::text,0));
  SELECT * INTO job FROM public.zalo_send_queue WHERE id=p_job FOR UPDATE;
  SELECT * INTO batch FROM app_private.zalo_sale_batches WHERE organization_id=job.organization_id AND run_key=k FOR UPDATE;
  IF batch.phase IN ('recalling','rebuilding','closed') THEN RETURN true; END IF;
  IF job.status NOT IN ('queued','processing') THEN RETURN false; END IF;
  IF batch.id IS NULL THEN
    -- Only adopt a legacy run when one of its still-live jobs actually observes a stale snapshot.
    SELECT array_agg(DISTINCT q.conversation_id),
      array_agg(DISTINCT substring(q.payload->>'automation_request_key' FROM ':room:([0-9a-f-]{36})')::uuid)
        FILTER (WHERE q.payload->>'automation_request_key' LIKE '%:room:%')
      INTO ids,room_ids FROM public.zalo_send_queue q WHERE q.organization_id=job.organization_id
        AND app_private.zalo_batch_key(q.payload,q.conversation_id)=k;
    shot:=(job.payload->>'oneshot_id')::uuid;
    IF shot IS NOT NULL THEN SELECT mode INTO m FROM public.zalo_automation_oneshots WHERE organization_id=job.organization_id AND id=shot;
    ELSIF k LIKE 'event:%' THEN m:='event';
    ELSE
      SELECT COALESCE(r.detail->>'che_do_dinh_gui',r.mode) INTO m FROM public.zalo_automation_runs r
        WHERE r.organization_id=job.organization_id AND r.kind='broadcast_vacant'
          AND r.mode IN ('full','compact','failed') AND r.detail ? 'gio_hen'
          AND (r.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date=(job.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date
          AND (length(k)=20 OR right(k,5)=r.detail->>'gio_hen')
        ORDER BY abs(extract(epoch FROM r.created_at-job.created_at)) LIMIT 1;
    END IF;
    IF m IS NULL OR m NOT IN ('event','full','compact') THEN RAISE EXCEPTION 'Chưa nhận diện được chế độ đợt gửi cũ'; END IF;
    INSERT INTO app_private.zalo_sale_batches(organization_id,run_key,mode,recipients,event_rooms,oneshot_id,created_at)
      VALUES(job.organization_id,k,m,ids,CASE WHEN m='event' THEN room_ids END,shot,job.created_at) RETURNING * INTO batch;
  END IF;
  UPDATE app_private.zalo_sale_batches SET phase='recalling' WHERE id=batch.id;
  WITH stopped AS (
    UPDATE public.zalo_send_queue q SET status='failed',processed_at=clock_timestamp(),
      result=COALESCE(q.result,'{}'::jsonb)||jsonb_build_object('sale_batch_unreserved',q.provider_started_at IS NULL),
      last_error='SALE_BATCH_REPLACED: dừng đợt cũ vì danh sách phòng đã đổi'
    WHERE q.organization_id=batch.organization_id AND (q.status='queued' OR (q.status='processing' AND q.provider_started_at IS NULL))
      AND app_private.zalo_batch_key(q.payload,q.conversation_id)=k
    RETURNING q.message_id,q.payload,q.organization_id,q.conversation_id,q.account_id
  )
  UPDATE public.zalo_messages m SET status='failed' FROM stopped s WHERE m.organization_id=s.organization_id
    AND m.account_id=s.account_id AND m.conversation_id=s.conversation_id AND m.status='pending'
    AND (m.id=s.message_id OR s.payload->'message_ids' ? m.id::text);
  INSERT INTO public.zalo_automation_runs(organization_id,kind,mode,reason,detail)
    VALUES(batch.organization_id,'broadcast_vacant','event','Danh sách phòng đã đổi. Đang đối chiếu từng tin đã đăng.',jsonb_build_object('sale_batch',batch.id));
  RETURN true;
END $$;

REVOKE ALL ON FUNCTION public.zalo_worker_stop_sale_batch_v1(uuid,uuid),
  public.zalo_worker_advance_sale_batch_v1(uuid,uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.zalo_worker_stop_sale_batch_v1(uuid,uuid),
  public.zalo_worker_advance_sale_batch_v1(uuid,uuid,text) TO service_role;
