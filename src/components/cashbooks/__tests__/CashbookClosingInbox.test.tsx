// @vitest-environment jsdom
// Ngày chốt trong hộp «Đề nghị chốt sổ đang chờ» và danh sách biên bản hiện kiểu Việt Nam, không hiện 2026-12-23.
import { cleanup, render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';

vi.mock('@/hooks/useCashbookClosing', () => ({
  useCashbookClosings: () => ({
    data: {
      pending: [{ request_id: 'r1', cashbook_id: 'so-1', cashbook_name: 'Sổ thử', closed_through: '2026-12-23', proposed_by_name: 'An', confirmer_name: 'Bình', counted_balance: 1000, difference: 0, is_mine_to_confirm: false }],
      closures: [{ closure_id: 7, cashbook_id: 'so-1', cashbook_name: 'Sổ thử', closed_through: '2026-11-30', counted_balance: 1000, difference: 0 }],
    },
    error: null, isError: false, isLoading: false, isSuccess: true, status: 'success', fetchStatus: 'idle', refetch: vi.fn(),
  }),
}));
vi.mock('../ConfirmCashbookClosingDialog', () => ({ default: () => null }));

import CashbookClosingInbox from '../CashbookClosingInbox';

afterEach(cleanup);

it('đề nghị đang chờ và biên bản đã ký đều ghi ngày/tháng/năm', () => {
  render(<MemoryRouter><CashbookClosingInbox /></MemoryRouter>);
  const chu = document.body.textContent;
  expect(chu).toContain('An đề nghị chốt tới 23/12/2026');
  expect(chu).toContain('chốt tới 30/11/2026');
  expect(chu).not.toMatch(/2026-1[12]-/);
});
