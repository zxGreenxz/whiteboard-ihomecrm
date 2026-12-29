# Bộ đọc bill MB của iHome

Một tiến trình trên máy chủ iHome tự lấy việc qua `bank-reconcile-worker/bill`. Khi hàng chờ trống, nó hỏi lại sau 60 giây. Khi còn việc, mỗi lượt xử lý một nhóm, nghỉ 4 giây rồi lấy nhóm tiếp theo. Lịch lấy biến động số dư vẫn độc lập. Từ khi ngân hàng gửi tin đến lúc ghép còn phụ thuộc thời gian nhận tin, chuẩn hóa và hàng chờ.

Chỉ xử lý sổ đã cấu hình trên Edge và công ty có chủ đang đủ quyền bật tự ghép. Đóng trình duyệt hoặc tắt máy cá nhân vẫn tiếp tục xử lý. Tắt **Tự ghép theo giờ bill MB** trong **Thu chi → Đối soát → Cài đặt** sẽ dừng cả hai đường. Nếu tắt trong lúc đọc thì kết quả cũ không ghi được.

## Quyền và dữ liệu

- Cấu hình Edge riêng gồm `BANK_BILL_RUNNER_SCOPE` có dạng `<uuid công ty>/<uuid sổ>` và `BANK_BILL_RUNNER_SHA256` là SHA-256 dạng hex của chuỗi token. Thiếu một trong hai, cổng từ chối hoạt động. Không nhận mã công ty hoặc sổ từ máy đọc.
- Máy đọc chỉ cần `BILL_PROJECT` là project ref Supabase và `BILL_TOKEN` là 32 byte ngẫu nhiên mã hóa thành 64 ký tự hex, phân biệt TEST và chính thức. Không cấp khóa dịch vụ, mật khẩu CRM hay kết nối Postgres. Cất tệp cấu hình ngoài repo trên máy chủ, chỉ root đọc được. Không đưa vào image, lệnh hay log.
- Database giữ dấu phiên bản của cả nhóm, vé hết hạn sau 12 phút và mã băm tạm trong lúc đọc. Edge kiểm tra lại quyền, đường dẫn, phiên bản và ETag, tải đúng đối tượng rồi ghi mã băm trước khi chuyển ảnh. Máy đọc chỉ thấy thứ tự ảnh, ngày và số tiền cần kiểm tra. Mỗi ảnh được giải mã trong tiến trình con dùng một lần, không nhận khóa, không lưu ảnh hoặc chữ OCR.
- Mỗi ảnh có giới hạn 12 MiB và 8 triệu điểm ảnh trên máy chủ. Các ảnh quá lớn để xử lý ở máy chủ có thể được xem lại trên CRM. Không tự ghép khi ảnh mờ, thiếu giờ giao dịch, thiếu quyền, phiếu bị hạn chế, tin đã dùng, có mâu thuẫn hoặc sai chứng cứ của bất kỳ phiếu nào cùng nhóm.
- Khi chốt, cơ sở dữ liệu giữ khóa, kiểm lại cấu hình, phiên bản, tên khách, ngày giờ, tài khoản, số tiền và ứng viên. Nhật ký `auto_bill` ghi phương thức `server-ocr-v1` và giờ trên bill. Chỉ tạo liên kết đối soát. Một nhóm chưa rõ được bỏ qua cho đến khi phiên bản nhóm thay đổi. Lỗi tạm thời được thử lại sau 2 phút, từ lần thứ ba sau 1 giờ. Mỗi lượt lấy việc dọn trạng thái xử lý cũ hơn 95 ngày. Nhật ký đối soát được giữ nguyên.

## Dựng và kiểm tra

Chạy từ gốc repo bằng Node 22 với các phụ thuộc của ứng dụng đã cài. Tệp dựng lấy đúng bộ dò, nhận dạng và từ điển tại chỗ. Không tải mô hình khi chạy.

