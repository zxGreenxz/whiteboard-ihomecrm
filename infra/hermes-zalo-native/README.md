# Kênh Zalo cá nhân cho Hermes upstream

Plugin này chuyển tin nhắn riêng giữa nick chính của user và Hermes cá nhân qua **phiên nick phụ đang có của worker**. Hermes chạy upstream, dùng model, tools và memory do user cấu hình. CRM là kết nối MCP riêng, có quyền **user hiện tại ∩ Read/Action Hermes**; token CRM không phải token kênh Zalo.

```mermaid
flowchart LR
  U[Nick Zalo chính của user] --> W[Worker giữ một phiên nick phụ]
  W --> B[Kênh riêng đã ghép đúng UID]
  B --> H[Hermes upstream của user]
  H --> P[Model, tools, memory cá nhân]
  H --> C[Connector MCP CRM]
  C --> G[Quyền user giao với Read/Action]
  G --> D[Dữ liệu, queue và nhóm được phép]
  H -->|Trả lời riêng| W
  W --> U
```

## Cấu hình worker

Đây là cấu hình opt-in cho operator; chưa có wizard xuất grant từ CRM. Operator phải đối chiếu đúng account nick phụ, UID phiên đăng nhập và UID user đã xác minh. Không lấy mapping từ tin nhắn hoặc để model tự cấp grant. `mainUid` luôn bằng `pairedUid`; mỗi profile và token chỉ thuộc một kênh.

Worker đọc đường dẫn tuyệt đối trong `HERMES_ZALO_NATIVE_CONFIG`. File JSON có mẫu:

```json
{
  "version": 1,
  "listenPort": 8991,
  "stateRoot": "/var/lib/ihome-zalo-native",
  "channels": [
    {
      "accountId": "11111111-1111-4111-8111-111111111111",
      "ownUid": "100",
      "pairedUid": "200",
      "mainUid": "200",
      "profile": "my-assistant",
      "generation": "22222222-2222-4222-8222-222222222222",
      "tokenFile": "/etc/ihome-zalo-native/my-assistant.token"
    }
  ]
}
```

Các ID trên là fixture, phải thay bằng mapping thật. Token kênh có dạng `hzn_` + 32 byte ngẫu nhiên mã hóa hex. Sinh ở phía operator và chuyển qua secret store của đúng profile; không gửi trong chat hoặc đưa lên dòng lệnh/log. Token này chỉ cho nhận và trả lời đúng DM đã cấu hình, không cấp quyền CRM hay gửi nhóm.

Thư mục config/token/state phải canonical, không symlink; thư mục mode 0700, file mode 0600, đúng UID/GID worker trên Linux. Không hardlink, không sửa quyền tự động nếu đang sai. Thư mục cha của state root phải tồn tại. Config tối đa 64 KiB, tối đa 100 kênh. Journal mỗi kênh tối đa 16 MiB/100.000 bản ghi mỗi chiều; đầy thì dừng nhận việc mới, không xóa dấu chống trùng để tiếp tục gửi.

Chạy Hermes dưới OS user/container riêng, không cho native tools đọc config/state/token của worker, CRM credential hoặc profile khác. Profile Hermes tách memory theo tên; cách ly filesystem giữa những user không tin cậy cần ranh giới OS/container này. Không cấp quyền sudo/root của worker cho Hermes.

Bridge chỉ listen `127.0.0.1`. Hermes và worker cần cùng network namespace; nếu worker đang trong Docker, dùng sidecar cùng namespace nhưng không chia sẻ volume credential/config của worker. Không mở bridge ra `0.0.0.0`, Internet hoặc proxy công khai. Launcher hỗ trợ opt-in theo quy trình dưới đây; chưa có bằng chứng triển khai VPS thật.

## CLI cấp, đổi và thu hồi token kênh

Chạy `node infra/hermes-zalo-native/operator.mjs --help` bằng đúng OS principal của worker. CLI dùng `--config <đường dẫn tuyệt đối>` hoặc `HERMES_ZALO_NATIVE_CONFIG`, cùng schema và kiểm file với worker. Thư mục config/token/state phải tồn tại và đúng quyền trước khi chạy; CLI không sửa quyền hay tạo cây thư mục tự động. Mapping account/UID phải được operator xác minh trước; CLI chỉ kiểm cấu trúc và tính nhất quán, không đăng nhập hay xác minh danh tính Zalo từ xa.

Mặc định `create`, `rotate`, `revoke` chỉ trả kế hoạch, không ghi file. Đọc `expectedRevision`, rồi chạy lại đúng lệnh với `--apply --expect <expectedRevision>`. Revision bao gồm config và token hiện có; config hoặc token thay đổi sau khi xem kế hoạch sẽ bị từ chối. Ví dụ fixture cho cấu hình chưa tồn tại:

```sh
export HERMES_ZALO_NATIVE_CONFIG=/etc/ihome-zalo-native/config.json
node infra/hermes-zalo-native/operator.mjs create \
  --profile my-assistant \
  --account-id 11111111-1111-4111-8111-111111111111 \
  --own-uid 100 --paired-uid 200 \
  --token-file /etc/ihome-zalo-native/my-assistant.token \
  --state-root /var/lib/ihome-zalo-native --listen-port 8991
```

Khi thêm user vào config đã có, bỏ `--state-root` và `--listen-port`. `generation` luôn tự sinh cho binding mới; CLI không cho thay generation, đổi binding hay tạo lại profile/peer đã có. Token chỉ sinh ở phía operator và ghi file riêng tư mới. Output không chứa secret. Sau apply create/rotate, chuyển nội dung token qua secret store của đúng profile, không qua chat/log/đối số shell.

```sh
node infra/hermes-zalo-native/operator.mjs rotate \
  --profile my-assistant --token-file /etc/ihome-zalo-native/my-assistant-next.token
node infra/hermes-zalo-native/operator.mjs revoke --profile my-assistant
node infra/hermes-zalo-native/operator.mjs inspect --profile my-assistant --limit 20
```

`revoke` thay token bằng secret mới **chưa cấp cho profile**, giữ grant entry, binding, generation và journal; không có secret export trong lệnh revoke. Cách này thu hồi credential cũ mà không tạo namespace journal mới hoặc cho phép create lại để vượt quarantine. `rotate` dùng đường dẫn token mới do operator chọn; đường dẫn đã tồn tại bị từ chối. Mọi token cũ đều được giữ, không xóa để giả lập thu hồi.

Apply trả `activation: pending_controlled_worker_restart`, `runtimeStatus: unverified`. Worker đang chạy vẫn giữ token cũ trong RAM. Dừng và khởi động lại **worker hiện có** theo cơ chế sở hữu/lease đang vận hành; CLI không restart service, mở phiên thứ hai hay xác nhận thu hồi live. Nếu apply lỗi ở giai đoạn commit, trạng thái file có thể đã đổi: inspect và đối chiếu config trước khi thử lại, không giả định rollback. Token chưa được tham chiếu có thể còn lại sau lỗi; không dùng chúng như bằng chứng cấp quyền.

Bootstrap chỉ nhận state directory trống. Apply đầu tiên ghi marker riêng tư `.native-operator-owner.json` ràng buộc state với đường dẫn config canonical trước khi công bố config, kể cả chưa có journal. Không dùng config path mới/copied config để tạo generation khác trên state đã dùng. Config cũ chưa có marker chỉ được tiếp nhận khi mọi entry trong state đều là journal của những generation hiện có; journal mồ côi, temp/crash leftover hoặc entry lạ làm CLI dừng, kể cả inspect, thay vì báo kênh mới an toàn. Không xóa marker/journal hoặc đổi generation để vượt kiểm. Mất config phải khôi phục đúng config/generation đã có bằng quy trình vận hành được xác minh; CLI này không cung cấp recovery/reset.

CLI dùng khóa `<config>.operator-lock` và `.native-operator-lock` trong state cho các lần sửa hợp tác, không tự phá khóa còn lại sau crash. Khóa state phối hợp cả những config path khác nhau; plan/inspect không tạo marker hay khóa. Không sửa config/token thủ công đồng thời hoặc chạy writer khác bỏ qua khóa. Marker giữ lại nếu commit config lỗi; trường hợp đó dừng thận trọng, không rollback marker để bootstrap lại. Token được ghi đầy đủ, fsync và công bố không ghi đè trước khi đổi config atomically; file cuối phải một link, mode 0600 và đúng owner. Windows không chứng minh quyền Linux hoặc directory fsync.

