// @vitest-environment jsdom
// Đi qua lịch sử trình duyệt thật của jsdom: nút quay lại, lớp nổi và ba màn của điện thoại dùng chung một lịch sử.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, getConfig, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { BrowserRouter, Route, Routes, useNavigate } from 'react-router-dom';
import { useBackLevel, useBackLevels } from '../backLevels';
import { useChatView } from '../useChatView';

interface SheetProps { name: string; phone: boolean; open: boolean; locked?: boolean; onClose: () => void }
function Sheet({ name, phone, open, locked, onClose }: SheetProps) {
  useBackLevel(open && phone, () => { if (!locked) onClose(); });
  return open ? <div role="dialog" aria-label={name}><button type="button" onClick={onClose}>Đóng {name}</button></div> : null;
}
const calls: string[] = [];
function Page({ phone }: { phone: boolean }) {
  const { view, id, openChat, openProfile, back } = useChatView(phone);
  const [layer, setLayer] = useState<'menu' | 'gui' | 'khoa' | null>(null);
  const navigate = useNavigate();
  useBackLevels(true);
  const close = () => { calls.push('đóng'); setLayer(null); };
  return (
    <main>
      <output>{view}{id ? ` ${id}` : ''}</output>
      <button type="button" onClick={() => { if (openChat('hoa')) calls.push('mở'); }}>Mở chị Hoa</button>
      <button type="button" onClick={() => { setLayer(null); openChat('minh'); }}>Mở anh Minh</button>
      <button type="button" onClick={() => openChat('minh')}>Mở anh Minh, để hộp mở</button>
      <button type="button" onClick={openProfile}>Hồ sơ</button>
      <button type="button" onClick={back}>Quay lại</button>
      <button type="button" onClick={() => setLayer('menu')}>Menu</button>
      <button type="button" onClick={() => setLayer('gui')}>Gửi</button>
      <button type="button" onClick={() => setLayer('khoa')}>Đang gửi</button>
      <button type="button" onClick={() => { setLayer(null); back(); }}>Đánh dấu chưa đọc</button>
      <button type="button" onClick={() => navigate('/hop-dong')}>Mở hợp đồng</button>
      <Sheet name="menu" phone={phone} open={layer === 'menu'} onClose={close} />
      <Sheet name="gửi" phone={phone} open={layer === 'gui'} onClose={close} />
      <Sheet name="khoá" phone={phone} open={layer === 'khoa'} locked onClose={close} />
    </main>
  );
}
const app = (phone: boolean) => (
  <BrowserRouter><Routes><Route path="/chat-zalo" element={<Page phone={phone} />} /><Route path="*" element={<p>Trang khác</p>} /></Routes></BrowserRouter>
);
const start = (phone = true) => {
  const { rerender } = render(app(phone));
  return { rotate: (toPhone: boolean) => rerender(app(toPhone)) };
};
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const shown = () => screen.getByRole('status').textContent;
/**
 * Lịch sử của jsdom chạy không đồng bộ: nhường đủ lượt cho lần so nấc và các lần lùi nối nhau. Không bọc `act`, vì `act` giữ
 * lượt vẽ lại tới lúc kết thúc, còn trình duyệt thật vẽ ngay sau sự kiện quay lại.
 */
const calm = () => getConfig().asyncWrapper(async () => { for (let turn = 0; turn < 10; turn += 1) await new Promise(resolve => setTimeout(resolve, 0)); });
const pressBack = async () => { window.history.back(); await calm(); };

beforeEach(async () => { calls.length = 0; window.history.pushState(null, '', '/truoc-do'); window.history.pushState(null, '', '/chat-zalo'); });
afterEach(async () => { cleanup(); vi.useRealTimers(); await calm(); vi.restoreAllMocks(); });

it('ba màn điện thoại lùi đúng thứ tự, hết màn mới rời trang', async () => {
  start();
  press('Mở chị Hoa'); expect(shown()).toBe('chat hoa');
  press('Hồ sơ'); expect(shown()).toBe('profile hoa');
  await pressBack(); expect(shown()).toBe('chat hoa');
  press('Quay lại'); await calm(); expect(shown()).toBe('list');
  await pressBack(); expect(screen.getByText('Trang khác')).toBeTruthy();
});

