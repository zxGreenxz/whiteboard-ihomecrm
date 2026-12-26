# iHome CRM trên iPhone

Bản TestFlight nội bộ dùng project Supabase TEST của iHome CRM. Đăng nhập bằng tài khoản CRM được cấp ở TEST. Dùng công việc và hồ sơ DEMO khi thử chụp ảnh. Các bản cài đặt mang cùng Bundle ID nhận cập nhật qua TestFlight. Mỗi build có hiệu lực tối đa 90 ngày.

## Đổi project TEST trên iPhone

Bản ký có hai project. Greenx Pro là môi trường mặc định. Để đổi, hoàn tất thao tác đang làm, mở **Cài đặt → Ứng dụng → iHome CRM → Môi trường thử nghiệm**, chọn **iHome CRM Free** hoặc **Greenx Pro**, đóng hẳn iHome CRM rồi mở lại. Trên iOS 15–17, tìm iHome CRM trực tiếp trong danh sách Cài đặt. Đăng nhập ở môi trường vừa chọn. Thao tác đã lưu hoặc còn chờ đồng bộ ở một project sẽ chỉ xuất hiện ở project đó.

Workflow dùng biến repo `TEST_SUPABASE_PUBLISHABLE_KEY` cho project Free. Để đóng gói Greenx, đặt đủ `GREENX_TEST_SUPABASE_REF`, `GREENX_TEST_PUBLISHABLE_KEY` và `GREENX_TEST_WEB_ORIGIN`. Tạo Preview riêng trên nhánh `test-greenx` dùng đúng project Greenx, dùng CSP của nhánh cho phép đúng host Supabase Greenx ở `connect-src`, `img-src`, `media-src`, `frame-src` và WebSocket Greenx ở `connect-src`. Xác minh đăng nhập, link chia sẻ và đặt lại mật khẩu trên Preview trước khi gán biến origin. CI mở từng môi trường đã cấu hình trên Simulator. Upload TestFlight yêu cầu cả hai môi trường.

## Chuẩn bị trên Windows

1. Kích hoạt [Apple Developer Program](https://developer.apple.com/programs/enroll/) và chấp nhận thỏa thuận đang chờ trong App Store Connect. Trong **Certificates, Identifiers & Profiles → Identifiers**, tạo App ID loại **App**, chọn **Explicit**. ID mặc định của CRM là `vn.ihome.crm`. Nếu Apple cấp ID khác, đặt biến `IOS_BUNDLE_ID` bằng ID đã đăng ký.
2. Trong **App Store Connect → Apps → + → New App**, chọn iOS, tiếng Việt, Bundle ID vừa đăng ký, tên ứng dụng và SKU nội bộ. Có thể dùng tên iHome CRM và SKU `IHOMECRM-IOS` nếu còn khả dụng.
3. Chuẩn bị chứng chỉ **Apple Distribution**. Nếu đã có chứng chỉ kèm khóa riêng dạng P12 hợp lệ, dùng lại. Để tạo mới trên Windows, mở PowerShell tại thư mục riêng ngoài repo, dùng OpenSSL tạo khóa và yêu cầu ký. OpenSSL hỏi mật khẩu để bảo vệ khóa riêng.

```powershell
openssl genrsa -aes256 -out ios-distribution.key 2048
openssl req -new -key ios-distribution.key -out ios-distribution.csr
```

Trong **Certificates → + → Apple Distribution**, tải lên file CSR, tải chứng chỉ do Apple cấp và lưu với tên `distribution.cer`. Chuyển thành P12. Ghi lại mật khẩu xuất P12 khi OpenSSL hỏi.

```powershell
openssl x509 -inform DER -in distribution.cer -out distribution.pem
openssl pkcs12 -export -keypbe PBE-SHA1-3DES -certpbe PBE-SHA1-3DES -macalg sha1 -inkey ios-distribution.key -in distribution.pem -out distribution.p12
```

4. Trong **Profiles → + → Distribution → App Store Connect**, chọn Bundle ID và chứng chỉ vừa dùng, tạo và tải file `.mobileprovision`.
5. Trong **App Store Connect → Users and Access → Integrations → App Store Connect API**, chọn **Request Access** nếu Apple yêu cầu. Trong **Team Keys**, tạo khóa có vai trò **Developer** để tải build, lưu file `.p8`, Key ID và Issuer ID.
6. Trong **GitHub → Settings → Environments → ios-testflight**, cấu hình deployment branch **main**. Nhập các giá trị sau vào environment.

| Tên | Nơi nhập | Giá trị |
| --- | --- | --- |
| IOS_DISTRIBUTION_P12_BASE64 | Secret | File P12 mã hóa Base64 |
| IOS_P12_PASSWORD | Secret | Mật khẩu xuất P12 |
| IOS_PROFILE_BASE64 | Secret | File provisioning profile mã hóa Base64 |
| ASC_PRIVATE_KEY_BASE64 | Secret | File P8 mã hóa Base64 |
| ASC_KEY_ID | Variable | Key ID của Team API Key |
| ASC_ISSUER_ID | Variable | Issuer ID của team trong App Store Connect |
| IOS_BUNDLE_ID | Variable, tùy chọn | Bundle ID nếu khác `vn.ihome.crm` |

Trên Windows, để sao chép nội dung Base64 của một file vào clipboard, dùng lệnh sau trong PowerShell. Thay tên bằng file P12, profile hoặc P8 tương ứng, rồi dán trực tiếp vào GitHub Secret. Giữ khóa và bản sao dự phòng ở nơi riêng tư.

```powershell
[Convert]::ToBase64String([IO.File]::ReadAllBytes((Resolve-Path '.\distribution.p12').Path)) | Set-Clipboard
```

## Đưa build lên iPhone

- Trong **GitHub → Actions → iOS TestFlight → Run workflow**, chọn **main**. Để ô upload trống nếu chỉ muốn kiểm bản iPhone trên Simulator. Đánh dấu ô upload để ký và gửi bản vừa kiểm lên TestFlight. Workflow đọc biến repo `TEST_SUPABASE_PUBLISHABLE_KEY` và dùng bộ tài nguyên web đã kiểm để ký. Số build gồm số lần chạy workflow và lần chạy lại.
- Trong **App Store Connect → iHome CRM → TestFlight**, chờ Apple xử lý build. Nếu có mục **Missing Compliance**, khai báo mã hóa theo tính năng thực tế của bản build. Vào **Internal Testing**, tạo nhóm, thêm build và tài khoản Apple của bạn. Mở thư mời trên iPhone, chọn **View in TestFlight → Install**.
- Trên máy thật, kiểm đăng nhập TEST, mở Việc của tôi, chụp ảnh cho một công việc DEMO, xác nhận ảnh và kết quả ở web TEST. Khóa máy, mở lại app và kiểm phiên. Hộp thông báo dùng trong app. Hai chức năng mở bằng trình duyệt là cài đặt Hermes và tra địa chỉ hành chính. Link chia sẻ và email khôi phục dùng website TEST. Push màn hình khóa chưa có trong bản đầu. Trung tâm mạng tạm tắt do gateway camera hiện phục vụ production.

[Tạo profile phân phối](https://developer.apple.com/help/account/provisioning-profiles/create-an-app-store-provisioning-profile/) · [Tạo API Key](https://developer.apple.com/help/app-store-connect/get-started/app-store-connect-api/) · [TestFlight nội bộ](https://developer.apple.com/help/app-store-connect/test-a-beta-version/add-internal-testers/)
