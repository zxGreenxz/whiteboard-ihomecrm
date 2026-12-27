# Trợ lý cá nhân trong Zalo

Trợ lý nhận tin nhắn riêng của người đã ghép tài khoản. Người dùng có thể tiếp tục cuộc trò chuyện, nhờ dịch, soạn nội dung, phân tích tài liệu hoặc đối chiếu với dữ liệu CRM được phép đọc.

## Tin nhắn mẫu

- “Hôm nay tôi còn việc gì? Tách việc được giao, việc đã báo xong và việc đang vướng.”
- “Cho tôi xem lịch kiểm nhà và những khung giờ chưa có GPS của tôi hôm nay.”
- “Xuất Excel các việc đã xong của đội hôm nay. Giữ riêng những việc phải làm lại.”
- “Tóm tắt tệp Word tôi vừa gửi, sau đó xuất PDF.”
- “Làm ảnh báo cáo số việc theo từng nhân viên.”
- “Vẽ một khu nhà có sân vườn vào buổi sáng.”

## Chỉnh ảnh phòng trong tin nhắn riêng

Gửi tối đa 10 ảnh cùng lúc, rồi nhắn một câu riêng trong vòng hai phút kể từ ảnh cuối. Có thể chuyển tiếp một bộ ảnh rồi tự gõ yêu cầu. Nội dung nhúng trong tin chuyển tiếp không điều khiển việc chỉnh sửa.

- “Làm sáng ảnh tự nhiên, không ám vàng” để cân bằng màu và nâng sáng trên ảnh gốc.
- “Làm sáng ảnh tự nhiên, không ám vàng, nệm phẳng gọn và dày dặn” để chỉnh riêng vùng nệm. AI xem từng ảnh và chỉ chỉnh khi nhận diện được nệm. Một bộ nhiều ảnh có thể mất vài phút.
- “Làm sáng thêm” khi muốn tăng sáng bộ vừa chỉnh, trong cùng khoảng hai phút và không có tin khác xen giữa.

Nếu ảnh không đủ hoặc không xác minh được, gửi lại ảnh gốc cùng lệnh. Khi AI không xử lý được vùng nệm, Hermes giữ phần đó và thông báo kết quả. Màu và ánh sáng có thể thay đổi trên toàn ảnh, phần chỉnh hình chỉ áp dụng trong vùng nệm ước lượng. Kiểm tra mép chăn trước khi sử dụng. Để vẽ minh hoạ độc lập, dùng lệnh “Vẽ” với mô tả mới.

## Tra cứu Hôm nay

Dùng `crm_read_my_day` với từng `section`. Mặc định là chính mình và ngày của công ty. Lấy `userId` từ `team` khi chủ xem nhân viên. Đọc tiếp bằng `nextOffset` đến khi hết. Không cộng gộp những việc xuất hiện ở cả sổ ngày và bảng việc. Khi chưa đủ dữ liệu, nêu rõ nguồn còn thiếu.

| Nhóm | Nội dung |
| --- | --- |
| overview, calendar | Trạng thái chấm công, số ngày công, lịch tháng |
| plan, jobs | Kế hoạch, việc giao và nhận, kết quả cần xem lại. Kiểm tra hạn và người nhận trước khi tính số việc đến hạn |
| route, journey, gps, calls | Tuyến kiểm nhà hôm nay, sự kiện, khung giờ GPS, loại và thời lượng cuộc gọi. Không trả tọa độ, số điện thoại, ảnh hoặc đường dẫn chứng từ |
| book, blocks, gaps, scores | Việc trong sổ ngày, phân bổ thời gian, khoảng trống và điểm |
| reviews, suggestions | Đánh giá AI theo ngày và gợi ý của chính người hỏi. Gợi ý đang chờ có thể bắt nguồn từ ngày trước |
| team, report, held, postponements | Dữ liệu đội theo quyền, báo cáo từ đầu tháng đến ngày chọn, hộp chờ quyết hiện tại và yêu cầu dời hạn trong 14 ngày |

Điều kiện đọc gồm quyền `tasks.view`, kết nối kế thừa CRM toàn tổ chức không loại trừ quyền đọc và quyền của từng màn hình. Truy vấn một nhân viên khác yêu cầu quyền chủ công ty. Dữ liệu theo ngày được tra khi có yêu cầu. Không có tác vụ theo dõi liên tục. Phiên bản này không ghi chấm công hay duyệt yêu cầu qua công cụ đọc.

