# Việc của quản lý và điểm danh GPS tự động

Chủ công ty và super admin xem «Hôm nay» của từng quản lý: đang làm gì, hành trình trong ngày trên bản đồ, lịch tháng, báo cáo so sánh theo kỳ. Máy Android của quản lý tự ghi vị trí theo các khung giờ chủ đặt. Chủ chốt tháng 11/2026. Plan: [2026-11-09-viec-cua-quan-ly-va-diem-danh-gps](../superpowers/plans/2026-11-09-viec-cua-quan-ly-va-diem-danh-gps.md).

Những điểm đã chốt:

1. Người xem: super admin và vai Chủ công ty. Quản lý không xem chéo nhau. Chỉ xem, không sửa dữ liệu của người được xem.
2. Danh sách người: quản lý có cấu hình lương đang hiệu lực hoặc có ngày công v5 trong 30 ngày.
3. Dấu GPS chỉ để giám sát: **không tính vào ngày công hay lương**. Ngày công v5 vẫn tick theo việc xong, check nhà FULL, thu tiền.
4. Báo cáo không tự chấm điểm, không quy ra tiền. Chủ tự ghi nhận xét và xếp loại A/B/C.
5. App nội bộ, mặc định coi như nhân viên đã đồng ý; không có màn đồng ý. Android vẫn buộc người cầm máy tự cấp quyền vị trí khi cài.

## Người dùng thấy gì

| Màn | Route | Ai vào | Nội dung |
|---|---|---|---|
| Cả đội | `/my-day/team` | Chủ công ty, super admin | Thẻ từng quản lý, toà FULL bắt buộc và quá hạn, lối vào báo cáo và cài đặt. Mở từ Hôm nay → **Cài đặt** → **Việc của quản lý** |
| Một quản lý | `/my-day/nguoi/:userId` | như trên | Ngày công, phiên đang làm, dấu chân gần nhất, dải mốc điểm danh, toà còn phải kiểm tra FULL, việc đang mở |
| Hành trình | `/my-day/nguoi/:userId/hanh-trinh?ngay=` | như trên | Bản đồ các điểm dừng, dòng thời gian, tổng kết ngày |
| Lịch tháng | `/my-day/nguoi/:userId/lich?thang=` | như trên | Mỗi ô một ngày, từ tháng bắt đầu chấm v5 |
| Báo cáo | `/my-day/bao-cao` | như trên | 12 chỉ số đặt cạnh nhau, dải ngày công, toà quá hạn, nhận xét A/B/C, xuất Excel |
| Điểm danh | `/my-day/diem-danh` | Mọi người đăng nhập; máy chủ báo «không áp dụng» nếu không thuộc danh sách | Tình trạng máy, mốc hôm nay, tải app, ghép máy |
| Cài đặt điểm danh | `/my-day/diem-danh/cai-dat` | Chủ công ty, super admin | Bật/tắt, tần suất 15/30/60 phút, nhiều khung giờ, ngày nghỉ, áp dụng cho ai |
| Nhật ký cuộc gọi | `/my-day/cuoc-goi` | Mọi người đăng nhập; chủ công ty và super admin thấy cả công ty và công tắc, người khác chỉ thấy của mình | Công tắc thu nhật ký, tình trạng từng máy, danh sách cuộc gọi lọc theo ngày, người, loại |

Ô «Hôm nay» giữ nguyên cho chính mình; chủ thấy thêm bộ chọn người ở đầu màn. Màn Cả đội mở từ nút **Cài đặt** → **Việc của quản lý** trong Hôm nay, trên cả máy tính và điện thoại, và từ Vận hành lương v5. Thanh menu bên trái không còn mục riêng (chủ chốt 22/12/2026).

## Dữ liệu

