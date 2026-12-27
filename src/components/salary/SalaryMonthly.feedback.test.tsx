// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
const anh = vi.hoisted(() => ({ coAnh: 1 }));
vi.mock('@/hooks/income-expenses/deferredPostingEvidence', () => ({
  useDeferredPostingEvidence: () => ({ readyCount: anh.coAnh, pendingUploads: [], ensureReady: async () => null, sendUrls: (send: (urls: string[]) => unknown) => send(['kho/anh.jpg']) }),
}));
vi.mock('@/components/thu-chi/AnhChungTu', () => ({ AnhChungTu: ({ error }: { error?: ReactNode }) => <div><button data-field-name="evidenceIds">Thêm chứng từ</button>{error}</div> }));
import { AdjustDialog, BulkPayoutDialog } from './SalaryMonthly';
import type { SalManager } from '@/lib/managerSalary';
const manager = {id:'staff',name:'An',short:'An',calc:{takehome:100},paid:0} as SalManager;
const bulk = {managers:[manager],waiting:new Set<string>(),accounts:[{id:'a',name:'Sổ A'}],period:{label:'Tháng 9',year:2026},onClose:vi.fn()};
beforeEach(()=>{anh.coAnh=1;bulk.onClose.mockClear();});
afterEach(cleanup);
describe('salary form feedback', () => {
  it('shows both missing fields and focuses the first in the adjustment form', async () => {
    const save = vi.fn();
    const {container} = render(<AdjustDialog m={manager} onClose={vi.fn()} onSave={save} />);
    fireEvent.click(screen.getByText('Lưu'));
    await screen.findByText('Nhập tên khoản thưởng/trừ.');
    expect(screen.getByText('Nhập số tiền lớn hơn 0 đồng.')).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(container.querySelector('[name="label"]')));
    expect(save).not.toHaveBeenCalled();
  });
  it('keeps the bulk dialog visible until the actual submission succeeds', async () => {
    render(<BulkPayoutDialog {...bulk} onPay={async () => {throw new Error('SQL internal');}} />);
    fireEvent.click(screen.getByRole('button', {name:'Chi'}));
    await screen.findByRole('alert');
    expect(bulk.onClose).not.toHaveBeenCalled();
    expect(document.body.textContent).not.toContain('SQL internal');
  });
});
describe('trả lương hàng loạt', () => {
  it('giữ đúng một sổ thì chọn sẵn sổ đó; gửi một lần cho mọi người kèm ảnh đã tải, xong thì đóng hộp', async () => {
    const pay = vi.fn(async () => undefined);
    render(<BulkPayoutDialog {...bulk} onPay={pay} />);
    fireEvent.click(screen.getByRole('button', {name:'Chi'}));
    await waitFor(() => expect(bulk.onClose).toHaveBeenCalled());
    expect(pay).toHaveBeenCalledWith({cashbookId:'a',paidOn:expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),note:'Lương Tháng 9/2026',attachmentUrls:['kho/anh.jpg'],rows:[{staffId:'staff',staffName:'An',amount:100}]});
  });
  it('giữ nhiều sổ thì phải tự chọn, và phải có ảnh: thiếu gì báo nấy, chưa chi đồng nào', async () => {
    anh.coAnh = 0;
    const pay = vi.fn(async () => undefined);
    render(<BulkPayoutDialog {...bulk} accounts={[{id:'a',name:'Sổ A'},{id:'b',name:'Sổ B'}]} onPay={pay} />);
    fireEvent.click(screen.getByRole('button', {name:'Chi'}));
    await screen.findByText('Chọn sổ quỹ chi lương.');
    expect(screen.getByText('Thêm ít nhất một ảnh chứng từ.')).toBeTruthy();
    expect(pay).not.toHaveBeenCalled();
    anh.coAnh = 1;
    fireEvent.change(screen.getByLabelText('Chi từ sổ'), {target:{value:'b'}});
    fireEvent.click(screen.getByRole('button', {name:'Chi'}));
    await waitFor(() => expect(pay).toHaveBeenCalledWith(expect.objectContaining({cashbookId:'b'})));
  });
  it('không giữ sổ nào thì nói rõ, không gửi', async () => {
    const pay = vi.fn(async () => undefined);
    render(<BulkPayoutDialog {...bulk} accounts={[]} onPay={pay} />);
    fireEvent.click(screen.getByRole('button', {name:'Chi'}));
    await screen.findByText('Bạn không giữ sổ quỹ nào nên chưa chi lương được.');
    expect(pay).not.toHaveBeenCalled();
  });
  it('ngày chi sau hôm nay thì báo, không gửi', async () => {
    const pay = vi.fn(async () => undefined);
    render(<BulkPayoutDialog {...bulk} onPay={pay} />);
    fireEvent.change(screen.getByLabelText('Ngày chi'), {target:{value:'2099-01-01'}});
    fireEvent.click(screen.getByRole('button', {name:'Chi'}));
    await screen.findByText('Ngày chi không được sau hôm nay.');
    expect(pay).not.toHaveBeenCalled();
  });
});

it.each(['-100','abc100','1.5'])('rejects invalid adjustment amount %s without rewriting the entered text',async value=>{
 const save=vi.fn();const {container}=render(<AdjustDialog m={manager} onClose={vi.fn()} onSave={save}/>);
 fireEvent.change(container.querySelector('[name="label"]')!,{target:{value:'Thưởng'}});
 const field=container.querySelector('[name="amount"]') as HTMLInputElement;
 fireEvent.change(field,{target:{value}});fireEvent.click(screen.getByText('Lưu'));
 await screen.findByText(value.startsWith('-')?'Số tiền không được âm.':'Nhập số tiền nguyên theo đồng, ví dụ 800.000; không nhập chữ hoặc số lẻ.');
 expect(field.value).toBe(value);expect(field.getAttribute('aria-invalid')).toBe('true');
 await waitFor(()=>expect(document.activeElement).toBe(field));expect(save).not.toHaveBeenCalled();
});
