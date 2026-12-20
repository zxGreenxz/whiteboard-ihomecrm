-- Sửa nơi quyết định gửi, không phát lại tin cũ hoặc thay đổi lựa chọn của ai.
-- Các hàm dưới đây có cả quyền, phạm vi công ty và logic chống trùng. Kiểm tra
-- toàn bộ thân đã đo, chỉ thay một đoạn duy nhất, giữ chữ ký, owner và ACL.
DO $patch$
DECLARE r record; original text; definition text; digest text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.list_notification_members_v1(uuid)','aab3fca3ceb5b0965a4b40b31332d41f',
      $old$'preferences',app_private.notification_prefs_read_v1(m.uid,p_organization_id)$old$,
      $new$'active_devices',(SELECT count(*) FROM public.push_subscriptions ps WHERE ps.user_id=m.uid AND ps.is_active),
    'preferences',app_private.notification_prefs_read_v1(m.uid,p_organization_id)$new$),
    ('public.get_notification_delivery_health_v1(uuid)','8551b8f77238b525cd22aa83f2832c21',
      $old$'last_success_at', (SELECT max(r.finished_at) FROM app_private.lifecycle_reminder_runs r$old$,
      $new$'last_success_at', (SELECT max(d.delivered_at) FROM app_private.lifecycle_reminder_deliveries d
                            WHERE d.organization_id=p_organization_id AND d.push_status='SENT'),
       'last_scan_at', (SELECT max(r.finished_at) FROM app_private.lifecycle_reminder_runs r$new$),
    -- Giữ ưu tiên biên nhận SENT khi khôi phục lease. Không chạm lượt đang gửi.
    ('public.lifecycle_reminder_claim_v1(integer)','00c4b584453e0414e4290638451c46cf',
      $old$  -- (2) Không có thiết bị nào đang hoạt động.$old$,
      $new$  UPDATE app_private.lifecycle_reminder_deliveries q
     SET push_status='SKIPPED',last_error='Read before push',lease=NULL,leased_at=NULL
    FROM public.notifications n
   WHERE ((q.push_status='PENDING' AND q.next_attempt_at<=v_now) OR (q.push_status='SENDING' AND q.leased_at<v_now-interval '10 minutes'))
     AND n.id=q.notification_id AND n.user_id=q.user_id AND n.organization_id=q.organization_id
     AND n.channel='IN_APP' AND n.status='READ';
  -- (2) Không có thiết bị nào đang hoạt động.$new$),
    -- Đọc sau khi lấy lô nhưng trước bước xác nhận cuối cũng phải dừng.
    ('public.lifecycle_reminder_validate_v1(uuid,uuid)','64d0de262b84fd7e2aa49a022ec16646',
      $old$  IF NOT gate.push OR d.reminder_day<>public.org_today_v1(d.organization_id) THEN$old$,
      $new$  IF EXISTS (SELECT FROM public.notifications n WHERE n.id=d.notification_id AND n.user_id=d.user_id
      AND n.organization_id=d.organization_id AND n.channel='IN_APP' AND n.status='READ') THEN
    UPDATE app_private.lifecycle_reminder_deliveries SET push_status='SKIPPED',last_error='Read before push',
      lease=NULL,leased_at=NULL WHERE id=p_id;
    RETURN NULL;
  END IF;
  IF NOT gate.push OR d.reminder_day<>public.org_today_v1(d.organization_id) THEN$new$),
    -- Thưởng: chuông và popup ngay, phần đẩy đi qua hàng đợi có biên nhận.
    -- Web cũ chỉ tự đẩy nếu push_state IS NULL, do đó không gửi trùng khi chuyển phiên bản.
    ('app_private.notification_delivery_filter_v1()','6fe5225feadad0858444b8767659e8d5',
      $old$  ELSIF family IN ('ROUTE','BONUS') AND NOT$old$,
      $new$  ELSIF family='BONUS' THEN
    NEW.push_state := 'QUEUED';
    NEW.metadata := coalesce(NEW.metadata,'{}'::jsonb) || jsonb_build_object('url','/finance/salary');
  ELSIF family='ROUTE' AND NOT$new$),
    ('app_private.notify_claim_push_batch_v2(integer)','22f69055d81df0836c08f7d68b327d56',
      $old$     AND app_private.notify_push_family_v1(n.metadata) IS NOT NULL
     AND NOT coalesce((SELECT g.g_push
                         FROM app_private.notify_gate_v1(n.user_id, n.organization_id,
                                                         app_private.notify_push_family_v1(n.metadata), NULL) g), true);$old$,
      $new$     AND (n.type='SALARY_BONUS' OR app_private.notify_push_family_v1(n.metadata) IS NOT NULL)
     AND NOT coalesce((SELECT g.g_push FROM app_private.notify_gate_v1(n.user_id,n.organization_id,
          CASE WHEN n.type='SALARY_BONUS' THEN 'BONUS' ELSE app_private.notify_push_family_v1(n.metadata) END,NULL) g),true);$new$),
    -- Giữ gửi trực tiếp cảnh báo Zalo, lưu đúng khoá mà send-push nhận.
    ('app_private.zalo_canh_gac_bao_v1(uuid,text,text,text,text,text)','4a3fc49e956e5c8549bef51f498b2ec1',
      $old$      v_reqs := v_reqs || v_req;
    END IF;$old$,
      $new$      v_reqs := v_reqs || v_req;
      UPDATE public.notifications SET push_idem_key=left(p_khoa || ':' || v_uid::text,128)
        WHERE id=v_nid AND user_id=v_uid AND organization_id=p_org AND push_state IS NULL;
    ELSE
      UPDATE public.notifications SET push_state='FAILED'
        WHERE id=v_nid AND user_id=v_uid AND organization_id=p_org AND push_state IS NULL;
    END IF;$new$)
  ) patches(sig,hash,old_src,new_src) LOOP
    SELECT replace(p.prosrc,chr(13),''),replace(pg_get_functiondef(p.oid),chr(13),'') INTO STRICT original,definition
      FROM pg_proc p WHERE p.oid=r.sig::regprocedure;
    digest:=md5(regexp_replace(replace(original,r.new_src,r.old_src),
      'https://[a-z0-9]{20}\.supabase\.co','https://<ref>.supabase.co','g'));
    IF digest IS DISTINCT FROM r.hash THEN RAISE EXCEPTION 'Sai phiên bản hàm % (%)',r.sig,digest; END IF;
    IF strpos(original,r.new_src)>0 THEN CONTINUE; END IF;
    IF length(definition)-length(replace(definition,r.old_src,''))<>length(r.old_src) THEN
      RAISE EXCEPTION 'Không tìm thấy đúng một đoạn thay thế ở %',r.sig;
    END IF;
    EXECUTE replace(definition,r.old_src,r.new_src);
  END LOOP;
END $patch$;

-- Giữ phạm vi các thành viên khác và phân trang theo (created_at,id). Chỉ
-- trả trạng thái, không trả nội dung, mã gửi, tài khoản hay dữ liệu thiết bị.
CREATE OR REPLACE FUNCTION public.notification_member_history_v1(
  p_organization_id uuid,p_user_id uuid DEFAULT NULL,p_filter text DEFAULT 'all',p_before jsonb DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor uuid:=(SELECT auth.uid()); result jsonb; cutoff timestamptz; cursor_id uuid;
BEGIN
  PERFORM app_private.require_perm_v1(p_organization_id,'settings.view','xem lịch sử thông báo');
  IF actor IS NULL OR NOT EXISTS (SELECT FROM app_private.notification_members_v1(p_organization_id) m WHERE m=actor)
    OR (p_user_id IS NOT NULL AND NOT EXISTS (SELECT FROM app_private.notification_members_v1(p_organization_id) m WHERE m=p_user_id)) THEN
    RAISE EXCEPTION 'Không có quyền xem.' USING ERRCODE='42501';
  END IF;
  cutoff:=(p_before->>'created_at')::timestamptz; cursor_id:=(p_before->>'id')::uuid;
  IF p_filter IS NULL OR p_filter NOT IN ('all','read','unread','failed','test','sent','pending','no_device','unconfirmed')
    OR (p_before IS NOT NULL AND (cutoff IS NULL OR cursor_id IS NULL)) THEN
    RAISE EXCEPTION 'Bộ lọc không hợp lệ.' USING ERRCODE='22023';
  END IF;
  WITH members AS MATERIALIZED (
    SELECT m AS uid FROM app_private.notification_members_v1(p_organization_id) m
      WHERE m<>actor AND (p_user_id IS NULL OR p_user_id=m)
  ), items AS (
    SELECT n.id,n.created_at,n.user_id,
      CASE WHEN n.metadata->>'event'='ADMIN_TEST' THEN 'ADMIN_TEST'
        WHEN n.type='SALARY_BONUS' THEN 'BONUS'
        WHEN n.metadata ? 'delivery_id' THEN n.metadata->>'event'
        ELSE app_private.notify_push_family_v1(n.metadata) END AS event,
      n.status::text AS inbox,coalesce(d.push_status,n.push_state,
        CASE WHEN l.outcome IN ('SENT','PARTIAL') AND l.sent>0 THEN l.outcome
          WHEN l.outcome='NO_DEVICE' THEN 'NO_DEVICE'
          WHEN l.outcome IN ('ALL_FAILED','PROVIDER_ERROR','CONFIG_ERROR','BAD_REQUEST','UNAUTHORIZED','FAILED') THEN 'FAILED'
          WHEN n.created_at>now()-interval '15 minutes' AND (n.metadata->>'v5'='digest' OR n.push_idem_key LIKE 'zalo-canh-gac:%')
            AND (l.outcome IS NULL OR l.outcome='SENDING') THEN 'SENDING'
          WHEN n.type='SALARY_BONUS' OR n.metadata->>'v5' IN ('digest','zalo_canh_gac') THEN 'UNCONFIRMED' END) AS push
    FROM public.notifications n JOIN members m ON m.uid=n.user_id
    LEFT JOIN app_private.lifecycle_reminder_deliveries d ON d.organization_id=n.organization_id
      AND d.user_id=n.user_id AND d.notification_id=n.id
    -- uq_notif_v5_digest giới hạn một dòng theo người và ngày. Dùng đúng
    -- khoá của salary-v5-jobs và khoá do hàm cảnh báo Zalo ghi trên máy chủ.
    LEFT JOIN public.push_send_log l ON n.push_state IS NULL AND l.user_id=n.user_id AND l.idempotency_key=CASE
      WHEN n.metadata->>'v5'='digest' AND n.metadata->>'date'=to_char(n.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh','YYYY-MM-DD')
        THEN 'v5-digest:'||(n.metadata->>'date')||':'||n.user_id::text
      WHEN n.metadata->>'v5'='zalo_canh_gac' AND n.push_idem_key LIKE 'zalo-canh-gac:%' THEN n.push_idem_key END
    WHERE n.organization_id=p_organization_id AND n.channel='IN_APP' AND n.status<>'CANCELLED'
      AND n.created_at>=now()-interval '30 days'
    UNION ALL
    SELECT d.id,d.created_at,d.user_id,app_private.lifecycle_family_event_v1(d.source_family),
      CASE WHEN n.metadata->>'cancelled_reason' IN ('SUPERSEDED','SOURCE_RESOLVED','PREFERENCE_DISABLED')
        THEN n.metadata->>'cancelled_reason' END,d.push_status
    FROM app_private.lifecycle_reminder_deliveries d JOIN members m ON m.uid=d.user_id
    LEFT JOIN public.notifications n ON n.id=d.notification_id AND n.user_id=d.user_id
      AND n.organization_id=d.organization_id AND n.channel='IN_APP'
    WHERE d.organization_id=p_organization_id AND d.push_status<>'DISABLED'
      AND (n.id IS NULL OR n.status='CANCELLED') AND d.created_at>=now()-interval '30 days'
  ), page AS (
    SELECT id,created_at,user_id,
      CASE WHEN event IN ('E2b','E2c') THEN 'E2' WHEN event IN ('E6a','E6b','E6c') THEN 'E6'
        WHEN event='ADMIN_TEST' OR event=ANY(app_private.notification_keys_v1()) THEN event ELSE 'OTHER' END AS event,
      inbox,push
    FROM items WHERE (cutoff IS NULL OR (created_at,id)<(cutoff,cursor_id)) AND
      CASE p_filter WHEN 'read' THEN inbox='READ' WHEN 'unread' THEN inbox='PENDING'
        WHEN 'failed' THEN push='FAILED' OR inbox='FAILED' WHEN 'no_device' THEN push='NO_DEVICE'
        WHEN 'test' THEN event='ADMIN_TEST' WHEN 'sent' THEN push IN ('SENT','PARTIAL')
        WHEN 'unconfirmed' THEN push='UNCONFIRMED'
        WHEN 'pending' THEN push IN ('SENDING','QUEUED','PENDING') ELSE true END
    ORDER BY created_at DESC,id DESC LIMIT 51
  )
  SELECT coalesce(jsonb_agg(to_jsonb(p) ORDER BY created_at DESC,id DESC),'[]'::jsonb) INTO result FROM page p;
  RETURN jsonb_build_object('organization_id',p_organization_id,'actor_id',actor,
    'has_more',jsonb_array_length(result)>50,'items',result-50);
END $$;
REVOKE ALL ON FUNCTION public.notification_member_history_v1(uuid,uuid,text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.notification_member_history_v1(uuid,uuid,text,jsonb) TO authenticated;
NOTIFY pgrst,'reload schema';
