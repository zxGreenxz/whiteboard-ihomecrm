# Zalo Worker (zca-js) — Chat Zalo

Tiến trình Node giữ phiên **Zalo cá nhân** cho trang Chat Zalo của CRM.
Đọc `zalo_send_queue` → gửi bằng zca-js; nghe tin đến → ghi `zalo_messages`.
Web chỉ nói chuyện với Supabase; Realtime tự đẩy thay đổi sang trình duyệt.

> Bản production chạy trên **VPS** bằng Docker (mục "Chạy bằng Docker" bên dưới). Chạy local
> chỉ để thử. **KHÔNG deploy lên Vercel.** Đây là project riêng (thư mục `worker/`).

## Nhập lịch sử từ điện thoại

Quản trị viên vận hành chỉ khởi chạy cho đúng công ty và nick đã được chủ tài khoản đồng ý. Lệnh chạy trong container đang giữ phiên. Điện thoại cần có mạng và có thể yêu cầu xác nhận **iHome CRM**.

```bash
docker exec ihome-zalo-worker node lib/phone-admin.js start <organization-uuid> <account-uuid>
docker exec ihome-zalo-worker node lib/phone-admin.js status <organization-uuid> <account-uuid>
```

Lượt quét chốt thời gian từ 01/01/2021 giờ Việt Nam đến lúc bắt đầu. Trong Chat Zalo, chọn một nick để xem tiến độ. Bấm **Lịch sử đã lưu** trên đầu hội thoại để xem theo ngày. Ảnh và tệp phụ thuộc đường dẫn còn hiệu lực trên Zalo.

Worker ghi mốc đã xử lý vào tệp mã hoá riêng trên volume phiên sau mỗi lô, không lưu nội dung tin vào tệp này. Khi rớt mạng hay khởi động lại, worker đọc lại lô chưa xác nhận. Tin trùng không thay đổi trạng thái, nội dung hay đường dẫn cũ. Số tin thêm mới là số đã nhận xác nhận và ghi mốc, có thể thấp hơn thực tế khi bị ngắt giữa hai thao tác. Đối chiếu số thực lưu bằng nguồn `zalo_raw.source = phone_history`.

Sau khi người dùng từ chối, hết thời gian xác nhận hoặc máy báo hết dung lượng, dùng `resume` thay cho `start` sau khi người dùng sẵn sàng. Với kết quả `partial`, dùng `resume` để thử lại các hội thoại lỗi hoặc `rescan` để lập danh sách mới. Không nhập kênh riêng Hermes, tin tự huỷ, tin chưa gửi hoặc tin thiếu định danh tin/người gửi. Không suy ra điện thoại còn đủ lịch sử từ mốc bắt đầu.

## Chạy local

```bash
cd worker
cp .env.example .env          # điền SUPABASE_SERVICE_ROLE_KEY
npm install
npm start
```

1. Trên web mở **Chat Zalo** → bấm avatar đầu cột → **“Kết nối Zalo cá nhân”**.
2. Worker sinh **mã QR** → web hiện QR (qua Realtime).
3. Mở **Zalo trên điện thoại → Cá nhân → biểu tượng quét QR** → quét.
4. Worker đăng nhập xong → trạng thái **“Đang kết nối”**; gửi/nhận tin chạy thật.

Phiên (cookie) được lưu ở `worker/sessions/<account_id>.json` để lần sau **re-login
không cần quét lại**. Bị "văng nick" (mở Zalo Web nơi khác) chỉ rớt nhận tin — worker
tự re-login từ cookie; **dùng tài khoản phụ riêng cho worker**.

## Chạy bằng Docker trên VPS (giữ 24/7)

CRM và worker dùng chung [cấu hình tín hiệu hội thoại](lib/outbound-presence.json).
Đặt `enabled` thành `false` để tắt gửi “đã xem” và “đang nhập” sang Zalo.
Để bật lại, đổi thành `true` và phát hành cả worker lẫn web. Các tín hiệu worker đã bỏ qua khi tắt sẽ không được gửi lại.

