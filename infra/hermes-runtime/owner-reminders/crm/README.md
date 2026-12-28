# Báo cáo việc của chủ iHome

Hỏi “Tuần trước có bao nhiêu việc đúng hạn?” hoặc “Tổng hợp việc CRM ngày 01/12/2026”. Công cụ `ihome_owner_task_report` chỉ nhận lựa chọn kỳ. Không nhận công ty, nhân viên, địa chỉ, người nhận, câu lệnh SQL hoặc khóa tài khoản. Giữ nội dung trong phiên riêng hiện tại. Chưa bật gửi định kỳ.

## Đọc đúng từng số

| Mục | Nguồn và thời điểm | Cách đọc |
|---|---|---|
| `period` | `crm_read_my_day` mục `task_period`, gọi `staff_period_report_v1` đúng ngày đầu và ngày cuối | Nhóm quản lý do báo cáo nhân sự chọn theo cấu hình lương hoặc chấm công gần đây. Đếm cả lượt lịch hợp lệ. Tính tỷ lệ bằng tổng đúng hạn chia tổng đủ điều kiện. Không có mẫu số thì không có tỷ lệ. |
| `period_board` | `crm_read_report` với `tasks_board`, trạng thái COMPLETED và thời điểm hoàn tất trong kỳ | Số phiếu ở trạng thái đã xong. Bảng việc có thể gồm phiếu hệ thống đóng. Không quy cho nhân viên. |
| `current_board` | Tổng IN_PROGRESS và quá hạn từ bảng việc tại lúc đọc | Số phiếu đang xử lý và số đã trễ. Nguồn loại phiếu đang giữ khi tính trễ. |
| `related_today` | `crm_read_my_day` mục `jobs` của hôm nay | Các việc chủ tạo hoặc nhận. Nhận và tạo có thể trùng nhau. Tổng chỉ tính một lần theo ID. Làm lại và bị chặn có cột riêng. Chia việc đang xử lý thành đã trễ, còn hạn hôm nay, muộn hơn và chưa đặt hạn. |
| `delegated_now` | Tổng theo bộ lọc `crm_read_tasks` với `givenByMe=true` và IN_PROGRESS | Anh giao cho người khác, có thể gồm phiếu chưa gán. |
| `held_now` | Tổng `crm_read_my_day` mục `held` | Việc đang giữ tính tới lúc đọc. |

Tuần là thứ Hai tới Chủ nhật theo giờ Việt Nam. Khoảng tự chọn từ 1 đến 7 ngày đã đến. Kỳ hôm nay tính tới lúc đọc. Kết quả kỳ cũ có thể thay đổi khi xử lý lại việc. Mẫu số nhân sự gồm hoàn tất trong kỳ và việc còn trễ có hạn thuộc kỳ. Không tính việc đang giữ và đóng hành chính. Phần còn lại ngoài số đúng hạn bao gồm hoàn tất muộn và chưa hoàn tất đã trễ. Không cộng hoặc trừ giữa các nguồn. `report` cũ là lũy kế tháng, trường `overdue` của mục đó là lượt **tòa quá hạn ghé**.

Các truy vấn chỉ cần tổng lấy đúng trường tổng máy chủ, không đếm dòng trang đầu hay cộng nhóm theo tên. Khi cần từng dòng, đọc tới hết trang. Kiểm lại toàn bộ mục việc cá nhân nếu qua nhiều trang. Mọi trang kỳ có dấu đối chiếu gồm công ty, kỳ, dữ liệu đã chiếu và thứ tự người. Giờ máy chủ được kiểm riêng vì mỗi RPC chạy vào một thời điểm khác nhau. Nếu dữ liệu thay đổi, thử lại toàn bộ tối đa một lần. Khi vượt ngân sách đọc, bị cắt nguồn hoặc thiếu chứng cứ, ghi thiếu nguồn hoặc từ chối chốt. Không giữ số dự phòng. Trên ứng dụng riêng, tối đa ba đường mở phiếu từ ID hợp lệ. Chỉ CRM quyết định còn mở được phiếu ở thời điểm bấm.

## Lắp đặt có thể quay lại

1. Kiểm SQL trên TEST tạm trong giao dịch hoàn tác. So trực tiếp các nguồn qua quyền người dùng và thử tài khoản ngoài phạm vi. Dùng forward lane sau khi duyệt phiên bản, giữ backup và biên nhận, kiểm hợp đồng cũ và mới. Chỉ sau đó thay bộ kết nối theo [hướng dẫn dịch vụ](../../HOST_SERVICE.md). Bản cũ vẫn gọi được cùng hàm như trước.
2. Dùng đúng hồ sơ owner, chỉ khi kết nối iHome hiện tại đã xác minh. Cấp cho plugin quyền gọi máy chủ bằng khóa cấu hình `plugins.entries.ihome-owner-reminders.mcp_allowlist` có duy nhất `ihomecrm`. Giữ các mục khác. Không chuyển token từ app hoặc cấp quyền quản trị. Đây là quyền theo máy chủ của Hermes 0.22.2. Mã plugin chỉ gọi ba tên đọc nêu trong bảng. Không gọi theo dõi, giao việc, gửi, sửa hồ sơ, ghi lịch hay ghi sổ. Không cài trên hồ sơ khác.
3. Kiểm công cụ nhận đúng phiên trước và sau khi đọc. Kiểm lại quyền chủ và dấu đối chiếu qua RPC ở cuối. Nếu thu quyền, chuyển người hay đổi công ty, không trả nội dung. Để ngắt riêng báo cáo, gỡ quyền MCP của plugin và nạp lại hồ sơ lúc rảnh. Khi cần lùi bộ kết nối, dùng lại bản đầy đủ đã kiểm trước đó. Không đổi schema ngược bằng tay.

## Báo cáo định kỳ chưa phát

`prepare_period` là hàm dựng bản xem trước cho ngày đã khép lại hoặc tuần vừa kết thúc vào thứ Hai. Tham số vận hành lấy từ liên kết đã được xác minh ngoài chat. Chỉ nhận ngày chạy hiện tại, đúng chủ, đúng công ty và quyền còn hiệu lực trong suốt lượt. Không ghi nội dung vào hàng chờ, không giữ tên hoặc tiêu đề, không gửi và không đăng ký lịch. Mọi kết quả mang `sent=false`. Sau khi chủ chọn múi giờ nhận, khung giờ và kênh, bên lập lịch phải gọi lại ở thời điểm cần đọc, kiểm quyền sát thời điểm phát và loại bỏ bản thiếu chứng cứ. Thông báo màn hình khóa chỉ được dùng câu chung. Số liệu nhân viên không tự động chuyển qua Zalo.