it('đang trong một cuộc chat mà mở cuộc khác thì quay lại là về danh sách', async () => {
  start();
  press('Mở chị Hoa'); press('Mở anh Minh'); expect(shown()).toBe('chat minh');
  await pressBack(); expect(shown()).toBe('list');
});

it('nút quay lại đóng lớp nổi trước, cuộc chat vẫn mở; đóng menu mở ngay hộp khác không lệch nấc', async () => {
  start();
  press('Mở chị Hoa'); press('Menu'); await calm();
  press('Gửi'); await calm();
  expect(screen.getByRole('dialog', { name: 'gửi' })).toBeTruthy();
  await pressBack();
  expect(screen.queryByRole('dialog')).toBeNull(); expect(shown()).toBe('chat hoa');
  await pressBack(); expect(shown()).toBe('list');
});

it('tự đóng hộp thì nấc của nó mất theo: bấm quay lại một lần là về danh sách', async () => {
  start();
  press('Mở chị Hoa'); press('Menu'); await calm(); press('Đóng menu'); await calm();
  expect(shown()).toBe('chat hoa');
  await pressBack(); expect(shown()).toBe('list');
});

it('việc trong menu vừa đóng menu vừa về danh sách thì lùi đúng một màn, không văng khỏi trang', async () => {
  start();
  press('Mở chị Hoa'); press('Menu'); await calm();
  press('Đánh dấu chưa đọc'); await calm();
  expect(shown()).toBe('list'); expect(screen.queryByRole('dialog')).toBeNull();
  await pressBack(); expect(screen.getByText('Trang khác')).toBeTruthy();
});

it('mở cuộc chat từ một hộp đang mở trên danh sách: quay lại một lần là về danh sách', async () => {
  start();
  press('Gửi'); await calm(); press('Mở anh Minh'); await calm(); expect(shown()).toBe('chat minh');
  await pressBack(); expect(shown()).toBe('list');
  await pressBack(); expect(screen.getByText('Trang khác')).toBeTruthy();
});

it('đang trong cuộc chat, mở cuộc khác từ một hộp: quay lại là về danh sách, không hiện lại cuộc cũ', async () => {
  start();
  press('Mở chị Hoa'); press('Gửi'); await calm(); press('Mở anh Minh'); await calm();
  expect(shown()).toBe('chat minh'); expect(screen.queryByRole('dialog')).toBeNull();
  await pressBack(); expect(shown()).toBe('list');
  await pressBack(); expect(screen.getByText('Trang khác')).toBeTruthy();
});

it('đổi cuộc chat mà hộp vẫn mở: quay lại đóng hộp trước, rồi mới về danh sách', async () => {
  start();
  press('Mở chị Hoa'); press('Gửi'); await calm(); press('Mở anh Minh, để hộp mở'); await calm();
  expect(shown()).toBe('chat minh'); expect(screen.getByRole('dialog', { name: 'gửi' })).toBeTruthy();
  await pressBack(); expect(screen.queryByRole('dialog')).toBeNull(); expect(shown()).toBe('chat minh');
  await pressBack(); expect(shown()).toBe('list');
});

it('chạm hai lần liền vào một dòng chỉ mở một lần, quay lại một lần là về danh sách', async () => {
  start();
  // Hai cú chạm rơi vào cùng một lần vẽ, như trên máy chậm.
  const row = screen.getByRole('button', { name: 'Mở chị Hoa' });
  act(() => { row.click(); row.click(); });
  expect(shown()).toBe('chat hoa'); expect(calls).toEqual(['mở']);
  await pressBack(); expect(shown()).toBe('list');
});

it('xoay ngang rồi xoay về vẫn đúng cuộc chat đang xem, kể cả khi mở cuộc khác lúc đang ngang', async () => {
  const { rotate } = start();
  press('Mở chị Hoa');
  rotate(false); expect(shown()).toBe('chat hoa');
  press('Mở anh Minh'); expect(shown()).toBe('chat minh');
  press('Hồ sơ'); expect(shown()).toBe('profile minh');
  press('Hồ sơ'); await calm(); expect(shown()).toBe('chat minh');
  rotate(true); expect(shown()).toBe('chat minh');
  await pressBack(); expect(shown()).toBe('list');
  await pressBack(); expect(screen.getByText('Trang khác')).toBeTruthy();
});

