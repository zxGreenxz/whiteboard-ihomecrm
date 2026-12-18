-- Dự báo tuyến kiểm tra nhà SAU khi áp D1A (20261218092726 + 20261218092728), đo trên dữ liệu đang chạy — CHỈ ĐỌC.
--   npm run -s db:query -- --file scripts/tests/tuyen-kiem-tra-du-bao-d1a.sql              (production)
--   npm run -s db:query -- --env test --file scripts/tests/tuyen-kiem-tra-du-bao-d1a.sql   (TEST: chỉ đúng khi TEST chạy
--     thân production 3b07d555…; TEST đang chạy thân thử 29/11 4ab7b0c2… nên phải thay thân trong ROLLBACK trước)
-- Không tạo, không thay object nào. Gọi hàm đang chạy public.v5_route_candidates (thân production md5 3b07d555…) rồi áp
-- ĐÚNG các chỗ thân mới (md5 ce144cb9…) khác thân đang chạy — đọc bằng diff hai thân, không có chỗ khác:
--   1. Phạm vi — chỉ với người đang phụ trách ít nhất một toà: toà đã giao chỉ ra ở tuyến người phụ trách, toà loại
--      trừ không ra, toà trống / chưa có dòng giữ phạm vi cũ. Người không phụ trách toà nào giữ nguyên phạm vi cũ.
--      building_duties chưa có trên production ⇒ CTE `duty` dựng lại ĐÚNG câu điền dữ liệu đầu của 20261218092726
--      (một người duy nhất vừa có staff_assignments thẳng/qua khu vực vừa thuộc đội; 45/3 loại trừ).
--   1b. Ghép FULL bỏ việc có system_close_reason — cột chưa có trên production ⇒ không đổi dòng nào khi vừa áp.
--   2. full_interval_days = GREATEST(nhịp, ngày làm kế tiếp của (FULL gần nhất + nhịp) − FULL gần nhất).
--   3. Hôm nay là Chủ nhật / ngày lễ của công ty ⇒ bucket 0/1 hạ xuống 2 (và không gợi ý ghép FULL).
-- Ngày làm = không phải Chủ nhật và không có trong salary_holidays theo organization_id (app_private.org_is_workday_v1).
-- Tài khoản: MỌI người có staff_assignments + đội quản lý của mọi công ty (cùng tập với tuyen-kiem-tra-truoc-sau.sql).
-- Người hiện bằng 6 ký tự đầu md5 (không in tên, không in mã người dùng).
-- Dự báo phạm vi theo công ty. Quyền xem từng cặp giao kiểm riêng trong giao dịch ROLLBACK trên TEST.
WITH mem AS (
  SELECT DISTINCT app_private.v5_salary_org_of_user_v1(p.user_id) AS org, p.user_id
  FROM (
    SELECT sa.staff_id AS user_id FROM public.staff_assignments sa WHERE sa.staff_id IS NOT NULL
    UNION
    SELECT x.user_id
    FROM public.organizations o
    CROSS JOIN LATERAL app_private.staff_day_member_ids_v1(o.id, public.vn_local_date(now())) AS x(user_id)
  ) p
), cur AS (
  SELECT m.org, m.user_id, app_private.v5_salary_org_of_user_v1(m.user_id) AS v_org, c.*
  FROM mem m
  CROSS JOIN LATERAL (SELECT r.*, row_number() OVER () AS ord FROM public.v5_route_candidates(m.user_id) r) c
), legacy AS (
  -- Đúng CTE `scope` của thân đang chạy (thân mới gọi nó là legacy_scope).
  SELECT m.user_id, s.building_id
  FROM mem m
  CROSS JOIN LATERAL (
    SELECT sa.building_id FROM public.staff_assignments sa
    WHERE sa.staff_id = m.user_id AND sa.building_id IS NOT NULL
    UNION
    SELECT ab.building_id FROM public.staff_assignments sa JOIN public.area_buildings ab ON ab.area_id = sa.area_id
    WHERE sa.staff_id = m.user_id AND sa.area_id IS NOT NULL
    UNION
    SELECT b.id FROM public.staff_assignments sa JOIN public.buildings b ON b.user_id = sa.user_id
    WHERE sa.staff_id = m.user_id AND sa.building_id IS NULL AND sa.area_id IS NULL
  ) s
), real_building AS (
  SELECT b.id, b.organization_id, lower(normalize(regexp_replace(b.name, '\s', '', 'g'), NFC)) AS key_name
  FROM public.buildings b
  WHERE b.deleted_at IS NULL AND NOT COALESCE(b.is_virtual, false)
), excluded_one AS (
  SELECT (array_agg(r.id))[1] AS building_id
  FROM real_building r
  WHERE r.key_name = lower(normalize('45/3TrầnTháiTông', NFC))
  GROUP BY r.organization_id
  HAVING count(*) = 1
), candidate AS (
  SELECT r.id AS building_id,
         CASE WHEN count(DISTINCT x.staff_id) = 1 THEN (array_agg(DISTINCT x.staff_id))[1] END AS only_user
  FROM real_building r
  LEFT JOIN LATERAL (
    SELECT sa.staff_id FROM public.staff_assignments sa WHERE sa.building_id = r.id
    UNION
    SELECT sa.staff_id FROM public.staff_assignments sa
      JOIN public.area_buildings ab ON ab.area_id = sa.area_id
     WHERE sa.area_id IS NOT NULL AND ab.building_id = r.id
  ) x ON x.staff_id IN (SELECT app_private.staff_day_member_ids_v1(r.organization_id, public.vn_local_date(now())))
  GROUP BY r.id
), duty AS (
  SELECT r.id AS building_id, r.organization_id,
         CASE WHEN e.building_id IS NULL THEN c.only_user END AS manager_user_id,
         e.building_id IS NOT NULL AS excluded
  FROM real_building r
  JOIN candidate c ON c.building_id = r.id
  LEFT JOIN excluded_one e ON e.building_id = r.id
), has_duty AS (
  SELECT DISTINCT d.manager_user_id AS user_id FROM duty d JOIN mem m ON m.user_id=d.manager_user_id AND m.org=d.organization_id WHERE d.manager_user_id IS NOT NULL AND NOT d.excluded
), new_scope AS (
  SELECT l.user_id, l.building_id FROM legacy l WHERE l.user_id NOT IN (SELECT user_id FROM has_duty)
  UNION
  SELECT m.user_id, d.building_id FROM mem m JOIN duty d ON d.organization_id=m.org AND d.manager_user_id = m.user_id AND NOT d.excluded
  UNION
  SELECT l.user_id, l.building_id FROM legacy l
  WHERE l.user_id IN (SELECT user_id FROM has_duty)
    AND NOT EXISTS (SELECT 1 FROM duty d WHERE d.organization_id=app_private.v5_salary_org_of_user_v1(l.user_id) AND d.building_id = l.building_id AND (d.excluded OR d.manager_user_id IS NOT NULL))
), them AS (
  SELECT n.user_id, count(*) AS so_toa FROM (SELECT * FROM new_scope EXCEPT SELECT * FROM legacy) n GROUP BY 1
), du_bao AS (
  SELECT c.*,
         NOT EXISTS (SELECT 1 FROM new_scope n WHERE n.user_id = c.user_id AND n.building_id = c.building_id) AS mat,
         EXTRACT(dow FROM public.vn_local_date(now())) = 0
           OR EXISTS (SELECT 1 FROM public.salary_holidays h
                      WHERE h.organization_id = c.v_org AND h.holiday_date = public.vn_local_date(now())) AS hom_nay_nghi,
         CASE WHEN c.last_full_date IS NULL THEN c.full_interval_days ELSE GREATEST(c.full_interval_days, (
           SELECT min(g.d)::date FROM generate_series(c.last_full_date + c.full_interval_days,
                                                      c.last_full_date + c.full_interval_days + 366, interval '1 day') g(d)
           WHERE EXTRACT(dow FROM g.d) <> 0
             AND NOT EXISTS (SELECT 1 FROM public.salary_holidays h
                             WHERE h.organization_id = c.v_org AND h.holiday_date = g.d::date)) - c.last_full_date)
         END AS full_moi
  FROM cur c
), dong AS (
  SELECT d.*,
         CASE WHEN d.mat THEN NULL ELSE row_number() OVER (PARTITION BY d.org, d.user_id, d.mat ORDER BY d.ord) END AS ord_moi,
         -- full_days đổi có thể kéo bucket/nhãn: so mọi ngưỡng thân mới dùng (≥ hạn, ≥ hạn−1, = hạn−1).
         d.full_moi <> d.full_interval_days AND d.days_since_full IS NOT NULL AND (
           (d.days_since_full >= d.full_interval_days) <> (d.days_since_full >= d.full_moi)
           OR (d.days_since_full >= d.full_interval_days - 1) <> (d.days_since_full >= d.full_moi - 1)) AS co_the_doi_bucket
  FROM du_bao d
)
SELECT left(md5(org::text), 6) AS cong_ty,
       left(md5(user_id::text), 6) AS nguoi,
       (user_id IN (SELECT user_id FROM has_duty)) AS phu_trach,
       count(*) AS dong_hien_tai,
       count(*) FILTER (WHERE mat) AS mat_dong,
       coalesce((SELECT so_toa FROM them t WHERE t.user_id = dong.user_id), 0) AS toa_them_vao_pham_vi,
       count(*) FILTER (WHERE NOT mat AND ord_moi <> ord) AS doi_thu_tu,
       count(*) FILTER (WHERE NOT mat AND full_moi <> full_interval_days) AS doi_full_days,
       count(*) FILTER (WHERE co_the_doi_bucket) AS co_the_doi_bucket,
       count(*) FILTER (WHERE NOT mat AND hom_nay_nghi AND priority_bucket IN (0, 1)) AS ha_bucket_vi_hom_nay_nghi,
       -- Số dòng lệch kiểu ảnh chụp tuyen-kiem-tra-truoc-sau.sql (EXCEPT ALL hai chiều) khi không có bucket đổi:
       count(*) FILTER (WHERE mat)
         + 2 * count(*) FILTER (WHERE NOT mat AND (ord_moi <> ord OR full_moi <> full_interval_days
                                                   OR (hom_nay_nghi AND priority_bucket IN (0, 1)))) AS dong_lech_du_bao,
       string_agg(CASE WHEN mat THEN building_name || ':mat'
                       WHEN full_moi <> full_interval_days THEN building_name || ':full ' || full_interval_days || '>' || full_moi
                            || ' (FULL ' || to_char(last_full_date, 'DD/MM') || ' + ' || full_interval_days || ' = '
                            || to_char(last_full_date + full_interval_days, 'Dy DD/MM') || ')' END, '; ' ORDER BY ord) AS chi_tiet
FROM dong
GROUP BY org, user_id
ORDER BY 1, 2;
