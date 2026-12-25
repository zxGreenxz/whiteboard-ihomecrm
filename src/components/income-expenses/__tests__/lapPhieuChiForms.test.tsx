// @vitest-environment jsdom
// Ba form lập phiếu CHI (Thu chi, phiếu tổng, tạo nhanh) theo cùng một luật: người lập đang giữ sổ và có ảnh thì lưu là
// Đã chi, thiếu một điều thì phiếu lưu ở Chưa chi. Chốt điều người dùng thấy và dữ liệu gửi đi:
//   1. ô Sổ quỹ chỉ có sổ mình đang giữ, kèm lời nhắc; bỏ trống sổ và ảnh vẫn lưu được;
//   2. sổ không giữ không bao giờ đi ngầm theo phiếu;
//   3. phiếu chi lặp lại không còn công tắc tự duyệt. Phiếu thu giữ luật cũ.
import type { ReactNode } from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IncomeExpenseWithRelations } from '@/hooks/income-expenses/types';

const h = vi.hoisted(() => ({
  mobile: false,
  vai: undefined as { cashbook_id: string; possession_kind: string }[] | undefined,
  luuMot: vi.fn(),
  luuTong: vi.fn(),
  detail: null as unknown,
}));

vi.mock('sonner', () => ({ toast: { error: vi.fn(), warning: vi.fn(), success: vi.fn(), info: vi.fn() } }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { from: vi.fn(), rpc: vi.fn(), auth: { getUser: vi.fn() } } }));
vi.mock('@/lib/authSession', () => ({ getSessionUser: async () => ({ id: 'u1' }) }));
vi.mock('@/contexts/OrganizationContext', () => ({ useOrganization: () => ({ selectedOrganizationId: 'o1' }) }));
vi.mock('@/hooks/useIncomeExpenses', () => ({
  useCreateIncomeExpense: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useCreateIncomeExpenseBatch: () => ({ mutateAsync: h.luuTong, isPending: false }),
}));
vi.mock('@/hooks/income-expenses/formCreatePending', () => ({
  createVoucherFromForm: (data: unknown) => h.luuMot(data),
  pendingCreateElsewhere: () => null,
  voucherFormCreateKey: () => 'k',
}));
vi.mock('@/hooks/income-expenses/detailRead', () => ({
  useIncomeExpenseDetail: () => ({ data: h.detail, isFetching: false, isError: false, isSuccess: true, isFetchedAfterMount: true, refetch: vi.fn() }),
}));
vi.mock('@/hooks/thu-chi/useThuChiSua', () => ({ useThuChiSua: () => ({ mutateAsync: vi.fn(), isPending: false }) }));
vi.mock('@/hooks/thu-chi/useThuChiNut', () => ({ useThuChiNut: () => ({ data: {}, isFetching: false, refetch: vi.fn() }) }));
vi.mock('@/hooks/income-expenses/forfeitKqkd', () => ({ useSetForfeitVoucherKqkd: () => ({ mutateAsync: vi.fn(), isPending: false }) }));
vi.mock('@/hooks/income-expenses/financeV2Mutations', () => ({ useMyCashbookAccessV2: () => ({ data: h.vai }) }));
vi.mock('@/hooks/useDepositIncomeHold', () => ({ useDepositIncomeHold: () => ({ data: null, isError: false, isLoading: false, refetch: vi.fn() }) }));
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ data: { id: 'u1' } }) }));
vi.mock('@/hooks/useIsAdmin', () => ({ useIsAdmin: () => ({ data: false }) }));
vi.mock('@/hooks/useIsCompanyOwner', () => ({ useIsCompanyOwner: () => ({ data: false }) }));
vi.mock('@/hooks/useMyPermissions', () => ({ useMyPermissions: () => ({ data: undefined }) }));
vi.mock('@/hooks/useCanManageIeTypes', () => ({ useCanManageIeTypes: () => ({ canManage: false }) }));
vi.mock('@/hooks/use-mobile', () => ({ useIsMobile: () => h.mobile }));
vi.mock('@/hooks/useIncomeExpenseFormScope', () => ({
  useIncomeExpenseFormBuildings: () => ({ data: [{ id: 'b1', name: '1392QT', code: '1392QT', managed: true }] }),
  useIncomeExpenseFormRooms: () => ({ data: [] }),
}));
vi.mock('@/hooks/useAccounts', () => ({
  useAccounts: () => ({ data: [
    { id: 'so-khac', name: 'Sổ người khác', bank_name: null, is_virtual: false },
    { id: 'so-giu', name: 'Sổ tôi giữ', bank_name: null, is_virtual: false },
    { id: 'so-biet', name: 'Sổ tôi chỉ biết', bank_name: null, is_virtual: false },
    { id: 'so-ao', name: 'Sổ nội bộ', bank_name: null, is_virtual: true },
  ] }),
}));
vi.mock('@/hooks/useContracts', () => ({ useContractsLegacy: () => ({ data: [] }) }));
vi.mock('@/hooks/useIncomeExpenseTypes', () => ({
  useIncomeExpenseTypes: (kind: string) => ({ data: kind === 'expense' ? [{ id: 't1', name: 'Sửa chữa', category: 'Khác', type: 'expense', is_deposit: false }] : [] }),
  useCreateIncomeExpenseType: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));
vi.mock('@/hooks/useVoucherSlotWarning', () => ({
  useVoucherSlotWarning: () => ({ data: [], status: 'success', fetchStatus: 'idle', isLoading: false, isError: false, error: null, refetch: vi.fn() }),
}));
vi.mock('@/hooks/useProfitPostLock', () => ({ useProfitLockedMonthsForForm: () => ({ data: undefined }) }));
vi.mock('../IncomeExpenseItemSelector', () => ({
  default: ({ open, onSelect, onOpenChange }: { open: boolean; onSelect: (items: { id: string; name: string }[]) => void; onOpenChange: (open: boolean) => void }) =>
    (open ? <button type="button" onClick={() => { onSelect([{ id: 't1', name: 'Sửa chữa' }]); onOpenChange(false); }}>Chọn sửa chữa</button> : null),
}));
vi.mock('../QuickCategoryInput', () => ({
  default: ({ value, onChange, onSelect }: { value: string; onChange: (v: string) => void; onSelect: (t: { id: string; name: string; category: string; type: 'expense' }) => void }) => (
    <>
      <input aria-label="Nhập nhanh" value={value} onChange={(e) => onChange(e.target.value)} />
      <button type="button" onClick={() => onSelect({ id: 't1', name: 'Sửa chữa', category: 'Khác', type: 'expense' })}>chọn Sửa chữa</button>
    </>
  ),
}));
vi.mock('@/components/income-expense-types/CategoryCombobox', () => ({ default: () => null }));
vi.mock('../AttachmentUpload', () => ({
  default: ({ onChange }: { onChange: (urls: string[]) => void }) => <button type="button" onClick={() => onChange(['https://kho.test/anh.jpg'])}>Thêm ảnh</button>,
}));
// Hai loại ô chọn thay bằng <select> thật để bấm được trong jsdom.
vi.mock('@/components/ui/searchable-select', () => ({
  SearchableSelect: ({ options, onValueChange, value, disabled }: { options: { value: string; label: string }[]; onValueChange: (v: string) => void; value?: string; disabled?: boolean }) => (
    <select value={value ?? ''} disabled={disabled} onChange={(e) => onValueChange(e.target.value)}>
      <option value="">(trống)</option>
      {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
    </select>
  ),
}));
vi.mock('@/components/ui/select', () => ({
  Select: ({ value, onValueChange, children }: { value: string; onValueChange: (v: string) => void; children: ReactNode }) =>
    <select value={value} onChange={(e) => onValueChange(e.target.value)}><option value="">(trống)</option>{children}</select>,
  SelectContent: ({ children }: { children: ReactNode }) => <>{children}</>,
  SelectGroup: ({ children }: { children: ReactNode }) => <>{children}</>,
  SelectItem: ({ value, children }: { value: string; children: ReactNode }) => <option value={value}>{children}</option>,
  SelectLabel: () => null, SelectTrigger: () => null, SelectValue: () => null,
}));

import IncomeExpenseForm from '../IncomeExpenseForm';
import IncomeExpenseBatchForm from '../IncomeExpenseBatchForm';
import IncomeExpenseQuickCreateDialog from '../IncomeExpenseQuickCreateDialog';

class ResizeObserverGia { observe() {} unobserve() {} disconnect() {} }
vi.stubGlobal('ResizeObserver', ResizeObserverGia);

const TOI_GIU = [{ cashbook_id: 'so-giu', possession_kind: 'CUSTODIAN' }, { cashbook_id: 'so-biet', possession_kind: 'KNOWER' }];
const NHAC = 'Chọn sổ bạn đang giữ. Có ảnh và đúng sổ thì lưu là Đã chi.';
const NHAC_KHONG_GIU = 'Bạn chưa giữ sổ quỹ nào. Phiếu lưu ở Chưa chi, người giữ sổ sẽ bấm Chi.';
type DaGui = { type: string; account_id: string | null; attachments: string[] };

const oCo = (chu: string) => screen.getAllByRole('combobox').find((el) => within(el).queryByText(chu)) as HTMLSelectElement | undefined;
const oSo = () => oCo('Chưa chọn')!;
const cacSo = (o: HTMLSelectElement) => [...o.options].map((item) => item.textContent).filter((ten) => ten !== '(trống)');
const daGui = () => (h.luuMot.mock.calls[0] ?? h.luuTong.mock.calls[0])?.[0] as DaGui | undefined;

const dienPhieu = { building_id: 'b1', name: 'Sửa ống nước', items: [{ income_expense_type_id: 't1', type_name: 'Sửa chữa', quantity: 1, unit_price: 500_000 }] };

const CAC_FORM = [
  {
    ten: 'form Thu chi',
    mo: () => { render(<IncomeExpenseForm open onOpenChange={() => {}} voucher={null} defaultType="EXPENSE" defaultPrefill={dienPhieu} />); },
    luu: () => fireEvent.click(screen.getByTestId('ie-form-save')),
  },
  {
    ten: 'phiếu tổng',
    mo: () => {
      render(<IncomeExpenseBatchForm open onOpenChange={() => {}} defaultType="EXPENSE" />);
      fireEvent.change(screen.getByPlaceholderText('VD: Vệ sinh máy lạnh + sửa máy giặt T5/2026'), { target: { value: 'Sửa ống nước' } });
      fireEvent.click(screen.getByRole('button', { name: 'Thêm hạng mục' }));
      fireEvent.click(screen.getByText('Chọn sửa chữa'));
      fireEvent.change(oCo('1392QT')!, { target: { value: 'b1' } });
      const tien = screen.getByRole('textbox', { name: 'Số tiền hạng mục 1' });
      fireEvent.focus(tien);
      fireEvent.change(tien, { target: { value: '500000' } });
    },
    luu: () => fireEvent.click(screen.getByRole('button', { name: 'Lưu 1 phiếu' })),
  },
  {
    ten: 'tạo nhanh',
    mo: () => {
      render(<IncomeExpenseQuickCreateDialog open onOpenChange={() => {}} defaultType="EXPENSE" />);
      const o = screen.getByLabelText('Nhập nhanh') as HTMLInputElement;
      fireEvent.change(o, { target: { value: 'toa 1392QT ' } });
      fireEvent.click(screen.getByText('chọn Sửa chữa'));
      fireEvent.change(o, { target: { value: `${o.value}500` } });
    },
    luu: () => fireEvent.click(screen.getByRole('button', { name: 'Lưu phiếu chi' })),
  },
];

beforeEach(() => {
  h.mobile = false;
  h.vai = TOI_GIU;
  h.detail = null;
  h.luuMot.mockReset().mockResolvedValue({ id: 'v-moi' });
  h.luuTong.mockReset().mockResolvedValue([]);
});
afterEach(cleanup);

describe.each([['máy tính', false], ['điện thoại', true]] as const)('Lập phiếu chi trên %s', (_man, mobile) => {
  beforeEach(() => { h.mobile = mobile; });

  describe.each(CAC_FORM)('$ten', ({ mo, luu }) => {
    it('ô Sổ quỹ chỉ có sổ mình đang giữ, kèm lời nhắc; không chữ nào nói tới duyệt', () => {
      mo();
      expect(cacSo(oSo())).toEqual(['Chưa chọn', 'Sổ tôi giữ']);
      expect(screen.getByText(NHAC)).toBeTruthy();
      expect(document.body.textContent).not.toMatch(/duyệt/i);
    });

    it('không chọn sổ, chưa có ảnh ⇒ vẫn lưu được, sổ để trống', async () => {
      mo();
      fireEvent.change(oSo(), { target: { value: '__none__' } });
      luu();
      await waitFor(() => expect(daGui()).toBeDefined());
      expect(daGui()).toMatchObject({ type: 'EXPENSE', attachments: [] });
      expect(daGui()!.account_id || null).toBeNull();
    });

    it('chọn sổ mình giữ và thêm ảnh ⇒ cả hai đi theo phiếu', async () => {
      mo();
      fireEvent.change(oSo(), { target: { value: 'so-giu' } });
      fireEvent.click(screen.getByText('Thêm ảnh'));
      luu();
      await waitFor(() => expect(daGui()).toBeDefined());
      expect(daGui()).toMatchObject({ type: 'EXPENSE', account_id: 'so-giu', attachments: ['https://kho.test/anh.jpg'] });
    });

    it('không giữ sổ nào ⇒ nói rõ người giữ sổ sẽ bấm Chi, vẫn lưu được', async () => {
      h.vai = [];
      mo();
      expect(cacSo(oSo())).toEqual(['Chưa chọn']);
      expect(screen.getByText(NHAC_KHONG_GIU)).toBeTruthy();
      luu();
      await waitFor(() => expect(daGui()).toBeDefined());
      expect(daGui()!.account_id || null).toBeNull();
    });
  });
});

describe('Form Thu chi: sổ không giữ không đi ngầm theo phiếu chi', () => {
  it('đang lập phiếu thu vào sổ mình chỉ biết rồi đổi sang phiếu chi ⇒ bỏ chọn sổ đó', async () => {
    render(<IncomeExpenseForm open onOpenChange={() => {}} voucher={null} defaultType="INCOME" defaultPrefill={dienPhieu} />);
    fireEvent.change(oCo('Sổ tôi chỉ biết')!, { target: { value: 'so-biet' } });
    expect(oCo('Sổ tôi chỉ biết')!.value).toBe('so-biet');
    fireEvent.mouseDown(screen.getByRole('tab', { name: /Phiếu chi/ }), { button: 0 });
    await waitFor(() => expect(oSo().value).toBe(''));
    expect(cacSo(oSo())).toEqual(['Chưa chọn', 'Sổ tôi giữ']);
  });

  it('tạo bản sao phiếu chi của người khác ⇒ không gửi sổ của người đó', async () => {
    const goc = {
      detail_read: { complete: true, expected_item_count: 1 }, id: 'v-goc', code: 'PC2612001', type: 'EXPENSE', name: 'Sửa ống nước',
      building_id: 'b1', building_name: '1392QT', room_id: null, tenant_id: null, contract_id: null, payer_name: null, receive_bank_account: null,
      receive_bank_name: null, account_id: 'so-khac', voucher_date: '2026-12-20', business_result_accounting: null, repeat_cycle: 'NONE',
      repeat_infinity: false, repeat_count: 0, attachments: [], approval_status: 'APPROVED', posting_status: 'POSTED', approval_version: 2,
      system_source: null, invoice_id: null, shareholder_id: null, total_amount: 500_000, updated_at: '2026-12-20T00:00:00Z',
      items: [{ id: 'i1', income_expense_id: 'v-goc', income_expense_type_id: 't1', type_name: 'Sửa chữa', category: null, is_deposit: false,
        description: null, quantity: 1, unit_price: 500_000, amount: 500_000, start_date: '2026-12-01', end_date: '2026-12-31' }],
    } as unknown as IncomeExpenseWithRelations;
    h.detail = goc;
    render(<IncomeExpenseForm open onOpenChange={() => {}} copyFrom={goc} />);
    await waitFor(() => expect(oSo().value).toBe(''));
    fireEvent.click(screen.getByTestId('ie-form-save'));
    await waitFor(() => expect(daGui()).toBeDefined());
    expect(daGui()!.account_id || null).toBeNull();
  });
});

describe('Form Thu chi: phiếu lặp lại', () => {
  const chuLapLai = () => document.body.textContent ?? '';
  it('phiếu chi: không có công tắc tự ghi nhận, nói rõ tới kỳ phiếu nằm ở Chưa chi', () => {
    render(<IncomeExpenseForm open onOpenChange={() => {}} voucher={null} defaultType="EXPENSE" defaultPrefill={dienPhieu} />);
    expect(chuLapLai()).toMatch(/Tới kỳ máy lập sẵn phiếu Chưa chi, bấm Chi khi trả\./);
    expect(screen.queryByText('Tới kỳ tự ghi nhận đã thu')).toBeNull();
  });
  it('phiếu thu: giữ công tắc như cũ', () => {
    render(<IncomeExpenseForm open onOpenChange={() => {}} voucher={null} defaultType="INCOME" defaultPrefill={dienPhieu} />);
    expect(screen.getByText('Tới kỳ tự ghi nhận đã thu')).toBeTruthy();
    expect(chuLapLai()).not.toMatch(/Chưa chi/);
  });
});
