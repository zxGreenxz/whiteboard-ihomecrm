// @vitest-environment jsdom
import { useState } from 'react';
import { cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { phieu, viecGan } from '@/lib/materials/__tests__/mauKhoVatTu';
import { buildReceiptDraft, draftFromReceipt, toReceiveInput } from '@/lib/materials/receiptDraft';
import type { ReceiptDraft } from '@/types/materialFlow';
import { draftToStore } from '../ReceiptDraftUtils';
import ReceiptLineEditor from '../ReceiptLineEditor';
import { chonDungCho, datLaiMayChu, flowApiGia, go, hien, mayChu } from './mayChuKhoGia';

beforeEach(datLaiMayChu);
afterEach(cleanup);

function moMon() {
  const voucher = phieu({
    name: 'mua 10 bóng đèn', total_amount: 280_000,
    jobs: [viecGan({ title: 'Thay bóng đèn' }), viecGan({ id: 'cv-2', title: 'Lắp đèn' })],
  });
  mayChu.phieu = [voucher];
  const initial = buildReceiptDraft(voucher, mayChu.danhMuc, null);
  const change = vi.fn<(draft: ReceiptDraft) => void>();
  function Mon() {
    const [draft, setDraft] = useState(initial);
    return <ReceiptLineEditor
      voucher={voucher} draft={draft} line={draft.lines[0]!} lineIndex={0} materials={mayChu.danhMuc.materials}
      pickerKey={null} busy={false} problems={[]} onPickerChange={vi.fn()} onRemove={vi.fn()}
      onChange={next => {
        change(next);
        setDraft(next);
      }}
    />;
  }
  hien(<Mon />);
  const mon = screen.getByRole('group', { name: 'Món 1' });
  chonDungCho(mon, /Thay bóng đèn/);
  return { voucher, mon, nhap: () => change.mock.lastCall![0] };
}

const dungNgay = () => (screen.getByLabelText('Dùng ngay') as HTMLInputElement).value;

it('gõ lại 12 bóng, đổi việc rồi chuyển sang tại phòng vẫn dùng 3 và cất 9', () => {
  const { mon, nhap } = moMon();
  go(mon, 'Dùng ngay', '3');
  const o = screen.getByLabelText('Số lượng');
  for (const value of ['', '1', '12']) fireEvent.change(o, { target: { value } });
  expect(dungNgay()).toBe('3');
  chonDungCho(mon, /Lắp đèn/);
  expect(nhap().lines[0]?.use).toEqual({ target: 'JOB', job_id: 'cv-2', quantity: 3 });
  chonDungCho(mon, /Tại G03/);
  expect(nhap().lines[0]?.use).toEqual({ target: 'PLACE', quantity: 3 });
  expect(mon.textContent).toContain('cất kho 9');
});

it('đổi nơi khi số mua đang thấp vẫn nhớ số muốn dùng, gõ số mới thì thay ý cũ', () => {
  const { mon } = moMon();
  go(mon, 'Dùng ngay', '4');
  go(mon, 'Số lượng', '2');
  chonDungCho(mon, /Tại G03/);
  go(mon, 'Số lượng', '8');
  expect(dungNgay()).toBe('4');
  go(mon, 'Dùng ngay', '2,5');
  go(mon, 'Số lượng', '9');
  expect(dungNgay()).toBe('2,5');
  go(mon, 'Dùng ngay', '9');
  go(mon, 'Số lượng', '12');
  expect(dungNgay()).toBe('12');
});

it('từ cất kho sang dùng tại phòng thì dùng hết theo số mua mới', () => {
  const { mon, nhap } = moMon();
  go(mon, 'Dùng ngay', '3');
  chonDungCho(mon, /Cất vào kho/);
  expect(nhap().lines[0]?.use).toBeNull();
  chonDungCho(mon, /Tại G03/);
  expect(nhap().lines[0]?.use_wanted).toBe('all');
  go(mon, 'Số lượng', '12');
  expect(dungNgay()).toBe('12');
});

it('sửa thành tiền vẫn nhớ số muốn dùng; bản để lưu thì bỏ số đó', () => {
  const { mon, nhap } = moMon();
  go(mon, 'Dùng ngay', '3');
  go(mon, 'Số lượng', '2');
  go(mon, 'Thành tiền', '56000');
  expect(nhap().lines[0]?.use_wanted).toBe(3);
  const saved = draftToStore(nhap()).lines[0];
  expect(saved).toMatchObject({ quantity: 2, use: { quantity: 2 }, line_total: 56_000 });
  expect(saved).not.toHaveProperty('use_wanted');
  go(mon, 'Số lượng', '10');
  expect(dungNgay()).toBe('3');
});

it('mở lại phiếu đã nhập giữ số dùng cho việc khi gõ lại số mua', async () => {
  const { mon, nhap, voucher } = moMon();
  go(mon, 'Dùng ngay', '3');
  go(mon, 'Số lượng', '1');
  go(mon, 'Số lượng', '12');
  await flowApiGia.receiveVoucher(toReceiveInput({ voucher, draft: nhap(), requestId: 'nhap', expectedPurchaseId: null }));
  const saved = draftFromReceipt(voucher, voucher.receipt!);
  expect(saved.lines[0]).toMatchObject({ origin: 'saved', quantity: 12, use: { target: 'JOB', job_id: 'cv-1', quantity: 3 } });
  expect(saved.lines[0]).not.toHaveProperty('use_wanted');
});
