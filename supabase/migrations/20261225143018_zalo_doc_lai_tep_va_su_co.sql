-- Đọc lại tệp lỗi và yêu cầu thoát nước có lời hứa xử lý nhưng chưa có gợi ý.
-- Chỉ chạy khi worker đồng bộ chính nick đang được giao, không quét lại toàn bộ lịch sử.
CREATE OR REPLACE FUNCTION app_private.work_ai_enqueue_v1(p_org uuid,p_day date,p_mode text,p_actor uuid DEFAULT NULL)
RETURNS integer LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=''
AS $fn$
DECLARE
 cfg app_private.work_ai_settings%ROWTYPE;
 b record; grp record; n integer:=0; k integer; qid uuid;
 lo timestamptz:=p_day::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh';
 hi timestamptz:=(p_day+1)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh';
BEGIN
 SELECT * INTO cfg FROM app_private.work_ai_settings WHERE org=p_org;
 IF NOT FOUND THEN RETURN 0; END IF;
 IF cfg.timeline AND p_mode IN ('day','night') THEN
   INSERT INTO app_private.work_ai_queue(org,actor,kind,ref,work_day)
     SELECT DISTINCT p_org,m.user_id,'day',m.user_id,p_day
     FROM public.organization_memberships m WHERE m.organization_id=p_org AND m.status='ACTIVE'
      AND NOT app_private.ie_actor_is_company_owner_v1(p_org,m.user_id)
      AND (p_actor IS NULL OR m.user_id=p_actor)
      AND (EXISTS(SELECT 1 FROM public.building_duties d JOIN public.buildings h ON h.id=d.building_id
                   WHERE h.organization_id=p_org AND d.manager_user_id=m.user_id AND NOT d.excluded)
        OR EXISTS(SELECT 1 FROM public.jobs j WHERE j.organization_id=p_org AND j.assignee_id=m.user_id
          AND ((j.deadline>=lo AND j.deadline<hi) OR (j.completion_time>=lo AND j.completion_time<hi)))
        OR EXISTS(SELECT 1 FROM public.inspection_sessions x WHERE x.organization_id=p_org AND x.user_id=m.user_id AND x.session_date=p_day)
        OR EXISTS(SELECT 1 FROM public.staff_activity_events x WHERE x.organization_id=p_org AND x.actor_id=m.user_id AND x.occurred_at>=lo AND x.occurred_at<hi))
     ON CONFLICT (org,kind,ref,work_day) DO NOTHING;
   GET DIAGNOSTICS k=ROW_COUNT; n:=n+k;
 END IF;
 IF cfg.photos AND p_mode IN ('photo','night') THEN
   INSERT INTO app_private.work_ai_queue(org,actor,kind,ref,work_day,building,area)
    SELECT p_org,s.user_id,'photo',p.id,s.session_date,s.building_id,p.slot
    FROM public.inspection_photos p JOIN public.inspection_sessions s ON p.session_id=s.id AND s.organization_id=p.organization_id
    WHERE p.organization_id=p_org AND s.type='FULL' AND s.status='passed' AND s.session_date=p_day
     AND EXISTS(SELECT 1 FROM jsonb_array_elements(s.checklist) c WHERE c->>'key'=p.slot)
     AND (p_actor IS NULL OR s.user_id=p_actor)
    ON CONFLICT (org,kind,ref,work_day) DO NOTHING;
   GET DIAGNOSTICS k=ROW_COUNT; n:=n+k;
 END IF;
 IF cfg.zalo AND (p_mode IN ('zalo','night') OR p_mode LIKE 'zalo-live:%') THEN
   -- Tin đến trễ và lần khởi động đầu tiên: tối đa bảy ngày, không trước lần gán và hợp đồng.
   IF p_mode LIKE 'zalo-live:%' THEN lo:=lo-interval '6 days'; END IF;
   FOR b IN SELECT a.* FROM app_private.work_ai_accounts a JOIN public.zalo_accounts z ON z.id=a.account AND z.organization_id=a.org
     WHERE a.org=p_org AND (p_actor IS NULL OR a.manager=p_actor) AND app_private.org_active_member_v1(a.org,a.manager)
       AND (p_mode IN ('zalo','night') OR p_mode='zalo-live:'||a.account::text)
     ORDER BY a.account FOR UPDATE OF a LOOP
     -- Khi nick vừa được đối chiếu, cho lô thiếu bằng chứng thêm đúng một lần đọc.
     -- Dùng cùng hàng, cùng nguồn. Claim sẽ tăng attempts từ 1 lên 2 nên không tự lặp.
     IF p_mode='zalo-live:'||b.account::text AND p_actor=b.manager THEN
       WITH scope AS MATERIALIZED (
         SELECT conversation,building,room,valid_from FROM app_private.work_ai_room_scope_v1(p_org,b.account,b.binding)
         WHERE checked_at>now()-interval '45 minutes'
       )
       UPDATE app_private.work_ai_queue q SET state='pending',lease=NULL,available_at=now()
       WHERE q.org=p_org AND q.actor=b.manager AND q.account=b.account AND q.binding=b.binding
         AND q.kind='zalo' AND q.building IS NOT NULL AND q.state='done' AND q.attempts=1
         AND q.reviewed_at<=now()-interval '5 minutes' AND q.work_day BETWEEN p_day-6 AND p_day
         AND NOT EXISTS (SELECT FROM app_private.work_ai_suggestions s WHERE s.queued=q.id AND s.state<>'new')
         AND EXISTS (
           SELECT FROM public.zalo_messages m
           JOIN scope x ON x.conversation=m.conversation_id
           WHERE m.id=ANY(q.source_ids) AND m.account_id=q.account AND m.organization_id=q.org
             AND x.building=q.building AND x.room=q.area AND m.direction='in' AND m.hidden_at IS NULL
             AND coalesce(m.status,'') NOT IN ('failed','recalled','deleted','revoked')
             AND coalesce(m.sent_at,m.created_at) BETWEEN greatest(lo,x.valid_from) AND now()
             AND (
               (m.msg_type IN ('image','voice','video') AND (q.result->>'unreadable')::int>0)
               OR (m.msg_type='text' AND q.result->>'count'='0'
                 AND lower(m.body) ~ '(nghẹt|nghẽn|tắc|nghet|nghen|tac|nước.{0,24}(không|ko|k) (chảy|thoát|rút)|nuoc.{0,24}(khong|ko|k) (chay|thoat|rut)|thoát nước không được|mất khả năng thoát nước)'
                 AND EXISTS (
                   SELECT FROM public.zalo_messages reply
                   WHERE reply.organization_id=q.org AND reply.account_id=q.account AND reply.conversation_id=m.conversation_id
                     AND reply.direction='out' AND reply.msg_type='text' AND reply.hidden_at IS NULL
                     AND coalesce(reply.status,'') NOT IN ('failed','recalled','deleted','revoked')
                     AND coalesce(reply.sent_at,reply.created_at)>coalesce(m.sent_at,m.created_at)
                     AND coalesce(reply.sent_at,reply.created_at)<=least(now(),coalesce(m.sent_at,m.created_at)+interval '6 hours')
                     AND lower(reply.body) ~ '(ghé|ghe|qua|đến|tới|den|toi|xuống|xuong).{0,36}(làm|sửa|xử lý|kiểm tra|lam|sua|xu ly|kiem tra|xem|thông cống|thong cong)'
                 )
                 AND NOT EXISTS (
                   SELECT FROM public.zalo_messages done
                   WHERE done.organization_id=q.org AND done.account_id=q.account AND done.conversation_id=m.conversation_id
                     AND done.msg_type='text' AND done.hidden_at IS NULL
                     AND coalesce(done.status,'') NOT IN ('failed','recalled','deleted','revoked')
                     AND coalesce(done.sent_at,done.created_at)>coalesce(m.sent_at,m.created_at)
                     AND coalesce(done.sent_at,done.created_at)<=now()
                     AND lower(done.body) ~ '(xong|hủy|huỷ|không cần|khỏi (qua|ghé)|hết (nghẹt|tắc)|đã (sửa|xử lý|thông)|ổn rồi|khong can|on roi)'
                     AND lower(done.body) !~ '(chưa (xong|sửa|xử lý|thông|làm)|xong chưa|vẫn (còn |bị )?(nghẹt|tắc|không thoát))'
                 )
               )
             )
         );
       GET DIAGNOSTICS k=ROW_COUNT; n:=n+k;
     END IF;
     FOR grp IN
       WITH lines AS (
        SELECT m.id,m.conversation_id,m.direction,x.building,x.room,coalesce(m.sent_at,m.created_at) AS at_time,
          count(*) FILTER(WHERE m.msg_type<>'text') OVER(PARTITION BY m.conversation_id ORDER BY coalesce(m.sent_at,m.created_at),m.id) AS media_n,
          row_number() OVER(PARTITION BY m.conversation_id ORDER BY coalesce(m.sent_at,m.created_at),m.id) rn
        FROM app_private.work_ai_room_scope_v1(p_org,b.account,b.binding) x
        JOIN public.zalo_messages m ON m.conversation_id=x.conversation AND m.organization_id=p_org AND m.account_id=b.account
        WHERE x.checked_at>now()-interval '45 minutes' AND m.hidden_at IS NULL AND m.direction='in'
          AND coalesce(m.sent_at,m.created_at)>=greatest(lo,x.valid_from)
          AND coalesce(m.sent_at,m.created_at)<hi AND coalesce(m.sent_at,m.created_at)<=now()
          AND ((m.msg_type='text' AND length(btrim(m.body))>0) OR m.msg_type IN ('image','voice','video'))
          AND coalesce(m.status,'') NOT IN ('failed','recalled','deleted','revoked')
          AND NOT EXISTS(SELECT 1 FROM app_private.work_ai_seen xseen WHERE xseen.message_id=m.id)
       )
       SELECT array_agg(id ORDER BY rn) ids,building,room,
         (max(at_time) AT TIME ZONE 'Asia/Ho_Chi_Minh')::date AS source_day
       FROM lines GROUP BY conversation_id,building,room,(rn-1)/25,greatest(media_n-1,0)/3
       ORDER BY max(at_time) DESC
     LOOP
       INSERT INTO app_private.work_ai_queue(org,actor,kind,ref,work_day,account,binding,source_ids,building,area)
         VALUES(p_org,b.manager,'zalo',grp.ids[1],grp.source_day,b.account,b.binding,grp.ids,grp.building,grp.room) RETURNING id INTO qid;
       INSERT INTO app_private.work_ai_seen(org,account,message_id,queued)
         SELECT p_org,b.account,unnest(grp.ids),qid;
       n:=n+1;
     END LOOP;
   END LOOP;
 END IF;
 RETURN n;
END $fn$;
REVOKE ALL ON FUNCTION app_private.work_ai_enqueue_v1(uuid,date,text,uuid) FROM PUBLIC,anon,authenticated,service_role;