| Đối tượng | Vai trò |
|---|---|
| `app_private.staff_day_can_view_v1(user)` | Cổng xem theo người: chính mình; vai Chủ công ty của đúng tổ chức lương của người đó (tổ chức mà dữ liệu được đọc ra); super admin là thành viên tổ chức đó |
| `app_private.staff_day_viewer_org_v1(org)` | Tổ chức đang xem cả đội; 42501 nếu không phải chủ/super admin thành viên |
| `public.staff_day_{team,summary,route,journey,calendar}_v1` | Hàm đọc của các màn; `STABLE`, không ghi, không trả tiền |
| `public.staff_period_report_v1(from, to)` | Báo cáo kỳ, tối đa 93 ngày |
| `app_private.staff_period_reviews` + `staff_period_review_set_v1` | Nhận xét và xếp loại tay |
| `app_private.gps_checkin_settings` | Cài đặt theo phiên bản, chỉ thêm; đổi cài đặt có hiệu lực từ mốc kế tiếp |
| `app_private.gps_checkin_members` | Bật/tắt theo người, chỉ thêm dòng: tắt một người không làm mất mốc của các ngày trước |
| `app_private.gps_checkin_{devices,pair_codes,pings}` | Máy đã ghép, mã ghép một lần, dấu vị trí (mỗi máy một dấu cho một mốc) |
| `app_private.staff_call_log_settings` | Công tắc thu nhật ký cuộc gọi, một dòng mỗi công ty; không có dòng là đang tắt |
| `app_private.staff_call_logs` | Nhật ký cuộc gọi máy gửi về: giờ bắt đầu, loại, số giây, số như máy báo và số đã chuẩn hoá (`public.phone_digits`) |

Năm bảng `gps_checkin_*` và hai bảng `staff_call_log*` bật RLS, không policy, thu hết quyền; chỉ vào qua hàm.

Dấu vị trí giữ 180 ngày (`retention_days` của `gps_checkin_settings_set_v1`; màn cài đặt chưa có ô này). Quá hạn thì không màn nào đọc được toạ độ nữa. Toạ độ bị xoá hẳn ở lần kế tiếp một máy của tổ chức báo về hoặc chủ lưu cài đặt, giữ dòng để còn đếm. Không có cron: nếu mọi máy đã gỡ và không ai lưu cài đặt thì dòng cũ nằm yên, chỉ không đọc được.

`get_my_day_summary()` không dùng lại được cho chủ vì nó có ghi (`v5_recompute_streak`) và trả tiền tạm tính. Vì vậy chuỗi ngày ở màn của chủ đọc `salary_streak_state` nguyên trạng.

## Hạn kiểm tra FULL của đội vận hành

Chủ chốt 28/12/2026, áp cho người trong danh sách ở điểm 2 của công ty iHome; công ty khác giữ nhịp cũ. Migration [20261228051919](../../supabase/migrations/20261228051919_full_toi_da_3_ngay.sql).

