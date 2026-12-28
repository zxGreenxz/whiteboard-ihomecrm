import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runCameraAlertsProof } from '../test-network-center-camera-disposable.mjs';

const proof = (linkMutation) => runCameraAlertsProof({ cases: [], linkBell: true, linkMutation });
test('Chuông nội bộ nhận cạnh mất và khôi phục, không gửi ra ngoài', async () => {
  assert.equal((await proof()).passed, true);
});
test('Mẫu trễ chỉ để lại mốc tốt, phải đo lại và kiểm quyền mới reo', async () => {
  const combined = await readFile(new URL('../../supabase/migrations/20261227153010_tin_hieu_tuc_thi_ihome.sql', import.meta.url), 'utf8');
  const patch = combined.split('-- BEGIN camera_late_sample')[1]?.split('-- END camera_late_sample')[0];
  assert.ok(patch && combined.includes('-- END camera_late_sample'));
  const cases = await readFile(new URL('./network-center-link-late-sample.sql', import.meta.url), 'utf8');
  const run = (base) => [base, patch, patch, cases].join('\n');
  assert.equal((await proof(run)).passed, true);
  await assert.rejects(proof(base => run(base.replace('IF NEW.checked_at <= OLD.checked_at', 'IF NEW.checked_at < OLD.checked_at'))),
    /55000|Định nghĩa chuông camera đã thay đổi/);
});
for (const [what, from, to, failure] of [
  ['bỏ phạm vi tòa', 'p_org,p_building)) AS t(u)', 'p_org,NULL)) AS t(u)', /tenant bell scope/],
  ['bỏ chặn lặp', 'IF v_old.down = p_down AND NOT v_old.waiting_for_parent THEN', 'IF false THEN', /no duplicate open/],
  ['bỏ tắt kênh', 'AND m.channel=p_slot', 'AND false', /muted channel/],
  ['mở quyền xem', 'REVOKE ALL ON app_private.network_link_bell_state', 'GRANT SELECT ON app_private.network_link_bell_state TO authenticated; REVOKE INSERT ON app_private.network_link_bell_state', /private link state/],
]) {
  test('Chuông phát hiện khi ' + what, async () => {
    await assert.rejects(proof(sql => sql.replace(from, to)), failure);
  });
}
