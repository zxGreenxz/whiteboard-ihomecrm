# Phát hành iHomeCRM trên Cloudflare

GitHub giữ mã và kiểm thử. Supabase giữ Auth, dữ liệu và Edge Functions. Worker web
phục vụ Vite và API cùng tên miền. Worker tài liệu yêu cầu mật khẩu cả khi đọc ảnh.
Dự án R2 hiện có vẫn dùng cấu hình riêng trong `infra/cloudflare-worker`.

| Nhánh | Worker | Tên miền | Phạm vi |
| --- | --- | --- | --- |
| main | ihomecrm-preview | preview.chillhome.io.vn | Supabase TEST, không lịch và API thật |
| test-env | ihomecrm-test | test.chillhome.io.vn | Supabase TEST, không lịch và API thật |
| production | ihomecrm | chillhome.io.vn, agiang.chillhome.io.vn, cgiang.chillhome.io.vn | CRM, cổng chủ nhà và lịch lương |
| production | ihomecrm-docs | docs.chillhome.io.vn | Tài liệu nội bộ |

## Chuẩn bị

- Kiểm tra tài khoản và vùng bằng `npm run with-cred -- cf auth whoami --profile ihomecrm-web` và
  `npm run with-cred -- cf zones list --name chillhome.io.vn --profile ihomecrm-web`.
  Phiên OAuth cục bộ không dùng làm khóa cho GitHub.
- GitHub Actions dùng Secrets `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_WEB_TOKEN`,
  `CLOUDFLARE_PREVIEW_TOKEN`, `CLOUDFLARE_READ_TOKEN`. Giới hạn token theo đúng
  tài khoản, vùng và quyền cần thiết. Token kiểm soát chỉ đọc Workers.
- Cấu hình `PREVIEW_PASSWORD`, `PREVIEW_AUTOMATION_KEY` và biến
  `TEST_SUPABASE_PUBLISHABLE_KEY` cho bản thử. Đăng nhập HTTP Basic với tên
  `preview`. Dùng `FLEET_BASE_URL=https://test.chillhome.io.vn` cho kiểm thử TEST.
- Cấu hình `GOONG_API_KEY`, `HERMES_UPSTREAM_ORIGIN`, `CRON_SECRET`, `DOCS_PASSWORD`
  và `DEMO_RESET_SECRET` trong GitHub Secrets. Hermes phải chấp nhận origin
  `https://chillhome.io.vn`. Khóa demo và lịch phải khớp với Supabase.
  Không đưa khóa vào biến Vite. Worker docs nhận HTTP Basic với tên `docs`.
- Bật `CLOUDFLARE_WEB_ENABLED=true` để chạy workflow. Kiểm tra
  bản thử trước khi thay đổi tên miền chính. Mọi giá trị của tệp
  `.cloudflare/keys.env` đều để trống, cf lấy giá trị từ môi trường của bước phát hành.
- Kiểm tra R2 cho phép origin mới và Supabase Auth Site URL, Redirect URLs
  cho đường dẫn phục hồi của từng môi trường. Kiểm tra giới hạn request của gói
  Workers vì mọi yêu cầu, kể cả tài sản tĩnh, đều qua Worker để gắn tiêu đề.
  Cập nhật tiện ích tạm trú, bản iOS và các liên kết đã chia sẻ.
  Tên miền thuộc vercel.app chỉ hoạt động khi giữ dịch vụ cũ.

### Quyền triển khai và lần gắn tên miền đầu tiên

GitHub chỉ tải và chuyển phiên bản bằng `cf workers versions create` và
`cf workers deployments create`. Hai khóa Editor giới hạn lần lượt cho web cùng
tài liệu và cho hai bản thử. Khóa kiểm tra chỉ đọc cấu hình của web và tài liệu.
Quản lý tên miền và lịch riêng qua phiên `ihomecrm-web` có quyền trên vùng DNS.

- Khi khởi tạo hoặc thay đổi đường dẫn, dựng đúng SHA, đóng gói từng Worker và chạy
  `node infra/web-cloudflare/smoke.mjs`. Đối chiếu tên Worker, giá trị STAGE,
  RELEASE_SHA, biến bí mật đã gắn, phiên bản đang phục vụ và tên miền trước khi
  chạy `npm run with-cred -- cf workers triggers deploy --prebuilt --profile ihomecrm-web`
  cho từng Worker. Lệnh ghi các tên miền và lịch trong gói đang chọn. Dừng nếu có
  bản ghi hoặc dịch vụ khác chiếm tên miền ngoài dự kiến.
- Thực hiện cho preview và test trước. Với web chính, xác nhận lịch cũ đã tắt,
  khóa mới đã đồng bộ và duy nhất phiên bản đã qua kiểm tra đang phục vụ trước khi
  áp dụng gói có `SALARY_CRON=enabled`. Làm trong lúc workflow chờ kiểm tra công khai.
  Kiểm lại lịch, tên miền và SHA sau thao tác. Thay phiên bản không tự đổi lịch.
- Khi quay lui, quản lý lịch và tuyến độc lập với việc chọn lại phiên bản web.
  Dùng cùng lệnh với cấu hình đã xác minh, không gắn lại lịch cũ khi lịch mới còn chạy.

## Chuyển chính thức

