// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { abortPhotoOwner, assertPhotoOwner, discardFailedPhoto, finishBatch, forgetPhoto, persistPhoto, stagePhotos, startPhotoOwner } from '../storage/photoResume';
import { purgePhotos, removePhotos, savePhotos } from '../storage/photoStore';

vi.mock('../storage/photoStore', () => ({
  purgePhotos: vi.fn(async () => {}), savePhotos: vi.fn(async () => {}), removePhotos: vi.fn(async () => {}),
  listPhotos: vi.fn(async () => []),
}));
vi.mock('sonner', () => ({ toast: { warning: vi.fn() } }));
const photo = () => ({
  bucket: 'payment-receipts', path: 'user/a.jpg', field: 'invoice:1',
  file: new File(['test'], 'a.jpg', { type: 'image/jpeg' }),
});
let close: ReturnType<typeof startPhotoOwner>;
beforeEach(() => {
  vi.clearAllMocks();
  close = startPhotoOwner('user', 'org');
});
afterEach(() => close?.());

it('chỉ giữ ảnh thuộc phiên này và xoá ảnh tạm của người dùng khi đăng xuất', async () => {
  const input = photo();
  const [item, foreign] = await stagePhotos([input, { ...input, path: 'other/a.jpg' }]);
  expect(foreign).toBeUndefined();
  const scope = assertPhotoOwner(item!);
  abortPhotoOwner(true);
  expect(scope.controller.signal.aborted).toBe(true);
  expect(() => assertPhotoOwner(item!)).toThrow();
  expect(purgePhotos).toHaveBeenCalledWith('user');
});

it('thử lại đúng hoá đơn dùng khoá trước, bỏ khỏi danh sách chờ thì xoá bản tạm', async () => {
  const input = photo();
  const first = await stagePhotos([input]);
  finishBatch(first, [input.file], false);
  const next = await stagePhotos([{ ...input, path: 'user/b.jpg' }]);
  expect(next[0]?.path).toBe(input.path);
  finishBatch(next, [input.file], false);
  discardFailedPhoto(input.file);
  expect(removePhotos).toHaveBeenCalledWith([first[0]?.id]);
  const other = await stagePhotos([{ ...input, field: 'invoice:2', path: 'user/c.jpg' }]);
  expect(other[0]?.id).not.toBe(first[0]?.id);
  finishBatch(other, [input.file], true);
  expect(removePhotos).toHaveBeenCalledWith([other[0]?.id]);
});

it('dừng trong lúc ghi bản nén không để ảnh sống lại khi ghi xong muộn', async () => {
  const [item] = await stagePhotos([photo()]);
  let finish!: () => void;
  vi.mocked(savePhotos).mockImplementationOnce(() => new Promise<undefined>(resolve => { finish = () => resolve(undefined); }));
  const pending = persistPhoto(item!);
  await forgetPhoto(item!);
  finish();
  expect(await pending).toBe(false);
  expect(removePhotos).toHaveBeenCalledTimes(2);
});

it('không có dung lượng lưu thì vẫn cho tải trực tiếp và dọn phần lô còn dở', async () => {
  vi.mocked(savePhotos).mockRejectedValueOnce(new DOMException('', 'QuotaExceededError'));
  expect(await stagePhotos([photo(), photo()])).toEqual([undefined, undefined]);
  expect(vi.mocked(removePhotos).mock.calls[0]?.[0]).toHaveLength(2);
});
