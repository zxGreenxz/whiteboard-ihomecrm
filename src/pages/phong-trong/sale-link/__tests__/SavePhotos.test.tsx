// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SavePhotos } from '../SavePhotos';
import { makeBuilding, makeRoom, photosOf, TERMS } from './data';

const h = vi.hoisted(() => ({ trackError: vi.fn() }));
vi.mock('../../useTracking', () => ({ useTrack: () => ({ track: vi.fn(), trackError: h.trackError }) }));

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1';
const ANDROID_ZALO = 'Mozilla/5.0 (Linux; Android 15; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/149.0.0.0 Mobile Safari/537.36 Zalo android/500';
const share = vi.fn();
const fetchFile = vi.fn();
const photo = { ok: true, status: 200, blob: async () => new Blob(['ảnh'], { type: 'image/jpeg' }) };
const phone = (userAgent: string, sharesFiles: boolean) =>
  vi.stubGlobal('navigator', { userAgent, maxTouchPoints: 5, share, canShare: () => sharesFiles });

const open = (count: number) => {
  const room = makeRoom({ images: photosOf(count), saleNote: 'Thưởng Sale 200K' });
  const props = { covered: false, copied: false, onCopy: vi.fn(), onCopyLink: vi.fn(), onClose: vi.fn(), say: vi.fn() };
  render(<SavePhotos offer={{ room, building: makeBuilding({ rooms: [room], imageTerms: TERMS }) }} {...props} />);
  return props;
};
const names = (call: number) => (share.mock.calls[call]![0] as { files: File[] }).files.map((file) => file.name);
const press = async (name: string) => fireEvent.click(await screen.findByRole('button', { name }));

beforeEach(() => {
  phone(IPHONE, true);
  vi.stubGlobal('fetch', fetchFile);
  fetchFile.mockResolvedValue(photo);
  share.mockResolvedValue(undefined);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.resetAllMocks(); });

describe('lưu ảnh trên iPhone', () => {
  it('phòng 12 ảnh lưu hai lần, mỗi lần một cú bấm, đúng tên đúng thứ tự; xong thì có tin gửi khách', async () => {
    const { onCopy } = open(12);
    await press('Lưu 10 ảnh đầu');
    await press('Lưu 2 ảnh còn lại');
    await screen.findByText('Xong 12 ảnh');
    expect(names(0)[0]).toBe('Toà A-101-01.jpg');
    expect(names(0)).toHaveLength(10);
    expect(names(1)).toEqual(['Toà A-101-11.jpg', 'Toà A-101-12.jpg']);
    expect(screen.getByRole('dialog').textContent).not.toMatch(/hoa hồng|thưởng/i);
    await press('Chép tin');
    expect(onCopy).toHaveBeenCalledTimes(1);
  });

  it('tự đóng bảng chia sẻ thì ở nguyên lượt đó, bấm lại được', async () => {
    share.mockRejectedValueOnce(new DOMException('đóng', 'AbortError'));
    open(3);
    await press('Lưu 3 ảnh vào máy');
    await waitFor(() => expect((screen.getByRole('button', { name: 'Lưu 3 ảnh vào máy' }) as HTMLButtonElement).disabled).toBe(false));
    expect(screen.queryByText(/^Xong/)).toBeNull();
    await press('Lưu 3 ảnh vào máy');
    await screen.findByText('Xong 3 ảnh');
  });

  it.each(['Còn 1 ảnh chưa lấy được. Lấy lại', 'Ảnh 2 chưa lấy được, lấy lại'])('một ảnh lấy hỏng: vẫn lưu được ảnh còn lại; bấm «%s» thì chỉ lấy ảnh hỏng', async (again) => {
    fetchFile.mockImplementation(async (src: string) => { if (src.endsWith('/p2.jpg')) throw new TypeError('offline'); return photo; });
    open(3);
    await screen.findByRole('button', { name: 'Lưu 2 ảnh vào máy' });
    fetchFile.mockClear();
    fetchFile.mockResolvedValue(photo);
    await press(again);
    await screen.findByRole('button', { name: 'Lưu 3 ảnh vào máy' });
    expect(fetchFile.mock.calls.map(([src]) => src)).toEqual(['https://anh.test/p2.jpg']);
  });

  it('lấy lại ảnh hỏng khi đã lưu lượt đầu thì chia lượt lại từ đầu, không sót ảnh nào', async () => {
    fetchFile.mockImplementation(async (src: string) => { if (src.endsWith('/p3.jpg')) throw new TypeError('offline'); return photo; });
    open(12);
    await press('Lưu 10 ảnh đầu');
    await screen.findByRole('button', { name: 'Lưu 1 ảnh còn lại' });
    fetchFile.mockResolvedValue(photo);
    await press('Ảnh 3 chưa lấy được, lấy lại');
    await press('Lưu 10 ảnh đầu');
    await press('Lưu 2 ảnh còn lại');
    await screen.findByText('Xong 12 ảnh');
    expect([...names(1), ...names(2)]).toHaveLength(12);
    expect(names(1)).toContain('Toà A-101-03.jpg');
  });

  it('không lấy được ảnh nào thì không mời lưu', async () => {
    fetchFile.mockRejectedValue(new TypeError('offline'));
    open(3);
    await screen.findByText('Chưa lấy được ảnh. Kiểm tra mạng rồi bấm Thử lại.');
    expect(screen.queryByRole('button', { name: /^Lưu/ })).toBeNull();
    fetchFile.mockResolvedValue(photo);
    await press('Thử lại');
    await screen.findByRole('button', { name: 'Lưu 3 ảnh vào máy' });
  });

  it('bỏ bớt ảnh thì chỉ lưu ảnh đang chọn', async () => {
    open(3);
    await screen.findByRole('button', { name: 'Lưu 3 ảnh vào máy' });
    await press('Ảnh 1');
    await press('Lưu 2 ảnh vào máy');
    expect(names(0)).toEqual(['Toà A-101-02.jpg', 'Toà A-101-03.jpg']);
    cleanup();
    open(3);
    await press('Bỏ chọn hết');
    expect((await screen.findByRole('button', { name: 'Chọn ít nhất 1 ảnh' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('máy từ chối nhận tệp thì chuyển sang nhấn giữ từng ảnh', async () => {
    share.mockRejectedValue(new DOMException('chặn', 'NotAllowedError'));
    open(3);
    await press('Lưu 3 ảnh vào máy');
    await screen.findByText('Nhấn giữ từng ảnh, rồi chọn Lưu ảnh');
    expect(screen.getAllByRole('img')).toHaveLength(3);
    expect(h.trackError).toHaveBeenCalledWith(expect.objectContaining({ msg: 'share refused' }));
  });
});

it('Zalo trên Android: đưa thẳng cách nhấn giữ và cách mở bằng trình duyệt, không tải ảnh ngầm', () => {
  phone(ANDROID_ZALO, false);
  const { onCopyLink } = open(3);
  expect(screen.getByText('Muốn lưu cả 3 ảnh một lần?')).toBeTruthy();
  expect(fetchFile).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Chép đường dẫn phòng này' }));
  expect(onCopyLink).toHaveBeenCalledTimes(1);
});
