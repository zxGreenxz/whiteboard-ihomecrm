// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { Building, RoomStatus } from '../sampleData';
import DepositRoomPicker from '../DepositRoomPicker';

function building(name: string, code: string, ...statuses: RoomStatus[]): Building {
  return {
    id: code, code, name, area: '', district: '', address: '', manager: '', phone: '',
    lift: false, policy: '', floors: [], freeCount: 1, total: statuses.length,
    rooms: statuses.map((status, index) => ({
      id: code + index, no: 101 + index, code: String(101 + index), buildingId: code, buildingName: name,
      buildingArea: '', buildingAddr: '', floor: 1, type: '', price: 0, area: 0, status, amenities: [],
      availDate: null, imgCount: 0, phClass: '', x: 0, y: 0, w: 1, h: 1,
    })),
  };
}

const first = building('Vườn Lài', 'VL', 'free', 'rented', 'soon', 'locked');
const second = building('Đông Hồ', 'DH', 'pass');
const buildings = [first, second];
const search = () => screen.getByRole('searchbox');
const type = (value: string) => fireEvent.change(search(), { target: { value } });
const button = (name: string | RegExp) => screen.getByRole('button', { name });
afterEach(cleanup);

describe('chọn phòng trên giấy cọc', () => {
  it('hiện danh sách sale, tìm cả mã tòa và tên không dấu, phân biệt cùng số phòng', () => {
    const onSelect = vi.fn();
    render(<DepositRoomPicker buildings={buildings} roomId="" onSelect={onSelect} />);
    expect(screen.getAllByRole('button')).toHaveLength(3);
    expect(button(/101 · Vườn Lài Trống/)).toBeTruthy();
    expect(button(/103 · Vườn Lài Sắp trống/)).toBeTruthy();
    expect(button(/101 · Đông Hồ Khách nhờ sale/)).toBeTruthy();
    type('VL 101');
    expect(screen.getAllByRole('button')).toEqual([button(/Vườn Lài/)]);
    type('DONG 101 ho');
    expect(screen.getAllByRole('button')).toEqual([button(/Đông Hồ/)]);
    fireEvent.keyDown(search(), { key: 'Enter' });
    expect(onSelect).toHaveBeenCalledWith({ id: 'DH0', code: '101', buildingName: 'Đông Hồ', status: 'pass' });
  });

  it('giữ đúng phòng khi mở từ chi tiết, cho đổi bằng bàn phím và trở về bằng Escape', () => {
    const onSelect = vi.fn();
    render(<DepositRoomPicker buildings={buildings} roomId={first.rooms[0].id} onSelect={onSelect} />);
    expect(screen.queryByRole('searchbox')).toBeNull();
    expect(screen.getByText(/Vườn Lài/)).toBeTruthy();
    fireEvent.click(button('Đổi'));
    expect(document.activeElement).toBe(search());
    fireEvent.keyDown(search(), { key: 'ArrowDown' });
    expect(document.activeElement).toBe(button(/101 · Vườn Lài/));
    fireEvent.keyDown(button(/101 · Vườn Lài/), { key: 'ArrowDown' });
    fireEvent.keyDown(button(/103 · Vườn Lài/), { key: 'ArrowDown' });
    expect(document.activeElement).toBe(button(/Đông Hồ/));
    fireEvent.keyDown(button(/Đông Hồ/), { key: 'Escape' });
    expect(screen.queryByRole('searchbox')).toBeNull();
    expect(onSelect).not.toHaveBeenCalled();
    fireEvent.click(button('Đổi'));
    fireEvent.click(button(/Đông Hồ/));
    expect(onSelect).toHaveBeenCalledWith({ id: 'DH0', code: '101', buildingName: 'Đông Hồ', status: 'pass' });
  });

  it('không gửi biểu mẫu khi Enter chưa chọn được phòng, không cho nhập tay hoặc chọn khi bị khóa', () => {
    const onSelect = vi.fn();
    const mounted = render(<DepositRoomPicker buildings={buildings} roomId="" onSelect={onSelect} />);
    expect(fireEvent.keyDown(search(), { key: 'Enter' })).toBe(false);
    type('999');
    expect(screen.getByRole('status').textContent).toMatch(/Không tìm thấy/);
    expect(fireEvent.keyDown(search(), { key: 'Enter' })).toBe(false);
    type('');
    mounted.rerender(<DepositRoomPicker buildings={buildings} roomId="" onSelect={onSelect} disabled />);
    fireEvent.click(button(/Đông Hồ/));
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('bỏ chọn khi phòng đổi trạng thái, báo lỗi và mở lại danh sách', () => {
    const id = first.rooms[0].id;
    const mounted = render(<DepositRoomPicker buildings={buildings} roomId={id} onSelect={vi.fn()} />);
    const updated = [building('Vườn Lài', 'VL', 'rented')];
    mounted.rerender(<DepositRoomPicker buildings={updated} roomId={id} onSelect={vi.fn()} error="Chọn lại phòng." />);
    expect(screen.queryByText(/Vườn Lài/)).toBeNull();
    expect(screen.getByRole('status').textContent).toMatch(/không có phòng đang chào/);
    expect(search().getAttribute('aria-invalid')).toBe('true');
    expect(search().getAttribute('aria-describedby')).toBe(screen.getByRole('alert').id);
  });
});