`inspect` chỉ đọc snapshot trên đĩa, không gọi bridge/provider và không thay journal. Nó trả số lượng inbound `queued`/`dispatch_unknown`/`accepted`/`rejected`, outbound `sent`/`outcome_unknown`, cùng tối đa 100 receipt mỗi chiều; không xuất nội dung DM/token. `queued` là inbound còn chờ giao; outbound `outcome_unknown` có thể đang chờ provider hoặc đã kết thúc mà thiếu receipt. Không suy ra trạng thái live từ snapshot. `quarantine: outcome_unknown` nghĩa là còn bản ghi unknown chưa đối soát nên kênh chặn gửi mới; `released_by_reconciliation` nghĩa là mọi unknown đã có quyết định khớp trong sổ; `none_observed` chỉ là không thấy unknown trong snapshot.

Đối soát là quyết định của người, không phải provider lookup: operator tự kiểm tin trong Zalo (nick chính/nick phụ) rồi ghi một quyết định cho đúng **một** bản ghi unknown. Plan mặc định, apply cần `--expect`, cùng khóa hợp tác như lệnh grant:

```sh
node infra/hermes-zalo-native/operator.mjs reconcile --profile my-assistant \
  --request-id <id bản ghi outcome_unknown từ inspect> --decision sent|not_sent \
  --note "<đã kiểm gì trong Zalo>"
# xem plan rồi chạy lại cùng lệnh với --apply --expect <expectedRevision>
```

Quyết định được nối vào sổ riêng tư `<config>.reconciliations.json` (mode 0600, cùng thư mục config, cùng owner). Sổ chỉ ghi thêm; lệnh không sửa journal, receipt, generation và không gửi lại. Worker đọc sổ này (qua mount config chỉ đọc) trước mỗi request ID **mới** trên kênh đang quarantine: kênh mở lại khi mọi bản ghi `outcome_unknown` của đúng profile/account/generation đều có entry khớp request ID, digest và thời điểm bắt đầu; `sent` hay `not_sent` đều tính, không cần restart. Request ID cũ vẫn chỉ đọc lại receipt `outcome_unknown`, không bao giờ gửi lại; `not_sent` không tự gửi bù, người dùng phải yêu cầu lại để tạo request mới. Sổ vắng, hỏng, sai quyền hoặc worker còn chờ provider cho chính bản ghi đó thì kênh tiếp tục chặn. CLI không có clear-unknown, sửa receipt, mark-sent, đổi generation hoặc resend.

### Nhật ký sau khi CRM đổi mã tài khoản của cùng nick bot

Khi mã tài khoản CRM cũ và mới cùng thuộc một công ty và có cùng UID Zalo của bot, quản trị có thể khai báo nhật ký cũ trong `<config>.account-history.json`. Trước khi ghi, đối chiếu hai mã trong CRM, kiểm mã cũ đã ngừng phục vụ Hermes và phiên cũ không còn giữ lease. Đối chiếu hồ sơ, generation, UID người ghép và biên nhận với cấu hình đang chạy. Giữ nguyên file journal cũ trong state root và sổ đối soát. Thiếu bằng chứng cho cùng nick bot thì dừng.

File là JSON `{ "version": 1, "entries": [...] }`, thuộc UID/GID worker, mode 0600, cạnh config. Mỗi entry ghi `previousAccountId` và `accountId` (hai mã CRM cũ và hiện tại), `profile`, `generation`, `ownUid`, `pairedUid` của kênh hiện tại và `journalSha256` của nguyên file journal cũ. Ghi file theo cách thay thế nguyên tử khi các lệnh quản trị đang dừng. Chạy `operator.mjs inspect` trước khi lập kế hoạch thêm người. Trường `historicalJournals` cho biết số nhật ký đã đối chiếu.

Công cụ kiểm lại file riêng tư, mã băm, danh tính người gửi và trạng thái từng biên nhận khi xem kế hoạch và khi áp dụng. Tin vào phải ở trạng thái `accepted` hoặc `rejected`. Mỗi lần gửi `outcome_unknown` cần quyết định đã ghi cho chính yêu cầu, mã tài khoản cũ, generation, digest và thời điểm bắt đầu. Mã tài khoản cũ được giữ riêng cho lịch sử. Nhật ký khác chưa khai báo vẫn chặn thao tác.

## Cài plugin vào profile

Tạo hoặc dùng profile Hermes hiện có. Chép `plugin.yaml`, `__init__.py`, `adapter.py`, `voucher_photo.py` và `zalo_text.py` (bộ lọc markdown, Đợt 5) vào thư mục `plugins/ihome-zalo-native/` của **đúng profile**. Giữ nguyên cấu hình model/tools/skills/memory. Trong secret scope `.env` của profile đặt:

```dotenv
HERMES_ZALO_BRIDGE_URL=http://127.0.0.1:8991
HERMES_ZALO_BRIDGE_TOKEN=<token hzn_ được operator cấp riêng>
HERMES_ZALO_PROFILE=my-assistant
HERMES_ZALO_PAIRED_UID=<UID nick chính đã xác minh>
HERMES_ZALO_GENERATION=<generation trong grant worker>
```

Bật plugin và chạy gateway của profile:

```sh
hermes --profile my-assistant plugins enable ihome-zalo-native
hermes --profile my-assistant gateway run
```

Với tiến trình riêng cho named profile, cấu hình `gateway.standalone: true` theo Hermes upstream. Plugin kiểm profile home khớp grant. Không tạo lần đăng nhập Zalo khác. Để làm việc CRM, cài MCP theo [CONNECTOR.md](../hermes-broker/CONNECTOR.md); tin `/hermes-link` đi qua luồng ghép CRM đã che mã, không vào memory cá nhân.

## Triển khai Docker opt-in

Đây là thay container worker hiện có, giữ `sessions` và lease database hiện hành. Không chạy thêm worker hoặc Hermes đăng nhập Zalo. Image worker phải dựng từ source có `deploy/native-preflight.mjs`; image Hermes upstream do operator dựng và ghim digest, dùng pin đã kiểm ở mục bằng chứng. Preflight chỉ dùng image worker local đã chọn; lỗi cấu hình không khởi động model, provider hay kết nối database. Kiểm fixture Docker giả không thay cho nghiệm thu container/VPS thật.

Launcher dùng cố định các đường dẫn sau ở **cả host và container**, không sao chép/viết lại JSON:

| Nội dung | Đường dẫn | Quyền trong worker |
| --- | --- | --- |
| Config | `/opt/ihome-zalo-worker/native-config/config.json` | Chỉ đọc |
| Token của từng profile | File trực tiếp trong `/opt/ihome-zalo-worker/native-config/` | Chỉ đọc |
| Sổ đối soát (nếu có) | `/opt/ihome-zalo-worker/native-config/config.json.reconciliations.json`, chỉ CLI `reconcile` trên host ghi | Chỉ đọc, đọc lại trước mỗi request ID mới khi kênh quarantine |
| Marker và journal | `/opt/ihome-zalo-worker/native-state/` | Đọc/ghi |

Hai thư mục phải tồn tại, canonical, mode 0700, UID/GID 10002; file config/token mode 0600 và một hardlink. Chuẩn bị thư mục mới bằng operator quản trị; không chạy chmod/chown để che một cấu hình sai đang tồn tại. Các thư mục cha, đặc biệt `/opt/ihome-zalo-worker`, phải cho UID 10002 quyền traverse. Ví dụ cây mới có thể dùng parent root:10002 mode 0710; giữ `worker.env` root:root mode 0600 và không cho user Hermes đọc. Nếu parent hiện là root:root 0700, kiểm và cấp traverse tối thiểu trước khi dùng CLI dưới UID 10002; quyền file con vẫn giữ nguyên. Chỉ bootstrap trên state trống. State đã có marker giữ nguyên config path/generation như mục CLI phía trên.

Trên host có Node 22 và `setpriv`, chạy CLI từ bản source đã ghim có cả `infra/hermes-zalo-native` và `worker/lib`. Ví dụ sau dùng ID fixture; operator thay bằng mapping đã xác minh. `create` lần đầu trả plan và `expectedRevision`, không trả token:

```sh
setpriv --reuid 10002 --regid 10002 --clear-groups \
  node /opt/ihome-zalo-worker/source/<sha12>/infra/hermes-zalo-native/operator.mjs \
  create --config /opt/ihome-zalo-worker/native-config/config.json \
  --profile my-assistant --account-id 11111111-1111-4111-8111-111111111111 \
  --own-uid 100 --paired-uid 200 \
  --token-file /opt/ihome-zalo-worker/native-config/my-assistant.token \
  --state-root /opt/ihome-zalo-worker/native-state --listen-port 8991
```

