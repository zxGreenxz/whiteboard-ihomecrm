# Giấy cọc từ link sale

- Đích của một phiếu là công ty sở hữu link đang bật. Chỉ nhận phòng trong danh sách sale của link, đối chiếu lại phòng, tòa và công ty trước khi tạo mới.
- Sale không cần tài khoản CRM. Chỉ chủ công ty qua `list_building_duties_v1` được xem danh sách và mở từng phiếu của công ty. Không ghi sổ cọc, đổi trạng thái phòng hay tạo lệnh chi.
- Dùng kho riêng `sale-deposit-inbox-v1`, private, chỉ nhận `application/octet-stream`, giới hạn 21 MiB mỗi đối tượng. Áp dụng policy `sale_deposit_edge_only` trước khi mở nhận phiếu. Mọi truy cập của trình duyệt đều đi qua hàm.
- Cấu hình bí mật `SALE_DEPOSIT_AES_V1` riêng từng môi trường, dạng base64 của 32 byte ngẫu nhiên. Chỉ tạo lần đầu khi kho chưa có phiếu. Phải giữ nguyên khi triển khai lại hay khôi phục. Mất khóa sẽ không mở được hồ sơ cũ. Không đồng bộ khóa hoặc phiếu thật sang TEST.
- Một hồ sơ gồm thông tin và chứng từ mã hóa chung, tên đối tượng chỉ có mã và nhãn phòng sale. Gửi lại giữ nguyên mã yêu cầu, kiểm tra trùng nội dung và không ghi đè. Kiểm tra tần suất theo các lần ghi gần đây giúp giảm gửi dồn, các yêu cầu khác mã đến đồng thời có thể vượt ngưỡng.
- Xác minh trên TEST bằng dữ liệu giả, kiểm tra sale gửi, chủ đọc, người khác bị từ chối và không ai tải trực tiếp từ kho bằng tài khoản web. Xóa đúng tệp thử sau kiểm tra. Trên production chỉ kiểm tra danh sách công khai.