it('đang ở hồ sơ mà xoay ngang rồi mở cuộc khác: xoay về, quay lại là về danh sách chứ không hiện lại cuộc cũ', async () => {
  const { rotate } = start();
  press('Mở chị Hoa'); press('Hồ sơ'); rotate(false); expect(shown()).toBe('profile hoa');
  press('Mở anh Minh'); await calm(); expect(shown()).toBe('chat minh');
  rotate(true); await pressBack(); expect(shown()).toBe('list');
  await pressBack(); expect(screen.getByText('Trang khác')).toBeTruthy();
});

/** Xoay ngang lúc đang ở hồ sơ rồi mở anh Minh: phải lùi một màn trước. Trình duyệt giữ lệnh lùi lại cho tới khi gọi hàm trả về. */
const openSlowly = () => {
  const { rotate } = start();
  press('Mở chị Hoa'); press('Hồ sơ'); rotate(false);
  const go = window.history.go.bind(window.history), held: number[] = [];
  vi.spyOn(window.history, 'go').mockImplementation(steps => { held.push(steps ?? 0); });
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  press('Mở anh Minh');
  return { rotate, release: async () => { vi.useRealTimers(); held.forEach(go); await calm(); } };
};

it('trình duyệt lùi chậm gần hai giây: cuộc vừa mở không bị lùi mất, sốt ruột bấm thêm cũng chỉ lùi một màn', async () => {
  const { rotate, release } = openSlowly();
  act(() => { vi.advanceTimersByTime(1900); });
  press('Mở anh Minh'); expect(shown()).toBe('profile hoa');
  await release(); expect(shown()).toBe('chat minh');
  rotate(true); await pressBack(); expect(shown()).toBe('list');
  await pressBack(); expect(screen.getByText('Trang khác')).toBeTruthy();
});

it('trình duyệt không báo là đã lùi: chờ hai giây rồi vẫn mở cuộc vừa bấm', () => {
  openSlowly();
  act(() => { vi.advanceTimersByTime(2000); });
  expect(shown()).toBe('chat minh');
});

it('xoay máy lúc đang mở hộp: hộp không để lại nấc thừa trong lịch sử', async () => {
  const { rotate } = start();
  press('Mở chị Hoa'); press('Gửi'); await calm();
  rotate(false); await calm(); expect(screen.getByRole('dialog', { name: 'gửi' })).toBeTruthy();
  press('Đóng gửi'); press('Mở anh Minh'); await calm(); expect(shown()).toBe('chat minh');
  rotate(true); await pressBack(); expect(shown()).toBe('list');
});

it('mở cuộc chat lúc máy đang ngang, xoay dọc lại vẫn thấy cuộc đó và quay lại về danh sách', async () => {
  const { rotate } = start(false);
  press('Mở chị Hoa'); expect(shown()).toBe('chat');
  rotate(true); expect(shown()).toBe('chat hoa');
  await pressBack(); expect(shown()).toBe('list');
  rotate(false); expect(shown()).toBe('list');
});

it('hộp đang gửi dở không đóng, và nút quay lại vẫn không làm rời trang', async () => {
  start();
  press('Đang gửi'); await calm();
  await pressBack(); await pressBack();
  expect(screen.getByRole('dialog', { name: 'khoá' })).toBeTruthy(); expect(shown()).toBe('list');
});

it('đi xem hợp đồng rồi quay về vẫn đứng ở hồ sơ đang xem', async () => {
  start();
  press('Mở chị Hoa'); press('Hồ sơ'); press('Mở hợp đồng'); expect(screen.getByText('Trang khác')).toBeTruthy();
  await pressBack(); expect(shown()).toBe('profile hoa');
});

it('bấm quay lại hai lần liền chỉ lùi một màn', async () => {
  start();
  press('Mở chị Hoa'); press('Hồ sơ'); press('Quay lại'); press('Quay lại'); await calm();
  expect(shown()).toBe('chat hoa');
});

it('máy tính không đụng tới lịch sử, và hồ sơ là nút bật tắt', async () => {
  start(false);
  const before = window.history.length;
  press('Mở chị Hoa'); expect(shown()).toBe('chat');
  press('Hồ sơ'); expect(shown()).toBe('profile');
  press('Hồ sơ'); expect(shown()).toBe('chat');
  press('Menu'); await calm(); press('Đóng menu'); await calm();
  press('Quay lại'); expect(shown()).toBe('list');
  expect(window.history.length).toBe(before);
});
