// @vitest-environment jsdom
// Đi qua lịch sử trình duyệt thật của jsdom: nút quay lại, lớp nổi và ba màn của điện thoại dùng chung một lịch sử.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, getConfig, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { BrowserRouter, Route, Routes, useNavigate } from 'react-router-dom';
import { useBackLevel, useBackLevels } from '../backLevels';
import { useChatView } from '../useChatView';

function Sheet({ name, open, locked, onClose }: { name: string; open: boolean; locked?: boolean; onClose: () => void }) {
  useBackLevel(open, () => { if (!locked) onClose(); });
  return open ? <div role="dialog" aria-label={name}><button type="button" onClick={onClose}>Đóng {name}</button></div> : null;
}
const calls: string[] = [];
function Page({ phone }: { phone: boolean }) {
  const { view, id, openChat, openProfile, back } = useChatView(phone);
  const [layer, setLayer] = useState<'menu' | 'gui' | 'khoa' | null>(null);
  const navigate = useNavigate();
  useBackLevels(phone);
  const close = () => { calls.push('đóng'); setLayer(null); };
  return (
    <main>
      <output>{view}{id ? ` ${id}` : ''}</output>
      <button type="button" onClick={() => openChat('hoa')}>Mở chị Hoa</button>
      <button type="button" onClick={() => { setLayer(null); openChat('minh'); }}>Mở anh Minh</button>
      <button type="button" onClick={openProfile}>Hồ sơ</button>
      <button type="button" onClick={back}>Quay lại</button>
      <button type="button" onClick={() => setLayer('menu')}>Menu</button>
      <button type="button" onClick={() => setLayer('gui')}>Gửi</button>
      <button type="button" onClick={() => setLayer('khoa')}>Đang gửi</button>
      <button type="button" onClick={() => { setLayer(null); back(); }}>Đánh dấu chưa đọc</button>
      <button type="button" onClick={() => navigate('/hop-dong')}>Mở hợp đồng</button>
      <Sheet name="menu" open={layer === 'menu'} onClose={close} />
      <Sheet name="gửi" open={layer === 'gui'} onClose={close} />
      <Sheet name="khoá" open={layer === 'khoa'} locked onClose={close} />
    </main>
  );
}
const start = (phone = true) => render(
  <BrowserRouter><Routes><Route path="/chat-zalo" element={<Page phone={phone} />} /><Route path="*" element={<p>Trang khác</p>} /></Routes></BrowserRouter>,
);
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const shown = () => screen.getByRole('status').textContent;
/**
 * Lịch sử của jsdom chạy không đồng bộ: nhường đủ lượt cho lần so nấc và các lần lùi nối nhau. Không bọc `act`, vì `act` giữ
 * lượt vẽ lại tới lúc kết thúc, còn trình duyệt thật vẽ ngay sau sự kiện quay lại.
 */
const calm = () => getConfig().asyncWrapper(async () => { for (let turn = 0; turn < 10; turn += 1) await new Promise(resolve => setTimeout(resolve, 0)); });
const pressBack = async () => { window.history.back(); await calm(); };

beforeEach(async () => { calls.length = 0; window.history.pushState(null, '', '/truoc-do'); window.history.pushState(null, '', '/chat-zalo'); });
afterEach(async () => { cleanup(); await calm(); vi.restoreAllMocks(); });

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
