// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useForm } from 'react-hook-form';
import { Form } from '@/components/ui/form';
import type { ContractFormData } from '@/lib/contractValidation';
import type { ContractFormState } from '../useContractFormState';
import { describeDepositAdjustment } from '@/lib/contractPriceAdjustment';
vi.mock('@/hooks/useMyPermissions', () => ({ useMyPermissions: () => ({ data: {} }) }));
vi.mock('@/lib/permissionPages', () => ({ canUse: () => false }));
import { RentDepositSection } from '../RentDepositSection';
afterEach(cleanup);
function Harness({ depositAccountsPending = false, edit = false, until = '2027-12-31', start = '2026-11-27' } = {}) {
  const form = useForm<ContractFormData>({ defaultValues: {
    start_date: start, start_billing_date: start, end_date: until, end_billing_date: '2026-12-05',
    rent_price: 4000000, total_deposit: 4000000, payment_cycle: 'MONTHLY', discount_months: 3, discount_amount_per_month: 300000 } });
  const state = { form, depositAccountsPending, isEditMode: edit, selectedBuildingId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', roomDefaultRent: 4000000,
    depositAdjustment: describeDepositAdjustment(4000000, 4000000), depositRows: [], orphanDepositVouchers: [], accounts: [] } as unknown as ContractFormState;
  return <Form {...form}><RentDepositSection {...state}/><output>{form.watch('end_billing_date')}</output></Form>;
}
it('does not let a contract-only editor fabricate a funding payer while converting legacy discounts', () => {
  render(<Harness/>);
  expect(screen.queryByRole('button', { name: 'Đối chiếu và chuyển sang lịch hỗ trợ' })).toBeNull();
  expect(screen.getByText(/Giảm tiền thuê cũ/)).toBeTruthy();
});

it('waits for the initial cashbook query before adding a receipt row', () => {
  const form = render(<Harness depositAccountsPending />);
  expect((screen.getByRole('button', { name: 'Đang tải sổ quỹ…' }) as HTMLButtonElement).disabled).toBe(true);
  form.rerender(<Harness />);
  expect((screen.getByRole('button', { name: 'Thêm lần cọc' }) as HTMLButtonElement).disabled).toBe(false);
});

function enter(date: string) {
  fireEvent.change(screen.getByLabelText('Đến ngày'), { target: { value: date } });
}

it.each(['2026-11-27', '2026-11-29'])('explains the period shift from %s and applies the last day only on confirmation', start => {
  render(<Harness start={start} />);
  expect(screen.queryByRole('alertdialog')).toBeNull();
  enter('30/12/2026');
  const dialog = screen.getByRole('alertdialog', { name: 'Kiểm tra ngày cuối tháng' });
  expect(dialog.textContent).toContain('Tháng 12/2026 kết thúc vào ngày 31/12/2026.');
  expect(dialog.textContent).toContain('kỳ 11/2026 thay vì kỳ 12/2026');
  expect(screen.getByText('2026-12-30')).toBeTruthy();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Chọn 31/12/2026' }));
  expect(screen.queryByRole('alertdialog')).toBeNull();
  expect(screen.getByDisplayValue('31/12/2026')).toBeTruthy();
  expect(screen.getByText('2026-12-31')).toBeTruthy();
});

it.each([
  ['05/01/2027', '31/01/2027'],
  ['27/02/2027', '28/02/2027'],
  ['28/02/2028', '29/02/2028'],
  ['29/04/2027', '30/04/2027'],
])('allows keeping a deliberate partial month for %s', (day, last) => {
  render(<Harness until="2028-12-31" />);
  enter(day);
  expect(screen.getByRole('button', { name: 'Chọn ' + last })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Giữ nguyên' }));
  fireEvent.blur(screen.getByLabelText('Đến ngày'));
  expect(screen.getByDisplayValue(day)).toBeTruthy();
  expect(screen.queryByRole('alertdialog')).toBeNull();
});

it('ignores incomplete input and real month ends, including leap years', () => {
  render(<Harness until="2028-12-31" />);
  for (const value of ['', '30/12/202', '31/12/2026', '28/02/2027', '30/04/2027', '29/02/2028']) {
    enter(value);
    expect(screen.queryByRole('alertdialog')).toBeNull();
  }
});

it('does not offer a day beyond the end of the contract', () => {
  render(<Harness until="2026-12-30" />);
  enter('30/12/2026');
  expect(screen.getByRole('alertdialog').textContent).toContain('ngoài thời hạn hợp đồng');
  expect(screen.queryByRole('button', { name: 'Chọn 31/12/2026' })).toBeNull();
});

it('leaves existing signed contracts alone', () => {
  render(<Harness edit />);
  enter('30/12/2026');
  expect(screen.queryByRole('alertdialog')).toBeNull();
  expect(screen.getByText('2026-12-30')).toBeTruthy();
});
