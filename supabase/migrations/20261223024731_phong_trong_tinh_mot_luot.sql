-- Bảng Sale phòng (get_sale_room_inventory_v1): tính mỗi thứ một lần cho cả danh sách.
--
-- VÌ SAO: production mức giữa 820 ms, p95 1.325 ms, 250 lần trong 7 ngày (16–22/12/2026), hơn nửa là màn tự hỏi lại 30 giây.
--   Bản cũ hỏi 8 quyền cho từng toà, tính lại trạng thái, cọc giữ chỗ, chính sách cho từng phòng, hỏi «hôm nay» mỗi phòng nhiều lần.
-- LÀM GÌ: cùng dữ liệu trả về, cùng luật quyền.
--   · quyền của mỗi toà, trạng thái, chính sách, người sửa: lấy một lượt cho cả danh sách;
--   · khối cọc giữ chỗ chỉ hỏi ở phòng có đợt giữ chỗ hoặc phiếu thu chưa gắn hợp đồng; hàm cũ vẫn quyết định cuối cùng;
--   · trạng thái nền của phòng đang được Sale giữ chỉ tính khi phòng thật sự có dòng giữ.
-- SỬA CÙNG NHAU: công thức khoá trạng thái (ghi chú tình trạng) nay nằm ở hai nơi, hàm này và app_private.sale_room_fact_key_v1.
--   Đổi một nơi mà quên nơi kia thì ghi chú tình trạng phòng biến mất khỏi bảng.
-- ĐÃ SO: JSON giống hệt trên TEST cho 13 cặp người dùng và công ty, có nick chỉ được giao 14 trên 20 toà, gọi cả danh sách, từng toà,
--   từng phòng, thêm 15 tình huống dựng (phòng được giữ, hết hạn giữ, tin pass, chính sách đang chạy, sắp chạy, đã hết, đã huỷ).
-- LÙI LẠI: CREATE OR REPLACE bằng thân ở 20261125165113 rồi chạy lại khối DO $apply$ của 20261221022531.
-- CHẠY LẠI: vô hại.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- Chặn nếu thân đang chạy khác bản đã rà: có người vá xen giữa thì dừng, không đè.
DO $truoc$
DECLARE v_than text;
BEGIN
  SELECT md5(replace(p.prosrc, chr(13), '')) INTO v_than FROM pg_catalog.pg_proc p WHERE p.oid = to_regprocedure('public.get_sale_room_inventory_v1(uuid,uuid,uuid)');
  IF v_than IS NULL OR v_than NOT IN ('4d50730aa9d8a5eaaf6f96fe5bd3b9b0', 'bf658efc098f26ddc2fe0bd754d9c04d') THEN
    RAISE EXCEPTION 'public.get_sale_room_inventory_v1(uuid,uuid,uuid) KHÁC thân đã rà (%)', COALESCE(v_than, 'không có hàm') USING ERRCODE = '55000';
  END IF;
  -- Hàm tính khoá trạng thái phải còn đúng công thức mà bản mới chép vào.
  IF (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_catalog.pg_proc p WHERE p.oid = to_regprocedure('app_private.sale_room_fact_key_v1(uuid,uuid)'))
     IS DISTINCT FROM 'a7704e2aad9f60f909a4fc41b2dbca5e' THEN
    RAISE EXCEPTION 'app_private.sale_room_fact_key_v1 đã đổi, phải soát lại công thức khoá trạng thái' USING ERRCODE = '55000';
  END IF;
END
$truoc$;