1. Kiểm tra DNS, lưu phiên bản web, docs, cấu hình R2 và đích DNS trước thay đổi. Không thay bản ghi
   của dịch vụ ảnh, lưu trữ, Hermes hoặc Tiệm Charme. Xử lý xung đột bản ghi cũ trước khi gắn Custom Domain.
2. Chạy `npm run gate:truoc-push`, review độc lập trên PR, chờ CI của đúng commit trên main.
   Dùng `npm run promote:production -- --sha <sha>` kiểm tra trước khi phát hành.
3. Ngoài khung 06:45 và 07:00 giờ Việt Nam, dừng hai lịch cũ, đối chiếu lần chạy gần nhất.
   Tắt tích hợp Git cũ cho cả hai project. Hai tệp vercel.json chỉ chặn tự triển khai.
   Chỉ đặt `CLOUDFLARE_SALARY_CRON=enabled` sau khi xác nhận lịch cũ đã tắt.
   Không chạy bù nếu chưa đối chiếu kết quả trong Supabase.
4. Phát hành theo Project Contract bằng `npm run promote:production -- --sha <sha> --apply`.
   Workflow kiểm tra lại commit, chạy workerd và `cf deploy --prebuilt --dry-run` trước khi tải lên.
   Kiểm tra `npm run release:verify -- --sha <sha>`, khóa tài liệu, deep links,
   đăng nhập, tải tệp, chức năng OCR, trang chủ nhà, Hermes và hai Cron Triggers.
   Quan sát lượt thực tế kế tiếp. Không kích hoạt job thật trong smoke test.
5. Đặt `IHOME_CF_PROFILE=ihomecrm-web` khi kiểm tra ở máy. Chạy
   `npm run with-cred -- npm run check:external-controls`. Chỉ ghi lại mốc so sánh
   bằng `--write` khi đã xác minh được các Worker và workflow trên production.
   Gỡ origin cũ ở R2 sau khi người dùng hoàn tất chuyển đổi.

### QR và link cũ thuộc ptcrm.vercel.app

QR hợp đồng đã in chứa nguyên địa chỉ cũ. Từ 22/12/2026, dự án Vercel `ihomecrm` phục vụ bản chuyển hướng
trong `infra/vercel-redirect`, đưa mọi đường dẫn ngoài `/api` sang `chillhome.io.vn`.
Không xóa, tạm dừng dự án hoặc nhả tên miền này khi QR cũ còn lưu hành.

- Đóng gói thử: `node infra/vercel-redirect/deploy.mjs`. Tải lên:
  `npm run with-cred -- node infra/vercel-redirect/deploy.mjs --apply`. Cần Vercel CLI.
  Vercel chặn tải lên khi dự án tạm dừng.
- Sau khi tải, mở `https://ptcrm.vercel.app/c/<mã>` và xác nhận sang cùng đường dẫn trên `chillhome.io.vn`.
- Bản CRM cuối trên Vercel là `dpl_G4HuNGqpTHZCS8tMPEnHxK7YfAVP`, commit `77fc7f514`. Không xóa bản này.
  Bản này khai hai lịch lương. Khi cần dùng lại, dừng lịch Cloudflare trước theo mục Khôi phục,
  kiểm schema hiện tại còn tương thích, rồi mới promote đúng bản đó.

## Khôi phục

Dừng workflow phát hành, xác định phiên bản gần nhất đã kiểm bằng
`cf workers deployments list --worker ihomecrm` và lệnh tương ứng cho docs.
Khôi phục phiên bản đã xác minh, kiểm tra lại DNS, biến, lịch và SHA trên cả hai tên miền.
Nếu phải quay về nhà cung cấp cũ, dừng lịch Cloudflare trước khi bật lại đúng một lịch
cho mỗi job, khôi phục DNS đã lưu và đối chiếu khóa đang hiệu lực với Supabase.
Không khôi phục schema hay dữ liệu nghiệp vụ khi quay lại bản web.

### Kiểm tra bắt buộc khi phát hành

GitHub chỉ nhận cập nhật `production` khi đã có `ihomecrm-main-verified` của GitHub Actions (app 15368) trên chính commit đó. Quy tắc 30056471 không có ngoại lệ. Nhánh `main` vẫn cho phép tích hợp bằng fast-forward và tạo kết quả kiểm tra sau khi nhận commit. Cả hai nhánh giữ quy tắc chống xoá và ghi đè lịch sử.

Khi thử trên nhánh tạm với cùng commit của [PR #667](https://github.com/zxGreenxz/whiteboard-ihomecrm/actions/runs/50648519343), GitHub cho phép cập nhật nếu chỉ yêu cầu `gate-aggregate` của PR. Khi yêu cầu kiểm tra riêng của main, GitHub chặn lần cập nhật chưa có kết quả với HTTP 422. Đã gỡ nhánh và quy tắc thử.

Commit `28b48c480dc769750c0254d59111fb07fb6ac8a3` đã qua [CI main](https://github.com/zxGreenxz/whiteboard-ihomecrm/actions/runs/50652484379), [kiểm thử Hermes](https://github.com/zxGreenxz/whiteboard-ihomecrm/actions/runs/50653486719) và [cập nhật production](https://github.com/zxGreenxz/whiteboard-ihomecrm/actions/runs/50654033296) theo quy tắc mới. Lần [triển khai Cloudflare](https://github.com/zxGreenxz/whiteboard-ihomecrm/actions/runs/50654033241) dùng đúng commit này.
