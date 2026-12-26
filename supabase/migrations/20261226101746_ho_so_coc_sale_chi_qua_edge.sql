-- Chỉ hàm nhận giấy cọc dùng service_role được chạm vào kho riêng này.
-- Kể cả chính sách cho quản trị viên toàn hệ thống cũng phải qua điều kiện này.
DROP POLICY IF EXISTS sale_deposit_edge_only ON storage.objects;
CREATE POLICY sale_deposit_edge_only ON storage.objects
  AS RESTRICTIVE FOR ALL TO anon, authenticated
  USING (bucket_id <> 'sale-deposit-inbox-v1')
  WITH CHECK (bucket_id <> 'sale-deposit-inbox-v1');
