// @vitest-environment jsdom
// Người không được xem số dư: chi tiết sổ hiện «—» như danh sách, không hiện «0 đ» (thấy trên TEST 25/12/2026).
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AccountWithBalance } from '@/hooks/useAccounts';

const h = vi.hoisted(() => ({ access: null as unknown, ten: { data: undefined, isLoading: false } as { data?: Map<string, string>; isLoading: boolean } }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: {} }));
vi.mock('@/hooks/use-mobile', () => ({ useIsMobile: () => false }));
vi.mock('@/lib/financeV2Route', () => ({ useFinanceV2Routes: () => ({ getOrg: () => null, isLoading: false }), isCanonicalAccess: () => !!h.access }));
vi.mock('@/components/cashbooks/CashbookForm', () => ({
  useCashbookAccessAdminV2: () => ({ data: h.access, isLoading: false, isError: false }),
  useCashbookOrgId: () => ({ data: null, isLoading: false, isError: false }),
  useProfileLabels: () => h.ten,
}));
vi.mock('@/components/cashbooks/CashbookStopAction', () => ({ default: () => null }));

import CashbookDetailDialog from '../CashbookDetailDialog';

beforeEach(() => { h.access = null; h.ten = { data: undefined, isLoading: false }; });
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

it('người giữ sổ: có hồ sơ thì hiện tên, không đọc được thì «Không rõ tên», không hiện mã', () => {
  h.access = { custodians: [{ user_id: '11111111-aaaa' }, { user_id: '22222222-bbbb' }], knowers: [] };
  h.ten = { data: new Map([['11111111-aaaa', 'An']]), isLoading: false };
  mo({ balance_visible: true });
  expect(o('Người giữ sổ (CUSTODIAN):')).toBe('An, Không rõ tên');
  expect(o('Người biết sổ (KNOWER):')).toBe('—');
  cleanup();
  // Đang tải tên thì chưa nói là không rõ.
  h.ten = { data: undefined, isLoading: true };
  mo({ balance_visible: true });
  expect(o('Người giữ sổ (CUSTODIAN):')).not.toMatch(/Không rõ tên|11111111/);
});
