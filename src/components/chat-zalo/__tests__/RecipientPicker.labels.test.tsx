// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import type { ZaloConversation, ZaloLabel } from '../types';

// .env của worktree có thể trỏ production: chặn mọi đường tới Supabase thật.
// RecipientPicker không được gọi DB — chạm vào client là test đỏ ngay.
vi.mock('@/integrations/supabase/client', () => ({
  supabase: new Proxy({}, { get: (_t, key) => { throw new Error(`RecipientPicker không được gọi supabase.${String(key)}`); } }),
}));

import RecipientPicker from '../automation/RecipientPicker';

afterEach(cleanup);

const conv = (id: string, accountId: string, labelIds: number[], kind: 'group' | 'sale' | 'tenant'): ZaloConversation => ({
  id, accountId, labelIds, name: `Hội thoại ${id}`, phone: '', sub: '', initials: id.slice(0, 2), tone: 'emerald',
  isGroup: kind === 'group', isSalePartner: kind === 'sale', profile: { kind: 'unknown' }, messages: [],
}) as unknown as ZaloConversation;

const labels: ZaloLabel[] = [
  { accountId: 'acc-ihome', accountName: 'Ihome', labelId: 1, name: 'Công việc', color: '#16a34a' },
  { accountId: 'acc-tam', accountName: 'Nguyễn Tâm', labelId: 1, name: 'Công việc', color: '#2563eb' },
  { accountId: 'acc-ihome', accountName: 'Ihome', labelId: 2, name: 'Môi giới', color: '#f59e0b' },
];

const conversations = [
  conv('nhom-ihome-1', 'acc-ihome', [1], 'group'),
  conv('sale-ihome-1', 'acc-ihome', [1, 2], 'sale'),
  conv('sale-ihome-2', 'acc-ihome', [2], 'sale'),
  conv('nhom-tam-1', 'acc-tam', [1], 'group'),
  // Khách thuê mang nhãn "Công việc" vẫn KHÔNG được hiện — nhãn chỉ thu hẹp.
  conv('khach-thue', 'acc-ihome', [1], 'tenant'),
];

function Harness({ initial = [], onChange }: { initial?: string[]; onChange?: (ids: string[]) => void }) {
  const [value, setValue] = useState<string[]>(initial);
  return (
    <RecipientPicker
      conversations={conversations}
      labels={labels}
      value={value}
      onChange={(ids) => { onChange?.(ids); setValue(ids); }}
    />
  );
}

const hien = (id: string) => screen.queryByText(`Hội thoại ${id}`) !== null;
const nut = (name: string | RegExp) => screen.getByRole('button', { name });
const bam = (name: string | RegExp) => fireEvent.click(nut(name));
const go = (value: string) => fireEvent.change(screen.getByPlaceholderText('Tìm nhóm hoặc môi giới'), { target: { value } });
/** Mở danh sách của LabelFilter thật rồi bấm một dòng. `dangLoc` là chữ trên nút khi đang lọc theo nhãn đó. */
const chonNhan = (dong: RegExp, dangLoc: string | RegExp = 'Phân loại') => { bam(dangLoc); bam(dong); };