CREATE OR REPLACE FUNCTION public.get_sale_room_inventory_v1(p_organization_id uuid, p_building_id uuid DEFAULT NULL::uuid, p_room_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $fn$
DECLARE result jsonb; v_owner uuid; v_dep_all boolean; v_dep_ids uuid[];
BEGIN
  IF auth.uid() IS NULL OR NOT COALESCE(p_organization_id = ANY(public.my_org_ids()), false)
    OR NOT EXISTS (SELECT 1 FROM public.organizations WHERE id=p_organization_id AND status='ACTIVE')
    OR (public.is_super_admin() AND COALESCE(p_organization_id = ANY(public.sandbox_org_ids()), false)) THEN
    RAISE EXCEPTION 'Không có quyền xem phòng trong tổ chức này' USING ERRCODE='42501';
  END IF;
  -- Chủ cài đặt chung = người đứng tên chung các toà của công ty (không theo tập toà người xem được giao).
  v_owner:=app_private.org_building_owner_v1(p_organization_id);
  -- Sale đợt 3: người gửi / mã phiếu trong khối deposit_hold chỉ cho người xem được phiếu cọc ở toà (deposits.view).
  SELECT COALESCE(bool_or(s.org_wide), false), COALESCE(array_agg(DISTINCT x.id) FILTER (WHERE x.id IS NOT NULL), '{}'::uuid[])
    INTO v_dep_all, v_dep_ids
    FROM app_private.authorized_scope_v3('deposits.view', p_organization_id) s LEFT JOIN LATERAL unnest(s.building_ids) x(id) ON true;
  WITH quyen AS MATERIALIZED (
    SELECT key.k, COALESCE(s.org_wide,false) AS ow, COALESCE(s.building_ids,'{}'::uuid[]) AS ids
    FROM unnest(ARRAY['rooms.edit','sale_phong.edit','sale_phong.manage_images','sale_phong.manage_pass_listings','sale_phong.lock_room','deposits.create','rooms.view','sale_phong.view']) key(k)
    CROSS JOIN LATERAL app_private.authorized_scope_v3(key.k, p_organization_id) s
  ), toa AS MATERIALIZED (
    SELECT x.id FROM public.buildings x WHERE x.organization_id=p_organization_id AND public.can_access_building(x.id)
  ), allowed_buildings AS MATERIALIZED (
    SELECT b.*,
      ((b.id = ANY ((SELECT q.ids FROM quyen q WHERE q.k='rooms.edit')::uuid[]) OR (SELECT q.ow FROM quyen q WHERE q.k='rooms.edit')) OR (b.id = ANY ((SELECT q.ids FROM quyen q WHERE q.k='sale_phong.edit')::uuid[]) OR (SELECT q.ow FROM quyen q WHERE q.k='sale_phong.edit'))) AS can_edit,
      (b.id = ANY ((SELECT q.ids FROM quyen q WHERE q.k='sale_phong.manage_images')::uuid[]) OR (SELECT q.ow FROM quyen q WHERE q.k='sale_phong.manage_images')) AS can_images,
      (b.id = ANY ((SELECT q.ids FROM quyen q WHERE q.k='sale_phong.manage_pass_listings')::uuid[]) OR (SELECT q.ow FROM quyen q WHERE q.k='sale_phong.manage_pass_listings')) AS can_pass,
      (b.id = ANY ((SELECT q.ids FROM quyen q WHERE q.k='sale_phong.lock_room')::uuid[]) OR (SELECT q.ow FROM quyen q WHERE q.k='sale_phong.lock_room')) AS can_lock,
      (b.id = ANY ((SELECT q.ids FROM quyen q WHERE q.k='deposits.create')::uuid[]) OR (SELECT q.ow FROM quyen q WHERE q.k='deposits.create')) AS can_deposit
    FROM public.buildings b
    WHERE b.organization_id=p_organization_id AND b.deleted_at IS NULL AND NOT b.is_virtual
      AND (p_building_id IS NULL OR b.id=p_building_id) AND b.id IN (SELECT id FROM toa)
      AND ((b.id = ANY ((SELECT q.ids FROM quyen q WHERE q.k='rooms.view')::uuid[]) OR (SELECT q.ow FROM quyen q WHERE q.k='rooms.view'))
        OR (b.id = ANY ((SELECT q.ids FROM quyen q WHERE q.k='sale_phong.view')::uuid[]) OR (SELECT q.ow FROM quyen q WHERE q.k='sale_phong.view')))
  ), co_the_giu AS MATERIALIZED (
    -- Chỉ những phòng này mới có thể có khối deposit_hold: đợt giữ chỗ đang LIVE, hoặc phiếu thu chưa gắn hợp đồng.
    -- Tập này RỘNG HƠN điều kiện trong room_deposit_hold_json_v1; hàm đó vẫn quyết định cuối cùng.
    SELECT c.room_id FROM public.room_next_claims c WHERE c.organization_id=p_organization_id AND c.status='LIVE'
    UNION
    SELECT ie.room_id FROM public.income_expenses ie WHERE ie.organization_id=p_organization_id AND ie.room_id IS NOT NULL
      AND ie.deleted_at IS NULL AND ie.contract_id IS NULL AND ie.type='INCOME' AND COALESCE(ie.approval_status,'')<>'CANCELLED'
  ), inventory AS MATERIALIZED (
    SELECT r.id, r.building_id, r.floor, r.name, r.code, r.area, r.rent_price,
      r.deposit_amount, r.max_occupants, r.amenities, r.images, r.description,
      r.sale_note, CASE WHEN b.can_edit THEN r.sale_bonus_note END AS sale_bonus_note,
      r.room_type, r.updated_at, md5(to_jsonb(r)::text) AS revision,
      r.sale_status_note AS sale_status_note_raw,r.sale_status_note_key,
      khoa.k AS sale_fact_key,
      CASE WHEN r.sale_status_note_key=khoa.k THEN r.sale_status_note END AS sale_status_note,
      app_private.room_sale_policy_current_v1(r.organization_id,r.id,statement_timestamp()) AS policy,
      COALESCE((SELECT jsonb_agg(app_private.room_sale_policy_json_v1(p,statement_timestamp()) ORDER BY p.starts_at,p.id)
        FROM app_private.room_sale_policies_v1 p WHERE p.organization_id=r.organization_id AND p.room_id=r.id
          AND p.cancelled_at IS NULL AND p.ends_at>statement_timestamp()),'[]'::jsonb) AS policies,
      app_private.room_sale_policy_active_text_v1(r.organization_id,r.id,statement_timestamp()) AS active_policy_text,
      NULLIF(concat_ws(E'\n',NULLIF(btrim(r.sale_note),''),app_private.room_sale_policy_active_text_v1(r.organization_id,r.id,statement_timestamp())),'') AS effective_sale_note,
      fact.status_public, fact.sale_state, fact.avail_date, fact.sale_today, fact.expected_ready_on,
      CASE WHEN fact.status_public='pass' AND NOT COALESCE(pl.contact_manager,false) THEN pl.contact_name END AS pass_contact_name,
      CASE WHEN fact.status_public='pass' AND NOT COALESCE(pl.contact_manager,false) THEN pl.contact_phone END AS pass_contact_phone,
      CASE WHEN fact.status_public='pass' THEN pl.sale_policy END AS pass_sale_policy,
      CASE WHEN fact.status_public='pass' THEN pl.pass_price END AS pass_price,
      CASE WHEN fact.status_public='pass' AND pl.avail_date>=fact.sale_today THEN pl.avail_date END AS pass_avail_date,
      COALESCE(fact.status_public='pass' AND pl.contact_manager,false) AS pass_contact_manager,
      CASE WHEN lk.id IS NOT NULL THEN jsonb_build_object(
        'id',lk.id,'hours',lk.hours,'note',lk.note,'locked_at',lk.locked_at,'expires_at',lk.expires_at,
        'locked_by_name',COALESCE(NULLIF(btrim(lp.full_name),''),'Người dùng'),
        'locked_by_me',lk.locked_by=auth.uid()) END AS sale_lock,
      app_private.room_exit_hold_json_v1(r.organization_id,r.id) AS exit_hold, EXISTS(SELECT 1 FROM public.room_next_claims dc WHERE dc.organization_id=r.organization_id AND dc.room_id=r.id AND dc.status='LIVE') AS has_deposit_hold,
      CASE WHEN fact.status_public='rented' AND r.id IN (SELECT g.room_id FROM co_the_giu g) THEN app_private.room_deposit_hold_json_v1(r.organization_id,r.id,v_dep_all OR r.building_id=ANY(v_dep_ids)) END AS deposit_hold,
      jsonb_build_object(
        'edit',b.can_edit,'images',b.can_edit OR b.can_images,'pass',b.can_pass,
        'lock',b.can_lock AND fact.status_public IN ('free','soon') AND lk.id IS NULL,
        'releaseLock',lk.id IS NOT NULL AND ((lk.locked_by=auth.uid() AND b.can_lock) OR b.can_deposit),
        'deposit',b.can_deposit
      ) AS capabilities,
      audit.updated_by_name
    FROM public.rooms r
    JOIN allowed_buildings b ON b.id=r.building_id AND b.organization_id=r.organization_id
    LEFT JOIN public.public_room_settings settings ON settings.owner_id=b.user_id AND settings.organization_id=b.organization_id
    LEFT JOIN public.room_pass_listings pl
      ON pl.room_id=r.id AND pl.organization_id=r.organization_id AND pl.active
    CROSS JOIN LATERAL app_private.room_sale_workflow_fact_v1(
      r.id,r.organization_id,r.status::text,pl.id IS NOT NULL,COALESCE(settings.soon_days,30)
    ) fact
    -- Cùng công thức với sale_room_fact_key_v1, dùng lại fact đã tính thay vì tính thêm hai lần.
    CROSS JOIN LATERAL (SELECT md5(format('%s|%s|%s|%s|%s|%s',fact.status_public,fact.sale_state,to_char(fact.avail_date,'YYYY-MM-DD'),
      to_char(fact.expected_ready_on,'YYYY-MM-DD'),CASE WHEN fact.status_public='pass' THEN pl.id END,
      CASE WHEN fact.status_public='pass' THEN to_char(pl.avail_date,'YYYY-MM-DD') END)) AS k) khoa
    LEFT JOIN LATERAL (
      SELECT l.* FROM public.room_sale_locks l
      WHERE l.room_id=r.id AND l.organization_id=r.organization_id
        AND l.released_at IS NULL AND l.expires_at>now()
        AND fact.status_public='rented'
        AND EXISTS (SELECT 1 FROM app_private.room_sale_workflow_base_fact_v1(
          l.room_id,l.organization_id,r.status::text,pl.id IS NOT NULL,COALESCE(settings.soon_days,30)
        ) base WHERE base.status_public IN ('free','soon'))
      ORDER BY l.locked_at DESC LIMIT 1
    ) lk ON true
    LEFT JOIN public.profiles lp ON lp.id=lk.locked_by
    LEFT JOIN LATERAL (
      SELECT COALESCE(NULLIF(btrim(p.full_name),''),'Người dùng') AS updated_by_name
      FROM app_private.sale_room_change_receipts cr
      LEFT JOIN public.profiles p ON p.id=cr.actor_id
      WHERE cr.room_id=r.id AND cr.organization_id=r.organization_id
        AND cr.response->>'revision'=md5(to_jsonb(r)::text)
      ORDER BY cr.created_at DESC LIMIT 1
    ) audit ON true
    WHERE r.organization_id=p_organization_id AND r.deleted_at IS NULL
      AND (p_room_id IS NULL OR r.id=p_room_id)
  )
  SELECT jsonb_build_object(
    'server_now',statement_timestamp(),'areas','[]'::jsonb,
    'next_policy_boundary_at',(SELECT min(boundary) FROM app_private.room_sale_policies_v1 p
      JOIN inventory i ON i.id=p.room_id CROSS JOIN LATERAL (VALUES(p.starts_at),(p.ends_at)) d(boundary)
      WHERE p.organization_id=p_organization_id AND p.cancelled_at IS NULL AND boundary>statement_timestamp()),
    'settings_owner_id',v_owner,
    'can_manage_account_settings',(v_owner IS NOT NULL AND app_private.sale_org_wide_permission_v1(p_organization_id,'sale_phong.manage_settings')),
    'sale_policy',(SELECT NULLIF(btrim(s.sale_policy),'') FROM public.public_room_settings s WHERE s.owner_id=v_owner AND s.organization_id=p_organization_id),
    'contact',(SELECT jsonb_build_object('name',h.name,'phone',h.phone_number) FROM public.hotlines h
      LEFT JOIN public.public_room_settings s ON s.owner_id=h.user_id AND s.organization_id=p_organization_id
      WHERE h.user_id=v_owner AND h.organization_id=p_organization_id
      AND COALESCE(h.is_active,true) AND (s.hotline_id IS NULL OR h.id=s.hotline_id)
      ORDER BY (h.id=s.hotline_id) DESC NULLS LAST,h.created_at LIMIT 1),
    'rooms',COALESCE((SELECT jsonb_agg(to_jsonb(i) ORDER BY i.building_id,i.floor,i.name,i.id) FROM inventory i),'[]'::jsonb),
    'buildings',COALESCE((SELECT jsonb_agg(jsonb_build_object(
      'id',b.id,'name',b.name,'code',b.code,'district',b.district,'ward',b.ward,
      'address',concat_ws(', ',NULLIF(b.street_address,''),NULLIF(b.ward,''),NULLIF(b.district,''),NULLIF(b.province,'')),
      'total_floors',b.total_floors,'images',b.images,'public_contact_name',b.public_contact_name,
      'public_contact_phone',b.public_contact_phone,'public_map_url',b.public_map_url,
      'public_lift_type',     b.public_lift_type,
      'image_terms', CASE WHEN b.organization_id = p_organization_id AND p_organization_id = 'aaaa0000-0000-4000-8000-000000000001'::uuid THEN
        (SELECT jsonb_build_object(
          'elevator', b.has_elevator,
          'water', fees.water,
          'service', fees.service,
          'tiers', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
              'min_months', t->'min_months', 'max_months', t->'max_months', 'rate_percent', t->'rate_percent'
            ) ORDER BY (t->'min_months'), ord)
            FROM jsonb_array_elements(CASE WHEN jsonb_typeof(b.commission_tiers)='array'
              THEN b.commission_tiers ELSE '[]'::jsonb END) WITH ORDINALITY AS tier(t,ord)
            WHERE jsonb_typeof(t->'min_months')='number' AND jsonb_typeof(t->'max_months')='number'
              AND jsonb_typeof(t->'rate_percent')='number'
          ), '[]'::jsonb)
        ) FROM (
          SELECT CASE WHEN count(DISTINCT rate) FILTER (WHERE fee_type='TIEN_NUOC') = 1
                      THEN min(rate) FILTER (WHERE fee_type='TIEN_NUOC') END AS water,
                 CASE WHEN count(DISTINCT rate) FILTER (WHERE fee_type='TIEN_PHI_DICH_VU') = 1
                      THEN min(rate) FILTER (WHERE fee_type='TIEN_PHI_DICH_VU') END AS service
          FROM (
            SELECT s.fee_type, COALESCE(bs.unit_price_override,s.unit_price) AS rate
            FROM public.building_services bs JOIN public.services s
              ON s.id=bs.service_id AND s.organization_id=b.organization_id
            WHERE bs.building_id=b.id AND bs.organization_id=b.organization_id AND bs.is_active
              AND s.deleted_at IS NULL AND s.fee_type IN ('TIEN_NUOC','TIEN_PHI_DICH_VU')
          ) rates
        ) fees) END,
      'floor_layouts',b.floor_layouts,
      'area_ids',COALESCE((SELECT jsonb_agg(ab.area_id ORDER BY ab.area_id) FROM public.area_buildings ab
        JOIN public.areas a ON a.id=ab.area_id AND a.organization_id=b.organization_id AND a.deleted_at IS NULL
        WHERE ab.building_id=b.id AND ab.organization_id=b.organization_id),'[]'::jsonb),
      'elec_rate',(SELECT COALESCE(bs.unit_price_override,s.unit_price) FROM public.building_services bs
        JOIN public.services s ON s.id=bs.service_id WHERE bs.building_id=b.id AND bs.organization_id=b.organization_id AND s.organization_id=b.organization_id AND bs.is_active
        AND s.deleted_at IS NULL AND s.unit ILIKE 'kwh' ORDER BY (s.type='FIXED') DESC,s.unit_price LIMIT 1)
    ) ORDER BY b.name,b.id) FROM allowed_buildings b
      WHERE EXISTS (SELECT 1 FROM inventory i WHERE i.building_id=b.id)),'[]'::jsonb)
  ) INTO result;
  RETURN result;
END
$fn$;

-- Nghiệm thu: đúng thân, đúng chủ, đúng quyền gọi. CREATE OR REPLACE giữ chủ, quyền và chú thích cũ.
DO $sau$
DECLARE r record;
BEGIN
  SELECT md5(replace(p.prosrc, chr(13), '')) AS than, p.prosecdef, p.provolatile, p.proconfig, pg_catalog.pg_get_userbyid(p.proowner) AS chu,
         pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') AS web_goi, pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') AS khach_goi
    INTO r FROM pg_catalog.pg_proc p WHERE p.oid = to_regprocedure('public.get_sale_room_inventory_v1(uuid,uuid,uuid)');
  IF r.than IS DISTINCT FROM 'bf658efc098f26ddc2fe0bd754d9c04d' OR NOT r.prosecdef OR r.provolatile <> 's' OR r.chu <> 'postgres'
     OR r.web_goi IS DISTINCT FROM true OR r.khach_goi THEN
    RAISE EXCEPTION 'Nghiệm thu public.get_sale_room_inventory_v1(uuid,uuid,uuid) không đạt: %', r USING ERRCODE = '55000';
  END IF;
END
$sau$;
COMMIT;