Worker chạy trên VPS iHomeCRM (alias SSH `ihome-vps`), container `ihome-zalo-worker`, dựng từ đúng một SHA
trên `main` bằng [`deploy/zalo-worker.sh`](deploy/zalo-worker.sh).

### SSH có sẵn trên máy vận hành Windows

Alias `ihome-vps` và host key đã ghim nằm trong cấu hình OpenSSH của người vận hành. Mục **VPS iHomeCRM (NAT)** trong vault có endpoint, user và mật khẩu SSH. `BatchMode=yes` tắt xác thực bằng mật khẩu. Nếu lượt thử khóa trả `Permission denied (publickey,password)`, dùng mục NAT của vault. `npm run with-cred` tìm vault từ worktree hoặc checkout chính. Đọc mục SSH bằng [`docVault()`](../scripts/lib/vault.mjs).

Lệnh chỉ đọc dưới đây đã chạy trên máy vận hành với Python và Paramiko. Chạy PowerShell ở gốc repo. Kết quả là trạng thái và image ID của container. Mật khẩu đi qua stdin giữa hai tiến trình.

```powershell
$OutputEncoding = [System.Text.UTF8Encoding]::new($false)
@'
import { execFileSync, spawnSync } from 'node:child_process';
import { docVault } from './scripts/lib/vault.mjs';

const config = execFileSync('ssh', ['-G', 'ihome-vps'], { encoding: 'utf8' });
const sshField = name => config.match(new RegExp('^' + name + ' (.+)$', 'm'))?.[1].trim();
const section = docVault().split(/^#{1,6}\s+/m).find(s => /^VPS iHomeCRM\s*\(NAT\)/i.test(s));
const entry = section?.split(/\r?\n/).find(s => /SSH\*\*:/.test(s) && /password\s*`/i.test(s));
const endpoint = entry?.match(/SSH\*\*:\s*`([^:` ]+):(\d+)`/i);
const user = entry?.match(/\buser\s*`([^`]+)`/i)?.[1];
const password = entry?.match(/\bpassword\s*`([^`]+)`/i)?.[1];
if (!password || !endpoint || endpoint[1] !== sshField('hostname') ||
    endpoint[2] !== sshField('port') || user !== sshField('user')) {
  throw Error('Kiểm tra lại endpoint của alias ihome-vps và mục NAT trong vault.');
}

const probe = `
import json, sys
from pathlib import Path
import paramiko
host, port, user, password = json.load(sys.stdin)
with paramiko.SSHClient() as ssh:
    ssh.load_host_keys(str(Path.home() / ".ssh" / "known_hosts"))
    ssh.set_missing_host_key_policy(paramiko.RejectPolicy())
    ssh.connect(host, port=port, username=user, password=password, allow_agent=False,
                look_for_keys=False, timeout=15, auth_timeout=15)
    _, stdout, stderr = ssh.exec_command("docker inspect -f '{{.State.Status}} {{.Image}}' ihome-zalo-worker")
    print(stdout.read().decode().strip())
    sys.exit(stdout.channel.recv_exit_status())
`;
const result = spawnSync('python', ['-c', probe], {
  input: JSON.stringify([endpoint[1], Number(endpoint[2]), user, password]),
  stdio: ['pipe', 'inherit', 'inherit'],
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
'@ | npm run --silent with-cred -- node --input-type=module
```

### Phát hành worker

Trên Windows, tạo tar bằng `git archive --format=tar --output=worker.tar <sha> worker`, tải file qua SFTP của cùng phiên SSH (`ssh.open_sftp().put(...)`), rồi đối chiếu SHA-256 trước khi giải nén. Trên Bash có thể truyền tar qua SSH như bên dưới.

