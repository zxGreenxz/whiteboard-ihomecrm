# Dữ liệu sức khỏe của chủ

## COROS

Phạm vi hiện tại là đối chiếu mẫu văn bản công khai bằng dữ liệu giả trong bộ thử. Chưa có kết nối tới đồng hồ, tài khoản, dịch vụ MCP hay ứng dụng điện thoại. Không dùng kết quả này làm chỉ số của chủ. Thư mục này chỉ có mặt trong bản mã và bộ kiểm ngoại tuyến. Không chép sang plugin, hook, thư mục dữ liệu công ty hoặc hồ sơ trò chuyện.

### Đầu vào

Hàm `Preview` cần khoảng 1–7 ngày, thời điểm có múi giờ và múi giờ đã xác minh của tài khoản COROS. Ưu tiên `ZoneInfo` của tài khoản, đặc biệt ở vùng đổi giờ theo mùa. Chỉ dùng độ lệch cố định khi đã biết độ lệch có hiệu lực suốt kỳ kiểm, gồm cả đêm trước ngày đầu. Thiếu múi giờ thì dừng. Chỉ chọn rõ những loại được người dùng đồng ý. Bộ thử sinh mô tả truy vấn, không có hàm kết nối hay chuyển tiếp tham số.

| Lựa chọn | Mô tả truy vấn | Cách đọc mẫu |
|---|---|---|
| Giấc ngủ | `querySleepOverview`, một ngày thức dậy | Trả riêng số phút trong ngày, giấc chính và ngủ trưa. Tổng ngày đã có phần ngủ trưa. |
| Buổi tập | `querySportRecords`, tối đa 20 dòng mỗi lượt | Đọc mã môn, ngày, giây, mét, nhịp độ giây/km. Mẫu không có mã buổi tập, giữ riêng các dòng và không tổng hợp. |
| Bước chân | `queryDailyHealthData`, chỉ `metrics=steps` | Chưa có mẫu phản hồi đã xác minh nên chưa đọc số liệu. |

### Trường hợp phải dừng

Mẫu không khớp, lạ đơn vị, mất dòng, có địa điểm, có chỉ thị hoặc mốc thời gian không rõ đều bị từ chối. Bỏ dữ liệu khi không đọc được và không điền 0. Ngày không thấy bản ghi chưa chứng minh không có vận động. Nếu đủ 20 dòng trong một kỳ, bỏ trang đó và tính lại mô tả truy vấn cho từng ngày. Một ngày đủ 20 dòng vẫn ghi thiếu. Không tự gộp hai buổi trùng nội dung. Không chuyển văn bản gốc, chỉ số hay thông tin vị trí vào Zalo, CRM, sổ việc, bộ nhớ mô hình hoặc nhật ký.

`revoke()` hủy những lượt thử chưa xử lý, kể cả lượt đã lấy mô tả. Hàm này không rút quyền tại COROS. Dữ liệu trả về của bộ thử chỉ tồn tại trong bộ nhớ của bên gọi.

### Khi được phép thử tài khoản