- **Mặc định 3 ngày, chủ đặt riêng được cho từng quản lý** (chủ yêu cầu 29/12/2026, migration [20261228223614](../../supabase/migrations/20261228223614_thoi_han_kiem_tra_tung_quan_ly.sql)). Hôm nay → **Cài đặt** → **Thời hạn kiểm tra nhà**, từ 1 tới 30 ngày; chỉ chủ công ty thấy và lưu được ([FullCycleDaysSheet](../../src/components/my-day/FullCycleDaysSheet.tsx), RPC `get_full_cycle_days_v1`, `set_full_cycle_days_v1`). Hạn của toà theo người đang phụ trách toà; toà chưa giao ai là 3 ngày.
- **Đổi thời hạn là áp dụng ngay**, kể cả kỳ đang chạy. Nới ra thì hạn mới tính từ lần FULL gần nhất, kỳ đang quá hạn mà còn trong hạn mới thì hết quá hạn. Rút ngắn thì hạn sớm nhất là ngày làm việc kế tiếp và không muộn hơn hạn cũ, nên không ai thành trễ ngược; giao toà sang người có thời hạn ngắn hơn cũng vậy. Phiếu kiểm tra nhà đang mở đi theo hạn mới trong cùng thao tác lưu, kể cả phiếu đã quá hạn nếu hạn mới chưa qua, trừ phiếu đã có người dời hạn; nới nhầm rồi rút lại trong ngày thì phiếu về hạn cũ, sớm nhất là hôm nay (hôm nay nghỉ thì ngày làm việc kế tiếp). Mỗi lần đổi giữ một dòng theo ngày trong `app_private.full_cycle_days`, nên báo cáo của kỳ đã qua không đổi số. Giao toà sang người khác thì tuyến theo thời hạn của người mới, còn phiếu đang mở vẫn đứng tên người cũ và không rút hạn. Người đã nghỉ mà còn đứng tên toà thì toà giữ thời hạn của người đó tới khi giao cho người khác.
- **Cách tính ngày.** Ngày kiểm tra là ngày 0: với thời hạn 3 ngày, FULL đạt 28/12 thì hạn là 31/12. Hạn rơi vào Chủ nhật hoặc ngày lễ của công ty thì lùi về ngày làm việc liền trước, không đẩy sang sau. Chỉ lần FULL đạt mới tính lại hạn; ghé toà, thu tiền và kiểm nhanh không thay được.
- **Khai ngày nghỉ muộn.** Ngày nghỉ khai trước ngày hạn mới thì hạn lùi về trước như trên. Khai từ đúng ngày đó trở đi thì hạn chuyển sang ngày làm việc kế tiếp, cùng ngày máy dời phiếu kiểm tra, để người làm đúng hạn không bị tính trễ. Phiếu đang mở có hạn trúng ngày vừa khai nghỉ thì lượt quét đưa về đúng hạn đó, kể cả về trước; phiếu đã có người dời hạn thì sang ngày làm việc kế tiếp như việc máy giao khác.
- **Bỏ một ngày nghỉ đã khai.** Hạn luôn tính theo lịch nghỉ đang khai. Hạn của kỳ lùi ra sau thì phiếu máy đã giao đi theo ngay trong thao tác xoá (trigger `z30_salary_holiday_removed` gọi `full_ticket_follow_due_v1`), trừ phiếu đã có người dời hạn và phiếu đã quá hạn. Phiếu chỉ dời ra sau, không rút lại hạn đã báo; việc máy giao khác không đổi hạn khi xoá ngày nghỉ. Lúc đó lượt quét vừa sinh phiếu kiểm tra nhà mà chưa ghi xong, hoặc có người đang thao tác phiếu sắp dời, thì thao tác xoá đợi tối đa khoảng 5 giây; quá giờ thì ngày nghỉ chưa bị xoá và màn cài đặt báo đợi vài giây rồi xoá lại. Trong lúc đợi, thao tác xoá không giữ phiếu nào. Tới giờ quét mà đang có người xoá thì lượt quét vẫn chạy và vẫn dời việc khỏi ngày nghỉ, chỉ để phần sinh phiếu kiểm tra nhà lại cho lượt sau. Máy dời bị lỗi khác thì ngày nghỉ vẫn xoá được, lượt quét 15 phút làm lại. Bỏ một ngày nghỉ đã qua thì số lần trễ của kỳ đó tính lại, giống ngày công chuẩn và chuỗi ngày.
- **Danh sách ngoài chỉ có việc phải làm.** «Hôm nay» của quản lý và màn của chủ chỉ hiện toà đến hạn FULL (chữ đỏ), phiên đang làm dở, kiểm nhanh sau thu tiền và việc thật. Toà chưa đến hạn không hiện; xem hạn từng toà và tự **Kiểm tra sớm** trong **Xếp tuyến**. Máy chủ báo toà chưa đến hạn của đội bằng nhãn `full_upcoming` (hạn không quá ngày làm việc kế tiếp) và `full_later`; phiên dở và kiểm nhanh còn nợ của từng người gửi cho màn của chủ qua khoá `full_open`, `quick_due`.
- **Hỏi khi hoàn thành việc.** Hoàn thành một việc tại toà có hạn FULL hôm nay, đã quá hạn, chưa từng FULL, hoặc có hạn là ngày làm việc kế tiếp thì phải chọn «Kiểm tra FULL luôn» hay «Để sau» rồi mới xong được ([useFullQuestion](../../src/hooks/staff-day/useFullQuestion.ts)). Không hỏi với việc làm từ xa (`job_types.on_site = false`), toà đã FULL hôm nay, hoặc khi đang FULL chính toà đó. Toà của việc, hạn và phiên đang chạy đều đọc lại lúc mở phiếu. Quá 4 giây chưa đọc được hạn thì hỏi theo tuyến máy đã đọc trong ngày; không có thì cho hoàn thành, không hỏi. Đã đọc được thì câu hỏi luôn theo bản mới nhất, quay lại tab là đọc lại: phiên FULL ở toà đó vừa tạm dừng, hay hạn vừa đổi, thì phải chọn trước khi hoàn thành, kể cả khi máy ảnh đang mở. Việc vừa có toà hoặc đổi toà, kể cả đổi rồi quay lại, thì đọc lại và hỏi lại từ đầu cho toà đó, tính lại 4 giây. Ảnh chỉ tính cho toà lúc mở máy ảnh: chủ chuyển việc sang toà khác trong lúc đó thì việc chưa hoàn thành, app đọc lại toà mới và bắt chụp lại ở đó. Việc thường chụp xong là hoàn thành ngay, nên đổi toà rồi quay lại lúc máy ảnh còn mở cũng phải trả lời lại và chụp lại. Việc đóng qua Hermes không đi qua câu hỏi này.
- **Một nguồn hạn.** `app_private.full_building_due_v1(công ty, toà, ngày FULL, tính tới ngày)` cho tuyến, phiếu máy sinh và số «Chu kỳ FULL quá hạn» của báo cáo. Kỳ đã quá hạn theo luật cũ trước ngày bắt đầu giữ nguyên cách đếm cũ.

