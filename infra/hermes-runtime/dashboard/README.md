# Dashboard Hermes owner

Các asset này dành riêng cho VPS có `hermes-owner` (UID/GID `10003:10003`, profile bind `/var/lib/ihome-hermes-profiles/owner` → `/home/hermes`) dùng network namespace của `ihome-zalo-worker`. Bản pin: **v0.22.2**, Linux amd64, manifest `sha256:a11574b7fe8e1631d7d88d556677dac693bc058abf558cdeb899155688c1bf05`. Phải nâng owner lên đúng pin và xác minh backup/provenance trước khi bật dashboard. Không dùng tag mutable.

Dashboard là container riêng, chia sẻ network **và PID namespace** với owner để thấy đúng gateway. Chỉ nghe `127.0.0.1:9119` trong namespace này. Container không có published port, chạy non-root, filesystem chỉ đọc ngoài profile và tmpfs, bỏ capabilities, hạn chế RAM 1.280 MiB, 384 PID và 2 CPU cho cả ứng dụng, trình duyệt và xử lý giọng nói. Nó có quyền quản trị profile owner; startup có thể đối soát state.db và khôi phục trạng thái. Việc triển khai không phải phép đọc thuần.

Host socket chỉ nghe `127.0.0.1:19119`. Proxy kiểm owner/image/profile/namespace đang sống ở mỗi lần khởi động. Node spawn shell với ánh xạ FD 3 tường minh; shell đặt `LISTEN_PID` bằng PID của nó rồi exec `nsenter` và `systemd-socket-proxyd`, giữ listener qua các lần exec. Node giám sát child và chuyển tiếp tín hiệu dừng. TCP forwarding giữ nguyên HTTP Host, `X-Forwarded-Proto` và WebSocket. Không lưu PID cố định. Các unit `PartOf`/`BindsTo` dừng socket/proxy khi dashboard dừng; restart tạo lại đường vào. Khi PID 1 của owner dừng, kernel kết thúc tiến trình trong shared PID namespace, wrapper báo lỗi tạm thời để systemd khởi động lại sau 5 giây. Mã 75 là prerequisite chưa sẵn sàng; mã 78 là cấu hình sai, không tự retry. Có khoảng đua ngắn giữa đọc PID owner và `nsenter`; phép kiểm restart trên VPS vẫn cần xác nhận vòng đời thực tế.

## Công cụ trong app và trên Zalo

Chỉ container Dashboard đọc `app-config.json` của release qua mount chỉ đọc ở `/etc/hermes/config.yaml`. Hermes đọc JSON dưới dạng YAML và áp dụng các giá trị này sau cấu hình hồ sơ. Lớp này áp dụng cho các phiên trong Dashboard của chủ tài khoản. Các gateway nhắn tin chạy ở container khác và tiếp tục dùng cấu hình cũ của từng hồ sơ.

App dùng công cụ mặc định của Hermes, nhận ảnh ở chế độ tự động và tạo ảnh bằng `image_generate` qua `openai-codex` của hồ sơ đang chọn. Hai nhóm công cụ chỉ xử lý DM Zalo bị loại khỏi app. Quyền CRM, phê duyệt thao tác, bộ nhớ và xác thực vẫn theo cấu hình hiện có. Khả năng dùng từng công cụ còn phụ thuộc vào tài khoản, phần mềm đi kèm và giới hạn container. Chỉ cấp đăng nhập Dashboard cho chủ tài khoản.

Sau khi khởi động, có thể kiểm tra nút tạo ảnh qua WebSocket đã xác thực bằng `image.generate` với `{"probe":true}`. Phép kiểm này không nhận mã phiên trên v0.22.2 và có thể trả về `false` dù công cụ trong chat owner hoạt động. Khi được phép thử thật, dùng chat mới của owner, kiểm tra sự kiện `image_generate` và tải lại ảnh từ client. `/api/media` trả JSON với `data_url`, `/api/fs/download` trả tệp nhị phân. Đối chiếu gateway Zalo, các nhóm công cụ và cấu hình hồ sơ trước và sau. Khi khôi phục, trả symlink về release trước theo quy trình bên dưới, giữ nguyên dữ liệu của hồ sơ.

## Trợ lý cá nhân trong app

Các thành phần tùy chọn chỉ gắn vào Dashboard owner. Không đồng bộ hàng loạt vào hồ sơ dùng chung, không sửa mã Hermes hay thay đổi phiên bản cơ sở dữ liệu. Tệp và thư mục của người dùng được giữ nguyên.