```bash
# 1. Trên máy dev: đưa đúng mã của SHA lên VPS
git archive <sha> worker | ssh ihome-vps "mkdir -p /opt/ihome-zalo-worker/source/<sha12> && tar -x -C /opt/ihome-zalo-worker/source/<sha12>"

# 2. Trên VPS (root): dựng image — tải font và so mã băm trong fonts.sha256
/opt/ihome-zalo-worker/source/<sha12>/worker/deploy/zalo-worker.sh build /opt/ihome-zalo-worker/source/<sha12>/worker <sha>

# 3. Lần đầu: /opt/ihome-zalo-worker/worker.env (chmod 600, root) gồm SUPABASE_URL,
#    SUPABASE_SERVICE_ROLE_KEY, ZALO_SESSION_KEY (`openssl rand -hex 32`), WORKER_ORG_IDS (tuỳ chọn)

# 4. VPS có Hermes dùng --native. Chỉ bỏ cờ này trên máy không có kênh native và fleet.
/opt/ihome-zalo-worker/source/<sha12>/worker/deploy/zalo-worker.sh run ihome-zalo-worker:<sha12> --native
docker logs -f ihome-zalo-worker
```

Container chạy user 10002, hệ file chỉ đọc, giới hạn 384 MB RAM và 0,5 CPU, tự khởi động lại
khi lỗi. Mặc định chỉ thư mục `/opt/ihome-zalo-worker/sessions` và tmpfs `/tmp` ghi được;
sessions giữ phiên Zalo đã mã hoá. Lùi bản trên VPS Hermes bằng launcher mới và image cũ với `run ihome-zalo-worker:<sha12 cũ> --native`.

Kênh Hermes cá nhân bật riêng bằng `run <image> --native`. Để chép tin nhắn thoại riêng của chủ, triển khai Edge Function
`zalo-owner-voice` theo `supabase/config.toml`. Đặt cùng một token riêng `HERMES_OWNER_VOICE_TOKEN`
(32 byte ngẫu nhiên dạng hex) ở Edge secrets và `worker.env`. Đặt `HERMES_OWNER_VOICE_MODEL=google/chirp-3` hoặc `elevenlabs/scribe-v2`
trong `worker.env`, rồi chạy launcher. Bỏ biến và chạy lại để tắt. Worker lấy âm thanh tối đa 4 MiB
từ CDN Zalo sau khi xác minh người gửi của profile `owner`. Edge dùng `QUICK_ENTRY_OPENROUTER_KEY`
để chép tiếng Việt. Hermes nhận bản chép trong cuộc trò chuyện riêng và trả lời bằng chữ.

Khi thay worker có bật kênh cá nhân, launcher kiểm cấu hình bằng
chính validator của image đã chọn, dưới UID/GID 10002 và không có network, trước khi
dừng worker cũ. Config/token ở `/opt/ihome-zalo-worker/native-config` được mount chỉ đọc;
`/opt/ihome-zalo-worker/native-state` được mount đọc/ghi. Host và container dùng cùng
đường dẫn canonical để CLI operator giữ đúng marker sở hữu state. Không có `--native`
thì launcher ép `HERMES_ZALO_NATIVE_CONFIG` rỗng, kể cả `worker.env` đang đặt biến này.
Image ID được cố định từ đầu preflight đến lúc chạy; không tự tải một image chưa có local.

