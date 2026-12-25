// @vitest-environment jsdom
// Người không được xem số dư: chi tiết sổ hiện «—» như danh sách, không hiện «0 đ» (thấy trên TEST 25/12/2026).
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AccountWithBalance } from '@/hooks/useAccounts';

const h = vi.hoisted(() => ({ canonical: false, quyen: { data: undefined, isLoading: false, isError: false } as { data?: object; isLoading: boolean; isError: boolean }, hoi: vi.fn(), access: null as unknown, ten: { data: undefined, isLoading: false } as { data?: Map<string, string>; isLoading: boolean } }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: {} }));
vi.mock('@/hooks/useMyPermissions', () => ({ useMyPermissions: () => h.quyen }));
vi.mock('@/hooks/use-mobile', () => ({ useIsMobile: () => false }));
vi.mock('@/lib/financeV2Route', () => ({ useFinanceV2Routes: () => ({ getOrg: () => null, isLoading: false }), isCanonicalAccess: () => h.canonical }));
vi.mock('@/components/cashbooks/CashbookForm', () => ({
  // Máy chủ từ chối thì query thật báo lỗi; ở đây hỏi mà không có câu trả lời là lỗi.
  useCashbookAccessAdminV2: (_id: unknown, bat: boolean) => { h.hoi(bat); return { data: bat ? h.access : null, isLoading: false, isError: bat && !h.access }; },
  useCashbookOrgId: () => ({ data: null, isLoading: false, isError: false }),
  useProfileLabels: () => h.ten,
}));
vi.mock('@/components/cashbooks/CashbookStopAction', () => ({ default: () => null }));

import CashbookDetailDialog from '../CashbookDetailDialog';

const CO_QUYEN = { cashbooks: { share: { org_wide: true, building_ids: [] } } };

beforeEach(() => { h.canonical = false; h.quyen = { data: CO_QUYEN, isLoading: false, isError: false }; h.hoi.mockClear(); h.access = null; h.ten = { data: undefined, isLoading: false }; });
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
  h.canonical = true;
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

it('không có quyền chia sẻ sổ: không hỏi máy chủ, không có dòng phân quyền, không chữ đỏ', () => {
  h.canonical = true;
  h.quyen = { data: { cashbooks: { view: true } }, isLoading: false, isError: false };
  mo({ balance_visible: true });
  expect(h.hoi).toHaveBeenCalled();
  expect(h.hoi).not.toHaveBeenCalledWith(true);
  expect(document.body.textContent).not.toMatch(/Phân quyền sổ|Người giữ sổ|Người biết sổ|Chưa tải được/);
});

it('có quyền mà đọc hỏng, hoặc chưa đọc được quyền: vẫn nói chưa tải được; đang chờ quyền thì chưa hỏi, chưa báo', () => {
  h.canonical = true;
  mo({ balance_visible: true });
  expect(h.hoi).toHaveBeenLastCalledWith(true);
  expect(o('Phân quyền sổ:')).toBe('Chưa tải được phân quyền sổ');
  cleanup();
  h.quyen = { data: undefined, isLoading: false, isError: true };
  mo({ balance_visible: true });
  expect(o('Phân quyền sổ:')).toBe('Chưa tải được phân quyền sổ');
  cleanup(); h.hoi.mockClear();
  h.quyen = { data: undefined, isLoading: true, isError: false };
  mo({ balance_visible: true });
  expect(h.hoi).not.toHaveBeenCalledWith(true);
  expect(o('Phân quyền sổ:')).not.toMatch(/Chưa tải được|—/);
});

it('công ty chưa phân quyền sổ kiểu mới: vẫn dòng cũ, có quyền hay không cũng vậy', () => {
  for (const quyen of [CO_QUYEN, {}]) {
    h.quyen = { data: quyen, isLoading: false, isError: false };
    mo({ balance_visible: true });
    expect(o('Phân quyền sổ:')).toBe('—');
    cleanup();
  }
  expect(h.hoi).not.toHaveBeenCalledWith(true);
});

it('ngày đầu kỳ, ngày khoá, ngày ngưng dùng ghi ngày/tháng/năm', () => {
  mo({ balance_visible: true, initial_date: '2026-05-26', lock_date: '2026-11-30', stopped_at: '2026-12-25T05:00:00+00:00' });
  expect([o('Ngày chốt số dư đầu kỳ:'), o('Ngày khoá sổ:'), o('Ngưng dùng từ:')]).toEqual(['26/05/2026', '30/11/2026', '25/12/2026']);
});
