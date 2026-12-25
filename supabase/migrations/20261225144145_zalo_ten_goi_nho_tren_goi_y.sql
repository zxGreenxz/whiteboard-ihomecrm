-- Chỉ hiện tên gợi nhớ trong gợi ý mới của chính người được giao đúng nick, đúng phòng.
-- Không lưu tên vào gợi ý, tiêu đề công việc, lịch sử quyết định hoặc ngữ cảnh gửi AI.
CREATE OR REPLACE FUNCTION public.work_ai_board_v1(p_org uuid, p_day date, p_days integer DEFAULT 7)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE u uuid:=auth.uid(); own boolean; lo date:=p_day-p_days+1; cfg app_private.work_ai_settings%ROWTYPE;
BEGIN
 IF u IS NULL OR NOT coalesce(p_org=ANY(public.my_org_ids()) AND app_private.org_active_member_v1(p_org,u),false) THEN
   RAISE EXCEPTION 'Không có quyền trong công ty.' USING ERRCODE='42501';
 END IF;
 IF p_days IS NULL OR p_days NOT BETWEEN 1 AND 31 OR p_day IS NULL OR p_day>public.org_today_v1(p_org) THEN
   RAISE EXCEPTION 'Khoảng ngày không hợp lệ.' USING ERRCODE='22023';
 END IF;
 own:=coalesce(app_private.ie_actor_is_company_owner_v1(p_org,u),false);
 SELECT * INTO cfg FROM app_private.work_ai_settings WHERE org=p_org;
 RETURN jsonb_build_object('owner',own,'revision',coalesce(cfg.revision,0),
  'settings',jsonb_build_object('zalo',coalesce(cfg.zalo,false),'photos',coalesce(cfg.photos,false),'timeline',coalesce(cfg.timeline,false)),
  'accounts',coalesce((SELECT jsonb_agg(jsonb_build_object('id',z.id,'name',z.name,'status',z.status,'manager',a.manager,'mine',coalesce(a.manager=u,false))
    ORDER BY z.name,z.id) FROM public.zalo_accounts z LEFT JOIN app_private.work_ai_accounts a ON a.org=z.organization_id AND a.account=z.id
     WHERE z.organization_id=p_org AND (own OR a.manager=u)),'[]'::jsonb),
  'people',coalesce((SELECT jsonb_agg(jsonb_build_object('id',m.user_id,'name',coalesce(p.full_name,'Thành viên')) ORDER BY p.full_name,m.user_id)
     FROM public.organization_memberships m LEFT JOIN public.profiles p ON p.id=m.user_id
     WHERE own AND m.organization_id=p_org AND m.status='ACTIVE'),'[]'::jsonb),
  'buildings',coalesce((SELECT jsonb_agg(jsonb_build_object('id',b.id,'name',b.name) ORDER BY b.name)
     FROM public.buildings b WHERE b.organization_id=p_org AND b.deleted_at IS NULL AND NOT app_private.building_excluded_v1(b.id)
       AND b.id IN (SELECT public.accessible_building_ids())),'[]'::jsonb),
  'reviews',coalesce((SELECT jsonb_agg(jsonb_build_object('id',x.id,'kind',x.kind,'name',p.full_name,'actor',x.actor,'day',x.work_day,
    'building',h.name,'area',x.area,'state',x.state,'answer',x.result,'metrics',x.metrics,'feedback',x.feedback,'redo',x.redo_job,
    'image',CASE WHEN x.kind='photo' AND x.state='done' THEN ph.storage_path END) ORDER BY x.work_day DESC,x.queued_at DESC,x.id)
    FROM app_private.work_ai_queue x LEFT JOIN public.profiles p ON p.id=x.actor
    LEFT JOIN public.buildings h ON h.id=x.building AND h.organization_id=x.org
    LEFT JOIN public.inspection_photos ph ON ph.id=x.ref AND ph.organization_id=x.org AND x.kind='photo'
    WHERE x.org=p_org AND x.work_day BETWEEN lo AND p_day AND (own OR x.actor=u) AND x.state<>'cancelled' AND x.kind<>'reason'
     AND (x.kind<>'photo' OR (own OR app_private.duty_can_view_v1(u,x.building)))
     AND (x.kind<>'zalo' OR EXISTS(SELECT 1 FROM app_private.work_ai_accounts a WHERE a.org=p_org AND a.binding=x.binding AND a.manager=x.actor))
    ),'[]'::jsonb),
  'suggestions',coalesce((SELECT jsonb_agg(jsonb_build_object('id',s.id,'account',z.name,'source_day',public.vn_local_date(coalesce(msg.sent_at,msg.created_at)),
      'building_id',q.building,'room',q.area,'source_kind',msg.msg_type,
      'contact_alias',CASE WHEN s.state='new' AND q.building IS NOT NULL THEN contact.work_alias END,
      'title',s.title,'reason',s.reason,'state',s.state,'job',s.job) ORDER BY s.created_at DESC)
     FROM app_private.work_ai_suggestions s JOIN app_private.work_ai_accounts a ON a.account=s.account AND a.org=s.org AND a.manager=s.actor AND a.binding=s.binding
     JOIN public.zalo_accounts z ON z.id=s.account AND z.organization_id=s.org
     JOIN public.zalo_messages msg ON msg.id=s.source AND msg.account_id=s.account AND msg.organization_id=s.org
     JOIN app_private.work_ai_queue q ON q.id=s.queued AND q.org=s.org
     LEFT JOIN public.zalo_conversations contact ON contact.id=msg.conversation_id AND contact.account_id=s.account
       AND contact.organization_id=s.org AND contact.thread_type='user'
     WHERE s.org=p_org AND s.actor=u AND (s.state='new' OR q.work_day BETWEEN lo AND p_day)
       AND (s.state<>'new' OR q.building IS NULL OR app_private.work_ai_room_current_v1(q,s.source))
       AND msg.hidden_at IS NULL AND coalesce(msg.status,'') NOT IN ('failed','recalled','deleted','revoked')),'[]'::jsonb),
  'stats',coalesce((SELECT jsonb_agg(to_jsonb(v)) FROM (
    SELECT s.state,coalesce(s.dismiss_reason,'') reason,count(*) n FROM app_private.work_ai_suggestions s
      JOIN app_private.work_ai_queue q ON q.org=s.org AND q.id=s.queued
      WHERE own AND s.org=p_org AND q.work_day BETWEEN lo AND p_day GROUP BY 1,2) v),'[]'::jsonb)
 );
END $function$;
REVOKE ALL ON FUNCTION public.work_ai_board_v1(uuid,date,integer) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.work_ai_board_v1(uuid,date,integer) TO authenticated;
