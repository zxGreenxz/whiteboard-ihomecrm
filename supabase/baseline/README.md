# Khôi phục cấu trúc cơ sở dữ liệu

**Đã CHỤP:** bảng 439 · view 14 · policy 1193 · trigger 493.

**Đã RESTORE THỬ:** bảng 439 · hàm 1197 · policy 1193 · 0 lỗi trong schema ứng dụng.
Supabase TEST đã tạo đủ 14 view, 493 trigger và 986 chỉ mục. Không có partition theo ngày.
Xem kết quả, mã băm và phiên bản PostgreSQL trong [manifest](manifest.json).

## Diễn tập trên Supabase TEST

Chạy hằng tháng và sau khi thay baseline bằng `npm run with-cred -- node scripts/test-env/restore-baseline.mjs --write`.
Lệnh lấy khóa TEST, kiểm tra dấu nhận dạng dự án, xác minh hai tệp đầu vào và dựng lại năm schema
ứng dụng trong các namespace trống có tiền tố ngẫu nhiên. Các role được tạo trong cùng giao dịch.
Bài thử dùng Auth, extension và role nền tảng có thật trên Supabase. Hàm `natural_sort_key`
được đặt trước `room_sort_key` để cột sinh tự động của bảng phòng hoạt động ngay lượt đầu.
Sau ROLLBACK, chương trình kiểm tra lại schema và role rồi mới ghi kết quả.

CI công khai chỉ diễn tập với PostgreSQL dùng một lần trong
[migration-restore-drill](../../.github/workflows/migration-restore-drill.yml).
Không cấp credential Supabase cho job đó. Bài thử trên TEST không thay publication hay event trigger
của nền tảng. Kết quả chưa xác nhận dữ liệu, ACL production hoặc quy trình tạo project mới từ đầu.

## Dựng lại trên một project trống

Khôi phục [role](roles.sql) trước [schema](schema.sql). Dùng kết nối quản trị của đích mới,
kiểm tra lỗi từng lệnh, đối chiếu các số đếm với manifest, rồi áp migration sau mốc baseline theo
[quy trình phát hành database](../../docs/engineering/MIGRATION_STRATEGY.md).
Với SQL nguyên bản, chạy lượt thứ hai nếu thiếu phụ thuộc tạo muộn. Đặc biệt kiểm tra bảng
`rooms`, cột `name_sort`, các view liên quan và policy. Việc bỏ qua lỗi không chứng minh đã khôi phục đủ.
Sau khi đối chiếu quyền, phục hồi dữ liệu từ bản sao lưu riêng và tạo partition theo hướng dẫn của Network Center.

Khôi phục cục bộ trên PostgreSQL dùng một lần bằng `node scripts/dien-tap-khoi-phuc-baseline.mjs --dich <connection-string>`. Quy tắc loại partition khỏi generated types nằm trong [trình chuẩn hóa](../../scripts/normalize-supabase-types.mjs).
