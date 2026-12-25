// @vitest-environment jsdom
// Người không được xem số dư: chi tiết sổ hiện «—» như danh sách, không hiện «0 đ» (thấy trên TEST 25/12/2026).
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import type { AccountWithBalance } from '@/hooks/useAccounts';

vi.mock('@/integrations/supabase/client', () => ({ supabase: {} }));
vi.mock('@/hooks/use-mobile', () => ({ useIsMobile: () => false }));
vi.mock('@/lib/financeV2Route', () => ({ useFinanceV2Routes: () => ({ getOrg: () => null, isLoading: false }), isCanonicalAccess: () => false }));
vi.mock('@/components/cashbooks/CashbookForm', () => ({
  useCashbookAccessAdminV2: () => ({ data: null, isLoading: false, isError: false }),
  useCashbookOrgId: () => ({ data: null, isLoading: false, isError: false }),
  useProfileLabels: () => ({ data: undefined }),
}));
vi.mock('@/components/cashbooks/CashbookStopAction', () => ({ default: () => null }));

import CashbookDetailDialog from '../CashbookDetailDialog';

afterEach(cleanup);
const mo = (them: Partial<AccountWithBalance>) => render(
  <MemoryRouter>
    <CashbookDetailDialog open onOpenChange={vi.fn()} onEdit={vi.fn()} onDelete={vi.fn()} onReopenHistory={vi.fn()}
      account={{ id: 'so-1', name: 'Sổ thử', organization_id: 'org-1', ...them } as AccountWithBalance} />
  </MemoryRouter>,
);
const o = (nhan: string) => screen.getByText(nhan).nextElementSibling?.textContent;

it('không được xem số dư thì cả số đầu kỳ và số hiện tại là gạch ngang', () => {
  mo({ balance_visible: false, initial_amount: 0, current_amount: null as unknown as number });
  expect([o('Số dư đầu kỳ:'), o('Số dư hiện tại:')]).toEqual(['—', '—']);
});

it('được xem thì hiện đúng số, kể cả 0', () => {
  mo({ balance_visible: true, initial_amount: 0, current_amount: 2_165_000 });
  expect(o('Số dư đầu kỳ:')).toMatch(/^0/);
  expect(o('Số dư hiện tại:')).toMatch(/2\.165\.000/);
});
