-- Kỳ còn mở dùng quy tắc hiệu lực. Chỉ bản đã chốt thiếu ảnh chụp mới báo giới hạn lịch sử.
-- Phiên bản trước đã lên TEST. Giữ nguyên chữ ký, quyền và bảng để nâng cấp theo thứ tự.
-- Nếu cần gỡ giao diện, giữ nguyên dữ liệu. Trước khi gỡ bảng ở một migration riêng,
-- bỏ trigger profit_alert_watch_fee, profit_alert_watch_hidden và profit_alert_capture trước.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.profit_alert_settings_v1(p_org uuid,p_month date,p_house uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $fn$
DECLARE
  v_manage boolean;
  v_rows jsonb;
  v_history jsonb := '[]'::jsonb;
BEGIN
  IF p_org IS NULL OR p_month IS NULL OR extract(day FROM p_month)<>1 THEN
    RAISE EXCEPTION 'Thiếu công ty hoặc sai kỳ áp dụng' USING ERRCODE='22023';
  END IF;
  IF auth.uid() IS NULL OR NOT COALESCE(p_org=ANY(public.my_org_ids()) OR public.is_super_admin(),false) THEN
    RAISE EXCEPTION 'Không có quyền xem công ty' USING ERRCODE='42501';
  END IF;
  v_manage:=COALESCE(public.is_super_admin() OR app_private.ie_actor_is_company_owner_v1(p_org,auth.uid()),false);
  WITH houses AS MATERIALIZED (
    SELECT b.id FROM public.buildings b
    WHERE b.organization_id=p_org AND b.deleted_at IS NULL AND NOT b.is_virtual
      AND (p_house IS NULL OR b.id=p_house) AND COALESCE(public.can_access_building(b.id),false)
  ), sources AS MATERIALIZED (
    SELECT h.id,app_private.profit_month_locked_v1(h.id,p_month) AS locked,s.rules IS NOT NULL AS frozen,
      COALESCE(r.created_at >= (SELECT started_at FROM app_private.profit_alert_legacy_start WHERE singleton),true) AS after_start,
      COALESCE(s.rules,app_private.profit_alert_basis_v1(p_org,h.id,p_month)) AS rules
    FROM houses h LEFT JOIN LATERAL (
      SELECT x.id,x.created_at FROM public.profit_close_revisions x
       WHERE x.organization_id=p_org AND x.building_id=h.id AND x.period_month=p_month
       ORDER BY x.revision_number DESC,x.created_at DESC LIMIT 1
    ) r ON true
    LEFT JOIN app_private.profit_alert_snapshots s ON s.revision_id=r.id
  ), safe AS (
    SELECT a.id,a.frozen,a.locked,a.after_start,
      -- Cùng phiên bản cho mọi vai trò. Không dùng số tiền giới hạn để tạo dấu.
      md5((e.item-'amount'-'ceilingRatioPending'-'legacyIncomplete')::text) AS version,
      CASE WHEN NOT v_manage AND e.item->>'basis' IN ('COMMITMENT','CEILING','UNVERIFIED')
        THEN (e.item-'sourceId') || jsonb_build_object('amount',NULL,'basis','UNVERIFIED','ceilingRatioPending',false)
        ELSE e.item END AS item
    FROM sources a CROSS JOIN LATERAL jsonb_array_elements(a.rules) e(item)
  )
  SELECT COALESCE(jsonb_agg((item-'sourceId'-'priceId'-'legacyIncomplete'-'inherited') || jsonb_build_object(
    'canReadLimits',v_manage,'version',version,'locked',locked,
    'historyIncomplete',locked AND NOT frozen AND (after_start OR COALESCE((item->>'inherited')::boolean,true))) ORDER BY id,item->>'feeCategory'),'[]'::jsonb)
  INTO v_rows FROM safe;
  IF p_house IS NOT NULL AND jsonb_array_length(v_rows)=0 THEN
    RAISE EXCEPTION 'Không có quyền xem nhà' USING ERRCODE='42501';
  END IF;
  IF p_house IS NOT NULL AND v_manage THEN
    SELECT COALESCE(jsonb_agg(jsonb_build_object('feeCategory',a.fee_category,'month',a.effective_month,
      'by',app_private.ie_actor_display_name_v1(a.actor_id),'at',a.created_at,'reason',a.reason,'dueDay',a.due_day,
      'applicable',a.applicable,'suggestedAmount',a.suggested_amount) ORDER BY a.id DESC),'[]'::jsonb)
      INTO v_history FROM app_private.profit_alert_rules a WHERE a.organization_id=p_org AND a.building_id=p_house;
  END IF;
  RETURN jsonb_build_object('org',p_org,'month',p_month,'canManage',v_manage,'rows',v_rows,'history',v_history);
END
$fn$;

ALTER FUNCTION public.profit_alert_settings_v1(uuid,date,uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.profit_alert_settings_v1(uuid,date,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.profit_alert_settings_v1(uuid,date,uuid) TO authenticated;
NOTIFY pgrst, 'reload schema';
COMMIT;