## Thu tiền trên hành trình

Sự kiện thu tiền lấy từ `invoice_payment_collections.actor_id`. Toạ độ chỉ có khi phiếu thật sự có GPS; thu chuyển khoản không chứng minh người đó có mặt, nên thu tiền không có GPS không thành điểm dừng trên bản đồ.

**Hiện trạng cần biết (đo production 09/11/2026):** `income_expenses.collect_*` không có dòng mới từ 19/07/2026, tức GPS của phiếu thu không còn được ghi. Vì thế báo cáo chỉ đếm «lượt thu tiền» và nêu số có GPS khớp khi có.

## Phiên kiểm tra «có mặt»

`complete_inspection` không ghi `ended_at` cho phiên chưa đủ điều kiện, và job đêm đổi `presence` thành `expired` nhưng giữ `fail_reasons`. Các hàm đọc coi `expired` có `fail_reasons` là có mặt; chỉ phiên mở rồi bỏ mới là hết giờ. Giờ xong lấy theo ảnh cuối và thời gian ở toà. Phiên có mặt không còn hiện «đang làm» sau 15 phút không có thao tác.

## Cách tính mốc

Hợp đồng đầy đủ ở Phụ lục A và B của plan. Tóm tắt:

- Mốc mong đợi = từng khung giờ, cách đều theo tần suất, tính cả đầu khung, chỉ giữ mốc rơi vào khoảng hiệu lực của phiên bản cài đặt. Bỏ Chủ nhật, lễ, phép đã duyệt theo công tắc.
- Chỉ tính mốc mà đúng lúc đó người này đang được áp dụng và có máy đang ghép: mốc trước khi ghép, hoặc trong khoảng máy đã thu hồi mà chưa ghép máy mới, không vào mẫu số.
- Cổng nhận chỉ lưu dấu có `slotAt` đúng là một mốc mong đợi và `recordedAt` từ 2 phút trước mốc tới hết hạn trễ.

