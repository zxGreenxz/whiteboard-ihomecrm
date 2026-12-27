-- Dùng cùng phạm vi chủ công ty / super admin và quyền gọi của hàm hiện hành.
DO $check$
BEGIN
  IF (SELECT md5(prosrc) FROM pg_catalog.pg_proc WHERE oid = 'public.landlord_operations_list_v1()'::regprocedure)
       NOT IN ('00936b29bf7ea26c2058b2c12ce70f15', '154d9bfc1ed01390e9c926afab6b310a') THEN
    RAISE EXCEPTION 'Thân hàm landlord_operations_list_v1 đã thay đổi' USING ERRCODE = '55000';
  END IF;
END
$check$;

CREATE OR REPLACE FUNCTION public.landlord_operations_list_v1()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_super boolean;
  v_candidates jsonb;
  v_operations jsonb;
BEGIN
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'Bạn chưa đăng nhập' USING ERRCODE = '42501';
  END IF;
  v_super := public.is_super_admin();

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'building_id', b.id,
           'building_name', b.name,
           'organization_id', b.organization_id,
           'configured', o.building_id IS NOT NULL) ORDER BY b.name_sort NULLS LAST, b.name), '[]'::jsonb)
    INTO v_candidates
    FROM public.buildings b
    LEFT JOIN app_private.landlord_operations o ON o.building_id = b.id
   WHERE b.deleted_at IS NULL
     AND NOT COALESCE(b.is_virtual, false)
     AND (v_super OR COALESCE(b.organization_id = ANY (public.my_org_ids()), false))
     AND app_private.landlord_actor_can_manage_v1(b.id);

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'building_id', o.building_id,
           'building_name', b.name,
           'organization_id', o.organization_id,
           'landlord_name', o.landlord_name,
           'manager_percent', lt.manager_percent,
           'manager_fixed_amount', lt.manager_fixed_amount,
           'effective_from', o.effective_from,
           -- Sổ ngừng nhận tiền vẫn có thể còn tiền giữ hộ từ các kỳ trước.
           'landlord_account_ids', ARRAY(
             SELECT DISTINCT account_id
               FROM app_private.landlord_operation_terms t
               CROSS JOIN LATERAL unnest(t.landlord_account_ids) AS ids(account_id)
              WHERE t.building_id = o.building_id AND account_id IS NOT NULL
              ORDER BY account_id),
           'is_active', o.is_active) ORDER BY b.name_sort NULLS LAST, b.name), '[]'::jsonb)
    INTO v_operations
    FROM app_private.landlord_operations o
    JOIN public.buildings b ON b.id = o.building_id AND b.deleted_at IS NULL
    LEFT JOIN LATERAL (
      SELECT t.manager_percent, t.manager_fixed_amount
        FROM app_private.landlord_operation_terms t
       WHERE t.building_id = o.building_id
       ORDER BY t.valid_from DESC
       LIMIT 1) lt ON true
   WHERE app_private.landlord_actor_can_manage_v1(o.building_id);

  RETURN jsonb_build_object(
    'can_manage', jsonb_array_length(v_candidates) > 0,
    'operations', v_operations,
    'candidate_buildings', v_candidates);
END
$function$;
