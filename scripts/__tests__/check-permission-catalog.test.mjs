import { join } from 'node:path';
import { expect, it } from 'vitest';

import { KHOA_CUA_TRANG_DA_GO, permissionLoaderPath, soKhoaQuyen } from '../lib/permission-catalog-loader.mjs';

it('keeps the permission catalog loader in the current worktree', () => {
  const repoRoot = 'C:\\worktrees\\copilot-golden-integrated';
  expect(
    permissionLoaderPath(repoRoot),
  ).toBe(join(repoRoot, '.tmp-permission-catalog', '__perm-keys.mts'));
});

it('khoá của trang đã gỡ chỉ được bỏ qua khi khai đích danh; khoá thiếu nhãn khác vẫn báo', () => {
  const daGo = { 'leads.view': 'trang đã gỡ' };
  expect(soKhoaQuyen(['deposits.view', 'leads.view', 'leads.moi'], ['deposits.view', 'rooms.view'], daGo)).toEqual({
    thieuNhan: ['leads.moi'], nhanMoCoi: ['rooms.view'], daGoConTrongDb: ['leads.view'], daGoMaConNhan: [], khaiThua: [],
  });
});

it('khai đã gỡ mà nhãn vẫn còn thì báo mâu thuẫn; DB không còn khoá thì nhắc xoá dòng khai', () => {
  const daGo = { 'leads.view': 'trang đã gỡ', 'leads.edit': 'trang đã gỡ' };
  const kq = soKhoaQuyen(['leads.view'], ['leads.view'], daGo);
  expect(kq.daGoMaConNhan).toEqual(['leads.view']);
  expect(kq.khaiThua).toEqual(['leads.edit']);
});

it('chỉ khai sáu khoá của trang Khách hẹn, khoá nào cũng có lý do', () => {
  expect(Object.keys(KHOA_CUA_TRANG_DA_GO).sort()).toEqual([
    'leads.convert', 'leads.create', 'leads.delete', 'leads.edit', 'leads.export', 'leads.view',
  ]);
  for (const lyDo of Object.values(KHOA_CUA_TRANG_DA_GO)) expect(lyDo).toMatch(/gỡ khỏi web/);
});
