// @vitest-environment jsdom
// Menu trái thật + tấm «Sắp xếp menu» thật; chỉ giả quyền, tài khoản và lệnh ghi.
import { act, cleanup, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useState } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PermissionsMap } from '@/hooks/useMyPermissions';
import { readWorkAI } from '@/lib/workAI';

const io = vi.hoisted(() => ({ perms: undefined as unknown, superAdmin: false, owner: false, multi: false, org: 'test-org' }));
vi.mock('@/hooks/useMyPermissions', () => ({ useMyPermissions: () => ({ data: io.perms, isLoading: false }) }));
vi.mock('@/hooks/useIsAdmin', () => ({
  useIsSuperAdmin: () => ({ data: io.superAdmin, isLoading: false, isPending: false, isError: false }),
}));
vi.mock('@/hooks/useIsCompanyOwner', () => ({ useIsCompanyOwner: () => ({ data: io.owner, isSuccess: true }) }));
vi.mock('@/contexts/OrganizationContext', () => ({
  useOrganization: () => ({ selectedOrganizationId: io.org, isMultiOrg: io.multi, isLoading: false, isError: false }),
}));
vi.mock('@/lib/workAI', () => ({ readWorkAI: vi.fn() }));
vi.mock('@/hooks/useAuth', () => ({
  useAuth: () => ({ data: { id: 'u1', email: 'a@b.c' } }),
  useLogout: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock('@/hooks/useProfile', () => ({ useProfile: () => ({ data: { full_name: 'Nguyễn Văn A' } }) }));

import Sidebar, { navigationGroups } from '../Sidebar';
import { parseSavedMenu } from '../sidebarMenuLayout';
import type { SidebarMenuPreference } from '../useSidebarMenu';

const MANAGER: PermissionsMap = {
  buildings: { view: true },
  rooms: { view: true },
  deposits: { view: true },
  contracts: { view: true },
  customers: { view: true },
  cashbooks: { view: true },
  notifications: { view: true },
};

const save = vi.fn<(value: Record<string, unknown> | null) => Promise<void>>();

/** Giữ giá trị đã lưu như máy chủ, để «tải lại trang» là mount lại từ giá trị đó. */
let stored: unknown;
const Host = ({ menu }: { menu?: Partial<SidebarMenuPreference> }) => {
  const [raw, setRaw] = useState(stored);
  return (
    <Sidebar
      menu={{
        saved: parseSavedMenu(raw),
        waiting: false,
        canEdit: true,
        readFailed: false,
        retryRead: vi.fn(),
        saving: false,
        waitingForNetwork: false,
        save: async (value) => {
          await save(value);
          stored = JSON.parse(JSON.stringify(value));
          setRaw(stored);
        },
        ...menu,
      }}
    />
  );
};
const client = new QueryClient({ defaultOptions: { queries: { retry: false, enabled: false } } });
const tree = (menu?: Partial<SidebarMenuPreference>, path = '/customers') => (
  <QueryClientProvider client={client}>
    <MemoryRouter initialEntries={[path]}><Host menu={menu} /></MemoryRouter>
  </QueryClientProvider>
);
const mount = (menu?: Partial<SidebarMenuPreference>, path?: string) => render(tree(menu, path));
const nav = () => screen.getByRole('navigation', { hidden: true });
const menuText = () => [...nav().querySelectorAll('p, a, button')].map((node) => node.textContent?.trim()).filter(Boolean);
const openEditor = async () => {
  fireEvent.click(screen.getByRole('button', { name: 'Sắp xếp menu' }));
  return screen.findByRole('dialog', { name: 'Sắp xếp menu' });
};
// Tấm có hơn 40 hàng, mỗi hàng hai nút: tìm theo vai trò phải tính tên của tất cả, rất chậm.
const grip = (title: string) => screen.getByLabelText(`Đổi chỗ ${title}`);
const rowKeys = () => [...document.querySelectorAll('[data-menu-row]')].map((node) => node.getAttribute('data-menu-row'));
const pick = async (title: string, item: string) => {
  fireEvent.keyDown(screen.getByLabelText(`Tuỳ chọn cho ${title}`), { key: 'Enter' });
  fireEvent.click(await screen.findByRole('menuitem', { name: item }));
};

// Khỏi tính getComputedStyle cho cả cây ở mỗi lần tìm theo vai trò: jsdom làm việc này rất chậm.
configure({ defaultHidden: true });
// Vẽ cả menu lẫn tấm nhiều lần trong một ca: máy đang chạy nhiều việc thì quá 5 giây mặc định.
vi.setConfig({ testTimeout: 20_000 });
// Tấm nạp lười: lần nạp đầu trên máy bận lâu hơn mức chờ của findBy*, nạp sẵn ở đây.
beforeAll(async () => { await import('../SidebarMenuEditor'); }, 60_000);
beforeEach(() => {
  client.clear();
  stored = undefined;
  io.perms = MANAGER;
  io.superAdmin = false;
  io.owner = false;
  io.org = 'test-org';
  io.multi = false;
  vi.mocked(readWorkAI).mockReset();
  save.mockReset().mockResolvedValue(undefined);
});
afterEach(cleanup);

describe('liên kết điều hướng', () => {
  it('nhân viên vào được kho riêng, vẫn không thấy quyết toán của chủ công ty', () => {
    mount();
    expect(within(nav()).getByText('Lưu trữ của tôi').closest('a')?.getAttribute('href')).toBe('/luu-tru');
    expect(menuText()).not.toContain('Quyết toán vận hành');
  });

  it('mỗi mục chỉ có một điểm dừng Tab và lương nhân viên vẫn mở ở tab mới', () => {
    io.perms = { salary: { view: true } };
    const view = mount(undefined, '/finance/salary');
    const salary = nav().querySelector<HTMLAnchorElement>('a[href="/finance/my-salary"]');
    expect(salary?.target).toBe('_blank');
    expect(salary?.rel).toBe('noopener noreferrer');
    expect(nav().querySelector('a[href="/finance/salary"]')).toBeNull();
    for (const link of nav().querySelectorAll<HTMLAnchorElement>('a[href]')) {
      expect(link.tabIndex).toBe(0);
      expect(link.querySelector('button,a,input,[tabindex]')).toBeNull();
    }
    io.perms = { salary: { view: true, lock: true } };
    view.rerender(tree());
    expect(nav().querySelector('a[href="/finance/my-salary"]')).toBeNull();
    expect(nav().querySelector<HTMLAnchorElement>('a[href="/finance/salary"]')?.target).toBe('');
  });
});

describe('Cài đặt hệ thống', () => {
  it('tìm không dấu chỉ trả mục được xem, không nhầm AI với vai trò', () => {
    io.perms = { users: { view: true } };
    mount();
    fireEvent.click(screen.getByRole('button', { name: 'Tìm cài đặt' }));
    const input = screen.getByRole('searchbox');
    const search = (value: string) => fireEvent.change(input, { target: { value } });
    search('nguoi dung');
    expect(menuText()).toContain('Mẫu vai trò');
    search('ai');
    expect(menuText()).not.toContain('Mẫu vai trò');
    expect(menuText()).toContain('Kết nối Hermes');
    search('nguon ai');
    expect(menuText()).toContain('Không tìm thấy cài đặt');
    search('nhan vien');
    expect(menuText()).toContain('Thành viên');
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.queryByRole('searchbox')).toBeNull();
  });

  it.each(['nhân viên', 'lỗi đọc quyền'])('chỉ còn một công ty đang hoạt động, cờ chủ nơi khác không đủ khi %s', async reason => {
    io.owner = true;
    if (reason === 'nhân viên') vi.mocked(readWorkAI).mockResolvedValueOnce({ owner: false });
    else vi.mocked(readWorkAI).mockRejectedValueOnce(new Error('offline'));
    mount(undefined, '/settings/hermes');
    expect(menuText()).not.toContain('AI công việc');
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(readWorkAI).toHaveBeenCalledWith(io.org, expect.any(String), 1);
    expect(menuText()).not.toContain('AI công việc');
  });

  it('chủ ở công ty A không thấy cài đặt AI công việc khi đổi sang công ty B hoặc đọc lỗi', async () => {
    io.multi = io.owner = true;
    io.org = 'org-a';
    vi.mocked(readWorkAI).mockResolvedValueOnce({ owner: true }).mockResolvedValueOnce({ owner: false })
      .mockRejectedValueOnce(new Error('offline'));
    const view = mount(undefined, '/settings/hermes');
    expect(menuText()).not.toContain('AI công việc');
    await waitFor(() => expect(menuText()).toContain('AI công việc'));
    for (const org of ['org-b', 'org-c']) {
      io.org = org;
      view.rerender(tree());
      expect(menuText()).not.toContain('AI công việc');
      await waitFor(() => expect(client.isFetching()).toBe(0));
      expect(menuText()).not.toContain('AI công việc');
    }
    expect(vi.mocked(readWorkAI).mock.calls.map(([org]) => org)).toEqual(['org-a', 'org-b', 'org-c']);
  });

  it('bốn nhóm độc lập, chỉ tab đang mở được đánh dấu, không đưa trang cá nhân vào Người dùng', async () => {
    io.perms = { __superadmin: true };
    io.superAdmin = true;
    io.owner = true;
    vi.mocked(readWorkAI).mockResolvedValueOnce({ owner: true });
    mount(undefined, '/settings/hermes?from=zalo&tab=bai-hoc');
    await waitFor(() => expect(menuText()).toContain('AI công việc'));
    const group = screen.getByText('CÀI ĐẶT HỆ THỐNG').parentElement!;
    const toggles = [...group.querySelectorAll('button[aria-expanded][aria-controls]')];
    expect(toggles.map(el => el.textContent)).toEqual(['Văn phòng', 'Quản lý', 'Người dùng', 'AI']);
    for (const button of toggles.slice(0, 3)) fireEvent.click(button);
    expect([...group.querySelectorAll('a')].map(a => a.getAttribute('href'))).toEqual([
      '/settings/organization', '/settings/templates', '/settings/general', '/settings/categories',
      '/settings/members', '/settings/roles', '/settings/hermes', '/settings/hermes?tab=bai-hoc',
      '/my-day/ai?tab=settings', '/settings/ai-routing',
    ]);
    const current = () => [...nav().querySelectorAll('a[aria-current=page]')].map(a => a.textContent);
    expect(current()).toEqual(['Bài học chờ duyệt']);
    fireEvent.click(within(group).getByText('Kết nối Hermes'));
    expect(current()).toEqual(['Kết nối Hermes']);
    fireEvent.click(within(group).getByText('AI công việc'));
    expect(current()).toEqual(['AI công việc']);
  });

  it('nhân viên chỉ thấy kết nối cá nhân, kể cả khi bản đã lưu đẩy link quản trị lên đầu', () => {
    io.perms = {};
    stored = { v: 1, groups: [{ id: 'theo-doi-nhanh', items: [
      '/settings/hermes?tab=bai-hoc', '/my-day/ai?tab=settings', '/settings/ai-routing',
    ] }] };
    mount(undefined, '/settings/hermes');
    for (const label of ['Văn phòng', 'Quản lý', 'Người dùng', 'Bài học chờ duyệt', 'AI công việc', 'Nguồn AI']) {
      expect(menuText()).not.toContain(label);
    }
    expect(menuText()).toContain('Kết nối Hermes');
  });

  it('phân biệt quyền xem thành viên, quyền duyệt, chủ công ty và super admin', async () => {
    io.perms = { users: { view: true } };
    const view = mount(undefined, '/settings/hermes');
    expect(menuText()).toContain('Người dùng');
    expect(menuText()).not.toContain('Bài học chờ duyệt');
    io.perms = { users: { edit: true } };
    view.rerender(tree());
    expect(menuText()).toContain('Bài học chờ duyệt');
    expect(menuText()).not.toContain('Người dùng');
    expect(menuText()).not.toContain('Nguồn AI');
    expect(readWorkAI).not.toHaveBeenCalled();
    io.owner = true;
    vi.mocked(readWorkAI).mockResolvedValueOnce({ owner: true });
    view.rerender(tree());
    await waitFor(() => expect(menuText()).toContain('AI công việc'));
    expect(menuText()).not.toContain('Nguồn AI');
    io.owner = false;
    io.superAdmin = true;
    view.rerender(tree());
    expect(menuText()).not.toContain('AI công việc');
    expect(menuText()).toContain('Nguồn AI');
  });

  it('tách vỏ mặc định cũ và giữ nguyên trang đã ẩn hoặc đã chuyển chỗ', () => {
    io.perms = { __superadmin: true };
    stored = { v: 1, groups: [
      { id: 'theo-doi-nhanh', items: ['/settings/templates'] },
      { id: 'cai-dat-he-thong', items: [{ id: 'cai-dat-he-thong', pages: ['/settings/general', '/settings/members'] }] },
    ], hidden: ['/settings/categories', '/settings/organization'] };
    mount(undefined, '/settings/general');
    expect(menuText()).not.toContain('Văn phòng');
    expect(menuText()).not.toContain('Cài đặt hệ thống');
    expect(menuText()).not.toContain('Danh mục khác');
    expect(menuText()).toContain('Cài đặt chung');
    expect(nav().querySelectorAll('a[href="/settings/templates"]')).toHaveLength(1);
  });
});

describe('hồ sơ ở chân menu', () => {
  it('không đưa lại mục tài khoản từ menu đã lưu vào danh mục hoặc trình sắp xếp', async () => {
    stored = {
      v: 1,
      groups: [
        { id: 'tai-khoan', items: [{ id: 'tai-khoan', pages: ['/account/subscription'] }] },
        { id: 'theo-doi-nhanh', items: ['/account/profile'] },
      ],
    };
    mount();
    expect(navigationGroups.some(group => group.id === 'tai-khoan')).toBe(false);
    expect(nav().querySelector('a[href^="/account/"]')).toBeNull();
    expect(menuText()).not.toContain('TÀI KHOẢN');
    const profile = screen.getByRole('link', { name: /Mở hồ sơ cá nhân/ });
    expect(profile.contains(screen.getByText('Nguyễn Văn A'))).toBe(true);
    expect(profile.getAttribute('href')).toBe('/account/profile');
    fireEvent.click(screen.getByText('Nguyễn Văn A'));
    expect(profile.getAttribute('aria-current')).toBe('page');
    await openEditor();
    for (const key of ['g:tai-khoan', 's:tai-khoan', 'p:/account/profile', 'p:/account/subscription']) {
      expect(rowKeys()).not.toContain(key);
    }
    expect(save).not.toHaveBeenCalled();
  });

  it('khi thu gọn và không có quyền nghiệp vụ, vẫn dùng được ảnh và bàn phím', () => {
    io.perms = {};
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter><Sidebar collapsed /></MemoryRouter>
      </QueryClientProvider>,
    );
    const profile = screen.getByRole('link', { name: /Mở hồ sơ cá nhân/ });
    expect(profile.tabIndex).toBe(0);
    fireEvent.click(screen.getByText('NA'));
    expect(profile.getAttribute('aria-current')).toBe('page');
  });
});

describe('menu trái theo cách sắp xếp đã lưu', () => {
  it('không truyền cách sắp xếp ⇒ menu mặc định, không có nút sắp xếp', () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter><Sidebar /></MemoryRouter>
      </QueryClientProvider>,
    );
    expect(menuText()).toContain('Khách hàng');
    expect(screen.queryByRole('button', { name: 'Sắp xếp menu' })).toBeNull();
  });

  it('còn đang đọc lần đầu thì chưa vẽ mục nào, để menu không nhảy chỗ dưới tay', () => {
    mount({ waiting: true });
    expect(screen.queryByRole('navigation')).toBeNull();
  });

  it('đọc hỏng ⇒ vẫn có menu mặc định, báo rõ, cho thử lại và không cho lưu đè', () => {
    const retryRead = vi.fn();
    mount({ readFailed: true, canEdit: false, retryRead });
    expect(menuText()).toContain('Khách hàng');
    expect(screen.queryByRole('button', { name: 'Sắp xếp menu' })).toBeNull();
    fireEvent.click(within(screen.getByRole('alert')).getByRole('button', { name: 'Thử lại' }));
    expect(retryRead).toHaveBeenCalledOnce();
  });

  it('cấu hình đặt trang thiếu quyền lên đầu thì trang đó vẫn không hiện; mục chính tự thêm chứa trang đang mở thì tự bung', () => {
    stored = {
      v: 1,
      groups: [{ id: 'theo-doi-nhanh', items: ['/', '/dashboard', '/finance/salary', '/settings/ai-routing', { id: 'c-1', title: 'Hay dùng', pages: ['/customers', '/trang-da-bo'] }] }],
      hidden: [],
      removed: [],
    };
    mount();
    const hrefs = [...nav().querySelectorAll('a')].map((node) => node.getAttribute('href'));
    expect(hrefs).not.toContain('/finance/salary');
    expect(hrefs).not.toContain('/settings/ai-routing');
    expect(hrefs).not.toContain('/trang-da-bo');
    expect(hrefs).not.toContain('/');
    expect(hrefs).not.toContain('/dashboard');
    expect(hrefs).toContain('/bang-chinh');
    expect(screen.getByRole('button', { name: 'Hay dùng' }).getAttribute('aria-expanded')).toBe('true');
    expect(hrefs).toContain('/customers');
  });
});

