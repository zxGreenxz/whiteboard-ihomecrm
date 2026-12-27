// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { holdUploadScreen } from '../storage/uploadScreen';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });
const flush = () => new Promise<void>(resolve => queueMicrotask(resolve));
function setup() {
  let state: DocumentVisibilityState = 'visible';
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => state);
  const release = vi.fn(async () => {});
  const request = vi.fn(async () => Object.assign(new EventTarget(), { release }));
  vi.stubGlobal('navigator', { wakeLock: { request } });
  return { release, request, show: (next: DocumentVisibilityState) => {
    state = next; document.dispatchEvent(new Event('visibilitychange'));
  } };
}

it('dùng chung khoá màn hình, xin lại khi quay lại và nhả khi xong ảnh cuối', async () => {
  const { request, release, show } = setup();
  const a = holdUploadScreen(), b = holdUploadScreen();
  await flush();
  expect(request).toHaveBeenCalledOnce();
  expect(request).toHaveBeenCalledWith('screen');
  a(); a();
  expect(release).not.toHaveBeenCalled();
  show('hidden'); await flush();
  expect(release).toHaveBeenCalledTimes(1);
  show('visible'); await flush();
  expect(request).toHaveBeenCalledTimes(2);
  b(); await flush();
  expect(release).toHaveBeenCalledTimes(2);
  show('visible');
  expect(request).toHaveBeenCalledTimes(2);
});

it('ảnh đã xong trước khi có quyền thì nhả ngay khoá đến muộn', async () => {
  const { release } = setup();
  holdUploadScreen()();
  await flush();
  expect(release).toHaveBeenCalledOnce();
});

it('từ chối giữ sáng không chặn gửi và lần sau vẫn có thể xin lại', async () => {
  const { request, release } = setup();
  request.mockRejectedValueOnce(new Error('Low battery'));
  const finish = holdUploadScreen();
  await flush();
  finish();
  const next = holdUploadScreen();
  await flush();
  next();
  expect(request).toHaveBeenCalledTimes(2);
  expect(release).toHaveBeenCalledOnce();
});