Hermes upstream chạy sidecar `--network container:<ID worker>` để tới bridge
`127.0.0.1`; không publish port hay mở listener rộng. Quy trình cấp/rotate/revoke,
restart worker rồi tạo lại sidecar và inspect nằm trong
[runbook native](../infra/hermes-zalo-native/README.md#triển-khai-docker-opt-in).

Trên VPS có `/etc/ihome-hermes-fleet/fleet.json`, cài [bộ canh Hermes](../infra/hermes-fleet/README.md) trước. Launcher từ chối dừng worker nếu thiếu `--native`, timer không chạy hoặc service chưa nạp bước tự nối lại. Ghi lại các sidecar đang chạy trước khi thay. Launcher chờ service nối chúng vào worker mới, trừ lúc chính fleet giữ khóa và tự điều phối. Mã 4 nghĩa là worker đã được thay nhưng chưa xác nhận được Hermes. Kiểm `journalctl -u ihome-hermes-fleet-netwatch.service` thay vì chạy lại cả lượt deploy.

Chờ worker mới giữ lease và cập nhật `heartbeat_at`, kiểm `liet-ke`, đối chiếu số trợ lý, mạng, gateway và Zalo. Nếu còn sót, dùng `fleet.mjs tao-lai-sidecar` với `--chi` cho từng sidecar đó. Xem kế hoạch, chạy lại cùng tham số với `--apply --expect <expectedRevision>` và kiểm `HostConfig.NetworkMode` trỏ đến ID worker mới. Nếu `hermes-dashboard.service` trước đó chạy cùng namespace của `hermes-owner`, đối chiếu namespace với owner mới và chỉ restart dashboard nếu lệch.

`run` và `stop` dùng `docker stop --time -1`; container mới cũng có stop-timeout `-1`.
Lệnh có thể chờ vô hạn khi provider chưa kết thúc, để worker tiếp tục heartbeat trong
lúc drain trước khi nhả lease. Ngắt/lỗi stop không được tiếp tục xóa hoặc chạy bản thay
thế. OOM, mất host, Docker daemon hoặc force-kill vẫn có thể cắt drain: không coi đó là
thu hồi/ghi receipt thành công, không xóa journal hoặc đổi generation để gửi lại.

Mất lease (database không tới được quá 30 giây, hoặc instance khác tiếp quản) thì worker
dừng mọi phiên rồi thoát mã 1, và Docker dựng lại theo `--restart unless-stopped`; bản mới
tự giành lại lease khi database thông. Khi đó drain không còn được chờ vô hạn: quá hạn chót
shutdown 25 giây là process thoát dù provider chưa kết thúc, kể cả đang drain theo lệnh
stop. Đó là cùng loại với force-kill ở trên, journal vẫn giữ `outcome_unknown`. Sidecar
Hermes dùng chung network namespace của container worker nên phải restart sidecar sau
**mỗi** lần worker tự dựng lại như vậy; host production có timer làm việc này, nơi khác
vẫn phải làm theo runbook native.

Từ 22/12/2026 database gọi worker khi có việc thay cho worker hỏi mỗi 2 giây (xem đầu tệp
[`lib/wake-channel.js`](lib/wake-channel.js)). Migration `20261222155125` phải có trên database trước; chưa có thì worker
vẫn chạy và tiếp tục hỏi mỗi 2 giây. Muốn quay về cách cũ mà không dựng lại bản: thêm `ZALO_WORKER_POLL_ONLY=1` vào
`/opt/ihome-zalo-worker/worker.env` rồi chạy lại `zalo-worker.sh run` với đúng image đang dùng (kèm `--native` nếu đang
bật kênh cá nhân), tạo lại sidecar như mọi lần thay container. Nhật ký in `đang nghe database gọi việc` khi nghe được, `mất kênh
gọi việc` hoặc `không kiểm được việc sót` khi phải tạm hỏi mỗi 2 giây.

Chỉ chạy **1 instance** cho mọi nick (lease `zalo_worker_lease`). Đừng bật lại bản trên máy dev.

## Lưu ý

- `zca-js` là API Zalo **không chính thức** → rủi ro khoá nick; dùng tài khoản phụ,
  tránh thao tác bất thường/spam.
- Một số tên hàm/event của zca-js có thể đổi theo phiên bản; chỗ nhạy cảm trong
  `index.js` đã chú thích để chỉnh nếu cần.
- Hợp đồng bảng + kiến trúc đầy đủ: `../docs/zalo/ZALO-WORKER-SETUP.md`.
- OA/ZNS (chính thức, serverless, không VPS) để sau — schema đã chừa sẵn.
