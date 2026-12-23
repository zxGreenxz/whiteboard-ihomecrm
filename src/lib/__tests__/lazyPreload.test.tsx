// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { Suspense } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isReloadPending, loadInBackground, recoverFromPreloadError } from '../chunkReload';
import { lazyPhonePage, lazyWithRetry, preloadPhonePages } from '../lazyWithRetry';

const Page = () => <p>Nội dung trang</p>;
const show = (Lazy: ReturnType<typeof lazyWithRetry>) => render(<Suspense fallback={<p>đang chờ</p>}><Lazy /></Suspense>);
const screenIs = (narrow: boolean) => vi.stubGlobal('matchMedia', () => ({ matches: narrow, addEventListener: () => undefined, removeEventListener: () => undefined }));

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('lazyWithRetry.preload', () => {
  it('tải trước và lượt vẽ dùng chung một lần tải', async () => {
    const factory = vi.fn(async () => ({ default: Page }));
    const Lazy = lazyWithRetry(factory);
    const loading = Lazy.preload();
    show(Lazy);
    await loading;
    expect(await screen.findByText('Nội dung trang')).toBeTruthy();
    expect(factory).toHaveBeenCalledTimes(1);
  });

  it('mã đã có sẵn thì vẽ ngay, không hiện khung chờ dù một nhịp', async () => {
    const Lazy = lazyWithRetry(async () => ({ default: Page }));
    await Lazy.preload();
    show(Lazy);
    expect(screen.queryByText('đang chờ')).toBeNull();
    expect(screen.getByText('Nội dung trang')).toBeTruthy();
  });

  it('tải trước hỏng thì lượt vẽ tải lại từ đầu', async () => {
    const factory = vi.fn<() => Promise<{ default: typeof Page }>>().mockRejectedValueOnce(new Error('hỏng')).mockResolvedValue({ default: Page });
    const Lazy = lazyWithRetry(factory);
    await expect(Lazy.preload()).rejects.toThrow('hỏng');
    show(Lazy);
    expect(await screen.findByText('Nội dung trang')).toBeTruthy();
    expect(factory).toHaveBeenCalledTimes(2);
  });
});

describe('kiểu dáng rớt lúc tải sẵn ở nền: xin lại xong mới hiện màn', () => {
  // `open` = lúc người dùng mở màn: mã đã về đủ, mã còn đang tải, hay kiểu dáng rớt sau khi đã mở.
  it.each(['mã đã về đủ', 'mã còn đang tải', 'rớt sau khi đã mở'])('%s', async (open) => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('a{}')));
    const links: HTMLLinkElement[] = [];
    vi.spyOn(document.head, 'append').mockImplementation((link) => { links.push(link as HTMLLinkElement); });
    const loseStyle = () => expect(recoverFromPreloadError(new Error('Unable to preload CSS for /assets/InvoicesMobilePage-x1.css'))).toBe(true);
    let finish!: () => void;
    const codeArrives = new Promise<void>((resolve) => { finish = resolve; });
    const Lazy = lazyWithRetry(async () => {
      if (open !== 'rớt sau khi đã mở') loseStyle();
      if (open !== 'mã đã về đủ') await codeArrives;
      if (open === 'rớt sau khi đã mở') loseStyle();
      return { default: Page };
    });
    const background = loadInBackground(Lazy.preload);
    if (open === 'mã đã về đủ') await background;
    show(Lazy);
    finish();
    await background;
    await vi.waitFor(() => expect(links).toHaveLength(1));
    expect(screen.queryByText('Nội dung trang')).toBeNull();
    links[0].onload!(new Event('load'));
    expect(await screen.findByText('Nội dung trang')).toBeTruthy();
    expect(isReloadPending()).toBe(false);
  });
});

describe('lazyPhonePage', () => {
  it.each([[true, 1], [false, 0]])('màn hẹp = %s ⇒ tải ngay %i lần khi mã của trang chạy', (narrow, times) => {
    screenIs(narrow);
    const factory = vi.fn(async () => ({ default: Page }));
    lazyPhonePage(factory);
    expect(factory).toHaveBeenCalledTimes(times);
  });

  it('bản điện thoại đã tải thì không tải lại', async () => {
    screenIs(true);
    const factory = vi.fn(async () => ({ default: Page }));
    lazyPhonePage(factory);
    await preloadPhonePages();
    await preloadPhonePages();
    expect(factory).toHaveBeenCalledTimes(1);
  });

  it('mảnh điện thoại hỏng lúc trang cha được tải sẵn ở nền: không hẹn tải lại trang; mở thật thì tải lại từ đầu', async () => {
    screenIs(true);
    const answers: boolean[] = [];
    const factory = vi.fn<() => Promise<{ default: typeof Page }>>().mockImplementationOnce(async () => {
      const error = new Error('mảnh điện thoại rớt');
      answers.push(recoverFromPreloadError(error)); // Vite báo hỏng trước khi import() ném lỗi
      throw error;
    }).mockResolvedValue({ default: Page });
    const Lazy = lazyPhonePage(factory);
    await vi.waitFor(() => expect(answers).toEqual([false]));
    await new Promise((resolve) => setTimeout(resolve)); // lượt nền kết thúc hẳn rồi người dùng mới mở
    expect(isReloadPending()).toBe(false);
    show(Lazy);
    expect(await screen.findByText('Nội dung trang')).toBeTruthy();
  });
});