describe('chế độ «Sắp xếp menu»', () => {
  it('chỉ nhắc tới mục người dùng được xem', async () => {
    mount();
    const dialog = await openEditor();
    fireEvent.click(within(dialog).getByRole('button', { name: /^Danh mục dữ liệu/ }));
    expect(rowKeys()).toContain('p:/buildings');
    // Không quyền: trang, và cả nhóm chỉ gồm trang không quyền.
    for (const key of ['p:/services', 'p:/chat-zalo', 'g:kenh-chat', 's:bao-cao-tai-chinh', 'g:bao-cao', 'p:/settings/ai-routing']) {
      expect(rowKeys()).not.toContain(key);
    }
  });

  it('phím mũi tên đổi chỗ, giữ tiêu điểm; lưu xong đóng tấm; mở lại trang vẫn đúng thứ tự', async () => {
    const first = mount();
    await openEditor();
    // Mục chính Khách hàng đang mở vì chứa trang /customers: cọc, hợp đồng, khách hàng.
    const before = rowKeys();
    const customers = grip('Khách hàng');
    act(() => customers.focus());
    fireEvent.keyDown(customers, { key: 'ArrowUp' });
    expect(rowKeys()).not.toEqual(before);
    expect(document.activeElement?.getAttribute('data-menu-grip')).toBe('p:/customers');
    fireEvent.click(screen.getByRole('button', { name: 'Lưu' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.activeElement?.textContent).toContain('Sắp xếp menu');
    const order = () => [...nav().querySelectorAll('a')].map((node) => node.getAttribute('href')).filter((href) => ['/contracts', '/customers'].includes(href ?? ''));
    expect(order()).toEqual(['/customers', '/contracts']);
    first.unmount();
    mount();
    expect(order()).toEqual(['/customers', '/contracts']);
  });

  it('thêm mục chính, chuyển trang vào, đổi tên, rồi bớt: trang bên trong vào «Đang ẩn» và đưa lại được', async () => {
    mount();
    const dialog = await openEditor();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Thêm mục chính' }));
    const field = within(dialog).getByLabelText('Tên mục chính mới');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Thêm' }));
    expect(within(dialog).getByRole('alert').textContent).toContain('Nhập tên');
    fireEvent.change(field, { target: { value: 'khách hàng' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Thêm' }));
    expect(within(dialog).getByRole('alert').textContent).toContain('Đã có mục chính tên này');
    fireEvent.change(field, { target: { value: 'Việc mỗi ngày' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Thêm' }));
    await waitFor(() => expect(document.activeElement).toBe(grip('mục chính Việc mỗi ngày')));

    fireEvent.keyDown(screen.getByLabelText('Tuỳ chọn cho Thông báo'), { key: 'Enter' });
    fireEvent.keyDown(await screen.findByRole('menuitem', { name: 'Chuyển vào' }), { key: 'ArrowRight' });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Việc mỗi ngày' }));
    const own = rowKeys().find((key) => key?.startsWith('s:c-'))!;
    expect(rowKeys()[rowKeys().indexOf(own) + 1]).toBe('p:/notifications');

    await pick('mục chính Việc mỗi ngày', 'Đổi tên');
    fireEvent.change(await within(dialog).findByLabelText('Tên mới cho Việc mỗi ngày'), { target: { value: 'Hằng ngày' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Đổi tên' }));
    expect(grip('mục chính Hằng ngày')).toBeTruthy();

    await pick('mục chính Hằng ngày', 'Bớt mục chính này');
    expect(within(dialog).getByLabelText(/Bớt «Hằng ngày». Chuyển 1 mục/)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Bớt mục' }));
    expect(rowKeys()).not.toContain(own);
    expect(rowKeys().slice(-2)).toEqual(['hidden', 'p:/notifications']);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Đưa Thông báo lại menu' }));
    expect(rowKeys().slice(-2)).toEqual(['hidden', 'hidden-empty']);
    expect(grip('Thông báo')).toBeTruthy();
  });

  it('lưu lỗi: báo ngay, tấm và bản đang sửa còn nguyên, lưu lại được', async () => {
    save.mockRejectedValueOnce(Object.assign(new Error('PRIVATE_SQL'), { code: '42501' }));
    mount();
    const dialog = await openEditor();
    await pick('Thông báo', 'Ẩn khỏi menu');
    fireEvent.click(screen.getByRole('button', { name: 'Lưu' }));
    const alert = await within(dialog).findByRole('alert');
    expect(alert.textContent).not.toContain('PRIVATE_SQL');
    expect(rowKeys().slice(-1)).toEqual(['p:/notifications']);
    fireEvent.click(screen.getByRole('button', { name: 'Lưu' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(save).toHaveBeenCalledTimes(2);
    expect(menuText()).not.toContain('Thông báo');
  });

  it('«Về mặc định» rồi Lưu ⇒ ghi null và menu trở lại như ban đầu', async () => {
    mount();
    const original = menuText();
    cleanup();
    stored = { v: 1, groups: [{ id: 'tai-khoan', items: ['/customers'] }], hidden: ['/buildings'], removed: ['khach-hang'] };
    mount();
    expect(menuText()).not.toEqual(original);
    await openEditor();
    fireEvent.click(screen.getByRole('button', { name: 'Về mặc định' }));
    fireEvent.click(screen.getByRole('button', { name: 'Lưu' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(save).toHaveBeenCalledExactlyOnceWith(null);
    expect(menuText()).toEqual(original);
  });

  it('«Huỷ» bỏ bản nháp; Esc hoặc nút đóng khi chưa lưu thì hỏi lại; chưa sửa gì thì đóng luôn, không ghi', async () => {
    mount();
    const original = menuText();
    let dialog = await openEditor();
    fireEvent.click(screen.getByRole('button', { name: 'Lưu' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    dialog = await openEditor();
    await pick('Thông báo', 'Ẩn khỏi menu');
    fireEvent.keyDown(dialog, { key: 'Escape' });
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Sửa tiếp' }));
    expect(rowKeys().slice(-1)).toEqual(['p:/notifications']);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Đóng' }));
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Bỏ thay đổi' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    await openEditor();
    await pick('Thông báo', 'Ẩn khỏi menu');
    fireEvent.click(screen.getByRole('button', { name: 'Huỷ' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(save).not.toHaveBeenCalled();
    expect(menuText()).toEqual(original);
  });

  it('đang gõ tên mà bấm Esc thì chỉ thôi gõ, tấm vẫn mở', async () => {
    mount();
    const dialog = await openEditor();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Thêm mục chính' }));
    fireEvent.keyDown(within(dialog).getByLabelText('Tên mục chính mới'), { key: 'Escape' });
    expect(within(dialog).queryByLabelText('Tên mục chính mới')).toBeNull();
    expect(screen.getByRole('dialog', { name: 'Sắp xếp menu' })).toBeTruthy();
  });

  it('mất mạng lúc lưu: nói rõ đang chờ và vẫn đóng được tấm', async () => {
    let resolveSave: () => void = () => undefined;
    save.mockReturnValue(new Promise((resolve) => { resolveSave = resolve; }));
    const view = mount();
    const dialog = await openEditor();
    await pick('Thông báo', 'Ẩn khỏi menu');
    fireEvent.click(screen.getByRole('button', { name: 'Lưu' }));
    view.rerender(tree({ saving: true, waitingForNetwork: true }));
    expect(within(dialog).getByText(/mất mạng nên chưa lưu được/)).toBeTruthy();
    fireEvent.click(within(dialog).getAllByRole('button', { name: 'Đóng' })[0]!);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByText(/sẽ tự lưu khi có mạng lại/)).toBeTruthy();
    // Chưa biết máy chủ có nhận hay không thì chưa mở lại: tấm sẽ lấy nhầm bản này làm gốc.
    const button = screen.getByRole('button', { name: 'Đang lưu menu…' });
    fireEvent.click(button);
    expect(button.getAttribute('aria-disabled')).toBe('true');
    expect(screen.queryByRole('dialog')).toBeNull();
    await act(async () => resolveSave());
    view.rerender(tree({}));
    expect(await openEditor()).toBeTruthy();
  });

  it('đưa lại một trang vào mục chính mà các trang khác đều ngoài quyền: mục đó hiện ra cùng trang', async () => {
    io.perms = { cashbooks: { view: true } };
    stored = { v: 1, groups: [], hidden: ['/finance/cashbooks'], removed: [] };
    mount();
    const dialog = await openEditor();
    expect(rowKeys()).not.toContain('s:tai-chinh');
    fireEvent.click(within(dialog).getByRole('button', { name: /^Đưa .* lại menu$/ }));
    const keys = rowKeys();
    expect(keys[keys.indexOf('s:tai-chinh') + 1]).toBe('p:/finance/cashbooks');
    expect(keys.slice(-2)).toEqual(['hidden', 'hidden-empty']);
  });
});
