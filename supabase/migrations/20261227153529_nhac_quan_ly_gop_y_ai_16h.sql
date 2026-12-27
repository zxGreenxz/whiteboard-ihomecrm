-- Lịch của nhóm làm việc đã xác nhận. Không ghi mã tài khoản hay mã hội thoại thật vào Git.
-- Dừng riêng bằng cron.unschedule('work-ai-manager-reminder'). Không gửi bù ngoài khung giờ.
CREATE OR REPLACE FUNCTION app_private.work_ai_manager_pending_v1(p_org uuid,p_day date)
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path=''
AS $fn$
 SELECT EXISTS(
    SELECT FROM public.organization_memberships m
    WHERE m.organization_id=p_org AND m.status='ACTIVE' AND app_private.org_active_member_v1(p_org,m.user_id)
      AND NOT app_private.ie_actor_is_company_owner_v1(p_org,m.user_id)
      AND (app_private.work_ai_pending_photos_v1(p_org,m.user_id,p_day)>0 OR EXISTS(
        SELECT FROM app_private.work_ai_suggestions s
        JOIN app_private.work_ai_accounts a ON a.org=s.org AND a.manager=s.actor AND a.account=s.account AND a.binding=s.binding
        JOIN app_private.work_ai_queue q ON q.org=s.org AND q.id=s.queued
        JOIN public.zalo_messages z ON z.id=s.source AND z.organization_id=s.org AND z.account_id=s.account
        WHERE s.org=p_org AND s.actor=m.user_id AND s.state='new'
         AND z.hidden_at IS NULL AND coalesce(z.status,'') NOT IN ('failed','deleted','revoked','recalled')
         AND (q.building IS NULL OR app_private.work_ai_room_current_v1(q,s.source))
      ))
 )
$fn$;
REVOKE ALL ON FUNCTION app_private.work_ai_manager_pending_v1(uuid,date) FROM PUBLIC,anon,authenticated,service_role;

-- Chỉ cấp quyền gửi trong khung nhắc của chính ngày xếp tin, khi nick và người nhận vẫn đúng.
CREATE OR REPLACE FUNCTION app_private.work_ai_manager_admit_v1(j public.zalo_send_queue,p_now timestamptz)
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path=''
AS $fn$
 SELECT EXISTS (
  SELECT FROM public.zalo_accounts a
  JOIN public.zalo_conversations c ON c.account_id=a.id AND c.organization_id=a.organization_id
  JOIN public.zalo_messages m ON m.organization_id=c.organization_id AND m.account_id=c.account_id AND m.conversation_id=c.id
  WHERE a.id=j.account_id AND a.organization_id=j.organization_id AND c.id=j.conversation_id AND m.id=j.message_id
   AND a.status='connected' AND a.kind='personal' AND c.thread_type='group' AND c.thread_id=j.payload->>'thread_id'
   AND encode(sha256(convert_to(concat_ws('|',a.organization_id,a.id,a.zalo_uid,c.id,c.thread_id),'UTF8')),'hex')=j.payload->>'work_ai_target'
   AND m.status='pending' AND m.direction='out' AND m.body=j.payload->>'body' AND m.hidden_at IS NULL
   AND m.client_dedup_key='work-ai-reminder:'||to_char(p_now AT TIME ZONE 'Asia/Ho_Chi_Minh','YYYY-MM-DD')
   AND (p_now AT TIME ZONE 'Asia/Ho_Chi_Minh')::time>=time '16:00'
   AND (p_now AT TIME ZONE 'Asia/Ho_Chi_Minh')::time<time '16:10'
   AND app_private.work_ai_manager_pending_v1(j.organization_id,(p_now AT TIME ZONE 'Asia/Ho_Chi_Minh')::date)
 )
$fn$;
REVOKE ALL ON FUNCTION app_private.work_ai_manager_admit_v1(public.zalo_send_queue,timestamptz) FROM PUBLIC,anon,authenticated,service_role;

-- Worker có thể đợi kết nối rồi mới xin quyền gửi. Từ chối bằng lỗi để RPC không báo đã cấp quyền.
CREATE OR REPLACE FUNCTION app_private.work_ai_manager_guard_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=''
AS $fn$
BEGIN
 IF OLD.provider_started_at IS NOT NULL OR NOT app_private.work_ai_manager_admit_v1(NEW,clock_timestamp()) THEN
    RAISE EXCEPTION 'Đã dừng tin nhắc góp ý AI vì hết hạn, hết việc hoặc thay đổi đích.' USING ERRCODE='P0001';
 END IF;
 RETURN NEW;
