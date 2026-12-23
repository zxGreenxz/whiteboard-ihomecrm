// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { Suspense } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isReloadPending, recoverFromPreloadError } from '../chunkReload';
import { lazyPhonePage, lazyWithRetry } from '../lazyWithRetry';

const Page = () => <p>Nội dung trang</p>;
const show = (Lazy: ReturnType<typeof lazyWithRetry>) => render(<Suspense fallback={<p>đang chờ</p>}><Lazy /></Suspense>);
const screenIs = (narrow: boolean) => vi.stubGlobal('matchMedia', () => ({ matches: narrow, addEventListener: () => undefined, removeEventListener: () => undefined }));

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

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

describe('lazyPhonePage', () => {
  it.each([[true, 1], [false, 0]])('màn hẹp = %s ⇒ tải ngay %i lần khi mã của trang chạy', (narrow, times) => {
    screenIs(narrow);
    const factory = vi.fn(async () => ({ default: Page }));
    lazyPhonePage(factory);
    expect(factory).toHaveBeenCalledTimes(times);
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
