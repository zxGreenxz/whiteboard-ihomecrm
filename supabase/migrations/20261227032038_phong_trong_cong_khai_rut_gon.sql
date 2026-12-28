-- =============================================================================
-- «Phòng trống» công khai /r/:token, đợt 3 (phía máy chủ): payload gọn, không lộ cụm quản lý nội bộ.
--
-- VÌ SAO
--   Trang công khai đọc lại toàn bộ trang mỗi 60 giây. Production đo 06/12/2026 (link của công ty thật, chỉ đọc):
--   194 phòng / 11 toà, 182 phòng đã thuê; payload 158 930 byte (jsonb::text), riêng phòng đã thuê 126 806 byte (~697
--   byte/phòng: 28 khoá, phần lớn null — giá, cọc, ảnh, nội thất, mô tả, khuyến mãi, tin pass, lớp chính sách). Phòng đã
--   thuê chỉ để vẽ ô trên sơ đồ tầng. Payload còn trả danh sách CỤM QUẢN LÝ nội bộ ('areas', tên theo người quản lý) và
--   'area_ids' từng toà; client lấy tên cụm làm «Quận» khi toà thiếu quận ⇒ 65NTG đang hiện tên cụm quản lý ra trang khách.
--
-- LÀM GÌ (chỉ thay public.get_public_available_rooms(text); chữ ký, STABLE, SECURITY DEFINER, search_path, ACL giữ nguyên)
--   1. Bỏ khoá 'areas' và 'area_ids' của từng toà khỏi trang công khai.
--   2. Phòng đã thuê chỉ còn id, building_id, floor, name, code, area, room_type, status_public, sale_state; bốn khoá mà
--      client bắt buộc có (rent_price, max_occupants, description, avail_date) để null; mọi khoá khác bỏ hẳn.
--   3. Lớp chính sách có thời hạn (app_private.room_sale_policy_overlay_v1) chỉ ghép cho phòng còn chào (free/soon/pass):
--      phòng đã thuê không còn sale_note* / active_policy_*; next_policy_boundary_at chỉ tính ranh giới của phòng còn chào
--      (client hẹn đọc lại theo mốc này; mốc của phòng đã thuê không đổi gì trên trang). Bớt hai lượt tra chính sách mỗi
--      phòng đã thuê.
--   4. Không đổi: chọn công ty theo link, toà thật của công ty, trạng thái sale (app_private.room_sale_workflow_fact_v1),
--      sắp trống theo người đứng tên toà, tin pass + che liên hệ khi contact_manager, hotline / chính sách chung, sơ đồ tầng,
--      thứ tự phòng; phòng còn chào giữ nguyên từng khoá. sale_bonus_note (thưởng sale) vẫn KHÔNG ra link công khai.
--   5. Giữ NGUYÊN VĂN hai phép thay mà 20261221022531_anh_phong_trong_phi_hoa_hong.sql đã vá vào thân đang chạy (production
--      27/12/2026): khối 'image_terms' của toà (thang máy, nước, phí dịch vụ, bậc hoa hồng; chỉ công ty đã duyệt) ngay sau
--      'public_lift_type', và đơn giá điện 'elec_rate' chỉ lấy liên kết / dịch vụ cùng công ty với toà. Thân dưới đây = thân
--      soạn 06/12/2026 cộng đúng hai phép thay đó (không thêm, không bớt).
--
-- NƠI ĐỌC HÀM NÀY (đã rà 06/12/2026 trên production và repo; rà lại 27/12/2026 trên TEST: chỉ hai hàm dưới gọi
--   get_public_available_rooms( — app_private.public_sale_rooms_payload_v1(uuid), public.zalo_sale_advice_delivery_v1(uuid,uuid,uuid,text,jsonb))
--   - Web src/pages/phong-trong/usePhongTrong.ts gọi RPC; zod payloadSchema ở supabaseData.ts — areas / area_ids là
--     optional, khoá bắt buộc của phòng còn đủ (null được).
--   - app_private.public_sale_rooms_payload_v1 (bot Zalo zalo_phong_trong_cho_worker_v1, Hermes hermes_sale_listing_payload_v1):
--     chỉ lấy phòng free/soon/pass; 'areas' đã COALESCE '[]' ⇒ vẫn trả khoá areas = [] (giữ tương thích), toà hết area_ids.
--   - public.zalo_sale_advice_delivery_v1 (tư vấn Sale qua Zalo): chỉ phòng free/soon/pass; areas lọc theo công ty ⇒ [].
--     Chữ ký trang (md5) đổi một lần lúc áp ⇒ lượt tư vấn đang chạy đúng lúc đó có thể nhận PT409 «listing_changed» rồi chạy lại.
--   - Worker (worker/lib/vacant-rooms.js, sale-advice-channel.js) lấy tên cụm làm quận dự phòng ⇒ toà thiếu quận nay rơi
--     về phường trên ảnh Zalo; trang web từ #805 (28/12/2026) chỉ lấy quận, toà thiếu quận hiện «Khác».
--
-- AN TOÀN CHẠY LẠI
--   Tiền kiểm phụ thuộc và md5(prosrc bỏ CR) của hàm bị thay: thân production đo 27/12/2026 (= thân của
--   20261125034429_sale_phong_theo_cong_ty.sql cộng hai phép thay của 20261221022531, md5 82cc6bfe7e952c6b1fb53f362e466179)
--   hoặc thân của chính file này; khác ⇒ 55000, không ghi gì. Có hàm KHÁC hai
--   nơi đọc đã rà gọi get_public_available_rooms( ⇒ 55000 (phải rà nơi đọc mới trước). Hậu kiểm thân, cờ hàm, ACL
--   (không PUBLIC; anon / authenticated / service_role có EXECUTE) và hình payload trên link hoạt động sớm nhất.
--
-- LÙI (migration forward mới): CREATE OR REPLACE lại thân public.get_public_available_rooms md5
--   82cc6bfe7e952c6b1fb53f362e466179 — tức thân của 20261125034429_sale_phong_theo_cong_ty.sql cộng hai phép thay của
--   20261221022531_anh_phong_trong_phi_hoa_hong.sql ('image_terms' sau 'public_lift_type', lọc dịch vụ điện theo công ty) —
--   cùng REVOKE / GRANT như dưới. Đừng lùi về thân 20261125034429 trần: mất 'image_terms' và lọc điện theo công ty.
--   File này không ghi dữ liệu.
-- =============================================================================

-- 0. Tiền kiểm: đủ phụ thuộc, đúng thân đã rà, không có nơi gọi chưa rà.
DO $truoc$
DECLARE
  v_md5 text;
  v_callers text;
BEGIN
  IF to_regprocedure('app_private.org_building_owner_v1(uuid)') IS NULL
     OR to_regprocedure('app_private.room_sale_workflow_fact_v1(uuid,uuid,text,boolean,integer)') IS NULL
     OR to_regprocedure('app_private.room_sale_policy_overlay_v1(jsonb)') IS NULL
     OR to_regclass('public.public_room_share_tokens') IS NULL
     OR to_regclass('public.public_room_settings') IS NULL
     OR to_regclass('public.room_pass_listings') IS NULL THEN
    RAISE EXCEPTION 'phong_trong_cong_khai_rut_gon: thiếu phụ thuộc' USING ERRCODE = '55000';
  END IF;
  -- [0] thân production đo 27/12/2026 (= file 20261125034429 + hai phép thay của 20261221022531) · [1] thân của chính file
  -- này (lượt chạy lại).
  SELECT md5(replace(p.prosrc, chr(13), '')) INTO v_md5
    FROM pg_catalog.pg_proc p WHERE p.oid = to_regprocedure('public.get_public_available_rooms(text)');
  IF v_md5 IS NULL OR NOT (v_md5 = ANY (ARRAY['82cc6bfe7e952c6b1fb53f362e466179', '18bfaefb62b4a61ab59b370f5e168222'])) THEN
    RAISE EXCEPTION 'public.get_public_available_rooms(text) KHÁC thân đã rà (md5 %) — DỪNG, đối chiếu thân đang chạy', v_md5
      USING ERRCODE = '55000';
  END IF;
  SELECT string_agg(p.oid::regprocedure::text, ', ' ORDER BY p.oid::regprocedure::text) INTO v_callers
    FROM pg_catalog.pg_proc p
   WHERE strpos(p.prosrc, 'get_public_available_rooms(') > 0
     AND p.oid IS DISTINCT FROM to_regprocedure('public.get_public_available_rooms(text)')
     AND p.oid IS DISTINCT FROM to_regprocedure('app_private.public_sale_rooms_payload_v1(uuid)')
     AND p.oid IS DISTINCT FROM to_regprocedure('public.zalo_sale_advice_delivery_v1(uuid,uuid,uuid,text,jsonb)');
  IF v_callers IS NOT NULL THEN
    RAISE EXCEPTION 'Có hàm gọi get_public_available_rooms chưa rà: % — DỪNG, rà nơi đọc trước', v_callers USING ERRCODE = '55000';
  END IF;
END
$truoc$;

-- 1. Trang công khai /r/:token: phòng đã thuê rút gọn, không cụm quản lý nội bộ.
CREATE OR REPLACE FUNCTION public.get_public_available_rooms(p_token text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path=pg_catalog,public,app_private AS $fn$
DECLARE
  v_org uuid;
  v_owner uuid;
  v_hotline uuid;
  v_sale_policy text;
  v_result jsonb;
  v_listed jsonb;
BEGIN
  IF p_token IS NULL OR p_token = '' THEN
    RETURN NULL;
  END IF;

  -- Link chỉ cho biết CÔNG TY; ai tạo link cũng ra cùng một trang (chủ chốt 24/11/2026).
  SELECT organization_id INTO v_org
  FROM public.public_room_share_tokens
  WHERE token = p_token AND revoked = false;

  IF v_org IS NULL THEN
    RETURN NULL;
  END IF;

  -- Hotline và chính sách chung: theo người đứng tên chung các toà của công ty (chủ cài đặt chung).
  v_owner := app_private.org_building_owner_v1(v_org);
  SELECT hotline_id, sale_policy INTO v_hotline, v_sale_policy
  FROM public.public_room_settings
  WHERE owner_id = v_owner AND organization_id = v_org;

  WITH rms AS (
    SELECT
      rm.id,
      rm.building_id,
      rm.floor,
      rm.name,
      rm.code,
      rm.area,
      -- Phòng đã thuê chỉ để vẽ sơ đồ tầng: không trả giá, cọc, ảnh, nội thất, mô tả, khuyến mãi.
      CASE WHEN fact.status_public IN ('free','soon','pass') THEN rm.rent_price END AS rent_price,
      CASE WHEN fact.status_public IN ('free','soon','pass') THEN rm.deposit_amount END AS deposit_amount,
      CASE WHEN fact.status_public IN ('free','soon','pass') THEN rm.max_occupants END AS max_occupants,
      CASE WHEN fact.status_public IN ('free','soon','pass') THEN COALESCE(rm.amenities, '[]'::jsonb) ELSE '[]'::jsonb END AS amenities,
      CASE WHEN fact.status_public IN ('free','soon','pass') THEN COALESCE(rm.images, '[]'::jsonb) ELSE '[]'::jsonb END AS images,
      CASE WHEN fact.status_public IN ('free','soon','pass') THEN rm.description END AS description,
      CASE WHEN fact.status_public IN ('free','soon','pass') THEN rm.sale_note END AS sale_note,
      rm.room_type,
      -- Phòng khách nhờ sale (overlay). Khi contact_manager → che SĐT/tên khách.
      CASE WHEN fact.status_public='pass' AND NOT COALESCE(pl.contact_manager,false) THEN pl.contact_name ELSE NULL END AS pass_contact_name,
      CASE WHEN fact.status_public='pass' AND NOT COALESCE(pl.contact_manager,false) THEN pl.contact_phone ELSE NULL END AS pass_contact_phone,
      CASE WHEN fact.status_public='pass' THEN pl.sale_policy ELSE NULL END AS pass_sale_policy,
      CASE WHEN fact.status_public='pass' THEN pl.pass_price ELSE NULL END AS pass_price,
      CASE WHEN fact.status_public='pass' AND pl.avail_date>=fact.sale_today THEN pl.avail_date ELSE NULL END AS pass_avail_date,
      COALESCE(fact.status_public='pass' AND pl.contact_manager,false) AS pass_contact_manager,
      fact.status_public, fact.sale_state, fact.avail_date, fact.sale_today, fact.expected_ready_on
    FROM public.rooms rm
    JOIN public.buildings b ON b.id = rm.building_id AND b.organization_id = rm.organization_id
    -- Số ngày sắp trống theo người đứng tên từng toà (như bảng nội bộ get_sale_room_inventory_v1).
    LEFT JOIN public.public_room_settings ps ON ps.owner_id = b.user_id AND ps.organization_id = b.organization_id
    -- Một tin pass hoạt động mỗi phòng (room_pass_listings_room_active_uniq), đúng công ty.
    LEFT JOIN public.room_pass_listings pl
      ON pl.room_id = rm.id AND pl.organization_id = rm.organization_id AND pl.active = true
    CROSS JOIN LATERAL app_private.room_sale_workflow_fact_v1(rm.id,rm.organization_id,rm.status::text,pl.id IS NOT NULL,COALESCE(ps.soon_days,30)) fact
    WHERE b.organization_id = v_org
      AND b.is_virtual = false
      AND b.deleted_at IS NULL
      AND rm.deleted_at IS NULL
  ),
  bld_ids AS (
    SELECT DISTINCT building_id FROM rms WHERE status_public IN ('free','soon','pass')
  ),
  rooms_j AS (
    -- Phòng còn chào: đủ khoá như trước. Phòng đã thuê: chỉ thứ sơ đồ tầng cần (ô phòng, số, diện tích, loại, trạng thái);
    -- bốn khoá client bắt buộc có thì để null, các khoá nặng (ảnh, nội thất, tin pass, giá, cọc…) bỏ hẳn.
    SELECT jsonb_agg(CASE WHEN rms.status_public IN ('free','soon','pass') THEN to_jsonb(rms)
      ELSE jsonb_build_object('id', rms.id, 'building_id', rms.building_id, 'floor', rms.floor, 'name', rms.name,
        'code', rms.code, 'area', rms.area, 'room_type', rms.room_type, 'status_public', rms.status_public,
        'sale_state', rms.sale_state, 'rent_price', NULL, 'max_occupants', NULL, 'description', NULL, 'avail_date', NULL)
      END ORDER BY rms.floor DESC, rms.name) AS j
    FROM rms
    WHERE rms.building_id IN (SELECT building_id FROM bld_ids)
  ),
  blds_j AS (
    -- Không trả cụm quản lý (area_ids): đó là cách chia việc nội bộ theo người quản lý, không phải địa chỉ.
    SELECT jsonb_agg(jsonb_build_object(
      'id',           b.id,
      'name',         b.name,
      'code',         b.code,
      'district',     b.district,
      'ward',         b.ward,
      'address',      CASE
                        WHEN b.street_address IS NOT NULL AND b.street_address LIKE '%,%'
                          THEN b.street_address
                        ELSE concat_ws(', ',
                               NULLIF(b.street_address, ''),
                               NULLIF(b.ward, ''),
                               NULLIF(b.district, ''),
                               NULLIF(b.province, ''))
                      END,
      'total_floors', b.total_floors,
      'floor_layouts', b.floor_layouts,
      'images',        COALESCE(b.images, '[]'::jsonb),
      'public_contact_name',  b.public_contact_name,
      'public_contact_phone', b.public_contact_phone,
      'public_map_url',       b.public_map_url,
      'public_lift_type',     b.public_lift_type,
      'image_terms', CASE WHEN b.organization_id = v_org AND v_org = 'aaaa0000-0000-4000-8000-000000000001'::uuid THEN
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
      'elec_rate', (
        SELECT COALESCE(bs.unit_price_override, s.unit_price)
        FROM public.building_services bs
        JOIN public.services s ON s.id = bs.service_id
        WHERE bs.building_id = b.id
          AND bs.organization_id = b.organization_id AND s.organization_id = b.organization_id
          AND bs.is_active = true
          AND s.deleted_at IS NULL
          AND s.unit ILIKE 'kwh'
        ORDER BY (s.type = 'FIXED') DESC, s.unit_price
        LIMIT 1
      )
    ) ORDER BY b.name) AS j
    FROM public.buildings b
    WHERE b.id IN (SELECT building_id FROM bld_ids)
  ),
  contact_j AS (
    SELECT jsonb_build_object('name', h.name, 'phone', h.phone_number) AS j
    FROM public.hotlines h
    WHERE h.user_id = v_owner AND h.organization_id = v_org
      AND COALESCE(h.is_active, true) = true
      AND (v_hotline IS NULL OR h.id = v_hotline)
    ORDER BY (h.id = v_hotline) DESC NULLS LAST, h.created_at
    LIMIT 1
  )
  SELECT jsonb_build_object(
    'buildings', COALESCE((SELECT j FROM blds_j), '[]'::jsonb),
    'rooms',     COALESCE((SELECT j FROM rooms_j), '[]'::jsonb),
    'contact',   (SELECT j FROM contact_j),
    'sale_policy', NULLIF(btrim(v_sale_policy), '')
  ) INTO v_result;

  -- Lớp chính sách có thời hạn chỉ ghép cho phòng còn chào (phòng đã thuê không mang chữ khuyến mãi ra trang khách,
  -- và mốc next_policy_boundary_at chỉ tính phòng còn chào); ghép lại đúng thứ tự cũ, phòng đã thuê giữ bản rút gọn.
  v_listed := app_private.room_sale_policy_overlay_v1(jsonb_set(v_result, '{rooms}', COALESCE((
    SELECT jsonb_agg(x.item ORDER BY x.ord)
    FROM jsonb_array_elements(v_result->'rooms') WITH ORDINALITY AS x(item, ord)
    WHERE x.item->>'status_public' IN ('free','soon','pass')), '[]'::jsonb)));
  RETURN jsonb_set(v_listed, '{rooms}', COALESCE((
    SELECT jsonb_agg(CASE WHEN x.item->>'status_public' IN ('free','soon','pass') THEN l.item ELSE x.item END ORDER BY x.ord)
    FROM jsonb_array_elements(v_result->'rooms') WITH ORDINALITY AS x(item, ord)
    LEFT JOIN jsonb_array_elements(v_listed->'rooms') AS l(item)
      ON x.item->>'status_public' IN ('free','soon','pass') AND l.item->>'id' = x.item->>'id'
    WHERE NOT COALESCE(x.item->>'status_public' IN ('free','soon','pass'), false) OR l.item IS NOT NULL), '[]'::jsonb));
END;
$fn$;
COMMENT ON FUNCTION public.get_public_available_rooms(text) IS
'Trang công khai /r/:token: mọi toà thật của CÔNG TY của link (ai tạo link cũng ra cùng trang); hotline + chính sách chung theo người đứng tên chung các toà (app_private.org_building_owner_v1), sắp trống theo người đứng tên từng toà, tin pass theo phòng. Phòng đã thuê chỉ còn id/toà/tầng/tên/mã/diện tích/loại + trạng thái (vẽ sơ đồ; giá, mô tả, ngày trống null). Không trả cụm quản lý nội bộ (areas, area_ids) và thưởng sale. Toà giữ image_terms (công ty đã duyệt) và đơn giá điện lọc theo công ty (20261221022531). Link thu hồi / chưa ghi công ty ⇒ NULL («Phòng trống» đợt 3, 06/12/2026; áp sau 20261221022531).';
REVOKE ALL ON FUNCTION public.get_public_available_rooms(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_public_available_rooms(text) TO anon, authenticated, service_role;

-- 2. Hậu kiểm: đúng thân, đúng cờ hàm và quyền gọi, đúng hình payload trên link hoạt động sớm nhất (nếu có).
DO $sau$
DECLARE
  v_md5 text;
  v_token text;
  v_page jsonb;
BEGIN
  SELECT md5(replace(p.prosrc, chr(13), '')) INTO v_md5
    FROM pg_catalog.pg_proc p WHERE p.oid = to_regprocedure('public.get_public_available_rooms(text)');
  IF v_md5 IS DISTINCT FROM '18bfaefb62b4a61ab59b370f5e168222' THEN
    RAISE EXCEPTION 'Hậu kiểm: get_public_available_rooms không phải thân của file này (md5 %)', v_md5 USING ERRCODE = '55000';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p WHERE p.oid = to_regprocedure('public.get_public_available_rooms(text)')
       AND p.prosecdef AND p.provolatile = 's' AND pg_get_userbyid(p.proowner) = 'postgres'
       AND p.proconfig IS NOT NULL AND array_length(p.proconfig, 1) = 1 AND p.proconfig[1] LIKE 'search_path=%') THEN
    RAISE EXCEPTION 'Hậu kiểm: get_public_available_rooms sai cờ (SECURITY DEFINER / STABLE / chủ postgres / search_path)' USING ERRCODE = '55000';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_proc p, aclexplode(p.proacl) g
              WHERE p.oid = to_regprocedure('public.get_public_available_rooms(text)') AND g.grantee = 0)
     OR NOT has_function_privilege('anon', 'public.get_public_available_rooms(text)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.get_public_available_rooms(text)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.get_public_available_rooms(text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'Hậu kiểm: quyền gọi get_public_available_rooms sai (không PUBLIC; anon, authenticated, service_role có)' USING ERRCODE = '55000';
  END IF;
  SELECT t.token INTO v_token FROM public.public_room_share_tokens t
   WHERE t.revoked = false AND t.organization_id IS NOT NULL ORDER BY t.created_at, t.token LIMIT 1;
  IF v_token IS NULL THEN
    RETURN;
  END IF;
  v_page := public.get_public_available_rooms(v_token);
  IF v_page IS NULL OR jsonb_typeof(v_page->'rooms') IS DISTINCT FROM 'array' OR jsonb_typeof(v_page->'buildings') IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'Hậu kiểm: trang công khai của link hoạt động sớm nhất không đọc được' USING ERRCODE = '55000';
  END IF;
  IF v_page ? 'areas'
     OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_page->'buildings') b WHERE b ? 'area_ids')
     OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_page->'rooms') r WHERE r ? 'sale_bonus_note') THEN
    RAISE EXCEPTION 'Hậu kiểm: trang công khai còn cụm quản lý / thưởng sale' USING ERRCODE = '55000';
  END IF;
  -- Mọi phòng còn đủ khoá bắt buộc của client; phòng đã thuê không còn khoá nào ngoài danh sách rút gọn.
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_page->'rooms') r
              WHERE NOT (r ?& ARRAY['id','building_id','floor','name','code','area','rent_price','max_occupants','description',
                                    'status_public','avail_date']))
     OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_page->'rooms') r, jsonb_object_keys(r) k
                 WHERE r->>'status_public' NOT IN ('free','soon','pass')
                   AND k NOT IN ('id','building_id','floor','name','code','area','room_type','status_public','sale_state',
                                 'rent_price','max_occupants','description','avail_date')) THEN
    RAISE EXCEPTION 'Hậu kiểm: hình phòng trên trang công khai sai (thiếu khoá bắt buộc hoặc phòng đã thuê còn khoá thừa)' USING ERRCODE = '55000';
  END IF;
END
$sau$;

NOTIFY pgrst, 'reload schema';
