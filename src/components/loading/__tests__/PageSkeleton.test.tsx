// @vitest-environment jsdom
//
// Mở một màn đi qua bốn cửa nối tiếp (công ty, phiên, quyền, mã trang), mỗi cửa gắn một khung chờ. Người dùng chỉ được thấy
// MỘT khung đứng yên: cùng hình, và độ trễ 0,3 giây tính một lần cho cả chuỗi. Đếm lại ở từng cửa là chỗ màn chớp trắng.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Suspense } from 'react';
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import HomeRoute from '@/pages/home/HomeRoute';
import { PageSkeleton } from '../PageSkeleton';

const phonePage = vi.hoisted(() => { let ready = () => undefined as void; const code = new Promise<void>((done) => { ready = done; }); return { code, ready }; });
vi.mock('@/hooks/use-mobile', () => ({ usePhoneViewport: () => true }));
vi.mock('@/pages/home/HomeLauncher', async () => { await phonePage.code; return { default: () => <p>Trang chủ điện thoại</p> }; });

const src = join(__dirname, '../../..');
let now = 10_000;
beforeEach(() => { now += 60_000; vi.spyOn(performance, 'now').mockImplementation(() => now); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

/** [tên tệp, mã] của mọi tệp giao diện trong một thư mục, bỏ test. */
const codeIn = (dir: string) => readdirSync(join(src, dir), { recursive: true, encoding: 'utf8' })
  .filter((file) => /\.tsx$/.test(file) && !/__tests__|\.test\./.test(file))
  .map((file) => [file, readFileSync(join(src, dir, file), 'utf8')] as const);
const frame = () => document.querySelector<HTMLElement>('.ld-page');
const waited = () => frame()!.style.getPropertyValue('--ld-waited');
const shape = () => frame()!.querySelector('.ld-appear')!.outerHTML;

describe('PageSkeleton', () => {
  it('cửa sau nối tiếp cửa trước: cùng hình, không đếm lại độ trễ', () => {
    const view = render(<PageSkeleton key="company" label="công ty" name="Đang tải công ty" />);
    expect(screen.getByRole('status', { name: 'Đang tải công ty' })).toBeTruthy();
    expect(waited()).toBe('0ms');
    const first = shape();
    now += 200;
    view.rerender(<PageSkeleton key="permissions" label="quyền" />);
    expect(waited()).toBe('200ms');
    now += 400;
    view.rerender(<PageSkeleton key="page" label="trang" />);
    expect(waited()).toBe('600ms');
    expect(shape()).toBe(first);
  });

  it('React vẽ xong nhưng giữ lại một lúc mới gắn vào trang: tính tới lúc gắn', () => {
    const view = render(<PageSkeleton key="company" label="công ty" />);
    now += 100;
    const HeldBack = () => { now += 400; return null; };
    view.rerender(<><PageSkeleton key="page" label="trang" /><HeldBack /></>);
    expect(waited()).toBe('500ms');
  });

  it('khe hở vài chục mili giây giữa hai cửa vẫn là một lần chờ', () => {
    render(<PageSkeleton label="công ty" />).unmount();
    now += 40;
    render(<PageSkeleton label="trang" />);
    expect(waited()).toBe('40ms');
  });

  it('chuyển màn về sau là một lần chờ mới: lại đợi đủ 0,3 giây rồi mới hiện', () => {
    render(<PageSkeleton label="trang" />).unmount();
    now += 5_000;
    render(<PageSkeleton label="trang" />);
    expect(waited()).toBe('0ms');
  });

  it('index.css trừ khoảng đã chờ vào cả lúc hiện lẫn nhịp mờ sáng', () => {
    const css = readFileSync(join(src, 'index.css'), 'utf8');
    expect(css).toMatch(/\.ld-appear \{ animation: ld-appear \.2s ease-out \.3s both; \}/);
    expect(css).toContain('.ld-page .ld-appear { animation-delay: calc(.3s - var(--ld-waited, 0ms)); }');
    expect(css).toContain('.ld-page .ld-sk { animation-delay: calc(0s - var(--ld-waited, 0ms)); }');
  });
});

describe('Bản điện thoại của một trang', () => {
  it('bấm sang màn khác thì màn cũ đứng yên tới khi mã tải xong, không trắng', async () => {
    render(
      <MemoryRouter initialEntries={['/cu']}>
        <Suspense fallback={<PageSkeleton label="trang" />}>
          <Routes>
            <Route path="/cu" element={<Link to="/">Mở Trang chủ</Link>} />
            <Route path="/" element={<HomeRoute />} />
          </Routes>
        </Suspense>
      </MemoryRouter>,
    );
    await act(async () => { fireEvent.click(screen.getByText('Mở Trang chủ')); });
    expect(screen.getByText('Mở Trang chủ')).toBeTruthy();
    expect(frame()).toBeNull();
    await act(async () => { phonePage.ready(); });
    expect(await screen.findByText('Trang chủ điện thoại')).toBeTruthy();
    expect(screen.queryByText('Mở Trang chủ')).toBeNull();
  });

  it('không trang nào bọc thêm một lớp chờ trắng quanh bản điện thoại', () => {
    const pages = codeIn('pages').filter(([, code]) => code.includes('usePhoneViewport'));
    expect(pages.length).toBeGreaterThan(15);
    // Trang công khai (link chia sẻ, cổng chủ nhà) không qua cửa công ty và quyền nên tự có cách chờ riêng.
    const routes = codeIn('app/routes').filter(([file]) => !['publicRoutes.tsx', 'index.tsx'].includes(file));
    expect(routes.length).toBeGreaterThan(5);
    const blank = /<Suspense fallback=\{null\}>\s*(\{isPhone \? )?<\w*(Mobile\w*|HomeLauncher|Page)\b/;
    expect([...pages, ...routes].filter(([, code]) => blank.test(code)).map(([file]) => file)).toEqual([]);
  });

  it('cửa quyền nào cũng dùng chung khung chờ của lúc mở màn', () => {
    // PublicRoute là cửa của trang đăng nhập, không nằm trong chuỗi mở một màn.
    const gates = codeIn('components/auth').filter(([file, code]) => /<Navigate\b/.test(code) && file !== 'PublicRoute.tsx');
    expect(gates.map(([file]) => file)).toEqual(expect.arrayContaining(['ProtectedRoute.tsx', 'RequirePermission.tsx', 'RequireSuperAdmin.tsx']));
    expect(gates.filter(([, code]) => /<(Skeleton|SkeletonBar|LoadingState)\b/.test(code) || !code.includes('<PageSkeleton ')).map(([file]) => file)).toEqual([]);
  });
});
