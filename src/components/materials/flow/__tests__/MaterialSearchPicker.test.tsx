// @vitest-environment jsdom
import { cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import MaterialSearchPicker from '../MaterialSearchPicker';
import { datLaiMayChu, hien, mayChu } from './mayChuKhoGia';

beforeEach(datLaiMayChu);
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it('tồn hiện theo đơn vị, giữ số lẻ và cảnh báo số âm', () => {
  const materials = mayChu.danhMuc.materials.slice(0, 3).map((item, index) => ({
    ...item, unit: 'cái', on_hand: [3, 2.5, -1][index],
  }));
  hien(<MaterialSearchPicker materials={materials} value={null} onPick={vi.fn()} />);
  expect(screen.getByText('cái · còn 3').classList.contains('text-amber-700')).toBe(false);
  expect(screen.getByText('cái · còn 2,5')).toBeTruthy();
  expect(screen.getByText('cái · còn −1').classList.contains('text-amber-700')).toBe(true);
});

it('mũi tên cuộn theo dòng hiện hành và Enter chọn đúng món', () => {
  const pick = vi.fn();
  hien(<MaterialSearchPicker materials={mayChu.danhMuc.materials} value={null} onPick={pick} />);
  const input = screen.getByRole('combobox');
  const options = screen.getAllByRole('option');
  const cuon = vi.fn();
  options[8].scrollIntoView = cuon;
  for (let i = 0; i < 9; i++) fireEvent.keyDown(input, { key: 'ArrowDown' });
  fireEvent.keyDown(input, { key: 'ArrowUp' });
  expect(cuon).toHaveBeenCalledTimes(2);
  expect(cuon).toHaveBeenCalledWith({ block: 'nearest' });
  expect(input.getAttribute('aria-activedescendant')).toBe(options[8].id);
  fireEvent.keyDown(input, { key: 'Enter' });
  const chosen = mayChu.danhMuc.materials.find(item => options[8].textContent?.startsWith(item.name));
  expect(pick).toHaveBeenCalledWith(chosen?.id);
});

it('mở ở mép dưới cuộn bộ chọn lên đầu, không cuộn lại khi gõ', () => {
  const cuon = vi.fn();
  const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView');
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: cuon });
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, window.innerHeight - 20, 320, 200));
  try {
    hien(<MaterialSearchPicker materials={mayChu.danhMuc.materials} value={null} onPick={vi.fn()} />);
    const input = screen.getByRole('combobox');
    expect(document.activeElement).toBe(input);
    expect(cuon).toHaveBeenCalledWith({ block: 'start' });
    fireEvent.change(input, { target: { value: 'day dien' } });
    expect(cuon).toHaveBeenCalledOnce();
  } finally {
    if (original) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', original);
    else Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
  }
});

it('ghim món đang dùng dù khác tên gốc, bỏ ghim khi gõ khác', () => {
  const pick = vi.fn();
  hien(<MaterialSearchPicker materials={mayChu.danhMuc.materials} value="day-dien" initialQuery="voi bep" onPick={pick} />);
  const input = screen.getByRole('combobox');
  expect(screen.getAllByRole('option')[0].getAttribute('aria-selected')).toBe('true');
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(pick).toHaveBeenCalledWith('day-dien');
  fireEvent.change(input, { target: { value: 'am sieu toc' } });
  expect(screen.queryByRole('option', { selected: true })).toBeNull();
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(pick).toHaveBeenLastCalledWith('am');
});

it('tạo món bằng Enter hay bấm đều dùng cùng tên và đơn vị', () => {
  const create = vi.fn();
  hien(<MaterialSearchPicker materials={[]} value={null} initialQuery="  Đai ống  " onCreate={create} onPick={vi.fn()} />);
  fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Enter' });
  fireEvent.click(screen.getByRole('option'));
  expect(create.mock.calls).toEqual(Array(2).fill([{ name: 'Đai ống', unit: 'cái', category_id: null }]));
});

it('Esc chỉ đóng bộ chọn, mũi tên mở lại danh sách', () => {
  const close = vi.fn();
  const parent = vi.fn();
  hien(
    <div role="dialog" onKeyDown={parent}>
      <MaterialSearchPicker materials={mayChu.danhMuc.materials} value={null} onPick={vi.fn()} onClose={close} />
    </div>,
  );
  const input = screen.getByRole('combobox');
  fireEvent.keyDown(input, { key: 'Escape' });
  expect(close).toHaveBeenCalledOnce();
  expect(parent).not.toHaveBeenCalled();
  expect(screen.queryByRole('listbox')).toBeNull();
  fireEvent.keyDown(input, { key: 'ArrowDown' });
  expect(screen.getByRole('listbox')).toBeTruthy();
});
