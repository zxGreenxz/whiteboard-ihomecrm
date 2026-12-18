-- Ảnh chụp tuyến kiểm tra nhà của từng người trong đội quản lý, mọi công ty — CHỈ ĐỌC.
--   npm run -s db:query -- --file scripts/tests/tuyen-kiem-tra-truoc-sau.sql            (production)
--   npm run -s db:query -- --env test --file scripts/tests/tuyen-kiem-tra-truoc-sau.sql (TEST)
-- Chạy NGAY TRƯỚC và NGAY SAU khi áp 20261218092726 + 20261218092728 (cùng ngày, cùng giờ), lưu hai bản rồi so.
-- Kỳ vọng trên một NGÀY LÀM: cùng danh sách toà, cùng thứ tự, cùng nhãn/bucket cho mọi toà; chỉ `full_days` dài
-- thêm ở toà có hạn FULL (ngày FULL gần nhất + nhịp) rơi Chủ nhật/ngày lễ. Trên ngày nghỉ: không toà nào bucket 0/1.
-- Không in tên hay mã người dùng: người hiện bằng 6 ký tự đầu md5.
SELECT left(md5(t.org::text), 6) AS cong_ty,
       left(md5(t.user_id::text), 6) AS nguoi,
       c.ord AS thu_tu,
       c.building_name AS toa,
       c.priority_bucket AS bucket,
       c.priority_label AS nhan,
       c.days_since_full AS d_full,
       c.full_interval_days AS full_days,
       c.color AS mau
FROM (
  SELECT DISTINCT o.id AS org, x.user_id
  FROM public.organizations o
  CROSS JOIN LATERAL app_private.staff_day_member_ids_v1(o.id, public.vn_local_date(now())) AS x(user_id)
) t
CROSS JOIN LATERAL (
  SELECT r.*, row_number() OVER () AS ord FROM public.v5_route_candidates(t.user_id) r
) c
ORDER BY 1, 2, 3;
