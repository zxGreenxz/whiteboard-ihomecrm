---
status: current
last_verified_commit: e456604f
source_paths:
  - .github/workflows/ci-gates.yml
  - .github/workflows/cloudflare-web.yml
  - .github/workflows/supabase-migrate.yml
  - .github/workflows/network-center-validation.yml
  - scripts/promote-to-production.mjs
  - scripts/release-verify.mjs
  - scripts/check-production-promotion.mjs
  - scripts/kiem-nhanh-truoc-push.mjs
  - scripts/apply-reviewed-migration.mjs
  - scripts/deploy-edge-fn.mjs
  - scripts/check-external-controls.mjs
  - contracts/surfaces/edge-function-surface.json
  - infra/web-cloudflare/schedules.mjs
risk: infrastructure
---

# Phát hành nền tảng

[Project Contract §3–§5](../engineering/PROJECT_CONTRACT.md) sở hữu điều kiện review, credential,
backup và quyền phát hành. Trang này chỉ chỉ ra đường chạy và nguồn kiểm chứng.

## 1. Bốn đường lên production

| Phần thay đổi | Đường phát hành | Bằng chứng |
|---|---|---|
| Web | Push `main` → CI/Preview → `promote:production` → nhánh `production` → Cloudflare Workers | CI đúng SHA, `release:verify` đọc đúng build SHA trên website |
| Schema | `migrate:forward` qua lane đã review | Backup/receipt, provenance và catalog trước/sau |
| Edge Function | Deploy riêng từng function trong phạm vi | Project ref, revision/digest và kiểm caller/auth |
| Worker/VPS | Rollout theo subsystem | Manifest, preflight, verifier và rollback tương ứng |

Push `main` không tự apply schema, deploy Edge hoặc rollout worker.

## 2. Web và kiểm chứng phát hành

Sau khi commit lên `main`:

```bash
npm run ci:wait -- --sha <sha>
npm run promote:production -- --sha <sha>
npm run promote:production -- --sha <sha> --apply
```

Các lệnh tự lấy phiên GitHub qua `with-cred`. Promote không có `--apply` chỉ kiểm điều kiện; có `--apply`
thì kiểm lại, fast-forward `production` rồi chờ website phục vụ đúng commit.
Script kiểm kết quả từng bước CI, kể cả lỗi bị `continue-on-error` che.
`--wait-seconds` chỉ chờ bằng chứng chưa hoàn tất; lỗi thật hoặc không đọc được API vẫn chặn.

Không push trực tiếp `production` để bỏ qua script: check `ihomecrm-main-verified` chưa gồm workflow ngoài
CI Gates, chỉ lệnh promote đòi đủ. Job `production-promotion` xác minh sau push trên nhánh `production`.
Chạy CI thủ công trên `main` không chạy job này, tránh việc CI tự chờ chính nó.

[cloudflare-web.yml](../../.github/workflows/cloudflare-web.yml) kiểm lại điều kiện promote, dựng web và tài liệu,
đưa lên Worker rồi chạy `release:verify`. CI xanh chưa chứng minh website đã đổi; kiểm lại bằng
`npm run release:verify -- --sha <sha>`. Worker, tên miền, lịch và cách khôi phục ở
[CLOUDFLARE_WEB.md](../engineering/CLOUDFLARE_WEB.md). Với Worker, `npm run check:external-controls` chỉ kiểm một phiên
bản nhận toàn bộ lưu lượng và đủ tên khoá (ở máy cần `IHOME_CF_PROFILE=ihomecrm-web`); tên miền và lịch phải kiểm tay.

## 3. CI và kiểm tra tại máy

[ci-gates.yml](../../.github/workflows/ci-gates.yml) khai job và điều kiện chạy;
[test-matrix.json](../../tooling/test-matrix.json) quy định test thuộc runner/job nào.

- `preflight` lập kế hoạch theo file đổi, chỉ job có trong kế hoạch mới chạy. PR so với nhánh đích;
  `main` so với `production`, nên một lượt `main` phủ cả dải sẽ phát hành.
- Gate cần credential production chỉ chạy trên `main`, lượt PR ghi «CHƯA KIỂM — chờ main».
  Job bị bỏ qua không phải bằng chứng đã kiểm database.
- `main` chỉ dùng lại kết quả tĩnh của lượt PR khi trùng SHA trong 24 giờ; merge commit có SHA mới nên chạy đủ.
- Spec trình duyệt cần môi trường TEST chạy ở máy, để lại biên nhận trong `docs/generated/e2e-fleet-evidence/`.
  Biên nhận chỉ đúng với nguyên cây mã đã chạy, nên chạy ở bước cuối, khi nhánh đã gộp `origin/main`.
- Network Center, Hermes, APK và vài phần khác có workflow riêng; promote đòi kết quả của chúng khi dải phát hành
  đụng tới. Chọn runner và môi trường theo manifest, không chạy lại suite bằng runner khác.

Trước push, stage đúng file source/test của thay đổi rồi chạy `npm run gate:truoc-push`
theo Contract §10. Lệnh sinh artifact theo allowlist; kiểm diff staged trước commit.
Không sửa tay số liệu trong `docs/generated/`; sửa nguồn rồi chạy generator và renderer.
Gộp artifact đúng với commit chức năng để tránh thêm một vòng CI chỉ sửa số.

## 4. Schema, Edge và worker

Schema dùng `npm run migrate:forward -- <file.sql>` để dry-run; thêm `--apply` khi đủ điều kiện.
Lane mặc định tạo và xác minh backup/receipt. Đường bỏ backup yêu cầu token lúc chạy theo
Contract §4; không coi PAT là quyền bỏ lane. CI validation không auto-apply migration.

Edge không gắn với push Git. Tra [README functions](../../supabase/functions/README.md)
và [manifest Edge](../../contracts/surfaces/edge-function-surface.json) để phân biệt source,
deployment và caller. Manifest được cập nhật bởi `surface:edge`, gồm cả bước trong gate trước push;
`gate:edge-surface` đối chiếu với catalog live. Không suy trạng thái deploy từ số thư mục.
Function tắt gateway JWT phải xác thực caller trong thân function.

Worker và scheduler theo [Network Center](../../infra/network-center-worker/README.md).
Lịch lương là Cloudflare Cron Trigger khai ở [schedules.mjs](../../infra/web-cloudflare/schedules.mjs); pg_cron và scheduler VPS có trạng thái riêng.
Chỉ thay hoặc xác nhận scheduler khi đã kiểm đúng hệ thống đích; rollback web không rollback database.
