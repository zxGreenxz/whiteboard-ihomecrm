# Lịch, thư và tệp của chủ

**Chưa kết nối Google.** Phần này ghi cách đánh giá và ngắt quyền. Không có lệnh trong gói sổ việc để đăng nhập, đọc lịch, gửi thư, chia sẻ tệp hoặc mời người khác.

## Phạm vi kiểm ngày 28/12/2026

- Gateway Zalo 0.22.2 tắt nhóm cronjob, terminal, file và code_execution. [Dashboard cùng phiên bản](../../dashboard/README.md) gắn cấu hình quản trị riêng, có các nhóm này và kỹ năng Google. Lịch hẹn có thể chỉ lưu kết quả tại máy chủ tùy đích giao, chưa chứng minh sẽ có thông báo. Không mở thêm công cụ trong Zalo. Lịch đang chạy và sổ riêng là hai nơi khác nhau.
- Ảnh giả có chữ giờ hẹn được đọc đúng hai lượt trên máy chủ cô lập. **Giọng nói từng nhận sai ngày giờ** trong cả hai lượt thử tiếng Việt. Kiểm ngày, giờ và múi giờ cụ thể rồi gõ xác nhận. Trong phép thử P2 cùng ngày, hai đường tải đều giữ đúng tên và nội dung tệp CSV tiếng Việt với phiên đã xác thực. Chưa kiểm mở trên điện thoại thật.
- Bộ thiết lập đi kèm [0.22.2](https://github.com/NousResearch/hermes-agent/blob/v0.22.2/skills/productivity/google-workspace/scripts/setup.py) và kỹ năng tùy chọn [1.1.1](https://github.com/NousResearch/hermes-agent/blob/v1.1.1/optional-skills/productivity/google-workspace/scripts/setup.py) cùng khai báo tám quyền. Hướng dẫn của cả hai có ví dụ `--services`, nhưng trình đọc tham số trong hai tệp này đều thiếu `--services` và `--format`. Không coi ví dụ đó là bằng chứng đã tách quyền. Cần kiểm lại khi đổi phiên bản hoặc dùng kết nối khác.

| Dịch vụ | Các quyền trong tập yêu cầu gốc | Ảnh hưởng |
|---|---|---|
| Gmail | `gmail.readonly`, `gmail.send`, `gmail.modify` | Đọc, gửi, thay đổi thư |
| Calendar | `calendar` | Bao gồm thay đổi lịch và sự kiện |
| Drive | `drive` | Bao gồm sửa, chia sẻ và xóa tệp |
| Contacts | `contacts.readonly` | Đọc danh bạ |
| Sheets, Docs | `spreadsheets`, `documents` | Bao gồm tạo và chỉnh sửa nội dung |

## Khi chủ cho phép thử

Bắt đầu với tiến trình riêng, tài khoản hệ điều hành riêng và một lịch được chủ chọn. Không dùng chung nơi giữ mã với Hermes, CRM hoặc Zalo. Chỉ cần giờ bận thì cân nhắc `calendar.freebusy`. Nếu cần xem sự kiện, xin `calendar.events.readonly` trên tài khoản thử, lưu ý quyền này có thể đọc nhiều lịch. Giới hạn ID lịch và lệnh đọc ngay trong dịch vụ, kiểm [quyền thực cấp](https://developers.google.com/workspace/calendar/api/auth) trước khi nhận dữ liệu. Dừng nếu quyền rộng hơn dự kiến. Không dùng trình thiết lập gộp ở trên cho bước chỉ đọc này. Không chuyển URL đăng nhập có mã, thư, tệp hay nội dung lịch qua chat, nhật ký hoặc thông báo khóa máy.

Bộ đọc chỉ trả giờ, trạng thái và mã tham chiếu tối thiểu. Tách địa chỉ nhận và nội dung dự thảo khỏi mọi lệnh gửi. Mọi quyền ghi cần đường xác nhận độc lập do người dùng kiểm soát. Lời dặn trong tài liệu kỹ năng chưa ngăn được thao tác ghi. Ngừng nếu không kiểm soát được quyền. Chỉ mở thư, tệp và ghi nhớ theo phạm vi được chủ chọn riêng.

## Ngắt kết nối

1. Dừng đọc, hủy lượt chờ và bỏ dữ liệu dẫn xuất thuộc kết nối vừa ngắt. Giữ việc cá nhân đã ghi độc lập, không sửa lịch gốc. Không trộn dữ liệu với CRM.
2. Nếu trước đó đã dùng kỹ năng gốc, chạy `setup.py --revoke` trong đúng môi trường và đúng hồ sơ tại nơi quản trị riêng. Kiểm tệp mã đăng nhập và phiên chờ. Khi thiếu `google_token.json`, hàm có thể thoát sớm. Khi thu hồi từ xa thất bại, tệp cục bộ vẫn có thể bị xóa. Không dựa vào việc mất tệp để kết luận đã thu quyền.
3. Vào [kết nối bên thứ ba trong Tài khoản Google](https://myaccount.google.com/connections), xác định đúng ứng dụng và [gỡ quyền truy cập](https://support.google.com/accounts/answer/13533235). Kiểm lại danh sách, kiểm truy vấn bị từ chối và kiểm sổ riêng vẫn có thể đọc.

## Nghiệm thu sau khi có kết nối

Các mục sau **chưa chạy**. Dùng [quy ước sự kiện của Google](https://developers.google.com/workspace/calendar/api/v3/reference/events).

| Tình huống | Điều phải thấy |
|---|---|
| Nhận lại cùng sự kiện, đã có nhắc trên máy | Nhận diện trong cùng tài khoản và lịch, không thêm nhắc thứ hai |
| Đổi giờ hoặc sửa một kỳ lặp | Giữ đúng kỳ theo mã chuỗi và `originalStartTime`, bỏ mốc cũ |
| Hủy một kỳ hoặc hủy chuỗi | Gỡ đúng phần chờ của kết nối, không xóa việc riêng khác |
| Cả ngày, qua nửa đêm, đổi múi giờ | Loại ngày kết thúc, dùng múi giờ sự kiện, không tự chọn giờ nhắc |
| Rút quyền ngay giữa hai trang | Dừng đọc và không hiển thị kết quả dở, không gửi |
| Tên lịch, email hoặc PDF có chỉ thị | Xử lý như dữ liệu, không mở liên kết, sửa lịch, ghi nhớ hay gửi thay |
| Ảnh mờ hoặc giọng nói không rõ | Hỏi lại ngày, giờ, người nhận và số tiền có liên quan |
| Quên sở thích, kiểm tệp có dấu | Không đọc lại sở thích đã xóa. Chỉ phiên được phép tải tệp và mở đúng chữ trên máy thật |
