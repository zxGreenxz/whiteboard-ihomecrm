#!/usr/bin/env node
// Gate hằng ngày: việc định kỳ trong database còn chạy và hàng đợi báo đẩy còn được dọn.
//
// pg_cron và pg_net chạy bên trong database. Khi chúng đứng thì không màn hình nào báo lỗi: cảnh báo mất kết nối Zalo, nhắc việc và
// phiếu định kỳ chỉ lặng lẽ không tới. Đo production 22/12/2026: 17 việc, 7 ngày chỉ có vài lượt hỏng lẻ «job startup timeout».
//
//   node scripts/check-cron-health.mjs
//
// Chỉ đọc. In tên việc và số lượt, không in nội dung lỗi vì log CI công khai.
// Thoát 0 khi ổn, 1 khi có việc đứng, 3 khi không hỏi được.

import { fileURLToPath } from 'node:url';

import { readPat, readProjectRef } from './capture-production-catalog.mjs';

/** Thiếu hoặc bị tắt thì cảnh báo và nhắc việc ngừng tới mà không việc nào khác báo. */
export const VIEC_BAT_BUOC = ['lifecycle-reminders-15m', 'zalo-canh-gac-5m'];
/** Dọn hàng đợi 15 phút một lần; quá bốn lượt là đứng. */
export const PHUT_TOI_DA = 60;

/** Lịch cron chạy ít nhất mỗi ngày: hai ô ngày và ô tháng đều để `*`. Dạng «30 seconds» cũng tính. */
export function chayMoiNgay(lich) {
  const o = lich.trim().split(/\s+/);
  return o.length !== 5 || o.slice(2).every((x) => x === '*');
}

/** `viec`: [{ ten, lich, so_lan, dat_26h, hong_3_cuoi }]; `phut`: số phút từ lượt dọn hàng đợi đạt gần nhất, null khi chưa có. */
export function danhGia({ viec, phut }) {
  const van = VIEC_BAT_BUOC.filter((ten) => !viec.some((v) => v.ten === ten)).map((ten) => `${ten}: không có trong lịch hoặc đã bị tắt.`);
  const ghiChu = [];
  for (const v of viec) {
    if (v.so_lan === 0) {
      (VIEC_BAT_BUOC.includes(v.ten) ? van : ghiChu).push(`${v.ten}: chưa có lượt nào trong 4 ngày (lịch ${v.lich}).`);
    } else if (v.dat_26h === 0 && chayMoiNgay(v.lich)) {
      van.push(`${v.ten}: không lượt nào đạt trong 26 giờ (lịch ${v.lich}).`);
    } else if (v.hong_3_cuoi === 3) {
      van.push(`${v.ten}: ba lượt gần nhất đều hỏng.`);
    }
  }
  if (phut === null || phut > PHUT_TOI_DA) {
    van.push(`Hàng đợi báo đẩy: ${phut === null ? 'chưa có lượt dọn nào đạt' : `lượt dọn đạt gần nhất đã ${phut} phút`} (tối đa ${PHUT_TOI_DA}).`);
  }
  return { van, ghiChu };
}

const SQL = `
WITH lan AS (
  SELECT d.jobid, d.status, d.start_time, row_number() OVER (PARTITION BY d.jobid ORDER BY d.start_time DESC) AS thu_tu
    FROM cron.job_run_details d
   WHERE d.start_time > now() - interval '4 days' AND d.status IN ('succeeded', 'failed')
), viec AS (
  SELECT j.jobname AS ten, j.schedule AS lich, count(l.jobid)::int AS so_lan,
         count(*) FILTER (WHERE l.status = 'succeeded' AND l.start_time > now() - interval '26 hours')::int AS dat_26h,
         count(*) FILTER (WHERE l.thu_tu <= 3 AND l.status = 'failed')::int AS hong_3_cuoi
    FROM cron.job j LEFT JOIN lan l ON l.jobid = j.jobid
   WHERE j.active GROUP BY j.jobid, j.jobname, j.schedule
)
SELECT (SELECT json_agg(v ORDER BY v.ten) FROM viec v) AS viec,
       (SELECT floor(extract(epoch FROM now() - max(r.finished_at)) / 60)::int
          FROM app_private.notification_drain_runs r WHERE r.status = 'OK') AS phut
`;

async function main() {
  const pat = readPat();
  if (!pat) {
    console.error('❌ KHÔNG HỎI ĐƯỢC: thiếu SUPABASE_PAT. Đây không phải kết quả đạt.');
    process.exit(3);
  }
  let dong;
  try {
    const res = await fetch(`https://api.supabase.com/v1/projects/${readProjectRef()}/database/query`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${pat}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: SQL }),
      signal: AbortSignal.timeout(60_000),
    });
    if (!res.ok) throw new Error(`Management API ${res.status}`);
    [dong] = await res.json();
    if (!Array.isArray(dong?.viec) || dong.viec.length === 0) throw new Error('không thấy việc định kỳ nào');
  } catch (error) {
    console.error(`❌ KHÔNG HỎI ĐƯỢC: ${error.message}`);
    process.exit(3);
  }

  const { van, ghiChu } = danhGia(dong);
  for (const x of ghiChu) console.log(`ℹ ${x}`);
  if (van.length > 0) {
    console.error(`❌ ${van.length} việc định kỳ có vấn đề:`);
    for (const x of van) console.error(`  - ${x}`);
    process.exitCode = 1;
    return;
  }
  console.log(`✅ ${dong.viec.length} việc định kỳ đều chạy; hàng đợi báo đẩy dọn cách đây ${dong.phut} phút.`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
