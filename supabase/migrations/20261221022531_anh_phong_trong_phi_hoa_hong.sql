-- Bổ sung dữ liệu in ảnh ngay trên các tập tòa đã lọc theo token/quyền xem.
-- Trang công khai cũng là nguồn của app_private.public_sale_rooms_payload_v1 (Zalo).
-- Chỉ công ty đã duyệt việc công khai tỷ lệ môi giới. Không gửi lý do, số tiền
-- hoa hồng, thưởng sale hoặc bất cứ trường tự do nào trong cấu hình bậc.
BEGIN;
DO $apply$
DECLARE
  fn regprocedure;
  src text;
  inventory constant regprocedure := 'public.get_sale_room_inventory_v1(uuid,uuid,uuid)'::regprocedure;
  old_lift text;
  new_lift text;
  old_power text;
  new_power text;
  -- Đơn giá điện có sẵn cũng phải kiểm tra cả liên kết và dịch vụ cùng công ty.
  electric_anchor constant text := $old$WHERE bs.building_id = b.id
          AND bs.is_active = true$old$;
  electric_scoped constant text := $new$WHERE bs.building_id = b.id
          AND bs.organization_id = b.organization_id AND s.organization_id = b.organization_id
          AND bs.is_active = true$new$;
  anchor constant text := $old$'public_lift_type',     b.public_lift_type,$old$;
  replacement constant text := $new$'public_lift_type',     b.public_lift_type,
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
        ) fees) END,$new$;
BEGIN
  FOREACH fn IN ARRAY ARRAY['public.get_public_available_rooms(text)'::regprocedure,
                             'public.get_my_available_rooms(uuid)'::regprocedure, inventory] LOOP
    src := pg_get_functiondef(fn);
    -- Bảng Sale nội bộ cũng có nút tải ảnh, dùng tập allowed_buildings riêng.
    IF fn = inventory THEN
      old_lift := $old$'public_lift_type',b.public_lift_type,$old$;
      new_lift := replace(replacement,'v_org','p_organization_id');
      old_power := 'WHERE bs.building_id=b.id AND bs.is_active';
      new_power := 'WHERE bs.building_id=b.id AND bs.organization_id=b.organization_id AND s.organization_id=b.organization_id AND bs.is_active';
    ELSE
      old_lift := anchor;
      new_lift := replacement;
      old_power := electric_anchor;
      new_power := electric_scoped;
    END IF;
    IF strpos(src, new_lift) > 0 AND strpos(src, new_power) > 0 THEN CONTINUE; END IF;
    IF array_length(string_to_array(src, old_power),1) <> 2
      OR array_length(string_to_array(src, old_lift),1) <> 2 OR strpos(src,'''image_terms''') > 0 THEN
      RAISE EXCEPTION 'Không nhận diện được dữ liệu tòa trong %',fn;
    END IF;
    EXECUTE replace(replace(src, old_lift, new_lift), old_power, new_power);
  END LOOP;
END $apply$;
COMMIT;
