// @vitest-environment jsdom
//
// Mở app đi trước hai việc: hỏi công ty + hồ sơ + cờ chủ + quyền, và tải mã của màn đang mở. Các ca dưới giữ hai điều: đi trước
// không sinh lệnh thừa, và cửa quyền vẫn đợi máy chủ như cũ.
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { Suspense, type ReactNode } from 'react';
import { MemoryRouter, Navigate, Route, createRoutesFromElements } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({
  user: 'u1' as string | null,
  calls: [] as string[],
  fail: new Set<string>(),
  remembered: 'org-a',
  server: 'org-a',
  permissions: { __superadmin: true } as Record<string, unknown>,
}));
vi.mock('@/integrations/supabase/client', () => {
  const session = () => db.user ? { user: { id: db.user }, access_token: `h.${btoa(JSON.stringify({ sub: db.user }))}.s` } : null;
  const answer = (key: string, data: unknown) => {
    const result = (async () => {
      db.calls.push(key);
      if (db.fail.has(key.split(' ')[0])) throw new Error('mất mạng');
      return { data, error: null };
    })();
    result.catch(() => undefined);
    const chain = Object.assign(result, { setHeader: () => chain, throwOnError: () => chain });
    return chain;
  };
  return { supabase: {
    auth: {
      getSession: async () => ({ data: { session: session() }, error: null }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => undefined } } }),
    },
    rpc: (name: string, args?: { p_org?: string }) => answer(args?.p_org ? `${name} ${args.p_org}` : name,
      name === 'list_my_copilot_organizations_v1' ? { user_id: db.user, is_super: false, organizations: [{ id: 'org-a', name: 'A' }, { id: 'org-b', name: 'B' }] }
        : name === 'get_my_permissions_v2' ? db.permissions : name === 'is_company_owner_self_v1' ? true : null),
    from: () => ({ select: () => ({ eq: () => ({ single: () => answer('profiles', { id: db.user, ui_preferences: { selectedOrganizationId: db.server } }) }) }) }),
  } };
});

const { OrganizationProvider } = await import('@/contexts/OrganizationContext');
const { RequirePermission } = await import('@/components/auth/RequirePermission');
const { queryClient } = await import('@/app/providers/QueryProvider');
const { openingDirectory, openingProfile } = await import('@/lib/openingReads');
const { lazyPhonePage, lazyWithRetry } = await import('@/lib/lazyWithRetry');
const { CODE_ONLY } = await import('@/lib/prefetchIntent');
const { navigationGroups } = await import('@/components/layout/Sidebar');
const { appRoutes } = await import('@/app/routes');
const { pagePreloads, preloadPageAt, startOpeningReads } = await import('../opening');

const OPENING = ['get_my_permissions_v2 org-a', 'is_company_owner_self_v1', 'list_my_copilot_organizations_v1', 'profiles'];
const openApp = () => render(
  <QueryClientProvider client={queryClient}><OrganizationProvider><MemoryRouter>
    <RequirePermission module="invoices"><h1>Hoá đơn</h1></RequirePermission>
  </MemoryRouter></OrganizationProvider></QueryClientProvider>,
);