Sau khi đối chiếu plan, chạy lại cùng lệnh với `--apply --expect <expectedRevision>`. Khi thêm profile vào config đã có, bỏ hai cờ bootstrap `--state-root`/`--listen-port`. Để rotate, dùng cùng prefix `setpriv ... node ...operator.mjs`, lệnh `rotate --config <cùng config> --profile my-assistant --token-file /opt/ihome-zalo-worker/native-config/my-assistant-next.token`; xem plan rồi apply với revision đó. Revoke dùng `revoke --config <cùng config> --profile my-assistant`, cũng plan rồi apply. Không chọn đường dẫn token đã tồn tại. Revoke giữ token mới chưa cấp, binding/generation/journal vẫn giữ.

Sau mỗi create/rotate/revoke, thực hiện theo thứ tự:

1. Dừng gateway sidecar của profile bị đổi để không nhận thêm việc trong lúc chuyển credential. Các profile khác dùng chung worker cũng sẽ tạm mất kết nối khi worker được thay.
2. Với create/rotate, provision token mới qua secret store vào `.env` riêng của đúng profile; không `cat`, `echo`, đặt secret vào argv hoặc stdout/log. Giữ profile, UID và generation khớp grant. Revoke không chuyển secret mới cho Hermes; để sidecar bị thu hồi ở trạng thái dừng.
3. Chạy launcher dưới root: `zalo-worker.sh run ihome-zalo-worker:<sha12> --native`. Nó cố định image ID, kiểm host canonical path, rồi chạy chính validator worker dưới UID/GID 10002 trong container `--network none`, không mount `sessions` hay nạp `worker.env`. Config/token sai hoặc state directory thiếu/sai quyền làm lệnh dừng **trước** `docker stop`. Không có `--native` thì biến config luôn bị ép rỗng dù `worker.env` có đặt.
4. Launcher chờ worker cũ hoàn tất shutdown bằng `docker stop --time -1`, rồi mới remove và tạo worker mới. Provider chưa kết thúc có thể khiến lệnh chờ vô hạn. Nếu stop bị ngắt/lỗi, không có replacement; kiểm worker thực tế trước khi tiếp tục. Không thêm `kill`, timeout ngoài hoặc retry tự động để coi như đã drain. OOM/mất host/force-kill vẫn có thể cắt receipt; journal `outcome_unknown` tiếp tục quarantine. Worker mất lease thuộc cùng loại: shutdown khi đó chỉ còn hạn chót 25 giây, quá hạn là process tự thoát kể cả đang drain theo lệnh stop. Không xóa state, marker hoặc đổi generation.
5. Sau khi worker mới chạy và giữ lease đúng, **tạo lại** các sidecar còn được cấp quyền theo ID container worker mới. `docker restart` sidecar cũ không chuyển nó sang network namespace mới. Dùng `inspect` trên đĩa để đối chiếu grant và receipt; inspect không chứng minh token đã được worker live nạp hay provider gửi thành công.

Ngoài các lần thay bản ở trên, worker tự thoát (mã 1) sau khi mất lease và được Docker dựng lại theo `--restart unless-stopped`, không qua launcher. Sidecar dùng chung network namespace của container worker nên sau **mỗi** lần tự dựng lại như vậy phải restart sidecar thì nó mới tới lại được bridge. Host production có timer làm việc này; ở nơi khác đây vẫn là bước bắt buộc của runbook.

Ví dụ phần mạng/mount của sidecar cho **một profile**; `$HERMES_IMAGE` phải là image upstream đã kiểm, ghim `@sha256:...`, có executable `hermes`. `$PROFILE_HOME` là home riêng của OS principal 10003, canonical mode 0700, chứa `.hermes/profiles/my-assistant` với plugin đã bật, config model/tools/memory và secret scope riêng. Image phải chạy được bằng principal đó; không dùng chung home với worker hoặc profile khác.

Image upstream đặt sẵn `HERMES_HOME=/opt/data` và `HERMES_WRITE_SAFE_ROOT=/opt/data`, trong đó `/opt/data` là VOLUME riêng của image. Nếu chỉ đặt `HOME`, `--profile my-assistant` sẽ tìm `/opt/data/profiles/my-assistant` (không phải profile đã mount; Docker còn tạo volume ẩn danh ghi được dù `--read-only`) và công cụ ghi file bị chặn ngoài `/opt/data`. Vì vậy phải đặt **cả hai** biến trỏ vào Hermes home trong thư mục đã mount; `--profile` khi đó chọn `$HERMES_HOME/profiles/my-assistant`:

```sh
WORKER_CONTAINER_ID="$(docker container inspect --format '{{.Id}}' ihome-zalo-worker)"
docker run -d --name hermes-my-assistant \
  --network "container:$WORKER_CONTAINER_ID" \
  --user 10003:10003 --init --restart unless-stopped \
  --memory 900m --memory-swap 1800m --cpus 1 \
  --read-only --cap-drop ALL --security-opt no-new-privileges:true \
  --tmpfs /tmp:rw,nosuid,nodev,size=64m,uid=10003,gid=10003,mode=0700 \
  --env HOME=/home/hermes \
  --env HERMES_HOME=/home/hermes/.hermes \
  --env HERMES_WRITE_SAFE_ROOT=/home/hermes/.hermes \
  --mount "type=bind,source=$PROFILE_HOME,target=/home/hermes" \
  --entrypoint hermes "$HERMES_IMAGE" --profile my-assistant gateway run
```

Sau khi tạo, kiểm `docker exec hermes-my-assistant printenv HERMES_HOME HERMES_WRITE_SAFE_ROOT` ra đúng hai giá trị trên và `docker container inspect --format '{{json .Mounts}}' hermes-my-assistant` chỉ có bind `$PROFILE_HOME` (không có volume ẩn danh `/opt/data` được dùng làm profile). Muốn cho công cụ ghi rộng hơn trong home thì chỉ nới `HERMES_WRITE_SAFE_ROOT` tới `/home/hermes`, không bao giờ tới `/`. Các biến này đối chiếu source Hermes v0.22.2 commit `d923a5eb` (`hermes_constants.get_default_hermes_root`, `hermes_cli/profiles._get_profiles_root`, `agent/file_safety.py`, Dockerfile `ENV HERMES_HOME=/opt/data`; đối chiếu lại ngày 11/11/2026, lần trước ở v0.21.6 commit `818c13be`; config của image đang ghim trên registry cũng đặt `HERMES_HOME=/opt/data` và `HERMES_WRITE_SAFE_ROOT=/opt/data`); chưa kiểm lại trên VPS sau khi sửa.

RAM 900 MB (đo 15/10: 547/700 MiB khi phiên dài) đủ cho agent cache giữ ấm 4 giờ; chỉ `docker restart` thì giữ giới hạn, tạo lại thì phải truyền lại. Khi 9router/connector chạy cùng host, cấu hình model và MCP của profile đi cửa nội bộ `172.17.0.1` theo [host-network](../hermes-runtime/host-network/README.md), không vòng qua tên miền công khai.

Lần tạo lại cần dừng và remove đúng sidecar cũ trước khi dùng lại tên; không xóa `$PROFILE_HOME`. Không dùng `--network host`, `-p`/`--publish`, Docker socket, mount `native-config`, `native-state`, `sessions` hoặc `worker.env` vào sidecar. Token kênh được provision vào profile là credential riêng của kênh đó; CRM dùng connector token riêng với quyền user hiện tại ∩ Read/Action. Profile có thể gọi model/tools/memory upstream theo cấu hình cá nhân; bridge chỉ dùng phiên Zalo đã có của worker.

Đọc snapshot sau chuyển đổi bằng cùng principal, không xuất nội dung DM/secret:

```sh
setpriv --reuid 10002 --regid 10002 --clear-groups \
  node /opt/ihome-zalo-worker/source/<sha12>/infra/hermes-zalo-native/operator.mjs \
  inspect --config /opt/ihome-zalo-worker/native-config/config.json \
  --profile my-assistant --limit 20
```

`runtimeStatus: unverified` là đúng cho inspect. Kiểm live kết nối gateway và receipt bằng quy trình nghiệm thu riêng; preflight/inspect không gọi provider để tự xác nhận. Thay config/token đồng thời với preflight/restart không được hỗ trợ: hoàn tất một lần plan/apply và giữ nguyên file đến khi worker mới khởi động. Lùi image có native vẫn dùng cùng config/state và `--native`; image cũ thiếu preflight sẽ bị từ chối trước stop. Muốn tắt kênh, dừng sidecar và chạy launcher không có `--native`, giữ state để không phá chống trùng.