```sh
node infra/bank-bill-worker/build.mjs
node --test infra/bank-bill-worker/worker.test.mjs
node infra/bank-bill-worker/synthetic.mjs | node infra/bank-bill-worker/smoke.mjs
npx --yes deno@2.9.4 test --config supabase/functions/bank-event-ingest/deno.json supabase/functions/bank-reconcile-worker
node node_modules/vitest/vitest.mjs run scripts/__tests__/bank-reconcile-bill.test.mjs scripts/__tests__/bank-reconcile-bill-worker.test.mjs --maxWorkers=1
```

Dòng kiểm ảnh dùng pipe nhị phân trên Linux, hoặc `execFileSync` với Buffer trên Windows. Máy dựng ảnh cần font Arial hoặc DejaVu Sans. Dùng ảnh mẫu tổng hợp khi kiểm thử.

## Phát hành

Theo Project Contract, áp migration bằng forward lane sau review, triển khai riêng Edge `bank-reconcile-worker` giữ `verify_jwt=false` để vé nhận tin hiện hành tiếp tục làm việc. Đường `/bill` kiểm bearer riêng trước khi gọi RPC. Đặt phạm vi đúng sổ đã được chủ công ty yêu cầu. Dùng đúng gói của SHA phát hành, gồm mã trong thư mục này và `.build` tạo trên máy dựng. Không gửi mã nguồn của dự án khác hoặc tệp cấu hình.

```sh
docker build --pull=false -t "ihome-bank-bill:$REV" infra/bank-bill-worker
docker run --rm --network none --read-only --memory=704m --memory-swap=704m --cpus=0.65 "ihome-bank-bill:$REV" node --test worker.test.mjs
node infra/bank-bill-worker/synthetic.mjs | docker run --rm -i --network none --read-only --memory=704m --memory-swap=704m --cpus=0.65 "ihome-bank-bill:$REV" node smoke.mjs
docker run -d --name ihome-bank-bill-worker --restart unless-stopped --init --stop-timeout 180 \
  --env-file /etc/ihome-bank-bill-worker.env --read-only --tmpfs /tmp:rw,noexec,nosuid,nodev,size=8m,mode=1777 \
  --cap-drop ALL --security-opt no-new-privileges --memory 704m --memory-swap 704m \
  --cpus 0.65 --pids-limit 48 --log-opt max-size=1m --log-opt max-file=2 "ihome-bank-bill:$REV"
```

Khi tạo lại dịch vụ, giữ giới hạn 704 MiB cho cả tiến trình chính và tiến trình đọc ảnh cộng lại. Mức 560 MiB đã khiến hệ điều hành dừng tiến trình đọc ảnh trong lần quét lịch sử dù dịch vụ vẫn báo khỏe. Kiểm tra bộ nhớ trống của máy chủ trước khi chạy.

## Theo dõi và dừng dịch vụ

- Không mở cổng vào. Kiểm trạng thái bằng `docker ps --filter name=ihome-bank-bill-worker` và `docker logs --tail 20 ihome-bank-bill-worker`. Nhật ký chỉ có trạng thái, số phiếu và lỗi chung. Đối chiếu trên CRM bằng chi tiết ghép và dấu giờ.
- Trên máy dùng cgroup v2, so sánh bộ đếm `oom_kill` trong `memory.events` của dịch vụ trước và sau khi quét. Nếu bộ đếm tăng, kiểm tra các phiếu phải thử lại cho đến khi có kết quả. Không tự đánh dấu đã ghép để xóa việc chờ.
- Để dừng riêng máy đọc, dùng `docker stop -t 180 ihome-bank-bill-worker` rồi thu hồi mã băm trên Edge. Dành 180 giây kể cả với bản cũ có thời gian dừng ngắn hơn. Khi nhận tín hiệu dừng trong lúc tải ảnh, tiến trình có thể còn cần 38 giây tải, 100 giây đọc và 23 giây trả việc để thử lại.
- Nếu cần lùi, giữ liên kết và nhật ký, quay lại image hoặc bản Edge trước, giữ tương thích luồng vé ngân hàng. Gỡ cặp sai qua chức năng **Gỡ ghép** của CRM.
