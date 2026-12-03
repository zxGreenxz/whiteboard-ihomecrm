import assert from 'node:assert/strict';
import { test } from 'node:test';
import { publicBuildNumber, releaseRequested } from './release-request.mjs';

test('chỉ phát khi tiêu đề commit hoặc tiêu đề PR merge yêu cầu', () => {
  for (const title of [
    'upload testflight', 'Upload TestFlight (#42)', 'feat: sửa màn hình [upload testflight]',
    'Merge pull request #42 from repo/fix\n\nupload testflight\n\nNội dung PR.',
  ]) assert.equal(releaseRequested(title), true, title);
  for (const ordinary of [
    'docs: cách dùng\n\nVí dụ [upload testflight]', 'Revert "fix [upload testflight]"',
    'Merge pull request #42 from repo/fix\n\nSửa lỗi\n\n[upload testflight]', 'chưa upload testflight',
  ]) assert.equal(releaseRequested(ordinary), false, ordinary);
});

test('số build tăng qua từng lần CI, giữ nguyên khi chạy lại', () => {
  assert.equal(publicBuildNumber(1), '3.0.1');
  assert.equal(publicBuildNumber(3067), '3.30.67');
  assert.equal(publicBuildNumber(9999), '3.99.99');
  assert.equal(publicBuildNumber(10000), '4.0.0');
  assert.throws(() => publicBuildNumber(0));
});
