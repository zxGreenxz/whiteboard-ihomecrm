import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const config = JSON.parse(readFileSync(new URL('./config.json', import.meta.url), 'utf8'));
const [route] = config.routes;
const target = (path) => {
  const match = new RegExp(route.src).exec(path);
  return match && route.headers.Location.replace('$1', () => match[1]);
};

test('giữ nguyên đường dẫn của QR và các link đã chia sẻ', () => {
  for (const path of ['/', '/c/AbC123', '/r/dsphongtrong', '/qt/token-1', '/phongtrong', '/apixyz']) {
    assert.equal(target(path), `https://chillhome.io.vn${path}`);
  }
});

test('không chuyển API và không đưa sang tên miền khác', () => {
  assert.equal(target('/api'), null);
  assert.equal(target('/api/salary-v5-cron'), null);
  assert.equal(new URL(target('//evil.example/c/1')).host, 'chillhome.io.vn');
});

test('chỉ áp cho địa chỉ cũ, tạm thời, không kèm lịch', () => {
  assert.deepEqual(route.has, [{ type: 'host', value: 'ptcrm.vercel.app' }]);
  assert.equal(route.status, 307);
  assert.equal(route.headers['Cache-Control'], 'no-store');
  assert.equal(config.routes.length, 1);
  assert.equal(config.crons, undefined);
});
