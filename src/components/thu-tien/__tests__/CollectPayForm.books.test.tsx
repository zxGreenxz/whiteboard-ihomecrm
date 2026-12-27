// @vitest-environment jsdom
// Sổ nhận theo hình thức trong form thu tiền (đợt 1 sửa phiếu, 25/09/2026):
// TM = sổ tiền mặt riêng (hiện, không chọn); TK/TT = chọn trong danh sách của
// toà; hình thức chưa có sổ ⇒ câu hướng dẫn + KHÔNG cho thu.
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CollectPayForm, type PayFormState } from '../CollectPayForm';
import type { CollectMethod } from '@/lib/collectPlan';

afterEach(cleanup);

const BOOKS = {
  TM: [{ id: 'hiep-thu', name: 'Hiệp Thu' }],
  TK: [
    { id: 'mbhiep', name: 'MBHIEP', isDefault: true },
    { id: 'tkhiep', name: 'TKHIEP' },
  ],
  TT: [],
};
const thieu = (m: CollectMethod) => `THIẾU SỔ ${m}`;

const lastState = (spy: ReturnType<typeof vi.fn>) => spy.mock.lastCall?.[0] as PayFormState;

describe('CollectPayForm — sổ nhận theo hình thức', () => {
  it.each([
    { from: 5_940_000, typed: undefined, expected: 3_967_000 },
    { from: 5_940_000, typed: 3_000_000, expected: 3_000_000 },
    { from: 5_940_000, typed: 5_940_000, expected: 5_940_000 },
    { from: undefined, typed: undefined, expected: 5_940_000 },
  ])('đọc lại nợ khi tắt thu theo hợp đồng, trước đó $from, nhập $typed', ({ from, typed, expected }) => {
    const onChange = vi.fn();
    const draw = (remaining: number, contractTotal?: number) => (
      <CollectPayForm remaining={remaining} contractTotal={contractTotal}
        books={BOOKS} canCredit onChange={onChange} />
    );
    const view = render(draw(5_940_000, from));
    if (typed != null) {
      fireEvent.change(screen.getByLabelText('Số tiền dòng 1'), { target: { value: '' } });
      fireEvent.change(screen.getByLabelText('Số tiền dòng 1'), { target: { value: String(typed) } });
    }
    view.rerender(draw(3_967_000));
    expect((screen.getByLabelText('Số tiền dòng 1') as HTMLInputElement).value).toBe(expected.toLocaleString('vi-VN'));
    expect(lastState(onChange).payload).toMatchObject({
      lines: [{ amount: expected }], changeAmount: expected === 5_940_000 ? 1_973_000 : 0,
    });
  });

  it.each([false, true])('nợ hợp đồng thay đổi giữ số đã nhập, chia hai dòng = %s', split => {
    const onChange = vi.fn();
    const draw = (total: number) => <CollectPayForm remaining={total} contractTotal={total}
      books={BOOKS} canCredit onChange={onChange} />;
    const view = render(draw(2_000_000));
    if (split) {
      fireEvent.click(screen.getByRole('button', { name: /Thêm phương thức/ }));
      fireEvent.change(screen.getByLabelText('Số tiền dòng 2'), { target: { value: '100000' } });
    } else {
      fireEvent.change(screen.getByLabelText('Số tiền dòng 1'), { target: { value: '700000' } });
    }
    view.rerender(draw(2_500_000));
    expect(lastState(onChange).payload?.lines.map(line => [line.method, line.amount]))
      .toEqual(split ? [['TM', 2_000_000], ['TK', 100_000]] : [['TM', 700_000]]);
  });

  it('marks and focuses zero amount on submit while keeping the form', async () => {
    const onChange=vi.fn();
    const view=render(<CollectPayForm remaining={0} books={BOOKS} canCredit onChange={onChange}/>);
    view.rerender(<CollectPayForm remaining={0} books={BOOKS} canCredit onChange={onChange} validationAttempt={1}/>);
    await waitFor(()=>expect(screen.getByLabelText('Số tiền dòng 1').getAttribute('aria-invalid')).toBe('true'));
    await waitFor(()=>expect(document.activeElement).toBe(screen.getByLabelText('Số tiền dòng 1')));
    expect(screen.getByText('Dòng 1: nhập số tiền lớn hơn 0 đồng.')).toBeTruthy();
  });
  it('marks an empty payment date and moves focus there',async()=>{
    const onChange=vi.fn();
    const view=render(<CollectPayForm remaining={1000} books={BOOKS} canCredit onChange={onChange}/>);
    fireEvent.change(screen.getByLabelText('Ngày thanh toán'),{target:{value:''}});
    view.rerender(<CollectPayForm remaining={1000} books={BOOKS} canCredit onChange={onChange} validationAttempt={1}/>);
    await waitFor(()=>expect(document.activeElement).toBe(screen.getByLabelText('Ngày thanh toán')));
    expect(screen.getByText('Chọn ngày thực thu hợp lệ.')).toBeTruthy();
    expect(lastState(onChange).canSubmit).toBe(false);
  });
  it('dòng tiền mặt đi vào sổ tiền mặt riêng, ô sổ bị khoá', async () => {
    const onChange = vi.fn();
    render(<CollectPayForm remaining={1_000_000} books={BOOKS} missingBookMessage={thieu} canCredit onChange={onChange} />);
    const book = screen.getByRole('combobox', { name: 'Sổ nhận TM' }) as HTMLSelectElement;
    expect(book.disabled).toBe(true);
    expect(book.value).toBe('hiep-thu');
    await waitFor(() => expect(lastState(onChange).payload?.lines).toEqual([
      { method: 'TM', amount: 1_000_000, accountId: 'hiep-thu' },
    ]));
  });

  it('chuyển khoản: mặc định sổ đầu danh sách, chọn được sổ phụ', async () => {
    const onChange = vi.fn();
    render(<CollectPayForm remaining={1_000_000} books={BOOKS} missingBookMessage={thieu} canCredit onChange={onChange} />);
    fireEvent.change(screen.getByRole('combobox', { name: 'Hình thức dòng 1' }), { target: { value: 'TK' } });
    const book = screen.getByRole('combobox', { name: 'Sổ nhận TK' }) as HTMLSelectElement;
    expect(book.disabled).toBe(false);
    expect(book.value).toBe('mbhiep');
    fireEvent.change(book, { target: { value: 'tkhiep' } });
    await waitFor(() => expect(lastState(onChange).payload?.lines).toEqual([
      { method: 'TK', amount: 1_000_000, accountId: 'tkhiep' },
    ]));
  });

  it('hình thức chưa có sổ: hiện câu hướng dẫn và chặn nút thu', async () => {
    const onChange = vi.fn();
    render(<CollectPayForm remaining={1_000_000} books={BOOKS} missingBookMessage={thieu} canCredit onChange={onChange} />);
    fireEvent.change(screen.getByRole('combobox', { name: 'Hình thức dòng 1' }), { target: { value: 'TT' } });
    expect(screen.getByRole('alert').textContent).toBe('THIẾU SỔ TT');
    await waitFor(() => expect(lastState(onChange).canSubmit).toBe(false));
    expect(lastState(onChange).payload).toBeNull();
  });

  it('người thu chưa có sổ tiền mặt riêng: dòng đầu vẫn là TM và bị chặn (không tự nhảy sang TK)', async () => {
    const onChange = vi.fn();
    render(
      <CollectPayForm
        remaining={500_000}
        books={{ ...BOOKS, TM: [] }}
        missingBookMessage={thieu}
        canCredit
        onChange={onChange}
      />,
    );
    expect((screen.getByRole('combobox', { name: 'Hình thức dòng 1' }) as HTMLSelectElement).value).toBe('TM');
    expect(screen.queryByRole('combobox', { name: 'Sổ nhận TM' })).toBeNull();
    expect(screen.getByRole('alert').textContent).toBe('THIẾU SỔ TM');
    await waitFor(() => expect(lastState(onChange).canSubmit).toBe(false));
  });

  it('thêm dòng ưu tiên hình thức đã có sổ', async () => {
    const onChange = vi.fn();
    render(<CollectPayForm remaining={1_000_000} books={BOOKS} missingBookMessage={thieu} canCredit onChange={onChange} />);
    fireEvent.click(screen.getByRole('button', { name: /Thêm phương thức/ }));
    expect((screen.getByRole('combobox', { name: 'Hình thức dòng 2' }) as HTMLSelectElement).value).toBe('TK');
    expect((screen.getByRole('combobox', { name: 'Sổ nhận TK' }) as HTMLSelectElement).value).toBe('mbhiep');
  });
});