Đối chiếu vùng tài khoản, phạm vi OAuth và đường rút quyền với chủ trước khi kết nối. [COROS công bố OAuth cá nhân](https://support.coros.com/hc/en-us/articles/53181619102996-Build-on-COROS-MCP). [Danh sách công cụ](https://github.com/coroslab/COROS-MCP/blob/main/docs/en/tools.md) có cả thao tác ghi. Nếu nhà cung cấp không xác nhận quyền chỉ đọc, coi mã có thể cho phép ghi. Cách ly hoàn toàn tài khoản và mã trong dịch vụ riêng. Chỉ cho phép những lệnh đọc có kiểu dữ liệu cụ thể. Từ chối ghi cân nặng, giáo án, vị trí, tải tệp và các dữ liệu chưa chọn.

Cần đối chiếu đủ bảy ngày theo múi giờ tài khoản, một giấc qua đêm, giấc trưa và một buổi tập có mã gốc trên thiết bị. Kiểm trường hợp mất đồng bộ, thông tin đến muộn, thu hồi tại nhà cung cấp và tắt kết nối cục bộ. Chưa đạt những điều kiện này thì chưa công bố đã kết nối.

## Mi Fitness qua Sức khỏe Apple

`apple.Comparison` đối chiếu số tổng hợp giả đã xem trước trên một iPhone. Không mở cổng nhận, không tải tệp, không đọc HealthKit hay lưu lâu dài. Dữ liệu trong bộ nhớ một lần thử, một người, một luồng. Đóng phiên bằng `revoke()` khi xong, khi đổi nguồn, đổi múi giờ, rút quyền hoặc mất liên kết. Hàm này quên cả các lựa chọn và các giá trị. Mỗi lần truy cập cũng tự ngắt phiên khi đồng hồ lùi hoặc đủ 24 giờ. Ứng dụng gọi chịu trách nhiệm bỏ kết quả đã nhận. Không chuyển kết quả vào mô hình, hồ sơ công ty, thông báo hoặc lịch sử trò chuyện.

### Khi được phép đối chiếu trên iPhone

1. Vào Mi Fitness → Hồ sơ → Dữ liệu của bên thứ ba → Sức khỏe. Chỉ bật mục đã chọn. Kiểm tra [hướng dẫn Xiaomi](https://www.mi.com/vn/support/faq/details/KA-249828/) và [nguồn trong Sức khỏe Apple](https://support.apple.com/en-us/108779) để xác nhận mục nào có dữ liệu mới. Tên mục tùy phiên bản.
2. Đối chiếu riêng từng chỉ số trong bảy ngày, gồm một ngày đổi đồng hồ. Kiểm đơn vị, nguồn, múi giờ, ngày có chỉnh sửa và một lần xóa. Nếu dùng Phím tắt thì lọc nguồn và xem trước trên máy đã mở khóa. Chưa có đầu nhận trên máy chủ.
3. Khi lấy [COROS trực tiếp](https://support.coros.com/hc/en-us/articles/360041549551-Connecting-Apple-Health-with-COROS-App), đưa các cặp chỉ số và ngày đó vào `direct`. Không nhận lại cặp đó từ Apple. Trong cả phiên, bỏ bản sao COROS qua Apple và cả tổng Apple có thể lẫn COROS. Những ngày khác có thể chọn Mi Fitness hoặc Apple Watch. Nếu không dùng COROS trực tiếp, có thể chọn tổng đã gộp của Apple hoặc bản COROS qua Apple. Không cộng hai nguồn trong một ngày. Đổi thiết bị giữa ngày thì chọn lại nguồn sau khi kiểm tra hoặc để thiếu.
4. Khi máy khóa, mất mạng hay không trả dữ liệu, không hiện số cũ và không điền 0. Apple [không cho biết đầy đủ quyền đọc](https://developer.apple.com/documentation/healthkit/authorizing-access-to-health-data). Khi mở khóa, xem lại rồi thay bản tổng hợp của đúng ngày. Không có tác vụ gửi lại bản tin. Ngắt trong Sức khỏe Apple và Mi Fitness khi muốn dừng xuất.

### Giao ước thử v1

Ví dụ dưới đây do dự án đặt để thử, không phải định dạng do Apple hay Xiaomi xuất.

```json
{"v":1,"day":"2027-01-01","zone":"Asia/Ho_Chi_Minh","source":"mi_fitness","metric":"steps","op":"replace","revision":1,"as_of":"2027-01-01T08:00:00+07:00","value":320}
```

Mỗi bản UTF-8 tối đa 512 byte. Một nguồn cho mỗi cặp chỉ số và ngày. Chọn trước `mi_fitness`, `apple_watch`, `coros_apple` hoặc `apple_total` trong một múi giờ IANA. `as_of` là lúc xuất, đúng độ lệch múi giờ tại thời điểm đó, nằm trong phiên. Lưu ngày đang xét trong `day`. Ngày đang dở luôn kèm giờ. `revision` tăng theo từng khóa. Gửi lại đúng bản hiện tại không làm thay đổi kết quả. Xóa bằng `op=delete` và bỏ trường `value`. Dấu xóa chỉ còn số thứ tự và thời điểm để chặn bản cũ trong phiên. Không tự suy ra lệnh xóa khi truy vấn rỗng. Không dùng phiên thử này làm cơ chế xác thực hay chống phát lại giữa các phiên.

- `steps` là số bước. `asleep_minutes_on_wake_day` là số phút thực ngủ trong các giấc có ngày thức dậy đã chọn. Trước khi xuất, gộp khoảng ngủ trùng và làm tròn một lần. Bỏ thời gian thức và nằm trên giường theo [định nghĩa Apple](https://developer.apple.com/documentation/healthkit/hkcategoryvaluesleepanalysis). Chưa có bộ đọc mẫu thô để tự kiểm phép tính này.
- Chỉ nhận số nguyên dương. Giới hạn bộ thử là 200.000 bước hoặc 1.500 phút. Nếu là 0 thì đối chiếu thủ công. Chưa nhận nhịp tim, HRV, tọa độ, hồ sơ cá nhân hoặc văn bản tự do.