beforeEach(() => {
  Object.assign(db, { user: `u${Math.random()}`, calls: [], fail: new Set(), remembered: 'org-a', server: 'org-a', permissions: { __superadmin: true } });
  localStorage.clear();
  localStorage.setItem(`ihomecrm.selectedOrganizationId:${db.user}`, JSON.stringify({ id: db.remembered, pending: false }));
  openingDirectory.forget(); openingProfile.forget(); queryClient.clear();
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe('hỏi sớm công ty, hồ sơ, cờ chủ và quyền', () => {
  it('gửi bốn lệnh cùng lúc và màn mở ra không hỏi lại lệnh nào', async () => {
    await startOpeningReads();
    await waitFor(() => expect([...db.calls].sort()).toEqual(OPENING));
    openApp();
    expect(await screen.findByText('Hoá đơn')).toBeTruthy();
    expect([...db.calls].sort()).toEqual(OPENING);
  });

  it('chưa đăng nhập thì không hỏi gì', async () => {
    db.user = null;
    await startOpeningReads();
    expect(db.calls).toEqual([]);
  });

  it('máy chưa nhớ công ty nào thì không đoán: chưa hỏi quyền', async () => {
    localStorage.clear();
    await startOpeningReads();
    await waitFor(() => expect([...db.calls].sort()).toEqual(['is_company_owner_self_v1', 'list_my_copilot_organizations_v1', 'profiles']));
  });

  it('công ty máy nhớ khác công ty máy chủ chọn: dùng quyền của công ty máy chủ chọn', async () => {
    db.server = 'org-b';
    await startOpeningReads();
    openApp();
    await screen.findByText('Hoá đơn');
    expect(db.calls).toContain('get_my_permissions_v2 org-b');
    expect(JSON.parse(localStorage.getItem(`ihomecrm.selectedOrganizationId:${db.user}`)!).id).toBe('org-b');
  });

  it('quyền vừa bị thu hồi thì vẫn bị chặn: câu hỏi sớm đọc máy chủ, không đọc bản cũ trong máy', async () => {
    db.permissions = {};
    await startOpeningReads();
    openApp();
    await waitFor(() => expect(db.calls).toContain('profiles'));
    await waitFor(() => expect(document.querySelectorAll('[class*="animate-pulse"]').length).toBe(0));
    expect(screen.queryByText('Hoá đơn')).toBeNull();
  });

  it('lệnh sớm hỏng thì màn tự hỏi lại', async () => {
    db.fail = new Set(['list_my_copilot_organizations_v1', 'profiles']);
    await startOpeningReads();
    await waitFor(() => expect(db.calls).toHaveLength(4));
    db.fail.clear();
    openApp();
    expect(await screen.findByText('Hoá đơn')).toBeTruthy();
  });
});

describe('tải trước mã của màn đang mở', () => {
  const page = (load: () => void) => lazyWithRetry(async () => { load(); return { default: ({ children }: { children?: ReactNode }) => <p>trang{children}</p> }; });

  it('đi xuyên qua các cửa và Suspense, bỏ qua thứ không nạp lười', () => {
    const load = vi.fn(); const Page = page(load); const Guard = page(load);
    const element = <Guard><RequirePermission module="invoices"><Suspense fallback={null}><Page /></Suspense><span /></RequirePermission></Guard>;
    expect(pagePreloads(element)).toHaveLength(2);
    expect(pagePreloads(<Navigate to="/" />)).toHaveLength(0);
  });

  it('chọn đúng màn theo đường dẫn, không tải màn khác', async () => {
    const list = vi.fn(); const detail = vi.fn(); const List = page(list); const Detail = page(detail);
    const routes = <><Route path="/invoices" element={<List />} /><Route path="/invoices/:id" element={<Detail />} /></>;
    await preloadPageAt('/invoices/123', routes);
    expect(detail).toHaveBeenCalledTimes(1);
    expect(list).not.toHaveBeenCalled();
  });

  it('màn có bản điện thoại riêng: đợi cả bản đó, hỏng thì báo hỏng và lần sau tải lại đúng phần hỏng', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }));
    const desktop = vi.fn();
    const phone = vi.fn().mockRejectedValueOnce(new Error('mất mạng')).mockRejectedValueOnce(new Error('mất mạng')).mockResolvedValue({ default: () => <p>bản điện thoại</p> });
    const Page = lazyWithRetry(async () => { desktop(); lazyPhonePage(phone); return { default: () => <p>trang</p> }; });
    const routes = <Route path="/sale-phong" element={<Page />} />;
    await expect(preloadPageAt('/sale-phong', routes)).rejects.toThrow('mất mạng');
    await preloadPageAt('/sale-phong', routes);
    expect(phone).toHaveBeenCalledTimes(3);
    expect(desktop).toHaveBeenCalledTimes(1);
    vi.unstubAllGlobals();
  });

  it('màn được tải sẵn từ menu: có trong menu trái và dò ra mã trong cây route', () => {
    const menu = JSON.stringify(navigationGroups);
    const coMa = createRoutesFromElements(appRoutes).filter((route) => pagePreloads(route.element).length > 0).map((route) => route.path);
    for (const href of CODE_ONLY) {
      expect(menu).toContain(`"href":"${href}"`);
      expect(coMa).toContain(href);
    }
  });

  it('mọi route có màn (không phải chuyển hướng) đều tải trước được, trừ ba màn nằm sẵn trong gói đầu', () => {
    const khongTai = createRoutesFromElements(appRoutes).filter((route) => {
      const doc = JSON.stringify(route.element, (key, value) => (key === 'type' && typeof value === 'function' ? value.name : key.startsWith('_') ? undefined : value)) ?? '';
      return !/Navigate|Redirect/.test(doc) && pagePreloads(route.element).length === 0;
    }).map((route) => route.path);
    expect(khongTai).toEqual(['/vs', '/login', '*']);
  });
});