END $fn$;
REVOKE ALL ON FUNCTION app_private.work_ai_manager_guard_v1() FROM PUBLIC,anon,authenticated,service_role;
DROP TRIGGER IF EXISTS work_ai_manager_guard ON public.zalo_send_queue;
CREATE TRIGGER work_ai_manager_guard BEFORE UPDATE OF provider_started_at ON public.zalo_send_queue
 FOR EACH ROW WHEN (NEW.provider_started_at IS NOT NULL AND NEW.payload ? 'work_ai_target')
 EXECUTE FUNCTION app_private.work_ai_manager_guard_v1();

CREATE OR REPLACE FUNCTION app_private.work_ai_manager_reminder_v1(p_target text,p_now timestamptz)
RETURNS text LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=''
AS $fn$
DECLARE
 local_now timestamp:=p_now AT TIME ZONE 'Asia/Ho_Chi_Minh';
 d date:=local_now::date;
 dest record;
 msg uuid;
 body_text constant text:=E'Các bạn quản lý ơi, còn mục cần cập nhật trên CRM. Mọi người vào Hôm nay → Gợi ý từ Zalo và đánh giá AI, xử lý các tin đang chờ và phản hồi ảnh trong Kiểm tra nhà nhé. Nếu AI nhận xét chưa đúng, chọn “AI sai” và ghi rõ trong “Góp ý”.\nhttps://chillhome.io.vn/my-day';
BEGIN
 IF p_now IS NULL OR local_now::time<time '16:00' OR local_now::time>=time '16:10' THEN RETURN 'outside_window'; END IF;
 -- Ghim đúng công ty, phiên nick, UID, hội thoại và mã nhóm. Không tự chọn nhóm trùng tên.
 SELECT c.organization_id AS org,c.id,c.account_id,c.user_id,c.thread_id INTO dest
 FROM public.zalo_accounts a JOIN public.zalo_conversations c ON c.account_id=a.id AND c.organization_id=a.organization_id
 WHERE a.kind='personal' AND a.status='connected' AND c.thread_type='group'
   AND nullif(a.zalo_uid,'') IS NOT NULL AND nullif(c.thread_id,'') IS NOT NULL
   AND encode(sha256(convert_to(concat_ws('|',a.organization_id,a.id,a.zalo_uid,c.id,c.thread_id),'UTF8')),'hex')=p_target
 FOR SHARE OF a FOR UPDATE OF c;
 IF NOT FOUND THEN RETURN 'target_unavailable'; END IF;
 IF to_regclass('test_env.danh_dau') IS NOT NULL AND dest.org<>'dddd0000-0000-4000-8000-000000000001'::uuid THEN RETURN 'test'; END IF;
 IF NOT app_private.work_ai_manager_pending_v1(dest.org,d) THEN RETURN 'nothing_pending'; END IF;
 -- Cùng ngày chỉ ghi một tin và một lệnh, kể cả nếu nhà cung cấp chưa xác nhận.
 INSERT INTO public.zalo_messages(user_id,organization_id,conversation_id,account_id,direction,msg_type,body,status,sent_at,client_dedup_key)
   VALUES(dest.user_id,dest.org,dest.id,dest.account_id,'out','text',body_text,'pending',p_now,'work-ai-reminder:'||to_char(d,'YYYY-MM-DD'))
   ON CONFLICT (conversation_id,client_dedup_key) WHERE client_dedup_key IS NOT NULL DO NOTHING RETURNING id INTO msg;
 IF msg IS NULL THEN RETURN 'duplicate'; END IF;
 INSERT INTO public.zalo_send_queue(user_id,organization_id,conversation_id,account_id,message_id,channel,payload,status)
   VALUES(dest.user_id,dest.org,dest.id,dest.account_id,msg,'personal',jsonb_build_object('body',body_text,'thread_id',dest.thread_id,'work_ai_target',p_target),'queued');
 UPDATE public.zalo_conversations SET last_message_text=body_text,last_message_at=p_now,last_message_dir='out'
   WHERE id=dest.id AND organization_id=dest.org;
 RETURN 'queued';
END $fn$;
REVOKE ALL ON FUNCTION app_private.work_ai_manager_reminder_v1(text,timestamptz) FROM PUBLIC,anon,authenticated,service_role;

DO $cron$
BEGIN
 IF to_regclass('test_env.danh_dau') IS NULL AND to_regnamespace('cron') IS NOT NULL THEN
   PERFORM cron.schedule('work-ai-manager-reminder','0 9 * * *',
     $job$SELECT app_private.work_ai_manager_reminder_v1('5fbc0d533a230de3aec67de797a78129bb5abc6b19607213d2382b68020c96f5',now())$job$);
 END IF;
END $cron$;
