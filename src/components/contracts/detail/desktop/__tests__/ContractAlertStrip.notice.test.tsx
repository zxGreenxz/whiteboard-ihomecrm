// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { ContractWithRelations } from '@/types/contract';
import { MemoryRouter } from 'react-router-dom';
import { ContractAlertStrip } from '../ContractAlertStrip';

afterEach(cleanup);
it('keeps a due or overdue notice actionable while the contract is active', () => {
  const manage = vi.fn();
  const props = {contract:{expected_move_out_date:'2026-09-27',deposit_remaining:0} as ContractWithRelations,
    isActive:true,isExpiringSoon:false,daysRemaining:90,sideLoadErrors:[],pendingForfeitCount:0,pendingRefundCount:0,pendingRefundVouchers:[]};
  render(<ContractAlertStrip {...props} today="2026-09-28" onManageNotice={manage} />);
  screen.getByText(/Đã quá ngày dự kiến trả phòng/);
  fireEvent.click(screen.getByRole('button',{name:'Sửa / hủy báo trả phòng'}));
  expect(manage).toHaveBeenCalledOnce();
});

const strip = { isActive: true, isExpiringSoon: false, daysRemaining: 90, sideLoadErrors: [], pendingForfeitCount: 0, pendingRefundCount: 0, pendingRefundVouchers: [] };
it('chỉ nhắc thiếu cọc khi hợp đồng còn hiệu lực', () => {
  const contract = { deposit_remaining: 500_000 } as ContractWithRelations;
  const { rerender, container } = render(<ContractAlertStrip {...strip} contract={contract} />);
  expect(screen.getByText(/Còn thiếu .* tiền cọc/)).toBeTruthy();
  rerender(<ContractAlertStrip {...strip} contract={contract} isActive={false} />);
  expect(container.textContent).toBe('');
});
it('phiếu trả khách chưa chi có nút mở đúng phiếu', () => {
  render(<MemoryRouter><ContractAlertStrip {...strip} contract={{} as ContractWithRelations} isActive={false}
    pendingRefundCount={1} pendingRefundVouchers={[{ id: 'phieu-hoan', code: 'PC-DEMO' }]} /></MemoryRouter>);
  expect(screen.getByRole('link', { name: 'Mở phiếu PC-DEMO' }).getAttribute('href')).toBe('/income-expense/voucher/phieu-hoan');
});