## Hành vi và phục hồi

- Mốc hiện tại hỗ trợ DM văn bản và ảnh mới từ đúng user; tệp, voice, video chỉ được báo một câu "chưa nhận loại này". Nhóm, lịch sử, echo, tin trích dẫn và chữ chuyển tiếp không trở thành lệnh cá nhân. Lịch sử DM cá nhân, kể cả ảnh, không ghi vào inbox CRM; bản ghi ghép CRM chỉ lưu nội dung đã che mã.
- **Ảnh (adapter).** Mỗi lần poll, adapter khai `accept: ["photo", "notice"]`. Chỉ khi worker trả 400 với mã `native_request_rejected` (cách worker cũ từ chối khoá lạ, trước khi nhận sự kiện, nên không mất tin) adapter mới poll lại bằng thân cũ và chỉ thử khai lại sau 10 phút; 503 hay 400 mã khác là lỗi đường truyền, giữ nguyên bắt tay. Với mỗi ảnh, adapter lấy byte qua `/v1/media` trước khi ack, đối chiếu `Content-Length`, sha256, `X-Media-Type` và magic bytes với siêu dữ liệu đã báo, rồi lưu bằng `cache_image_from_bytes_async` của Hermes. Sự kiện gửi cho Hermes là `MessageEvent` loại `PHOTO`, có `media_urls`/`media_types`, chữ là chú thích hoặc lệnh đã gộp, kèm mã `[Ảnh zimg_… · HH:MM]` cho ảnh đến 5 MiB khi profile có kết nối CRM. Ảnh lỗi thêm dòng `[Ảnh i/n không nhận được: <lý do>]`; byte không khớp thì báo "bot không đọc được ảnh" và không đưa byte cho model. Notice thành một câu tĩnh cho model trả lời. Hermes tự dọn cache ảnh mỗi giờ, giữ tối đa 24 giờ (`MEDIA_CACHE_MAX_AGE_HOURS` của upstream).
- **Gắn ảnh vào phiếu đã có.** Mã ảnh do kênh ký ngay khi nhận byte. Mã gắn với nội dung ảnh, profile, kết nối CRM và lượt ghép Zalo, dùng được tối đa 24 giờ khi file cache còn nguyên. Khi chủ cuộc trò chuyện nhờ gắn chứng từ, `zalo_stage_voucher_photo` dùng đúng mã của tin ảnh và gửi byte tới `/mcp/voucher-photo` qua cùng kết nối. `expense.attach_photos` bổ sung ảnh cho toàn bộ phiếu được chỉ định trong một lượt. CRM kiểm quyền từng phiếu và ghi cả lô trong một giao dịch. `expense.add_photo` giữ luồng xem trước cho một phiếu.
- **Lập phiếu chi mới từ bảng kê và ảnh chứng từ.** Trong DM đã ghép, chọn hai ảnh bảng kê, nhập “Tạo phiếu chi” ở chú thích rồi gửi trong một lần. Nếu vừa gửi ảnh chưa có chú thích, chọn **Trả lời** vào một trong hai ảnh và nhắn “Lập phiếu chi cho bảng này”, hoặc gõ ngay câu có ý lập phiếu (mục dưới). Trả lời dùng được tối đa 24 giờ với nhóm ảnh mới đã được adapter xác nhận và cả hai file còn nguyên. Worker đối chiếu người gửi, ID và thời gian ảnh được trích với nhật ký của đúng cuộc trò chuyện. Khi có dấu lệnh hợp lệ và cả hai ảnh, adapter hướng bot gọi `expense.statement_create` cho toàn bộ dòng chi.
- **Tư cách nhóm ảnh (Đợt 2, 09/12/2026).** Sau sự cố Zalo PC 08/12 (chữ có ý và hai ảnh tới cách nhau 0,7 giây nhưng đi thành hai lượt, không lệnh nào được cấp), tư cách mang lệnh không còn dựa vào siêu dữ liệu album của Zalo: `groupLayoutId`, `idInGroup`, `totalItemInGroup`, `isGroupLayout` (số hay chuỗi, ở tầng tin, `extraData` hay `params`) chỉ để gom và xếp thứ tự; thiếu hay lệch kiểu không làm trượt. Nhóm do worker tự gom (cùng khoá album, hoặc các ảnh tới cách nhau ≤ 3 giây) đủ tư cách khi có đúng `STATEMENT_PHOTO_COUNT` (= 2, một hằng số trong `hermes-native-statement.js`, adapter giữ bản sao) ảnh, mọi ảnh do chính người đã ghép gửi thẳng (không chuyển tiếp hay trích dẫn) trong phiên đang hoạt động, tải xong, mỗi ảnh ≤ 5 MiB, sha256 khác nhau, và **gửi cùng một lần theo cả hai đồng hồ**: giờ Zalo ghi (`ts`) và giờ worker nhận của hai ảnh liền nhau cách nhau ≤ 30 giây (`waitMs`) khi cùng khoá album, ≤ 3 giây (`settleMs`) khi khác khoá hay không có khoá; không cộng biên lệch giờ. Chỉ giờ worker thì hai ảnh Zalo ghi cách xa nhưng tới dồn sau kết nối lại sẽ lọt; chỉ giờ Zalo thì ảnh tới worker rời rạc lọt. Một album tự khai tổng số ảnh khác số ảnh nhận được (album chưa tới đủ) không đủ tư cách. **Chỗ nới có chủ ý so với trước Đợt 2:** tư cách không còn đòi bộ đếm album của Zalo mà dựa vào hai đồng hồ trên, nên hai ảnh không có khoá album (hay khác khoá) gửi sát nhau ≤ 3 giây vẫn đủ tư cách. Không nới về nguồn gốc ảnh và chứng cứ: chỉ ảnh của chính người đã ghép, lệnh vẫn gắn sha256/mime/bytes thật của từng ảnh, neo vào tin ảnh gửi sau cùng, một lệnh cho một nhóm ảnh. **Liền nhau theo thứ tự nhận:** worker đánh số mọi tin của người đã ghép lúc nhận (cả tin bị bỏ hay bỏ im: nhãn dán, tin trích dẫn loại khác, tin cũ, tin sai khuôn, lệnh `/…`, tệp, thoại); bản lặp của tin đã biết không tính. Lần gắn lại kết nối Zalo, và mỗi tin của người đã ghép bị bỏ vì listener không hoạt động, cũng chiếm một số không tính được: chữ có ý đang được giữ không nối với ảnh nhận sau lần gắn lại hay sau tin bị bỏ đó (`text_between`). Chữ có ý và nhóm ảnh chỉ nối với nhau khi không có số nào khác chen giữa; có tin chen giữa ⇒ không cấp lệnh, mã `text_between`. `/new` (hay `/reset`) mở phiên mới: ảnh gửi trước nó không bao giờ mang lệnh (nhóm đang chờ mang `text_between`, nhóm đã giao mất tư cách, bằng chứng v3 đã ACK bị tiêu ngay). Một nhóm ảnh và một ý chỉ có MỘT kết cục: chữ có ý phải đi riêng trước một nhóm ảnh đang chờ (tin khác chen giữa, bản chép thoại đang chờ) thì báo `text_between` một lần và nhóm đó không nhận lệnh từ ý ấy. Lệnh gateway, «ok» hay Trả lời gõ sau ảnh vượt hàng đi trước mà không tách chữ có ý khỏi nhóm ảnh. Tin chữ có ý và nhóm ảnh tới trong các cửa sổ dưới đây LUÔN đi chung một sự kiện, kể cả khi nhóm không đủ tư cách; khi đó sự kiện mang `statementReason` (tập đóng `STATEMENT_REASONS`: `photo_count`, `forwarded`, `photo_conflict`, `photo_failed`, `photo_too_large`, `duplicate_photos`, `photos_apart`, `text_unclear`, `text_too_long`, `no_photos`, `text_between`, `photos_too_old`, `photos_unavailable`, `server_refused`, `server_unavailable`, `too_many_texts`, `text_apart`). Worker tự kiểm khuôn của SQL trước khi gọi RPC chờ xác nhận: chữ gộp ≤ 2000 ký tự (`text_too_long`), ≤ 10 tin chữ khác ảnh neo (`too_many_texts`), mỗi tin trong khoảng 6 phút trước đến 2 phút sau ảnh neo (`text_apart`); vượt thì không gọi RPC. Adapter thêm một dòng `[Lượt này chưa có lệnh bảng kê vì …. Không gọi expense.statement_create.]`; lý do chỉ cấm `expense.statement_create`, bot vẫn đi luồng phiếu chi thường (`expense.create`, rồi `expense.attach_photos` với ảnh của lượt) nếu người gửi muốn, và chỉ nói cần gửi lại gì khi luồng thường không làm được. Lý do mềm (không có dòng, dùng lời nhắc thường) do worker quyết bằng cờ `statementReasonSoft`, vì chỉ worker biết số ảnh thật của nhóm và tổng album tự khai; adapter chỉ làm theo cờ và chỉ với mã trong `STATEMENT_SOFT_REASONS`: `no_photos` (chỉ có chữ) và `photo_count` khi nhóm có đúng một ảnh không tự khai album ≥ 2 ảnh (cùng sự kiện, hay giao một mình rồi chữ có ý / Trả lời). Ba ảnh, hay album tự khai 2 ảnh mà mới tới 1, vẫn có dòng «cần đúng 2 ảnh». Ảnh đã giao một mình (không chữ, không chú thích) rồi người gửi gõ chữ có ý trong 2 phút, không có tin nào chen giữa, cùng kết nối Zalo ⇒ worker cấp lệnh chờ xác nhận cho đúng nhóm ảnh đó từ bằng chứng đã ACK và trả lại hai mã `zimg_` trong cùng sự kiện (kết nối Zalo gắn lại giữa chừng ⇒ `photos_unavailable`); liên kết này chỉ ở RAM, khởi động lại thì mất (không cấp lệnh). Mỗi ảnh ghi một dòng chẩn đoán `native_photo_shape group={…} sameLayout=<true|false|nokey|none> sentGapMs=<n|na> arrivedGapMs=<n|na> data={…} …`: chỉ kiểu dữ liệu từng trường, khoá album có trùng ảnh liền trước không và hai khoảng cách mili giây (giờ Zalo, giờ worker) so với ảnh liền trước; không UID, URL, chữ, giá trị khoá hay mã băm.
- **Lời nói tự nhiên + «ok» (Đợt 3).** Chữ có ý lập phiếu chi theo bảng kê/ảnh nhưng không đúng mẫu (gõ trước ảnh trong 5 phút — ảnh tới trong 15 giây, tính theo đồng hồ worker từ lúc worker nhận tin chữ, thì đi cùng một sự kiện; quá 15 giây chữ đi trước, nhóm ảnh tới sau trong 5 phút chỉ cần gom xong 3 giây là giao kèm lệnh, không chờ 30 giây —, gõ sau ảnh trong 30 giây, gõ sau khi ảnh đã giao một mình trong 2 phút, hoặc chú thích có thêm hạng mục/ngày) chỉ được cấp lệnh **chờ xác nhận** (`hermes_zalo_expense_statement_draft_v1`, gắn cặp sha256 hai ảnh và ID các tin chữ khác ảnh neo). Từ Đợt 3a (09/12/2026) lệnh này cũng GHI NGAY khi số đọc trên ảnh khớp các dòng, mọi dòng giải được và không dòng nào nghi trùng (mục Đợt 3a dưới); chỉ khi thiếu một điều đó CRM mới trả bản xem trước kèm **dòng xác nhận** do CRM dựng (số phiếu, tổng chi, ngày lập, kỳ, số dòng nghi trùng, mã `XT-` 6 ký tự); ảnh chụp bản xem trước gồm cả phần CRM tự giải (ngày lập mặc định, kỳ, toà/phòng/hạng mục/sổ theo id, tập nghi trùng), đổi gì thì mã mới và mã cũ hết hiệu lực. Bot gửi một tin xem trước, dòng cuối chép nguyên văn dòng xác nhận. Khi `/v1/send` gửi thành công tin có đúng một dòng như vậy, worker gọi `hermes_zalo_expense_statement_preview_sent_v1` ghi ID tin bot và lúc bắt đầu gửi (đồng hồ worker) vào lệnh có mã đó. Worker chỉ chuyển một tin «ok» đi xác nhận (`hermes_zalo_expense_statement_consent_v1`) khi tin thuộc tập đóng (`STATEMENT_CONFIRM_BASES` + tối đa hai tiểu từ `STATEMENT_CONFIRM_PARTICLES`, có/không dấu, bỏ . / ! cuối; SQL kiểm lại đúng tập này), không chuyển tiếp, và gắn vào ĐÚNG tin xem trước đã ghi nhận: **Trả lời** vào tin đó, hoặc nhắn ngay sau khi tin bot gần nhất là tin đó và không có tin nào của người gửi (hay tin tài khoản tự gõ từ máy khác) xen giữa. SQL chọn lệnh theo ID tin xem trước, kiểm worker thấy «ok» sau lúc gửi và trong 15 phút (cùng đồng hồ worker), ghi vết; bước ghi còn đòi lời xác nhận chưa quá 15 phút (đồng hồ DB) và ảnh chụp không đổi. Danh sách tin xem trước đã ghi nhận chỉ ở RAM: worker khởi động lại hoặc phiên Zalo mới thì «ok» đi như tin thường, bot phải gửi lại bản xem trước. Tin «ok» vào sổ trước, `/v1/receive` đợi RPC xác nhận xong nên tin sau không vượt lên. Sau «ok», bot gọi `expense.statement_create` với `params` chỉ gồm `{"orderId"}`: CRM ghi theo kế hoạch đã gắn của lệnh (Đợt 3a: kế hoạch giữ ở CRM, không ở connector). Ảnh chuẩn bị hết hạn thì bot chuẩn bị lại bằng `zalo_stage_voucher_photo` rồi vẫn chỉ gửi `{"orderId"}`; chỉ khi CRM báo chưa giữ kế hoạch nào thì bot gửi lại đủ kế hoạch đã xem.
- **Khoản thu hồi trong bảng kê ⇒ phiếu thu (Đợt 4, ngoại lệ hẹp).** Dòng bù trừ / thu hồi của chính bảng kê (vd thợ mua lại máy cũ) đi trong `incomes` của cùng lệnh `expense.statement_create`. Đây là đường DUY NHẤT bot lập phiếu THU: không có tool hay thao tác riêng, `expense.create` và mọi thao tác khác vẫn từ chối hạng mục THU, SQL chỉ gọi lõi web `create_income_expense_v1` với `INCOME` từ bước ghi của bảng kê. Từ Đợt 3a dòng thu hồi không còn tự nó bắt xem trước: khớp số và mọi dòng rõ thì ghi luôn cả phiếu chi lẫn phiếu thu; khi có bản xem trước, connector dựng sẵn cả tin xem trước (`tinXemTruoc`: phiếu chi và phiếu thu tách riêng, thực trả, sổ, hạng mục từng dòng, nghi trùng), dòng xác nhận thêm số phiếu thu, tổng thu và thực trả nên worker không đổi. Sau «ok» thật, phiếu chi và phiếu thu ghi trong cùng một giao dịch, cùng sổ, cùng ngày lập, cùng hai ảnh; phiếu thu theo luật web (sinh ra đã duyệt, người duyệt là người gửi). Hạng mục THU: tên người gửi nêu, hoặc gợi ý dùng chung của CRM khi đúng một hạng mục THU thường khớp từ khoá; không khớp / khớp nhiều ⇒ hỏi; hạng mục luồng hệ thống (cọc, khoản phí, chuyển sổ, hạng mục phiếu hệ thống đã dùng…) không bao giờ được chọn. Người gửi chưa có quyền lập phiếu thu ở sổ / toà ⇒ tin xem trước và kết quả nói rõ chỉ lập phiếu chi, khoản thu hồi lập trên web. Tin dài hơn giới hạn 4000 ký tự của kênh có thể bị tách: «ok» phải Trả lời vào phần có dòng xác nhận (phần cuối).
- **Một lượt, tự ghi khi khớp (Đợt 3a, 09/12/2026, phương án A chủ chốt).** Lệnh đúng mẫu và lệnh từ lời nói tự nhiên làm như nhau: bot gọi `expense.statement_create` một lần với đủ kế hoạch; `totals` là các số IN trên ảnh (đọc không được ⇒ `null`). CRM ghi ngay khi đủ bốn điều: lệnh do worker cấp còn hạn; số dòng, tổng chi, tổng thu hồi và tiền chuyển đọc trên ảnh khớp đúng tổng các dòng; mọi dòng giải được toà / phòng, hạng mục chi và thu, sổ, ngày / kỳ chưa khoá, quyền (cả quyền lập phiếu thu); không dòng nào nghi trùng phiếu đã có (các dòng giống hệt nhau trong cùng bảng không tính). Thiếu điều nào thì hỏi đúng một lần: vướng tên / hạng mục / sổ ⇒ một câu hỏi liệt kê MỌI chỗ vướng của cả bảng; số lệch / đọc không được, nghi trùng, thiếu quyền lập phiếu thu ⇒ một bản xem trước + «ok» như Đợt 3 (worker, dòng xác nhận, cửa sổ 15 phút không đổi). Kỳ đã chốt vẫn từ chối cứng. CRM giữ kế hoạch đã gắn (`bound_input`) của lệnh; kế hoạch gửi lại khác bản đã gắn ⇒ xét lại từ đầu (mã mới, «ok» cũ không theo). Luật dính (review #609): CRM đã phát hiện cho lệnh số lệch / đọc không được, nghi trùng hay thiếu quyền lập phiếu thu thì mọi kế hoạch gửi sau của lệnh — kể cả đã khớp, hay phiếu nghi trùng vừa bị huỷ — chỉ ra bản xem trước và chỉ ghi sau «ok» kênh ghi nhận; chỉ tin lệnh MỚI (worker làm mới lệnh) mới gỡ. Bảng vừa vướng tên vừa lệch số ⇒ câu hỏi nêu cả chỗ lệch số, rồi bản xem trước + «ok» (hai vòng). Sau khi ghi, bot gửi nguyên văn `result.tinKetQua` do connector dựng (phiếu chi, phiếu thu, thực trả, vào sổ ngay / chờ duyệt, sổ, số ảnh, dòng vừa hỏi). Phiếu dưới ngưỡng duyệt vào sổ ngay; lối lùi «huỷ đợt» là Đợt 3b (chưa có).
- **Bật và nghiệm thu.** Quyền `income_expenses.statement_create`, `income_expenses.create` và `income_expenses.add_photo` phải cùng có trong chính sách tổ chức và kết nối của người thử. Chạy trước bằng DM tài khoản thử trên Zalo thật, dùng chứng từ và sổ thử. Đối chiếu số phiếu, hai ảnh khác nhau trên mỗi mã, trạng thái duyệt và khả năng đọc lại cùng kết quả khi gửi lặp. Kiểm trên từng phiên bản Zalo mà người dùng dùng hằng ngày (đặc biệt Zalo PC): mỗi ảnh nhận vào worker ghi một dòng `native hermes native_photo_shape …` chỉ gồm tên khoá và KIỂU của các trường gom nhóm (không giá trị, UID, URL hay chữ), mỗi lần có ý lập phiếu ghi `native_statement_issued kind=… path=…` hoặc `native_statement_not_issued reason=<mã> photos=<số ảnh> path=<text_first|photo_first|caption|reply> merged=<yes|no>`; đọc bằng `docker logs` của worker. Thu hồi riêng `income_expenses.statement_create` ở tổ chức hoặc kết nối sẽ ngừng cấp lệnh mới cho phạm vi đó. Bằng chứng nhóm ảnh ghi trước bản nâng (v1, v2) không cấp lệnh hồi tố.
- **Model nhìn ảnh thẳng.** Ở `agent.image_input_mode: auto`, Hermes v0.22.2 (`d923a5eb`; so với v0.21.6 hàm này chỉ khác chú thích kiểu) chỉ gửi ảnh thẳng khi tra được `supports_vision` theo thứ tự `model.supports_vision` → `providers.<provider>.models.<model>.supports_vision` → `custom_providers[].models` (`agent/image_routing.py`, `_supports_vision_override`); provider được thử theo tên khai trong `model.provider`, tên lúc chạy (`custom`) và tên yêu cầu. `model_overrides` **không** được hàm này đọc, và chỉ tra theo tên provider lúc chạy (`custom`), nên `model_overrides.ninerouter…` không có tác dụng. Khuyến nghị khai theo đúng model (không lan sang model khác nếu sau này đổi `model.default`):

  ```yaml
  providers:
    ninerouter:
      models:
        cx/gpt-6-luna:
          supports_vision: true
  ```

  Cách thay thế, áp cho model chính đang dùng: `model.supports_vision: true`. Không khai thì Hermes chuyển ảnh qua `vision_analyze` (model phụ `auxiliary.vision`). Phải đo trên profile thử trước production (M0 bước 3–4 của thiết kế).
- **Ảnh và loại tin khác (worker).** Thiết kế: `docs/plans/hermes-crm/ANH-ZALO-HERMES.md` (mục 5–8).
  - Bắt tay: adapter gửi `{"generation", "accept": ["photo", "notice"]}` mỗi lần poll `/v1/receive`; worker nhớ 60 giây. Worker cũ trả 400 `native_request_rejected` cho thân này. Một lần poll không có `accept` (adapter cũ, hoặc adapter mới đang chờ thử lại) bỏ ngay mọi ảnh đang chờ của kênh. Worker mới chỉ trả 400 cho yêu cầu sai; lỗi nội bộ (journal không ghi được…) trả 503 `native_unavailable`.
  - Ảnh `chat.photo` của đúng người ghép: worker tải ngay từ CDN Zalo (danh sách máy chủ của `hermes-native-media.js`, ≤ 10 MiB, 30 giây), kiểm JPEG/PNG/WebP bằng magic bytes, cạnh 32–12 000 px và tổng ≤ 40 MP, bỏ EXIF/GPS/XMP/chú thích/ảnh nhỏ/dữ liệu đuôi mà không giải mã điểm ảnh (chỉ giữ lại hướng ảnh), tính sha256. Byte chỉ nằm trong RAM: ≤ 20 ảnh mỗi kênh, ≤ 64 MiB cả worker, 2 lượt tải cùng lúc; vượt thì ảnh mang lỗi `busy`.
  - Ảnh trong tin có tham chiếu được lấy từ chính tệp đang gửi, giữ chú thích của tệp như lời khách và bỏ nội dung nhúng trong phần trích dẫn. Chữ chuyển tiếp đến trợ lý dưới dạng nội dung khách để soạn việc. Chỉ tin chữ mới từ nick đã ghép được xác nhận phiếu cọc bằng mã của bản xem trước.
  - Mọi nhánh bỏ một ảnh hay notice ghi một fault chỉ có mã, không URL, ID hay nội dung: `native_photo_dropped:<lý do>` / `native_notice_dropped:<lý do>` với lý do ∈ `inactive`, `echo`, `peer`, `quoted`, `invalid`, `stale`, `not_declared`, `duplicate`. Worker ghi log `native hermes <mã>`. Mã `quoted` còn áp dụng cho thông báo loại tệp có tham chiếu.
  - Gom: ảnh cùng album, hoặc nhóm chưa có chú thích, hoặc cách nhau ≤ 3 giây thành một sự kiện (≤ 10 ảnh). Nhóm giao khi mọi ảnh đã tải xong và đã qua 3 giây, cộng một trong bốn điều kiện: có chú thích, có tin tới sau, một tin chữ có ý lập phiếu chi theo bảng kê đã đi trước trong 5 phút, hoặc đã chờ đủ 30 giây. Chữ gõ sau ảnh, trước khi nhóm được giao, gộp vào nhóm (≤ 8 KiB); chữ gõ trước ảnh đi riêng và không phải chờ. Ngoại lệ duy nhất: khi MỌI tin đang chờ là chữ có ý lập phiếu chi theo bảng kê (không phải lệnh gateway, bản chép thoại, chữ chuyển tiếp hay trích dẫn) và chưa có ảnh nào, worker giữ tối đa 15 giây chờ ảnh (đồng hồ worker, tính từ lúc worker nhận tin chữ có ý cuối; giờ Zalo ghi lệch không kéo dài hay rút ngắn lượt giữ; tin nhận trước khi worker khởi động lại không được giữ); có tin chữ thường khác xếp hàng thì không giữ, lệnh gateway, «ok» hay Trả lời lệnh thì đi trước và chữ có ý vẫn được giữ. Lệnh gateway (chữ bắt đầu bằng `/`, như `/stop`, `/new`) luôn đi ngay và riêng, không bị giữ hay gộp. Ảnh có dấu chuyển tiếp hoặc tham chiếu chuyển chính ảnh mới và chú thích của ảnh với nhãn nội dung khách. Lời ghi trên ảnh được đọc trong ngữ cảnh của tin vừa gửi.
  - Sự kiện ảnh giữ phong bì cũ, thêm `parts`, `media: [{index, mime, bytes, width, height, sha256} | {index, error}]` với `error` ∈ `too_large`, `not_image`, `bad_dimensions`, `expired`, `download_failed`, `busy`. Tệp (`file`), voice, video, GIF, hình vẽ (`drawing`), vị trí, `chat.recommended` (`shared`: Zalo dùng chung mã với link nên không gọi là danh thiếp) và link thành sự kiện `notice` (một sự kiện cho một loạt cùng loại); sticker và loại lạ bỏ im. Phong bì không chứa URL, tên tệp hay byte.
  - `POST /v1/media {generation, eventId, index}` trả `application/octet-stream` kèm `X-Media-Type`, `X-Media-Sha256`, chỉ cho sự kiện đã giao của đúng kênh, chưa ack, trong 2 phút; còn lại 404 `media_unavailable`. Mỗi lần giao (claim) ghi mọi bản ghi của nó với cùng một `dispatchedAt` không trùng lần giao nào khác của journal; `/v1/ack` theo `eventId` đóng mọi bản ghi `dispatch_unknown` cùng `dispatchedAt` đó (kể cả sau khi byte hết hạn hay worker restart), xoá chữ khỏi journal và xoá byte.
  - Journal giữ định dạng v1. Ảnh/notice chỉ vào journal lúc giao, dạng `dispatch_unknown` không có chữ. Với một nhóm ảnh đủ tư cách (mục «Tư cách nhóm ảnh») giao một mình, không chữ, không chú thích, adapter mới trả hai mã ảnh cache trong ACK. Worker lưu bằng chứng (`native.expense.album.v3`) trong một bản ghi đã nhận gồm ID và thời gian ảnh gốc, mã cache, loại file, kích thước, SHA-256. Dấu này dùng một lần (Trả lời, hoặc chữ có ý gõ ngay sau), bị tiêu khi người gửi gõ `/new` hay `/reset`, và hết hạn sau 24 giờ; bản v1/v2 cũ không còn cấp lệnh. Nhật ký không lưu byte ảnh, URL hoặc nội dung riêng tư đi kèm bằng chứng này. Restart trước khi giao ảnh cần người dùng gửi lại. Restart sau khi nhóm ảnh đã được ACK vẫn khôi phục được quan hệ từ một tin Trả lời mới.
- Gửi Zalo qua trả lời của gateway đang chạy hoặc cron live. Đường Zalo generic `send_message` và standalone/CLI bị từ chối rõ bằng `native_zalo_generic_send_unsupported`, kể cả tin mới; hook `PlatformEntry.send_message_handler` chặn trước đường adapter generic. Những đường này không giữ định danh lần giao ban đầu, nên fallback có thể gửi trùng khi bridge đã ghi `sent` nhưng phía gọi mất phản hồi HTTP. Cron live lỗi không tự chuyển thành một lần gửi standalone khác. Đây là giới hạn tích hợp của kênh Zalo này; model, tools và memory cá nhân khác không bị thay đổi.
- Cron: plugin khai `cron_deliver_env_var="ZALO_PERSONAL_HOME_CHANNEL"` lúc `register_platform`. Thiếu khai báo này, bước preflight của cron Hermes (`cron/scheduler_preflight.py`) coi `zalo_personal` là nền tảng lạ và chặn job trước khi agent chạy (`Last run: blocked_config`, lỗi `not a known cron delivery target`); trên production job như vậy vẫn tạo được, vẫn `[active]` và `Next run` vẫn hiện đúng, nên sau lượt chạy đầu của một job mới phải đọc `Last run` trong `cron list`.
  - Tên biến phải là tên gateway tự suy ra cho nền tảng này (`<PLATFORM>_HOME_CHANNEL`, hàm `gateway.run._home_target_env_var`). Hồ sơ đang chạy đặt `ZALO_PERSONAL_HOME_CHANNEL=<UID đã ghép>` để gateway không nhắc "chưa có home channel" ở lượt đầu mỗi phiên; khai tên khác thì gateway hỏi theo tên mới, và biến tên mới đang trống (đo trên Hermes v0.22.2 ngày 10/11/2026, trong một tiến trình riêng). Theo mã gateway, đó là điều kiện để tin nhắc quay lại; phần này suy từ mã, chưa ai thấy tin nhắc thật.
  - Biến đã đặt ⇒ home channel của cron là DM đã ghép: ngoài đích ghi rõ `zalo_personal:<UID đã ghép>`, job còn tới DM qua `deliver=zalo_personal` trần, `deliver=origin` khi job không có nguồn và `deliver=all`. Biến chưa đặt (và `config.yaml` không có `home_channel` cho nền tảng này) ⇒ chỉ đích ghi rõ và nguồn Zalo của chính job (job tạo từ DM) ra đích. Mọi đường đều kết thúc ở DM đã ghép vì `send` từ chối UID khác.
  - `/sethome` gõ trong DM ghi thêm `home_channel` vào `config.yaml`. Theo mã Hermes v0.22.2 (`gateway/run_notifications.py`), gateway khi đó còn gửi thông báo khởi động lại vào DM; đường này mới đọc mã, chưa thử. Không gõ `/sethome` nếu không muốn nhận các thông báo đó.
  - Chạy tay `hermes cron run <id>` không giao được tin qua plugin này (thấy trên production, Hermes v0.22.2, ngày 11/11/2026). Lệnh chạy job đồng bộ ngay trong tiến trình CLI (`hermes_cli/cron.py`, `_job_action`); tiến trình đó không có gateway nên không có adapter đang sống (`tools/cronjob_tools.py`, `_run_claimed_job`), bước giao rơi vào đường standalone và bị từ chối như dòng "Gửi Zalo" ở trên. Phần còn lại của job vẫn chạy thật trước bước giao, kể cả thao tác ghi của nó. Lượt theo lịch do ticker trong gateway chạy nên giao qua adapter đang sống; đường này đã thấy chạy đúng trên production cùng ngày. Hai file nêu trên chỉ khác v0.21.6 ở chú thích kiểu và chỉnh lint (`timezone.utc` thành `UTC`, một dòng import), nên đây là hành vi ghi nhận trên v0.22.2, không phải thay đổi do bản nâng.
  - Production (hồ sơ owner) từ 11/11/2026 chạy bản plugin phát hành 16/10 cộng riêng khai báo này, chưa có phần nhận ảnh ở trên. Sha256, lệnh lùi và kết quả kiểm: [HOC-CO-KIEM-DUYET 4.6.1](../../docs/plans/hermes-crm/HOC-CO-KIEM-DUYET.md).
- **Không markdown trên Zalo (Đợt 5, 09/12/2026).** `send` lọc chữ bằng `zalo_text.py` (tất định, chỉ thư viện chuẩn) trước khi gọi `/v1/send`: bỏ `**` / `__` đi cặp, dấu `` ` ``, tiêu đề `#`, dòng kẻ bảng, ô bảng nối bằng « · », dòng rào ``` / ~~~ (dòng bên trong giữ nguyên văn), `[nhãn](link)` thành «nhãn: link»; giữ xuống dòng, «- », số tiền, mã phiếu, `XT-…`, gạch dưới trong tên và link. Request ID vẫn băm chữ gốc của upstream; chữ lọc xong rỗng thì gửi chữ gốc. Tin máy chủ dựng (`tinXemTruoc`, `tinKetQua`) không mang ký hiệu nên đi qua nguyên văn; worker nhận dòng xác nhận trên chữ đã lọc. Danh sách ca và ca cố ý không lọc: `zalo-text.test.mjs`. Câu báo bận của gateway tắt bằng `display.busy_ack_enabled: false` trong `config.yaml` của hồ sơ (khuôn [`infra/hermes-fleet/khuon/config.yaml`](../hermes-fleet/khuon/config.yaml)).
- Cùng request ID và nội dung chỉ gửi một lần; đổi nội dung với ID cũ bị từ chối. Ghi trạng thái không chắc chắn hoặc mất phản hồi provider giữ `outcome_unknown`, không tự gửi lại. Không coi timeout là gửi thất bại chắc chắn.
- Khi journal của một kênh/generation còn `outcome_unknown` **chưa đối soát**, bridge chặn **mọi request ID mới của kênh đó**, kể cả nội dung khác, sau restart hoặc do cron đổi/cắt văn bản giữa nhánh live và standalone. Request ID đã có chỉ đọc lại receipt; profile khác vẫn độc lập. Đổi lại, tin mới, tin chủ động và ledger `pending` của kênh cũng phải chờ khi chưa có kết quả chắc chắn. Không xóa journal hay đổi generation để vượt chặn. Dùng `inspect` để đọc receipt và `reconcile` (mục CLI) để ghi quyết định của người; kênh chỉ mở lại cho request ID mới khi mọi unknown đã có quyết định khớp.
- Receipt provider hợp lệ đến muộn vẫn được ghi `sent` xuống journal trước khi nhả slot hoặc hoàn tất shutdown; khi không còn `outcome_unknown`, tin mới và nội dung lặp lại với ID mới được phép gửi. ACK không hợp lệ, provider lỗi hoặc không có receipt chắc chắn giữ quarantine. Đây là ghi nhận kết quả thực tế, không tự gửi lại.
- Plugin dùng hook `_send_retry_is_final` của upstream để giữ nguyên mọi lỗi gửi native: không retry, sửa nội dung qua plain-text fallback hoặc gửi thông báo thay thế. Ledger upstream vẫn bật. Bản phục hồi sau restart/reconnect/rate limit đã từng thử gửi mang marker upstream nhưng thiếu `reply_to` và ID lần giao; plugin giữ bản đó ở trạng thái lỗi `quarantined`, không tạo request ID mới và không báo gửi thành công. Điều này áp dụng cả reply nhận lại từ transcript sau crash. Ledger có thể thử phục hồi đến giới hạn rồi chuyển `abandoned`; mọi lần đó đều bị chặn trước bridge. Operator đối chiếu tin thực tế và journal trước khi quyết định gửi mới.
- Ba prefix `RECOVERED_MARKER`, `RECONNECTED_MARKER`, `FLOOD_MARKER` của upstream được dành riêng cho phục hồi; văn bản mới bắt đầu đúng một prefix này cũng bị chặn thận trọng. Khi kênh không có kết quả chưa rõ, tin mới có anchor, tin chủ động không anchor và ledger `pending` chưa từng thử gửi vẫn đi bình thường. Khi nâng pin upstream phải kiểm lại marker và cách chuyển định danh phục hồi.
- Bridge giới hạn 8 lệnh provider chưa kết thúc và 32 HTTP request đang xử lý. Timeout không nhả slot provider. Shutdown có kiểm soát dừng nhận việc mới, chờ provider thực sự kết thúc rồi mới cho worker nhả lease; heartbeat tiếp tục trong thời gian chờ nếu database còn kết nối. Launcher không áp SIGKILL sau 30 giây; OOM, mất host hoặc force-kill vẫn có thể cắt drain, nên không suy ra receipt đã ghi từ việc process đã dừng. Mất lease cũng cắt drain: không còn lease thì worker chỉ chờ tới hạn chót shutdown 25 giây rồi tự thoát (mã 1) để Docker dựng lại, journal giữ `outcome_unknown`; sidecar phải được restart sau lần dựng lại đó.
- Journal bị lỗi ghi thì kênh dừng sử dụng trạng thái RAM; sau restart đọc lại snapshot riêng tư. Không xóa journal hoặc đổi generation chỉ để gửi lại lệnh chưa rõ kết quả. Operator cần đối chiếu tin thực tế trước khi xử lý tiếp.
- Thu hồi CRM không tắt kênh cá nhân. Thu hồi kênh Zalo dùng CLI revoke thay token bằng secret chưa cấp rồi dừng và khởi động lại worker có kiểm soát; cấu hình không tự reload. Giữ binding/generation/journal cũ khi rotate hoặc revoke.

## Bằng chứng và giới hạn

Đã kiểm local với Hermes v0.22.2, commit `d923a5eb487a17c0a68801bba9ef0f56c81040a8` (chạy lại ngày 11/11/2026 khi đồng bộ bản ghim: `upstream.test.mjs` 16 test đạt, 0 lỗi, 0 SKIP trên Windows, Python 3.14.7, phụ thuộc theo `uv.lock` của upstream; không phải sửa adapter hay probe. Lần kiểm trước ở v0.21.6, commit `818c13be`): đăng ký plugin thật, `BasePlatformAdapter` nhận event, bridge HTTP thật, trả lời và chống trùng; wrapper retry/fallback thật; ledger SQLite thật phục hồi khi reconnect và giữa hai process Python, gồm `failed`, `attempting`, crash-left, rate limit và `pending` chưa gửi. Kiểm cron thật từ `_deliver_result` qua live→standalone với nội dung ngắn/dài; hook chính thức chặn standalone trước lần gọi adapter thứ hai, cả khi mất phản hồi HTTP sau `sent` và khi ACK đến muộn đã mở latch trước fallback. Kiểm generic route từ chối rõ và cron live mới/lặp nội dung vẫn gửi thành công. Probe `cron-preflight` gọi preflight và bộ phân giải đích thật của cron (chạy ở CI `hermes-runtime`, job `native-upstream`): đích `zalo_personal:<UID>` được nhận; gỡ khai báo `cron_deliver_env_var` thì bị chặn `not a known cron delivery target`; tên biến gateway hỏi (`_home_target_env_var`) giống nhau khi có và không có khai báo; chưa đặt home channel thì `zalo_personal` trần, `origin` không nguồn và `all` không ra đích nào, còn job có nguồn Zalo về đúng chat nguồn; đặt biến thì ba đường đó về DM đã ghép; probe không gửi tin. Bridge chặn request ID/nội dung mới đồng thời và sau restart khi còn kết quả chưa rõ, mở lại sau ACK hợp lệ đã ghi bền vững. Kiểm xác nhận không báo thành công giả; tin mới có anchor/chủ động và lặp nội dung đã thành công vẫn gửi qua gateway khi kênh không bị quarantine. Zalo provider tổng hợp, không gọi model. Đường ảnh kiểm bằng probe `media`/`media-tamper` với Hermes thật: ảnh có chú thích, album có ảnh hết hạn và loạt tệp thành đúng sự kiện; byte bị sửa trên đường truyền bị từ chối; qua proxy giả worker cũ (400 cho `accept`) luồng chữ vẫn chạy và chỉ thử bắt tay một lần. Trên Windows thiếu reader process-start, runtime test chỉ thay seam OS đó; kiểm restart dùng process thật đã thoát. Test upstream chạy khi có `HERMES_TEST_UPSTREAM` trỏ checkout đã ghim và `HERMES_TEST_PYTHON` trỏ Python môi trường riêng có dependencies upstream:

```sh
node --test infra/hermes-zalo-native/bridge.test.mjs infra/hermes-zalo-native/bridge-media.test.mjs infra/hermes-zalo-native/journal.test.mjs infra/hermes-zalo-native/upstream.test.mjs
node --test infra/hermes-zalo-native/operator-reconcile.test.mjs infra/hermes-zalo-native/quarantine-release.test.mjs
```

`quarantine-release.test.mjs` ghi sổ bằng chính lệnh `reconcile` rồi kiểm bridge: unknown chưa đối soát chặn ID mới; đối soát đủ mở đúng một lần gửi ID mới, ID cũ không gửi lại; entry lệch digest/thời điểm/generation/profile, sổ hỏng hoặc chỉ đối soát một phần vẫn chặn; kèm đột biến bỏ kiểm sổ phải đỏ. Nhánh sổ sai quyền/symlink chỉ chạy trên Linux.

Thiếu hai biến trên thì upstream test báo SKIP, không tính là đạt tương thích. `node --test worker/deploy/native-deployment.test.mjs` kiểm hành vi launcher với Docker giả và validator thật trong fixture cô lập: thứ tự preflight/stop, mount, opt-in, cấu hình lỗi, rotate/revoke và stop bị ngắt. Windows bỏ riêng kiểm Linux owner/mode; CI Linux phải chạy phần này không skip. Fixture không có Docker daemon, model, Zalo hay database. Windows không chứng minh Linux owner/mode hoặc directory fsync. Chưa nghiệm thu image worker được build/run với Docker thật, sidecar/network namespace trên VPS, model cá nhân, gửi Zalo thật, nhiều user thật hoặc UI cấu hình grant.

**Khoảng trống còn giữ rõ:** worker hiện vẫn dùng lease database CRM để bảo đảm một chủ phiên Zalo. Mất kết nối database vượt TTL sẽ dừng kênh, và chưa cold-boot được khi database không hoạt động. Đây khác với revoke/token CRM: revoke connector không chặn personal chat. Không bỏ lease hoặc dùng khóa local để che khoảng trống quyền sở hữu phân tán này.