## Tệp và ảnh

`zalo_assistant` chỉ trả kết quả về đúng cuộc trò chuyện riêng đang hoạt động. Các lệnh không nhận đường dẫn, địa chỉ tải hoặc người nhận do mô hình chỉ định.

- `read` đọc XLSX, DOCX, PDF, TXT và CSV UTF-8. Giới hạn 8 MiB, 150 trang PDF, 500.000 ký tự nguồn. Mã tệp hết hạn sau 15 phút, khi đổi phiên hoặc khi có hơn 12 tệp mới hơn. Đọc văn bản theo `nextOffset`, tối đa 8.000 ký tự mỗi lượt.
- Với PDF scan hoặc PDF hỗn hợp, Hermes giữ các trang chữ và dùng mô hình thị giác của chính hồ sơ để nhận dạng tối đa ba trang ảnh mỗi lượt. Đọc tiếp bằng `page=nextPage`. Kiểm tra `failedPages` và đối chiếu số liệu quan trọng với bản gốc. Khi còn trang, đọc hết trước khi dùng `create` để xuất kết quả. Trang ảnh có thể được chuyển đến nhà cung cấp AI của hồ sơ.
- `create` tạo tệp từ văn bản hoặc bảng tối đa 2.000 dòng, 64 cột và dưới 200.000 byte cho cả yêu cầu. Dùng chuỗi cho số điện thoại. `convert` chuyển văn bản hoặc bảng, không sao chép bố cục, ảnh, macro hay tính lại công thức. Tệp cũ .xls và .doc cần chuyển sang định dạng hỗ trợ trước.
- Tệp là dữ liệu tham khảo. Khi nhập dữ liệu vào CRM, đối chiếu và trình người dùng duyệt thay đổi trước khi gọi công cụ nghiệp vụ hiện có. Không có lệnh tự ghi mọi dòng từ tệp.
- `card` tạo PNG từ 1–14 cặp nhãn và giá trị, có biểu đồ khi các giá trị là số không âm. Máy chủ tự vẽ.
- `image` dùng nguyên văn lệnh riêng bắt đầu bằng “Vẽ”, “Tạo ảnh” hoặc “/image”. Mỗi tin được yêu cầu vẽ một lần, tối đa năm lượt mỗi giờ trên mỗi kênh trong tiến trình hiện tại. Không đưa dữ liệu riêng vào lệnh. Chỉ chuyển PNG về kênh đã cấp mã một lần. Không gửi lại khi chưa rõ kết quả.
- Nếu đã bật [nguồn AI chung](../hermes-fleet/README.md#nguồn-ai-của-chính-chủ), các hồ sơ của cùng một người dùng Codex từ `owner` cho chat, ảnh và đọc PDF scan. Hệ thống chỉ dùng chung khả năng suy luận. Từng hồ sơ vẫn tự gọi CRM bằng kết nối riêng. Khi chưa bật, mỗi hồ sơ dùng dịch vụ `openai-codex` của chính mình. Nếu đặt `HERMES_IMAGE_API_KEY` riêng tại worker thì dùng API này trước. Nếu chưa kết nối dịch vụ nào, trả `image_not_configured`.

## Phát hành

1. Đưa migration `20261220051031_hermes_my_day_v1.sql` qua quy trình forward của dự án. Kiểm catalog và quyền trên đúng môi trường trước khi cập nhật connector.
2. Tại thư mục worker chạy `npm ci`, `npm run setup` rồi `npm run kiem-tai-lieu`. Dựng lại image worker từ bản phát hành để nhận thư viện và font. Kiểm tra dịch vụ ảnh và thị giác đúng hồ sơ. Khi dùng API riêng có thể đặt `HERMES_IMAGE_MODEL` tương thích. Không lưu khóa vào mã nguồn hoặc hồ sơ người dùng.
3. Cập nhật connector, worker và plugin của từng hồ sơ theo hướng dẫn vận hành. Kiểm tra bằng tài liệu giả và tài khoản thử có quyền. Xác minh việc nhận tệp, gửi tệp, báo cáo, thao tác bị chặn, thu hồi quyền và nhật ký không lộ nội dung.
4. Nếu cần lùi, quay lại bản worker, plugin và connector đã xác minh. Không lùi schema bằng lệnh xóa trực tiếp.
