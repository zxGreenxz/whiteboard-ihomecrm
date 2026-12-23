// @vitest-environment jsdom
// Rê chuột qua menu ngay sau khi web có bản mới: mảnh tải sẵn đã đổi tên nên hỏng. Chưa ai mở màn đó thì không được kéo cả
// trang tải lại, người dùng có thể đang gõ dở ở màn hiện tại.
import { QueryClient } from '@tanstack/react-query';
import { expect, it, vi } from 'vitest';
import { isReloadPending, recoverFromPreloadError } from '../chunkReload';

const answers = vi.hoisted(() => [] as boolean[]);
vi.mock('../prefetchPages', () => ({
  prefetchDomain: async () => {
    const error = new Error('Failed to fetch dynamically imported module: /assets/ContractsPage-x1.js');
    answers.push(recoverFromPreloadError(error)); // Vite báo hỏng trước khi import() ném lỗi
    throw error;
  },
}));
import { prefetchOnIntent } from '../prefetchIntent';

it('mảnh tải sẵn hỏng thì thôi, không hẹn tải lại trang', async () => {
  prefetchOnIntent(new QueryClient(), '/contracts');
  await vi.waitFor(() => expect(answers).toEqual([false]));
  expect(isReloadPending()).toBe(false);
});