it('chọn một phân loại chỉ hiện ứng viên mang nhãn đó, khách thuê có nhãn vẫn bị chặn', () => {
  render(<Harness />);
  // Chưa lọc: đủ 4 ứng viên (nhóm/sale).
  expect(nut('Chọn hết')).toBeTruthy();
  expect(screen.getAllByRole('checkbox')).toHaveLength(4);
  expect(hien('khach-thue')).toBe(false);

  chonNhan(/^Môi giới\s*Ihome$/);
  expect(nut(/^Môi giới/)).toBeTruthy();
  expect(hien('sale-ihome-1')).toBe(true);
  expect(hien('sale-ihome-2')).toBe(true);
  expect(hien('nhom-ihome-1')).toBe(false);
  expect(hien('nhom-tam-1')).toBe(false);
  expect(hien('khach-thue')).toBe(false);
  expect(nut('Chọn cả 2')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Chọn hết' })).toBeNull();

  // Tìm kiếm vẫn chạy chồng lên lọc nhãn.
  go('ihome-2');
  expect(hien('sale-ihome-1')).toBe(false);
  expect(hien('sale-ihome-2')).toBe(true);
  go('khong-co');
  expect(screen.getByText(/khớp «khong-co» trong phân loại «Môi giới · Ihome»/)).toBeTruthy();

  // Bỏ lọc: về lại danh sách đủ.
  go('');
  chonNhan(/^(Tất cả|Bỏ lọc)$/, /^Môi giới/);
  expect(nut('Chọn hết')).toBeTruthy();
  expect(hien('nhom-tam-1')).toBe(true);
});

it('chọn cả phân loại cộng dồn vào lựa chọn sẵn có, không xoá ai bị ẩn bởi bộ lọc', () => {
  const onChange = vi.fn();
  render(<Harness initial={['nhom-tam-1']} onChange={onChange} />);
  expect(screen.getByText('Đã chọn 1')).toBeTruthy();

  chonNhan(/^Môi giới\s*Ihome$/);
  bam('Chọn cả 2');
  expect(onChange).toHaveBeenLastCalledWith(['nhom-tam-1', 'sale-ihome-1', 'sale-ihome-2']);
  expect(screen.getByText('Đã chọn 3')).toBeTruthy();
  // Người đã chọn nhưng đang bị bộ lọc ẩn KHÔNG phải "người nhận lạc".
  expect(screen.queryByText(/không nhận được tin/)).toBeNull();

  // Bấm lại không nhân đôi id.
  bam('Chọn cả 2');
  expect(onChange).toHaveBeenLastCalledWith(['nhom-tam-1', 'sale-ihome-1', 'sale-ihome-2']);

  // "Bỏ hết" giữ hành vi cũ: bỏ cả nơi đang bị bộ lọc ẩn.
  bam('Bỏ hết');
  expect(onChange).toHaveBeenLastCalledWith([]);
  expect(screen.getByText('Đã chọn 0')).toBeTruthy();
});

it('hai nhãn trùng tên, trùng số ở hai nick là hai phân loại khác nhau', () => {
  const onChange = vi.fn();
  render(<Harness onChange={onChange} />);
  // Danh sách lựa chọn hiện tên nick kèm từng nhãn trùng tên.
  bam('Phân loại');
  expect(nut(/^Công việc\s*Ihome$/)).toBeTruthy();
  bam(/^Công việc\s*Nguyễn Tâm$/);
  expect(hien('nhom-tam-1')).toBe(true);
  expect(hien('nhom-ihome-1')).toBe(false);
  expect(hien('sale-ihome-1')).toBe(false);
  bam('Chọn cả 1');
  expect(onChange).toHaveBeenLastCalledWith(['nhom-tam-1']);

  chonNhan(/^Công việc\s*Ihome$/, /^Công việc/);
  expect(hien('nhom-ihome-1')).toBe(true);
  expect(hien('sale-ihome-1')).toBe(true);
  expect(hien('nhom-tam-1')).toBe(false);
  bam('Chọn cả 2');
  expect(onChange).toHaveBeenLastCalledWith(['nhom-tam-1', 'nhom-ihome-1', 'sale-ihome-1']);
});

it('không có nhãn nào thì không hiện bộ lọc phân loại', () => {
  render(<RecipientPicker conversations={conversations} value={[]} onChange={vi.fn()} />);
  expect(screen.queryByRole('button', { name: 'Phân loại' })).toBeNull();
  expect(nut('Chọn hết')).toBeTruthy();
  go('tam');
  expect(nut('Chọn cả 1')).toBeTruthy();
});

it('tìm môi giới bằng số điện thoại, gõ hay dán kiểu nào cũng ra', () => {
  const sale = [{ ...conv('co-so', 'acc-ihome', [], 'sale'), phone: '0900000201' }, conv('khong-so', 'acc-ihome', [], 'sale')] as ZaloConversation[];
  render(<RecipientPicker conversations={sale} value={[]} onChange={vi.fn()} />);
  for (const typed of ['0900000201', '0900 000 201', '+84 900 000 201']) {
    go(typed);
    expect(hien('co-so')).toBe(true);
    expect(hien('khong-so')).toBe(false);
    go('');
  }
});

it('nơi nick khác đang gửi rồi thì không chọn thêm được, «Chọn hết» cũng chừa ra; lỡ chọn ở cả hai thì vẫn bỏ được', () => {
  const onChange = vi.fn();
  const view = (value: string[]) => (
    <RecipientPicker conversations={conversations} value={value} onChange={onChange} takenBy={({ id }) => (id === 'nhom-ihome-1' ? 'Tâm' : undefined)} />
  );
  const { rerender } = render(view([]));
  const row = () => screen.getByRole('checkbox', { name: /nhom-ihome-1/ });
  expect(row()).toHaveProperty('disabled', true);
  expect(row().textContent).toContain('Đã chọn qua nick Tâm');
  bam('Chọn hết');
  expect(onChange).toHaveBeenLastCalledWith(['sale-ihome-1', 'sale-ihome-2', 'nhom-tam-1']);
  go('nhom-ihome');
  expect(nut('Chọn cả 0')).toHaveProperty('disabled', true);

  rerender(view(['nhom-ihome-1']));
  expect(row().textContent).toContain('Nick Tâm cũng đang gửi nơi này');
  fireEvent.click(row());
  expect(onChange).toHaveBeenLastCalledWith([]);
});

it('đánh dấu nhóm độc lập với chọn người nhận lịch', () => {
  const toggle = vi.fn();
  const choose = vi.fn();
  render(<RecipientPicker conversations={conversations} value={[]} onChange={choose} saleAction={{ toggle, pending: false }} />);
  bam('Đánh dấu là nhóm sale: Hội thoại nhom-ihome-1');
  expect(toggle).toHaveBeenCalledWith(conversations[0]);
  expect(choose).not.toHaveBeenCalled();
});

it('bỏ dấu sale được ở nhóm chưa nhận tin, nhóm đang nhận tin thì phải bỏ chọn trước', () => {
  const group = { ...conv('nhom-sale', 'acc-ihome', [], 'group'), isSalePartner: true } as ZaloConversation;
  const toggle = vi.fn();
  const view = (value: string[]) => <RecipientPicker conversations={[group]} value={value} onChange={vi.fn()} saleAction={{ toggle, pending: false }} />;
  const { rerender } = render(view(['nhom-sale']));
  expect(screen.queryByRole('button', { name: /nhóm sale/ })).toBeNull();
  rerender(view([]));
  bam('Bỏ khỏi nhóm sale: Hội thoại nhom-sale');
  expect(toggle).toHaveBeenCalledWith(group);
});

it('nơi đã chọn mà không còn nhận được tin thì nói ra, chỉ gỡ khi người dùng bấm', () => {
  const onChange = vi.fn();
  render(<Harness initial={['nhom-tam-1', 'khach-thue', 'da-roi-nhom']} onChange={onChange} />);
  expect(screen.getByText(/^2 nơi đã chọn không còn là nhóm hay môi giới/)).toBeTruthy();
  expect(onChange).not.toHaveBeenCalled();
  bam('Bỏ các nơi đó');
  expect(onChange).toHaveBeenLastCalledWith(['nhom-tam-1']);
  expect(screen.queryByText(/không nhận được tin/)).toBeNull();
});

it('chọn toà cho nhóm đang nhận tin; toà đã xoá vẫn hiện là đang giới hạn, không đọc thành «mọi toà»', () => {
  const onBuildingChange = vi.fn();
  const group = { ...conv('nhom-toa', 'acc-ihome', [], 'group'), threadId: 'thread-1' } as ZaloConversation;
  const view = (scope: Record<string, string>, value = ['nhom-toa']) => (
    <RecipientPicker
      conversations={[group]} value={value} onChange={vi.fn()} groupBuildings={scope} onBuildingChange={onBuildingChange}
      buildings={[{ id: 'toa-1', code: 'ABC', name: 'Toà ví dụ', address: null }]}
    />
  );
  const { rerender } = render(view({}));
  const note = () => screen.queryByText('Luôn gửi từng phòng kèm ảnh, gửi đủ rồi mới gửi câu liên hệ có @all.');
  expect(screen.getByText('Gửi phòng của mọi toà')).toBeTruthy();
  expect(note()).toBeNull();
  fireEvent.change(screen.getByLabelText('Phạm vi phòng của Hội thoại nhom-toa'), { target: { value: 'toa-1' } });
  expect(onBuildingChange).toHaveBeenCalledWith('thread-1', 'toa-1');
  rerender(view({ 'thread-1': 'toa-1' }));
  expect(screen.getByText('Chỉ gửi phòng toà ABC')).toBeTruthy();
  expect(note()).not.toBeNull();
  rerender(view({ 'thread-1': 'toa-da-xoa' }));
  expect(screen.getByText('Chỉ gửi phòng của một toà')).toBeTruthy();
  rerender(view({ 'thread-1': 'toa-1' }, []));
  expect(screen.queryByLabelText('Phạm vi phòng của Hội thoại nhom-toa')).toBeNull();
});
