import assert from 'node:assert/strict';
import { test } from 'node:test';
import { reconnect } from './netwatch/reconnect.mjs';

const worker = 'a'.repeat(64), old = 'b'.repeat(64), revision = 'c'.repeat(64);
const started = '2026-12-26T01:02:03.000Z';
const mounts = ' /opt/ihome-zalo-worker/native-config:false /opt/ihome-zalo-worker/native-state:true';
const all = ['hermes-owner', 'hermes-alpha', 'hermes-beta'];

function fixture(stale = all) {
  const f = {
    stale, worker, mounts, names: [...all, 'hermes-x-old-20261226T012345Z', 'hermes-y-da-go-20261226T012345Z'],
    plan: { status: 'ready', expectedRevision: revision, workerId: worker,
      sidecars: stale.map(container => ({ container, running: true, state: 'recreate', violations: [], unpark: false })) },
    result: { runtimeStatus: 'verified', sidecars: stale.map(container => ({ container, currentNetwork: true, running: true })) },
    assistants: all.map(container => ({ container, running: true, currentNetwork: true, gateway: 'running', channel: 'có',
      zalo: 'connected', ...(container === 'hermes-owner' ? {} : { connection: 'test', lastCrmCall: { any: started } }) })),
    writes: [], polls: 0, locked: () => false, wait(ms) { assert.equal(ms, 5000); f.polls++; },
    exec(cmd, args) {
      if (cmd === 'docker') {
        if (args[0] === 'ps') {
          assert.ok(args.includes('label=com.ihomecrm.component=hermes-sidecar'));
          return f.names.join('\n');
        }
        assert.equal(args[0], 'inspect');
        if (args.at(-1) === 'ihome-zalo-worker') return f.worker + ' running zalo-worker' + f.mounts;
        assert.ok(all.includes(args.at(-1)));
        if (args[2] === '{{.State.StartedAt}}') return started;
        return 'container:' + (f.stale.includes(args.at(-1)) ? old : worker);
      }
      assert.equal(cmd, process.execPath);
      if (args[1] === 'liet-ke') return JSON.stringify({ assistants: f.assistants });
      assert.equal(args[1], 'tao-lai-sidecar');
      const targets = stale.flatMap(name => ['--chi', name]);
      if (args.includes('--apply')) {
        f.writes.push(args.slice(4));
        assert.deepEqual(args.slice(4), [...targets, '--apply', '--expect', revision]);
        f.stale = [];
        return JSON.stringify(f.result);
      }
      assert.deepEqual(args.slice(4), targets);
      f.afterPreview?.();
      return JSON.stringify(f.plan);
    },
  };
  return f;
}

test('thay worker, nối cả ba trợ lý, đợi Zalo và CRM, lượt kế tiếp không tạo lại', () => {
  const f = fixture();
  f.assistants[0].zalo = 'connecting';
  f.assistants[2].lastCrmCall.any = '2026-12-25T00:00:00Z';
  f.wait = () => {
    if (++f.polls === 2) f.assistants[0].zalo = 'connected';
    if (f.polls === 3) f.assistants[2].lastCrmCall.any = started;
  };
  assert.equal(reconnect(f), 'reconnected:3');
  assert.equal(f.polls, 3);
  assert.equal(reconnect(f), 'unchanged');
  assert.equal(f.writes.length, 1);
});

test('chỉ nối đúng một trợ lý bị rớt, không đụng bản đã lưu, không cần gọi model', () => {
  const f = fixture(['hermes-beta']);
  assert.equal(reconnect(f), 'reconnected:1');
  assert.equal(f.writes.length, 1);
});

test('tránh tranh khóa của fleet và bỏ qua khi không có trợ lý đang chạy', () => {
  assert.equal(reconnect({ locked: () => true, exec: () => assert.fail() }), 'fleet_busy');
  const f = fixture([]);
  f.names = [];
  assert.equal(reconnect(f), 'unchanged');
});

for (const [reason, change] of [
  ['thiếu kênh native', f => { f.mounts = ''; }],
  ['tên lạ', f => f.names.push('bad;name')],
  ['bị chặn', f => { f.plan.status = 'blocked'; }],
  ['sai mã kế hoạch', f => { f.plan.expectedRevision = 'bad'; }],
  ['sai worker', f => { f.plan.workerId = old; }],
  ['thiếu trợ lý', f => f.plan.sidecars.pop()],
  ['sai trợ lý', f => { f.plan.sidecars[0].container = 'hermes-unknown'; }],
  ['vừa dừng', f => { f.plan.sidecars[0].running = false; }],
  ['tạm nghỉ', f => { f.plan.sidecars[0].unpark = true; }],
  ['lệch cấu hình', f => f.plan.sidecars[1].violations.push('blocked')],
  ['worker đổi lần nữa', f => { f.afterPreview = () => { f.worker = old; }; }],
]) test('không ghi khi ' + reason, () => {
  const f = fixture();
  change(f);
  assert.throws(() => reconnect(f), /worker_|unexpected_reconnect_plan|invalid_sidecar_name/);
  assert.equal(f.writes.length, 0);
});

test('Docker chưa đạt hoặc CRM, Zalo chưa sẵn sàng thì báo lỗi, không dựng lặp', () => {
  const f = fixture();
  f.result.runtimeStatus = 'unverified';
  assert.throws(() => reconnect(f), /reconnect_unverified/);
  assert.equal(f.polls, 0);
  for (const missing of [{ lastCrmCall: null }, { zalo: 'connecting' }, { gateway: 'starting' }, { channel: 'không' }]) {
    const slow = fixture();
    Object.assign(slow.assistants[1], missing);
    assert.throws(() => reconnect(slow), /gateway_or_crm_unverified/);
    assert.equal(slow.polls, 18);
    assert.equal(slow.writes.length, 1);
  }
});
