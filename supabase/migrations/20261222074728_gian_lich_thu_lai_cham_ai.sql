-- AI chấm ảnh, lịch trình, tin Zalo và lý do dời: giãn các lần thử lại để nguồn AI trục trặc vài giờ không làm mất lượt,
-- và xếp lại 27 ảnh đã mất lượt ngày 22/12/2026.
--
-- TRIỆU CHỨNG: trưa 22/12/2026 nguồn AI trả lời chậm, 27 ảnh công việc dùng hết bốn lần thử rồi dừng hẳn ở «failed».
-- GỐC: sau mỗi lượt lỗi hàng đợi chỉ chờ 5, 10 rồi 15 phút, nên cả bốn lượt rơi trọn vào một đợt chậm khoảng 30 phút.
-- SỬA:
--   1. Chờ 5 phút, 1 giờ rồi 4 giờ. Vẫn bốn lượt, trải ra hơn 5 giờ; đợt chậm ngày 22/12 kéo dài ít nhất bốn giờ.
--   2. 27 ảnh đó quay lại hàng đợi, đổi đúng ba cột như khi chủ công ty bấm «Thử lại». Một ảnh chạy trước, các ảnh sau
--      chờ thêm 10 phút để người áp xem được kết quả thật. Chủ dự án đồng ý ghi thẳng dữ liệu ngày 22/12/2026.
-- PHẠM VI: trong work_ai_finish_v1 chỉ đổi biểu thức available_at, phần còn lại chép nguyên từ 20261218224742.
--   Dòng đang chờ giữ giờ hẹn cũ, lượt lỗi kế tiếp mới theo lịch mới.
-- LÙI LẠI: chạy lại định nghĩa hàm này ở 20261218224742. Ảnh đã xếp lại không cần lùi: hỏng nữa thì tự dừng ở «failed».
-- CHẠY LẠI: vô hại. Phần xếp lại chỉ nhận ảnh hết lượt trước 14:56 ngày 22/12/2026, lúc worker chờ lâu hơn lên production.

DO $requires$
BEGIN
  -- Thân đang chạy phải là bản 20261218224742 hoặc chính bản này, để không đè lên một thay đổi khác.
  IF coalesce((SELECT md5(prosrc) FROM pg_proc WHERE oid = to_regprocedure('public.work_ai_finish_v1(uuid,uuid,jsonb)')), '')
     NOT IN ('5968896be289d2684d87be4a9f4ca867', '523093241ca9b97a791c5c8e7907284f') THEN
    RAISE EXCEPTION 'gian_lich_thu_lai_cham_ai: work_ai_finish_v1 đang chạy khác bản đã đọc' USING ERRCODE = '55000';
  END IF;
END
$requires$;

CREATE OR REPLACE FUNCTION public.work_ai_finish_v1(p_id uuid, p_lease uuid, p_reply jsonb)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
 q app_private.work_ai_queue%ROWTYPE; res jsonb:=p_reply->'result'; d jsonb; src uuid; t text; answer jsonb;
 ok boolean:=false; m text:=left(coalesce(p_reply->>'model','unavailable'),180); why text;
