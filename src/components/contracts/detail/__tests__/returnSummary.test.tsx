// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import type { ContractWithRelations } from '@/types/contract';
import { ContractInfoTab } from '../ContractInfoTab';
import { ContractTopBar } from '../desktop/ContractTopBar';
import { returnSummary } from '../returnSummary';

afterEach(cleanup);
const contract = { id: 'contract', status: 'TERMINATED', start_date: '2026-03-14', end_date: '2026-09-30',
  actual_end_date: '2026-10-03', contract_number: 'HD-DEMO' } as ContractWithRelations;
const noop = vi.fn();
function topBar(target: ContractWithRelations) {
  return <ContractTopBar contract={target} perms={null} outstandingAmount={0} isActive={target.status === 'ACTIVE'}
    daysRemaining={-87} totalDays={200} daysElapsed={287} onBack={noop} onEdit={noop} onPrint={noop} onShowQR={noop}
    onRenew={noop} onTransferRoom={noop} onMoveOut={noop} onTerminate={noop} onDelete={noop} />;
}

it.each(['desktop', 'mobile'])('dừng ở ngày trả phòng trên %s', device => {
  const view = render(<MemoryRouter>{device === 'desktop' ? topBar(contract) :
    <ContractInfoTab contract={contract} services={[]} customers={[]} depositVouchers={[]} onOpenCustomer={noop} />}
  </MemoryRouter>);
  expect(screen.getByText('03/10/2026')).toBeTruthy();
  expect(screen.getByText('Trả trễ 3 ngày')).toBeTruthy();
  expect(screen.getByText('Đã thuê 203 ngày')).toBeTruthy();
  expect(view.container.textContent).not.toMatch(/quá hạn|287|Tiến độ hợp đồng|Tổng thời hạn/i);
});
it('vẫn báo quá hạn khi khách chưa trả phòng', () => {
  const view = render(topBar({ ...contract, status: 'ACTIVE', actual_end_date: null }));
  expect(view.container.textContent).toContain('quá hạn 87 ngày');
});
it.each([['2026-09-29', 'Trả sớm 1 ngày'], ['2026-09-30', 'Trả đúng hạn'], [null, 'Đã thanh lý']])(
  'ngày trả %s không dùng ngày hiện tại', (date, timing) => {
    expect(returnSummary({ ...contract, actual_end_date: date })).toMatchObject({ timing });
  });
