// Bản chỉ chuyển hướng cho ptcrm.vercel.app: giữ QR hợp đồng đã in còn dùng được.
// Tải lên dự án Vercel `ihomecrm`; bản CRM cũ vẫn lưu ở đó để khôi phục, không xóa.
// Không có mã CRM, API hay lịch. Mặc định chỉ đóng gói; `--apply` mới tải lên production.
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
if (args.some((arg) => arg !== '--apply')) throw new Error('Chỉ nhận tham số --apply');

const dir = mkdtempSync(join(tmpdir(), 'ptcrm-redirect-'));
const output = join(dir, '.vercel', 'output');
mkdirSync(join(output, 'static'), { recursive: true });
copyFileSync(fileURLToPath(new URL('./config.json', import.meta.url)), join(output, 'config.json'));
console.log(`Đã đóng gói: ${output}`);

if (!args.includes('--apply')) {
  console.log('Chưa tải lên. Thêm --apply để thay bản đang phục vụ của dự án Vercel cũ.');
} else {
  if (!process.env.VERCEL_TOKEN) throw new Error('Thiếu VERCEL_TOKEN; chạy qua npm run with-cred');
  const result = spawnSync('vercel deploy --prebuilt --prod --yes', {
    cwd: dir,
    shell: true,
    stdio: 'inherit',
    env: {
      ...process.env,
      VERCEL_ORG_ID: 'team_rfDwE6oRfBzQxMX9Wi2g1JAY',
      VERCEL_PROJECT_ID: 'prj_bepNXTay1wsEg7yberZqVY4iyaNk',
    },
  });
  process.exitCode = result.status ?? 1;
}