| Trạng thái | Điều kiện |
|---|---|
| Có dấu | Dấu `fresh`, hoặc dấu `stale` mà vị trí không quá 2 phút tuổi |
| Có dấu — đứng yên | Dấu `stale`, máy báo đang ngủ, vị trí quá 2 phút nhưng không quá 60 phút tuổi |
| Mất tín hiệu | Hết hạn trễ mà không có dấu hợp lệ, kèm lý do máy báo |
| Đã tắt | Quản lý bấm tạm dừng trong app |
| Chờ máy gửi | Mốc đã qua, còn trong hạn trễ cộng 5 phút |
| Chưa tới | Mốc ở tương lai |

Ngoài khung giờ máy không lấy vị trí, chỉ báo tình trạng máy; máy chủ cũng từ chối lưu dấu ngoài khung. Chỉ mốc có dấu mới trả toạ độ để vẽ bản đồ.

## App và cổng nhận

- App: từ bản 2.0.0 điểm danh là một phần của app **iHome Gateway** (`extensions/sms-webhook/android/`, `applicationId vn.ihome.smsgateway`; mã phần điểm danh ở gói Java `vn.ihome.diemdanh`). Mở app thấy màn hình đầu với ba thẻ «Điểm danh», «Cuộc gọi» (từ bản 2.1.0) và «Biến động số dư»; mỗi phần chỉ xin quyền ở màn của mình. App «iHome Điểm danh» riêng (`vn.ihome.diemdanh`, 1.0.x) không còn được build; máy đang dùng app cũ phải cài iHome Gateway, ghép lại rồi gỡ app cũ. CI: `.github/workflows/android-gateway.yml`. Bản phát hành do GitHub Release giữ, gắn thẻ `v<phiên bản>` (ví dụ `v2.1.0`). Trang Nhật ký cuộc gọi đưa link tải iHome Gateway qua hằng số `CALL_LOG_APK` ở `src/lib/staffCallLog.ts`; trang Điểm danh còn đưa link app riêng 1.0.1 qua `GPS_CHECKIN_APK` ở `src/lib/gpsCheckin.ts`, chỉ đổi sang iHome Gateway khi bản đó đã cài và ghép thử được trên máy thật. Play Protect chặn cài APK này từ trình duyệt hoặc trình quản lý tệp vì app khai báo `RECEIVE_SMS` và dịch vụ đọc thông báo; xem [hướng dẫn Android](../../extensions/sms-webhook/android/README.md).
- Cổng nhận: edge function `gps-checkin-ingest`, `verify_jwt = false`. Máy gửi bearer do app tự sinh; máy chủ chỉ giữ SHA-256. Bốn sự kiện: `device.pair`, `location.ping`, `device.state` và `call.log` (xem [Nhật ký cuộc gọi](#nhật-ký-cuộc-gọi)). Quá 120 dấu một phút trên một máy thì trả `429`.
- Số đo lúc lấy vị trí: từ app 1.0.1 mỗi `location.ping` kèm khoá tuỳ chọn `diag` (báo thức trễ bao lâu, lấy vị trí mất bao lâu, nguồn định vị nào trả lời; không có toạ độ), lưu ở `gps_checkin_pings.capture_diag`. Cổng nhận từ chối khoá lạ bằng `400` và máy coi dấu đó hỏng hẳn, nên thêm khoá mới thì máy chủ phải lên production trước bản app gửi nó.
- Ghép máy: quản lý tạo mã một lần ở `/my-day/diem-danh` (hạn 10 phút), mở app bằng link `ihomediemdanh://pair?c=<mã>` hoặc gõ mã. Mỗi người một máy; ghép máy mới thì máy cũ bị thu hồi.

## Nhật ký cuộc gọi

Máy Android đã ghép điểm danh gửi thêm nhật ký cuộc gọi của điện thoại: số, giờ bắt đầu, loại, thời lượng. Không ghi âm, không lấy tên trong danh bạ. Cuộc gọi Zalo, Messenger không nằm trong nhật ký điện thoại nên không có. Migration `20261208161102_staff_call_log_v1`.

App chỉ gửi khi đủ hai điều kiện: công ty bật công tắc (mặc định tắt) **và** người cầm máy tự bật trong app, cấp quyền đọc nhật ký cuộc gọi. Khác với vị trí (mục 5 ở đầu trang), ở đây nhân viên tự chọn trên máy của mình. Cuộc gọi trước lúc bật không được gửi.

Hợp đồng dữ liệu, cùng cổng `gps-checkin-ingest`, cùng bearer và `x-idempotency-key` bằng `id`:

```json
{"schemaVersion":1,"event":"call.log","id":"<64 hex>","deviceId":"<uuid>","recordedAt":"<ISO-8601 Z>",
 "call":{"startedAt":"<ISO-8601 Z>","type":"incoming","durationSec":42,"number":"+84 901 234 567"}}
```

- Đúng 5 khoá chung cộng `call`, không kèm khối `device`. `call` đúng 4 khoá. `type` thuộc `incoming`, `outgoing`, `missed`, `rejected`, `blocked`, `voicemail`, `answered_elsewhere`, `other`. `durationSec` là số nguyên 0–86400. `number` là chuỗi ASCII in được 1–64 ký tự, hoặc `null` khi máy giấu số. Sai một điều là `400` trước khi chạm DB.
- Edge dựng lại sự kiện theo thứ tự khoá cố định rồi băm SHA-256 làm `payload_hash`, nên app ghi khoá theo thứ tự nào cũng ra cùng một chuỗi băm.
- Biên nhận: `data = {status, externalId, acceptedAt, settings}`. `accepted` trả `201`; `duplicate` (cùng `id`, cùng nội dung), `ignored_disabled` (công ty đang tắt, không lưu gì), `ignored_too_old` (`startedAt` cũ hơn 14 ngày so với giờ máy chủ, không lưu) trả `200`. Cùng `id` khác nội dung: `409`. `startedAt` sau giờ máy chủ quá 15 phút: `400`. Máy đã thu hồi: `401`; `deviceId` không khớp máy: `409`; người không còn là thành viên: `403`; quá 120 cuộc một phút trên một máy: `429`.
- `settings` trong biên nhận của **mọi** sự kiện (`gps_checkin_device_settings_v1`) có thêm `"callLog": {"enabled": <bool>}` theo công tắc công ty. App thấy thiếu khoá này thì coi như máy chủ chưa hỗ trợ.
- Khối `device` của `location.ping` và `device.state` nhận thêm khoá tuỳ chọn `callLog`: `on`, `off` hoặc `denied` (đã bật mà máy chặn quyền). Hàm nhận gộp vào `gps_checkin_devices.state`; màn nhật ký đọc lại để hiện tình trạng từng máy.
- Cột «Trên máy» có thể chậm khoảng 15 phút: `gps_checkin_ingest_v1` bỏ qua `device.state` tới trong vòng 60 giây sau lần lưu trước, nên báo cáo bật/tắt vừa gửi có thể không được lưu. Cột đổi ở lượt báo kế tiếp, lượt nào tới trước:
  - `SafetyNetWork` của app gửi `device.state` khoảng 15 phút một lần khi máy còn ghép, bất kể khung giờ điểm danh và cả khi công ty tắt điểm danh GPS. Lượt này cách lượt lưu trước đủ xa nên qua được bộ hãm 60 giây. Đây là đường cập nhật chính; máy đang tiết kiệm pin có thể dời lượt định kỳ này lâu hơn.
  - Dấu vị trí kế: `location.ping` luôn gộp khối `device`, chu kỳ 15–60 phút theo cài đặt công ty, chỉ trong khung giờ điểm danh.

Hàm:

| Hàm | Ai gọi | Việc |
|---|---|---|
| `public.staff_call_log_ingest_v1(p_digest, p_event, p_payload_hash)` | chỉ `service_role` (edge) | Xác thực máy như `gps_checkin_ingest_v1`, kiểm lại nội dung, ghi `last_seen_at`, lưu hoặc bỏ qua |
| `public.staff_call_log_settings_get_v1()` / `staff_call_log_settings_set_v1(p_enabled)` | `authenticated`; thân hàm qua `staff_day_viewer_org_v1` | Đọc/đặt công tắc của công ty; chỉ Chủ công ty, super admin thành viên |
| `public.staff_call_logs_v1(p_from, p_to, p_user)` | `authenticated` | `p_user` là người khác: qua `staff_day_can_view_v1`. Không truyền: chủ/super admin nhận cả công ty, người khác nhận của mình. Ngày theo giờ Việt Nam, tối đa 31 ngày, trần 2000 cuộc (`truncated`) |

Mỗi hàm đọc lọc theo `organization_id` của dòng, nên chủ công ty khác không thấy gì kể cả khi nhân viên là thành viên hai công ty. «Thời gian nói» chỉ cộng cuộc đến đã nghe và cuộc gọi đi.

**Thứ tự phát hành:** migration (lane `migrate:forward`) → deploy edge `gps-checkin-ingest` → web → sau cùng mới phát hành bản app gửi `call.log` hoặc `device.callLog`. Edge cũ từ chối khoá lạ bằng `400` và máy coi sự kiện đó hỏng hẳn.

Ràng buộc vận hành: `settings.callLog` do hàm SQL quảng bá, còn nơi từ chối khoá lạ là edge. App Android 2.1.0 gửi `device.callLog` ngay khi thấy máy chủ quảng bá `settings.callLog`, nên:

- Phát hành APK 2.1.0 chỉ sau khi migration đã áp **và** edge mới đã deploy.
- Khi migration còn trên máy chủ thì không lùi edge về bản trước: edge cũ trả `400` cho `device.callLog`, và app coi dấu điểm danh đó hỏng vĩnh viễn.
- Hiện trạng TEST (09/12/2026): migration đã ghi lên TEST và edge `gps-checkin-ingest` bản mới đã deploy lên TEST (bản v13, `npm run test-env:edge -- gps-checkin-ingest`), nên bản debug 2.1.0 trỏ TEST gửi được `call.log` và `device.callLog`. Production đã có migration này, nên lượt đồng bộ TEST từ production về sau mang migration theo.
- Hiện trạng production (09/12/2026): migration đã áp qua lane, edge `gps-checkin-ingest` bản nhận `call.log` đã deploy (bản v7), rồi mới tới web và release `v2.1.0` của app. Công tắc của công ty mặc định tắt.

Chưa làm: khớp số với khách thuê hoặc khách hàng, dọn theo hạn lưu, ghi âm.

## Bản đồ

Leaflet, nạp động trong `JourneyMap`. Ảnh nền thử lần lượt OpenStreetMap, OSM Đức, OSM Pháp; đổi nguồn thì sửa `img-src` trong `web-headers.json` và `scripts/test-env/chrome.mjs`. Không tải được ảnh nền thì hiện danh sách điểm dừng kèm link Google Maps.

## Kiểm thử

| Lớp | Lệnh |
|---|---|
| SQL trên Postgres trong bộ nhớ | `npx vitest run scripts/__tests__/gps-checkin-sql.test.mjs` |
| Quyền trên schema thật, project TEST, ROLLBACK | `node scripts/test-staff-day-authz.mjs` (thêm `--dot-bien` để kiểm đột biến) |
| Cách ly giữa công ty | `scripts/test-cross-tenant.mjs`, các ca `staff_day.*`, `staff_period.*`, `gps_checkin.*`, `staff_call_log.*` |
| Cổng nhận | `deno test --config supabase/functions/gps-checkin-ingest/deno.json supabase/functions/gps-checkin-ingest/index.test.ts --allow-env` |
| Công thức hiển thị | `src/lib/__tests__/{staffDay,staffReportMetrics,gpsCheckin,staffCallLog}.test.ts` |
| Màn nhật ký cuộc gọi | `src/pages/my-day/__tests__/CallLogPage.test.tsx` |
