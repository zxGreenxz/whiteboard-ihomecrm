import test from 'node:test';
import assert from 'node:assert/strict';
import { runCameraAlertsProof } from '../test-network-center-camera-disposable.mjs';

const proof = (linkMutation) => runCameraAlertsProof({ cases: [], linkBell: true, linkMutation });
test('Chuông nội bộ nhận cạnh mất và khôi phục, không gửi ra ngoài', async () => {
  assert.equal((await proof()).passed, true);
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
