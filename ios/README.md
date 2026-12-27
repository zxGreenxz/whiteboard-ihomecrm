# iHomeCRM Public trên TestFlight

App `com.ihomecrm.mobile` mở giao diện đã phát hành ở `https://chillhome.io.vn/`. Thay đổi giao diện web lên production theo quy trình promote của repo. Thư mục `ios/` chứa vỏ iPhone dùng cho bản Public 1.0 (2). Luồng kiểm dữ liệu TEST nội bộ ở [mobile](../mobile/README.md). Địa chỉ web nằm trong `Browser.home` của `App.swift`. Khi đổi tên miền, phải phát lại bản TestFlight. Bản cũ coi tên miền mới là trang ngoài và mở bằng khung trình duyệt của iOS.

## Thông báo màn hình khóa

App Public xin quyền khi người dùng bật **Tài khoản → Cài đặt thông báo → Bật trên thiết bị này**. App đăng ký với APNs production cho bundle `com.ihomecrm.mobile`. Edge Function `send-push` gửi đến các bản cài đã bật. Khi chạm thông báo, app mở bản tin theo ID sau khi đăng nhập và chuyển đúng công ty. Với thông báo gộp, app mở bản tin mới nhất. Nút gửi thử gửi đến mọi thiết bị đã bật của tài khoản.

1. Trong Apple Developer, bật **Push Notifications** cho App ID `com.ihomecrm.mobile`, tạo lại distribution profile rồi cập nhật secret `IOS_PUBLIC_PROFILE_BASE64` của environment `ios-testflight`. Workflow kiểm quyền `aps-environment=production` trong profile và app đã ký.
2. Tạo khóa APNs có quyền gửi cho bundle này trên môi trường production. Đặt `APNS_TEAM_ID`, `APNS_KEY_ID` và `APNS_PRIVATE_KEY` (nội dung PEM của khóa P8) vào Edge Function Secrets của project Supabase production. Khóa App Store Connect phục vụ tải build. [Cấu hình APNs tại Apple](https://developer.apple.com/help/account/capabilities/communicate-with-apns-using-authentication-tokens/)
3. Phát `send-push` với xác minh JWT bật, promote giao diện CRM rồi phân phối build Public. Dùng tài khoản DEMO để kiểm trên iPhone. Bật thông báo, khóa máy, kích hoạt một thông báo CRM có ID từ thiết bị khác. Chạm banner để đối chiếu tiêu đề và công ty. Lặp lại khi app chưa chạy, sau đó tắt thông báo hoặc đăng xuất và kiểm lại việc gỡ thiết bị.

Khi đổi tài khoản trên cùng iPhone sau một lần đăng xuất ngoại tuyến, app dùng mã lưu trong Keychain để gỡ đăng ký cũ trước khi bật thông báo cho tài khoản mới. Server chỉ lưu bản băm của mã này.

## Điểm danh GPS trên iPhone

Trong CRM, vào **Việc của tôi → Điểm danh tự động → Tạo mã ghép máy → Mở app để ghép**. Đồng ý ghép máy, cho phép dùng vị trí lúc mở app, rồi chọn **Luôn luôn** và bật **Vị trí chính xác** trong Cài đặt iOS. Có thể mở **Điểm danh GPS** bằng cách nhấn giữ biểu tượng iHomeCRM, kể cả lúc mất mạng. Tại đây có lịch, số mốc chờ gửi và nút tạm dừng. Ghép thiết bị mới sẽ thu hồi máy cũ theo quy tắc hiện hành của CRM.

Core Location chạy trong khung giờ CRM khi iOS cho phép. Trong ca, khóa màn hình vẫn có thể nhận vị trí. Giữa hai ca, app dừng định vị và yêu cầu iOS đánh thức để cập nhật lịch. iOS tự quyết định giờ đánh thức, đặc biệt khi tiết kiệm pin. Mở app đầu ca nếu đã buộc đóng app hoặc máy bỏ lỡ đầu ca. Máy lưu các mốc khi mất mạng và gửi lại theo đúng mã sự kiện cũ. Bản đồ và quyền xem hành trình dùng chung với Android.

Khi nghiệm thu trên iPhone thật, dùng người thử và lịch được phép, đối chiếu từng mốc trên CRM khi khóa máy, mất mạng rồi nối lại, tạm dừng, đổi ca và thu hồi máy. Không dùng tài khoản nhân viên thật làm dữ liệu thử.

## Gửi bản từ Windows hoặc Mac

Đặt `[upload testflight]` trong tiêu đề commit phát bản, ví dụ `feat: cập nhật vỏ iPhone [upload testflight]`. Có thể dùng nguyên tiêu đề `upload testflight`. Khi squash, giữ dấu trong tiêu đề commit vào `main`. Trên Windows, khi đã stage các tệp cần phát ở nhánh làm việc, chạy:

```powershell
git commit -m "upload testflight"
git push -u origin HEAD
```

Sau khi commit yêu cầu vào `main`, mở **Actions → iHomeCRM Public TestFlight**. Workflow chờ **CI Gates** của lần push lên `main` đạt, kiểm job `gate-aggregate`, rồi dùng máy Mac của GitHub để ký đúng commit. Số build được lấy từ số lượt CI và giữ nguyên khi chạy lại. Nếu Apple đã có build đó, workflow tiếp tục bước phân phối.

Trên App Store Connect, kết quả nằm ở **iHomeCRM → TestFlight → iHomeCRM Public → Builds**. Apple có thể yêu cầu duyệt beta trước khi tester nhận bản. Nếu một build 1.0 trước đó đang chờ duyệt, Apple có thể yêu cầu chờ xong lượt đó mới nhận bản 1.0 tiếp theo. Khi Apple đã mở lại lượt duyệt hoặc khi sửa xong cấu hình ký, dùng **Re-run all jobs** trên lượt Public đó để tiếp tục với cùng số build.

## Cấu hình ký một lần trên GitHub

Workflow dùng environment `ios-testflight` đã dành cho nhánh `main`. Trong **Settings → Environments → ios-testflight**, đối chiếu các tên sau. Chỉ nhập giá trị qua kho secrets của GitHub.

| Loại | Tên | Nội dung |
| --- | --- | --- |
| Secret | `IOS_PUBLIC_PROFILE_BASE64` | App Store Connect distribution profile của `com.ihomecrm.mobile`, mã hóa Base64 |
| Secret | `IOS_DISTRIBUTION_P12_BASE64`, `IOS_P12_PASSWORD` | Chứng chỉ Apple Distribution có khóa riêng, khớp với profile, cùng mật khẩu xuất P12 |
| Secret | `ASC_PRIVATE_KEY_BASE64` | Khóa P8 của App Store Connect, mã hóa Base64 |
| Variable | `ASC_KEY_ID`, `ASC_ISSUER_ID` | Định danh của khóa trên |

Khóa cần được phép tải build và quản lý tester ngoài, nhóm và Beta App Review cho ứng dụng này (App Manager hoặc Admin). Workflow đối chiếu app Apple `6842264972`, bundle và ID nhóm trước khi tải. Luồng dùng hồ sơ người duyệt đã lưu tại Apple. [Quản lý tester ngoài](https://developer.apple.com/help/app-store-connect/test-a-beta-version/invite-external-testers/)
