// @vitest-environment jsdom
//
// Người vừa là siêu quản trị vừa là chủ công ty có hai cờ về không cùng lúc. Khoá truy vấn của Hôm nay phụ thuộc cờ chủ, nên
// mở màn khi mới biết cờ siêu quản trị là tải trọn một lượt rồi tải lại lượt nữa (đo 23/12/2026: 21 lệnh thay vì 18).
import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const unknown = { data: undefined as boolean | undefined, isLoading: true, isError: false, refetch: vi.fn() };
const flags = vi.hoisted(() => ({ owner: {} as Record<string, unknown>, admin: {} as Record<string, unknown> }));
vi.mock('@/hooks/useIsCompanyOwner', () => ({ useIsCompanyOwner: () => flags.owner }));
vi.mock('@/hooks/useIsAdmin', () => ({ useIsSuperAdmin: () => flags.admin }));
const { useStaffViewer } = await import('../useStaffViewer');

const known = (data: boolean) => ({ ...unknown, data, isLoading: false });
const viewer = () => { const { canView, isOwner, isLoading, isError } = renderHook(() => useStaffViewer()).result.current; return { canView, isOwner, isLoading, isError }; };
beforeEach(() => { flags.owner = unknown; flags.admin = unknown; });

describe('useStaffViewer', () => {
  it('mới biết cờ siêu quản trị thì chưa mở: chờ cờ chủ công ty', () => {
    flags.admin = known(true);
    expect(viewer()).toEqual({ canView: false, isOwner: false, isLoading: true, isError: false });
    flags.owner = known(true);
    expect(viewer()).toEqual({ canView: true, isOwner: true, isLoading: false, isError: false });
  });

  it('biết là chủ công ty thì mở ngay, không chờ cờ siêu quản trị', () => {
    flags.owner = known(true);
    expect(viewer()).toEqual({ canView: true, isOwner: true, isLoading: false, isError: false });
  });

  it('siêu quản trị vẫn vào được khi cờ chủ công ty là không, hoặc hỏi không được', () => {
    flags.admin = known(true); flags.owner = known(false);
    expect(viewer()).toEqual({ canView: true, isOwner: false, isLoading: false, isError: false });
    flags.owner = { ...unknown, isLoading: false, isError: true };
    expect(viewer()).toEqual({ canView: true, isOwner: false, isLoading: false, isError: false });
  });

  it('nhân viên thường không vào được', () => {
    flags.owner = known(false); flags.admin = known(false);
    expect(viewer()).toEqual({ canView: false, isOwner: false, isLoading: false, isError: false });
  });
});