BEGIN
 SELECT * INTO q FROM app_private.work_ai_queue WHERE id=p_id AND state='running' AND lease=p_lease AND available_at>now() FOR UPDATE;
 IF NOT FOUND THEN RETURN false; END IF;
 IF NOT app_private.work_ai_eligible_v1(q) THEN
   UPDATE app_private.work_ai_queue SET state='cancelled',lease=NULL WHERE id=p_id;
   RETURN false;
 END IF;
 IF q.kind='zalo' AND jsonb_typeof(res->'items')='array' AND jsonb_array_length(res->'items')<=50 THEN
   -- Một quản lý có thể có nhiều nick. So trùng trong cùng giao dịch giữa các lô đó.
   PERFORM pg_advisory_xact_lock(hashtextextended('ai_suggest:'||q.org||':'||q.actor,0));
   FOR d IN SELECT value FROM jsonb_array_elements(res->'items') LOOP
     IF coalesce(d->>'i','') !~ '^[1-9][0-9]?$' THEN CONTINUE; END IF;
     src:=q.source_ids[(d->>'i')::int]; t:=left(btrim(d->>'title'),160); why:=left(btrim(d->>'why'),240);
     IF src IS NULL OR coalesce(length(t),0)<3 OR coalesce(length(why),0)<2 THEN CONTINUE; END IF;
     IF NOT EXISTS(SELECT 1 FROM public.zalo_messages WHERE id=src AND account_id=q.account AND organization_id=q.org
         AND hidden_at IS NULL AND coalesce(status,'') NOT IN ('failed','deleted','recalled','revoked')) THEN CONTINUE; END IF;
     IF EXISTS (SELECT 1 FROM public.jobs WHERE organization_id=q.org AND assignee_id=q.actor
       AND (status='IN_PROGRESS' OR completion_time>now()-interval '7 days') AND lower(btrim(title))=lower(t))
       OR EXISTS(SELECT 1 FROM app_private.work_ai_suggestions WHERE org=q.org AND actor=q.actor AND lower(title)=lower(t)
          AND (state='new' OR created_at>now()-interval '7 days')) THEN CONTINUE; END IF;
     INSERT INTO app_private.work_ai_suggestions(queued,org,actor,account,binding,source,title,reason)
      VALUES(q.id,q.org,q.actor,q.account,q.binding,src,t,why) ON CONFLICT DO NOTHING;
   END LOOP;
   answer:=jsonb_build_object('count',(SELECT count(*) FROM app_private.work_ai_suggestions WHERE queued=p_id));
   ok:=true;
 ELSIF q.kind='reason' AND res->>'verdict' IN ('hop_ly','can_xem','khong_hop_ly') AND length(btrim(res->>'note')) BETWEEN 3 AND 900 THEN
   UPDATE public.job_deadline_changes SET ai_verdict=res->>'verdict',ai_note=res->>'note',ai_at=now(),ai_model=m,ai_prompt_version='work-reason-v1'
    WHERE id=q.ref AND organization_id=q.org AND actor_id=q.actor AND owner_decision IS NULL AND ai_verdict IS NULL
     AND status IN ('APPLIED','PENDING_OWNER');
   ok:=FOUND;
   answer:=jsonb_build_object('verdict',res->>'verdict');
 ELSIF q.kind IN ('photo','day') AND length(btrim(res->>'note')) BETWEEN 3 AND 900 AND
    ((q.kind='day' AND res->>'verdict' IN ('on_track','attention','insufficient'))
      OR (q.kind='photo' AND res->>'verdict' IN ('pass','redo','unclear'))) THEN
   answer:=jsonb_build_object('verdict',res->>'verdict','note',res->>'note','action',left(res->>'action',240));
   ok:=true;
 END IF;
 INSERT INTO public.ai_usage_logs(organization_id,user_id,provider,model,feature,status,prompt_tokens,completion_tokens,latency_ms)
 VALUES(q.org,q.actor,left(coalesce(p_reply->>'provider','unavailable'),50),m,'work_ai_'||q.kind,
   CASE WHEN ok THEN 'ok' ELSE 'upstream_error' END,coalesce((p_reply->>'prompt')::int,0),coalesce((p_reply->>'completion')::int,0),coalesce((p_reply->>'ms')::int,0));
 UPDATE app_private.work_ai_queue SET state=CASE WHEN ok THEN 'done' WHEN attempts>=4 THEN 'failed' ELSE 'pending' END,
   result=answer,model=m,reviewed_at=CASE WHEN ok THEN now() END,lease=NULL,
   -- attempts là số lượt vừa dùng. Chờ 5 phút, 1 giờ rồi 4 giờ để nguồn AI trục trặc cả buổi vẫn còn lượt.
   available_at=now()+CASE attempts WHEN 1 THEN interval '5 minutes' WHEN 2 THEN interval '1 hour' ELSE interval '4 hours' END
   WHERE id=p_id;
 RETURN ok;
END $function$;

DO $xep_lai$
DECLARE
  so_anh integer;
BEGIN
  WITH anh AS (
    SELECT q.id, row_number() OVER (ORDER BY q.queued_at, q.id) AS thu_tu
      FROM app_private.work_ai_queue q
     WHERE q.kind = 'photo' AND q.state = 'failed' AND q.work_day = DATE '2026-12-22'
       AND q.available_at < TIMESTAMPTZ '2026-12-22 14:56:00+07'
       AND app_private.work_ai_eligible_v1(q)
  )
  UPDATE app_private.work_ai_queue q
     SET state = 'pending', attempts = 0,
         available_at = now() + CASE WHEN anh.thu_tu = 1 THEN interval '0' ELSE interval '10 minutes' END
    FROM anh
   WHERE q.id = anh.id AND q.state = 'failed';
  GET DIAGNOSTICS so_anh = ROW_COUNT;
  IF so_anh > 27 THEN
    RAISE EXCEPTION 'gian_lich_thu_lai_cham_ai: thấy % ảnh, nhiều hơn 27 ảnh đã đếm', so_anh USING ERRCODE = '55000';
  END IF;
  RAISE NOTICE 'gian_lich_thu_lai_cham_ai: xếp lại % ảnh', so_anh;
END
$xep_lai$;
