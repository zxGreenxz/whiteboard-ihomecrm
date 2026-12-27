-- Chỉ thay nhịp phát hiện ảnh mới, giữ lịch đêm, giới hạn, khoá và vé một lần.
-- Xếp trùng được chặn bởi work_ai_enqueue_v1 theo công ty, loại, ảnh và ngày.
-- Khôi phục bằng một migration mới với định nghĩa work_ai_tick_v1 ở 20261218224742.
-- Khi đồng bộ TEST, scripts/test-env/hau-ky.mjs thay đúng host trong thân hàm.
DO $check$
DECLARE
 src text;
 test_ref text;
BEGIN
 SELECT replace(prosrc,chr(13),'') INTO src FROM pg_proc
   WHERE oid=to_regprocedure('app_private.work_ai_tick_v1()');
 IF to_regclass('test_env.danh_dau') IS NOT NULL THEN
   SELECT min(d.ref) INTO test_ref FROM test_env.danh_dau d HAVING count(*)=1;
   IF test_ref IS NULL OR test_ref !~ '^[a-z0-9]{20}$' OR test_ref='tryymsxyyckgbrmmvozx' THEN
     RAISE EXCEPTION 'Sai đích TEST' USING ERRCODE='55000';
   END IF;
   src:=replace(src,'https://'||test_ref||'.supabase.co/','https://tryymsxyyckgbrmmvozx.supabase.co/');
 END IF;
 IF coalesce(md5(src),'')
   NOT IN ('8e50bd13c49ddc77b0763a8d16c14e1a','0d27b66c2049f7a6af404b8360860163') THEN
   RAISE EXCEPTION 'work_ai_tick_v1 đã đổi, kiểm tra lại trước khi áp dụng' USING ERRCODE='55000';
 END IF;
END
$check$;

CREATE OR REPLACE FUNCTION app_private.work_ai_tick_v1()
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
 local_now timestamp:=now() AT TIME ZONE 'Asia/Ho_Chi_Minh'; quarter_hour boolean:=extract(minute FROM local_now)::int % 15=0;
 cfg record; ticket uuid; n int;
BEGIN
 IF to_regclass('test_env.danh_dau') IS NOT NULL OR NOT pg_try_advisory_xact_lock(hashtextextended('work_ai_tick',0)) THEN RETURN; END IF;
 IF quarter_hour THEN
   PERFORM app_private.work_queue_reasons_v1();
 END IF;
 IF NOT EXISTS(SELECT 1 FROM app_private.work_ai_settings WHERE timeline OR photos OR zalo)
   AND NOT EXISTS(SELECT 1 FROM app_private.work_ai_queue WHERE kind='reason' AND state IN ('pending','running')) THEN RETURN; END IF;
 DELETE FROM app_private.work_ai_dispatch WHERE expires<=now();
 UPDATE app_private.work_ai_queue SET state='failed',lease=NULL WHERE state='running' AND attempts>=4 AND available_at<=now();
 IF extract(minute FROM local_now)::int % 3 = 0 THEN
   FOR cfg IN SELECT * FROM app_private.work_ai_settings WHERE timeline OR photos OR zalo LOOP
     BEGIN
       -- Các nhịp xen kẽ chỉ xếp ảnh nếu có phiên vừa đạt. Quét bù mỗi 15 phút như cũ.
       IF cfg.photos AND (quarter_hour OR EXISTS (
         SELECT 1 FROM public.inspection_sessions s
         WHERE s.organization_id=cfg.org AND s.type='FULL' AND s.status='passed'
           AND s.session_date=local_now::date AND s.ended_at>=now()-interval '4 minutes'
       )) THEN
         PERFORM app_private.work_ai_enqueue_v1(cfg.org,local_now::date,'photo');
       END IF;
       IF quarter_hour AND local_now::time>=time '01:00' AND local_now::time<time '06:00' THEN
         PERFORM app_private.work_ai_enqueue_v1(cfg.org,local_now::date-1,'night');
       END IF;
     EXCEPTION WHEN OTHERS THEN
       PERFORM app_private.job_autogen_log_error_v1(cfg.org,'WORK_AI',now(),SQLSTATE,'Lỗi xếp hàng đánh giá',NULL);
     END;
   END LOOP;
 END IF;
 SELECT count(*) INTO n FROM (SELECT 1 FROM app_private.work_ai_queue x
   WHERE x.state IN ('pending','running') AND x.available_at<=now() AND x.attempts<4
     AND app_private.work_ai_eligible_v1(x)
     AND (SELECT count(*) FROM public.ai_usage_logs l WHERE l.organization_id=x.org AND l.feature='work_ai_'||x.kind
       AND l.created_at>=date_trunc('day',now() AT TIME ZONE 'Asia/Ho_Chi_Minh') AT TIME ZONE 'Asia/Ho_Chi_Minh')
        < CASE x.kind WHEN 'photo' THEN 200 WHEN 'day' THEN 60 ELSE 240 END LIMIT 3) ready;
 FOR i IN 1..n LOOP
   INSERT INTO app_private.work_ai_dispatch(expires) VALUES(now()+interval '90 seconds') RETURNING nonce INTO ticket;
   PERFORM net.http_post(url:='https://tryymsxyyckgbrmmvozx.supabase.co/functions/v1/ai-review-worker',
     headers:=jsonb_build_object('Content-Type','application/json','x-work-dispatch',ticket::text),
     body:='{}'::jsonb,timeout_milliseconds:=60000);
 END LOOP;
END $function$;

-- Giữ nguyên đích của bản sao TEST. Nhánh TEST vẫn thoát trước khi phát vé.
DO $test_host$
DECLARE
 test_ref text;
BEGIN
 IF to_regclass('test_env.danh_dau') IS NOT NULL THEN
   SELECT d.ref INTO STRICT test_ref FROM test_env.danh_dau d;
   IF test_ref IS NULL OR test_ref !~ '^[a-z0-9]{20}$' OR test_ref='tryymsxyyckgbrmmvozx' THEN
     RAISE EXCEPTION 'Sai đích TEST' USING ERRCODE='55000';
   END IF;
   EXECUTE replace(pg_get_functiondef('app_private.work_ai_tick_v1()'::regprocedure),
     'https://tryymsxyyckgbrmmvozx.supabase.co/','https://'||test_ref||'.supabase.co/');
 END IF;
END
$test_host$;