- Đính kèm PDF có Poppler để dựng trang. Tesseract hỗ trợ `vie+eng`. Có sẵn bộ đọc bảng PDF, pandas, openpyxl, python-docx, python-pptx và reportlab. Khi cần lấy tệp, dùng liên kết của Hermes trong cuộc trò chuyện đã đăng nhập. Mỗi hồ sơ dùng thư mục `workspace/exports` bên trong home của mình.
- Shell đăng nhập của image đặt lại `PATH`. Dashboard dùng [terminal.shell_init_files của Hermes](https://github.com/NousResearch/hermes-agent/blob/v0.22.2/tools/environments/local.py) và gắn `terminal-tools.sh` chỉ đọc. Tệp này thêm công cụ OCR và Python 3.14 của Hermes vào đầu `PATH` trước khi lưu môi trường của phiên. Danh sách tường minh thay cho việc Hermes tự nạp thêm các tệp khởi động trong home. Không sửa tệp trong home hoặc môi trường gateway. Trong chat mới, kiểm tra cả `python` và `python3` nhập được `reportlab`, `docx`, `pptx`, `openpyxl`, kiểm tra `pdftotext` và `tesseract`. Xuất PDF tiếng Việt, đối chiếu văn bản có dấu và mở trang sau khi tải. Chỉ chạy Python từ lệnh khởi động của container sẽ bỏ sót lỗi shell đăng nhập.
- Tìm kiếm giữ nhà cung cấp hiện tại. Trích nội dung công khai dùng [Parallel qua cơ chế miễn phí của Hermes](https://github.com/NousResearch/hermes-agent/blob/v0.22.2/apps/docs/content/en/user-guide/features/web-search.md). Dịch vụ bên ngoài nhận URL, có giới hạn tần suất và có thể mất định dạng. Không đưa vào URL riêng tư, URL ký sẵn hoặc tài liệu nội bộ.
- Chuyển giọng nói sang chữ dùng [faster-whisper base](https://huggingface.co/Systran/faster-whisper-base) đa ngôn ngữ, CPU int8, ưu tiên tiếng Việt. Chiều ngược lại dùng Piper, [giọng vi_VN-vais1000-medium, VAIS 1000, CC BY 4.0](https://huggingface.co/rhasspy/piper-voices/blob/6992629d6fdfcf57cbf19cae34e747a532a390f6/vi/vi_VN/vais1000/medium/MODEL_CARD), dùng nguyên bản. Hai mô hình nằm trên VPS. Kiểm riêng nhận và đọc lời qua API. Chế độ hội thoại thời gian thực và việc nhận thông báo khi đóng app là những tính năng khác.
- Chỉ gắn 14 kỹ năng từ chính image đã xác thực, trong đó có soạn tài liệu, tổng hợp biên bản thành việc, lập kế hoạch tuần, xử lý hộp thư và Google Workspace. Nếu người dùng đã có nội dung trong thư mục kỹ năng, giữ nguyên bản của họ. Docker có thể tạo thư mục điểm gắn rỗng trên host. Các tệp kỹ năng chỉ xuất hiện trong Dashboard. Giữ nguyên cấu hình ghi nhớ, múi giờ và cơ chế xác nhận.
- [Google Workspace](https://github.com/NousResearch/hermes-agent/blob/v0.22.2/skills/productivity/google-workspace/SKILL.md) và thư viện Python có sẵn. Khi chủ tài khoản muốn kết nối mới bắt đầu OAuth thông qua công cụ kết nối có sẵn hoặc trình thiết lập của kỹ năng. Script gốc xin đọc, gửi và chỉnh sửa Gmail, quản lý Calendar, Drive, Docs, Sheets và đọc danh bạ. Kiểm quyền thực được cấp khi kết nối. Không cài sẵn mã truy cập, không tự tạo kết nối, gửi thư, hẹn giờ hay đăng ký nhận tin. MCP của CRM độc lập với kết nối Google.
- App thêm nhóm Kanban vào bộ công cụ CLI hiện có, tắt tự đăng ký nhận tin và điều phối trong Dashboard. Danh sách việc trong chat, bảng công việc và lịch chạy nền là các chức năng riêng. Không tạo việc thử trên bảng dùng chung hoặc tự ghép thiết bị. Kiểm điều kiện phiên bản của [plugin di động chính thức](https://github.com/NousResearch/hermes-agent/blob/v1.1.1/plugin-catalog/hermes-mobile-app-connector.yaml) trước khi nâng cấp, bao gồm pin của owner và sao lưu cơ sở dữ liệu dùng chung.

### Chuẩn bị gói công cụ

Trên VPS Linux amd64, kiểm quyền của release và SHA từng tệp từ commit đã duyệt. Đặt quyền 0644 hoặc 0444 cho các tệp đầu vào, root sở hữu, không symlink. Image pin phải có sẵn. Đảm bảo ổ đĩa trống ít nhất 3 GiB và thư mục `/opt/ihome-hermes-dashboard` chỉ cho root ghi. Từ release đó chạy bằng quyền quản trị trước khi đổi `current`.

```sh
python3 -B prepare-tools.py --stage
```

Bộ cài tạo vùng riêng trong `/opt/ihome-hermes-dashboard/toolpacks`. Docker dùng UID 65534, bỏ capabilities, không gắn home, Docker socket hay tài khoản. Chỉ tải các gói đã khóa đích, kích thước và SHA-256 trong `tools.lock.json`. Gói Debian trixie được giải nén cục bộ, không chạy script hệ thống. Các wheel được cài offline trong thư mục bổ sung của Python 3.14. Các tệp mô hình khóa theo commit. Trình dựng chép nguyên kỹ năng của image, giữ tệp bản quyền và kiểm soát liên kết. Sau khi dựng xong, chỉ root sở hữu gói, mọi đường gắn vào Dashboard đều chỉ đọc.

Tên gói là SHA-256 của các byte `tools.lock.json` rồi `prepare-tools.py`, theo thứ tự đó. Launcher kiểm tên, dấu xác nhận, quyền và đường Python trước khi khởi động. Tái sử dụng gói đã xác minh cho cùng đầu vào. Không ghi đè thư mục đã phát hành. Khi dựng lỗi, kiểm đúng thư mục tạm được in và trạng thái container trước khi dọn. Không dùng mẫu xóa chung. Khi nâng image hoặc đổi Python, kiểm lại ABI, đường uv, đích tệp .pth và kỹ năng.

Trước khi đổi phiên bản, lưu mọi override tài nguyên cũ đã xác minh và vô hiệu hóa override giới hạn 768 MiB nếu có. Chạy `systemctl daemon-reload` sau khi đổi override. Khi quay lại release cũ, khôi phục đúng override cũ. Không đổi gateway, worker hoặc tunnel. Sau khi bật, kiểm lại giới hạn thực tế, số lần chạm trần PID và RAM, cổng, trạng thái đăng nhập, phiên chat mới, tệp PDF scan, âm thanh, trình duyệt và kết nối Zalo. Không đọc lịch sử hay ghi dữ liệu thử vào bộ nhớ thật.

## Cài đặt

1. Kiểm exact image của owner, image frontend có `web/dist` sử dụng được, profile/backup, và gateway hiện tại. Companion không kế thừa writable layer của owner. Không build frontend trong container runtime chỉ đọc.
2. Đóng gói toàn bộ tệp đã duyệt của thư mục này vào release độc lập `/opt/ihome-hermes-dashboard/releases/<reviewed-commit-sha>/`. Đặt `launcher.mjs`, `app-config.json` và `terminal-tools.sh` ngay tại gốc release. Cấu hình và tệp khởi động shell phải là tệp thường do root sở hữu, mode 0444 hoặc 0644, không chứa bí mật. Kiểm digest và quyền, chuẩn bị gói công cụ như trên rồi trỏ symlink `/opt/ihome-hermes-dashboard/current` tới release đã kiểm. Mỗi release bất biến và các unit dùng `/opt/ihome-hermes-dashboard/current/launcher.mjs`. Node dùng chung tại `/opt/ihome-hermes/node/bin/node`, pin **24.18.0** theo runtime manifest. Docker, `nsenter`, `/lib/systemd/systemd-socket-proxyd` phải sẵn có. Thao tác này không ghi vào release CRM `/opt/ihome-hermes/current`.
3. Tạo file **root:root 0600, regular file không symlink** `/etc/ihome-hermes/dashboard.env`, chứa đúng các khóa dưới. Launcher không tạo mật khẩu, không in giá trị, không đưa secret vào argv. Docker nhận file qua `--env-file`, nên người có quyền Docker/root có thể đọc môi trường container. Không lưu file này trong Git.

```text
HERMES_DASHBOARD_PUBLIC_URL=https://crm-hermes.chillhome.io.vn
HERMES_DASHBOARD_BASIC_AUTH_USERNAME=<tên đăng nhập>
HERMES_DASHBOARD_BASIC_AUTH_PASSWORD_HASH=<hash scrypt của mật khẩu>
HERMES_DASHBOARD_BASIC_AUTH_SECRET=<ít nhất 32 byte ngẫu nhiên, base64url không padding>
```

Tạo hash bằng hàm `plugins.dashboard_auth.basic.hash_password` của exact image; đưa mật khẩu qua nhập ẩn/stdin, không đặt trong câu lệnh. Có thể thêm `HERMES_DASHBOARD_BASIC_AUTH_TTL_SECONDS`. Không đặt plaintext password hoặc `HERMES_DESKTOP`. `public_url` buộc auth dù backend bind loopback. Khi thu hồi phiên, đổi cả signing secret: provider basic có refresh token 30 ngày, đổi mật khẩu riêng không thu hồi token cũ.

4. Cài ba unit vào `/etc/systemd/system/`, `systemctl daemon-reload`, rồi `systemctl enable --now hermes-dashboard.service`. Unit socket được kéo theo; không cần bật riêng proxy service.
5. Kiểm tại host với Host `crm-hermes.chillhome.io.vn` và `X-Forwarded-Proto: https`: `/login` 200; API được bảo vệ 401 trước đăng nhập; login đúng 200; API sau login 200; cookie Secure/HttpOnly/SameSite=Lax; Host sai bị từ chối. Kiểm đăng nhập và WebSocket thật trên trình duyệt trước khi kết luận hoàn tất.
6. Kiểm stop/restart đóng/mở đúng port, companion mất theo owner restart và tự trở lại sau prerequisite phục hồi. Giữ đầy đủ bằng chứng nguồn, bản pin, config digest và backup trước đổi ingress.

## Cloudflared

Giữ backup cấu hình tunnel. Chèn hai rule cho hostname **theo đúng thứ tự**, giữ các hostname khác nguyên trạng:

```yaml
- hostname: crm-hermes.chillhome.io.vn
  path: ^/(mcp|api/hermes/(connections|zalo)/.*)$
  service: http://127.0.0.1:8740
- hostname: crm-hermes.chillhome.io.vn
  service: http://127.0.0.1:19119
```

Không dành toàn bộ `/api/hermes/*` cho connector: dashboard có `/api/hermes/update`, `/api/hermes/update/check`, `/api/hermes/update/receipt`. Kiểm rule matcher cho connector và dashboard trước reload tunnel. HTTPS phải được forward dưới `X-Forwarded-Proto: https`; `Host` phải giữ hostname public. Cloudflare Access nếu thêm phải tránh chặn các route connector đang dùng cho machine access.

## Dừng, khôi phục

`systemctl stop hermes-dashboard.service` dừng socket/proxy rồi dừng đúng companion CID đã ghi tại `/var/lib/ihome-hermes-dashboard/container.json`. Launcher kiểm exact image, tên, labels và owner namespaces trước `docker stop --time 30` và `docker rm`. Không tìm/xóa container bất kỳ bằng pattern. Nếu có tên container nhưng không có record, launcher dừng với mã 78; kiểm identity thủ công trước recovery, không xóa mù.

Rollback ingress bằng bản backup đã kiểm rồi dừng dashboard. Không rollback schema/state.db tự động. Trước khi đổi symlink `current`, dừng deployment bằng launcher cũ và xác nhận companion đã dừng; sau đó chuyển symlink nguyên tử sang release dashboard đã kiểm dưới `/opt/ihome-hermes-dashboard/releases/<sha>`, cài unit tương ứng và reload systemd. Nếu đổi bản pin, xác minh owner image khớp release mới trước khi bật lại. Thư mục state giữ qua restart/reboot để có thể dọn đúng CID sau crash. Trường hợp crash đúng giữa Docker create và ghi record cần xác minh thủ công container cùng tên.

Kiểm source: `node --test infra/hermes-runtime/dashboard/launcher.test.mjs`. Các test xác minh contract launch/identity/auth/namespace, không thay thế kiểm systemd/Docker, xác thực public hay UI trên VPS.
