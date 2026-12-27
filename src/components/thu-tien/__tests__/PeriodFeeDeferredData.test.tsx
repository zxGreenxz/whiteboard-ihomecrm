vi.mock('@/contexts/OrganizationContext',()=>({useOrganization:()=>({selectedOrganizationId:'org1'})}));
// @vitest-environment jsdom
import { createElement, useState, type ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PeriodFeePanel } from '../PeriodFeePanel';
import { UtilityBookMenu } from '../UtilityBookMenu';
import { PeriodFeeSheet } from '../PeriodFeeSheet';
import { useFeeAccounts, type PeriodFeeVoucher } from '@/hooks/usePeriodFees';
import { usePeriodFeeState } from '@/hooks/usePeriodFeeState';
import { useUtilityPayState } from '@/hooks/useUtilityPayState';
import { FEE_CATEGORIES } from '@/lib/feeCategories';
import { MemoryRouter } from 'react-router-dom';
import { toast } from 'sonner';

// Chỉ giả lập I/O và phần nội dung khác. Parent, menu, state hooks và React
// Query thật phải chứng minh không gửi request khi chưa cần dữ liệu phí.
const H = vi.hoisted(() => ({
  reads: [] as string[],
  readRpc: vi.fn(),
  upload: vi.fn(),
  chi: vi.fn(), hoanTac: vi.fn(), huy: vi.fn(), lapBaoTri: vi.fn(),
  pending: new Map<string, Promise<{ data: unknown; error: { message: string } | null }>>(),
  buildings: [{ id: 'building', name: 'A', is_virtual: false, has_elevator: true }],
}));
vi.mock('@/lib/receiptUpload', () => ({ uploadReceiptToStorage: H.upload, validateReceiptFile: () => null }));
vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    from: (table: string) => {
      H.reads.push(table);
      const data = table === 'profiles' ? { ui_preferences: {} }
        : table === 'income_expense_types' ? [{ id: 'electric', name: 'Đóng tiền điện' }] : [];
      const builder: unknown = new Proxy({}, {
        get: (_obj, key) => key === 'then'
          ? (resolve: (value: unknown) => unknown) => Promise.resolve(H.pending.get(table) ?? { data, error: null }).then(resolve)
          : () => builder,
      });
      return builder;
    },
    rpc: (...args: unknown[]) => H.readRpc(...args),
  },
}));
vi.mock('@/lib/authSession', () => ({
  getSessionUser: async () => ({ id: 'user', email: 'user@example.test' }),
  getSessionUserId: async () => 'user',
}));
vi.mock('@/hooks/useIncomeExpenseFormScope', () => ({ useIncomeExpenseFormBuildings: () => ({ data: H.buildings, isLoading: false }) }));
vi.mock('@/hooks/useBuildings', () => ({ useBuildings: () => ({ data: H.buildings }) }));
vi.mock('@/hooks/useIsAdmin', () => ({ useIsAdmin: () => ({ data: true }), useIsSuperAdmin: () => ({ data: false }) }));
vi.mock('@/hooks/useIsOrgOwner', () => ({ useIsOrgOwner: () => ({ data: true }) }));
vi.mock('@/hooks/useMyPermissions', () => ({ useMyPermissions: () => ({ data: [] }) }));
vi.mock('@/hooks/useMaintenanceBatch', () => ({ useCreateMaintenanceBatch: () => ({ isPending: false, mutateAsync: H.lapBaoTri }) }));
vi.mock('../contract-settlement/ContractSettlementSection', () => ({ ContractSettlementSection: () => <div>Hồ sơ hợp đồng</div> }));
vi.mock('../SettlementPanels', () => ({ DepositLedgerSection: () => null }));
vi.mock('../PeriodFeeSharedModals', () => ({ PeriodFeeSharedModals: () => null }));
vi.mock('@/components/thu-chi/useHopPhieu', () => ({ useHopPhieu: () => ({ chi: H.chi, hoanTac: H.hoanTac, huy: H.huy, hop: null }) }));
vi.mock('@/components/ui/attachment-lightbox', () => ({ AttachmentLightbox: () => null }));

const wrapper = () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return ({ children }: { children: ReactNode }) => createElement(QueryClientProvider, { client }, children);
};
const props = { billingMonth: '2026-09', onBillingMonthChange: vi.fn(), onClose: vi.fn(), canRecordPayment: true };
const costlyTables = ['building_fee_accounts', 'accounts', 'profiles', 'building_utility_accounts', 'income_expense_types', 'income_expenses'];

beforeEach(() => {
  H.reads.length = 0;
  H.pending.clear();
  H.readRpc.mockReset().mockImplementation(async (name: string) => ({
    data: name === 'get_period_fee_status' ? [{
      building_id: 'building', category_key: 'internet', paid_amount: 0, draft_amount: 0, expected_amount: 123,
    }] : [],
    error: null,
  }));
  sessionStorage.setItem('flt:thu-tien:fee-cat', JSON.stringify('hop_dong'));
});
afterEach(() => { cleanup(); sessionStorage.clear(); H.buildings.splice(1); });

async function pasteReceipt() {
  const event = new Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'clipboardData', { value: { files: [new File(['example'], 'receipt.png', { type: 'image/png' })] } });
  await act(async () => { document.dispatchEvent(event); });
}

it.each(['panel', 'sheet'] as const)('%s không dán ảnh vào công tơ đã rời khi chuyển tab hoặc mục', async surface => {
  sessionStorage.setItem('flt:thu-tien:fee-cat', JSON.stringify('dien_nuoc'));
  H.pending.set('building_utility_accounts', Promise.resolve({ data: [
    { id: 'meter-paste', building_id: 'building', utility_type: 'ELECTRIC', provider_code: 'M1', account_holder: '' },
  ], error: null }));
  H.upload.mockReset().mockResolvedValue('https://example.test/receipt.jpg');
  const view = render(surface === 'panel' ? <PeriodFeePanel {...props} /> : <PeriodFeeSheet {...props} show />, { wrapper: wrapper() });
  const amount = await waitFor(() => {
    const input = view.container.querySelector<HTMLInputElement>(surface === 'panel' ? '.ud-amt' : '.ub-amt');
    expect(input).toBeTruthy();
    return input!;
  });
  act(() => amount.focus());
  await pasteReceipt();
  expect(H.upload).toHaveBeenCalledTimes(1);
  if (surface === 'panel') {
    fireEvent.click(screen.getByRole('button', { name: /^Báo cáo/ }));
  } else {
    fireEvent.click(view.container.querySelector('.ptt-m-trigger')!);
    fireEvent.click(screen.getByRole('button', { name: /^Internet/ }));
  }
  expect(amount.isConnected).toBe(false);
  await pasteReceipt();
  expect(H.upload).toHaveBeenCalledTimes(1);
});

it('bảng con tự lọc dòng thì không còn nhận ảnh dù trang cha không vẽ lại', async () => {
  function Table({ meter }: { meter: ReturnType<typeof useUtilityPayState> }) {
    const [shown, setShown] = useState(true);
    return <>
      <button onClick={() => setShown(false)}>Ẩn dòng</button>
      {shown && <div {...meter.pasteProps('a')}><input aria-label="Tiền nước" onFocus={() => meter.setActiveKey('a')} /></div>}
    </>;
  }
  function Parent() {
    const meter = useUtilityPayState('2031-09', H.buildings);
    return <Table meter={meter} />;
  }
  H.upload.mockReset().mockResolvedValue('https://example.test/receipt.png');
  render(<Parent />, { wrapper: wrapper() });
  fireEvent.focus(screen.getByLabelText('Tiền nước'));
  fireEvent.click(screen.getByText('Ẩn dòng'));
  expect(screen.queryByLabelText('Tiền nước')).toBeNull();
  await pasteReceipt();
  expect(H.upload).not.toHaveBeenCalled();
});

it('không tải ảnh vào bảng desktop bị CSS ẩn khi thu hẹp cửa sổ', async () => {
  function Area() {
    const meter = useUtilityPayState('2031-09', H.buildings);
    return <section data-testid="desktop">
      <div {...meter.pasteProps('a')}><input aria-label="Tiền điện" onFocus={() => meter.setActiveKey('a')} /></div>
    </section>;
  }
  H.upload.mockReset().mockResolvedValue('https://example.test/receipt.png');
  render(<Area />, { wrapper: wrapper() });
  fireEvent.focus(screen.getByLabelText('Tiền điện'));
  screen.getByTestId('desktop').style.display = 'none';
  await pasteReceipt();
  expect(H.upload).not.toHaveBeenCalled();
});

it.each(['pay', 'quick'] as const)('bỏ hover %s khi dòng bị khoá, mất khỏi bảng hoặc đổi kỳ', async mode => {
  const categories = FEE_CATEGORIES.filter(c => c.family === 'GRID');
  const Area = ({ state, period = '2031-09', cat = 0 }: { state: 'open' | 'locked' | 'gone'; period?: string; cat?: number }) => {
    const fee = usePeriodFeeState(period, categories[cat], H.buildings, () => undefined, () => undefined);
    const meter = useUtilityPayState(period, H.buildings);
    return <>
      <div {...meter.pasteProps('meter')}><input aria-label="Số tiền điện" onFocus={() => meter.setActiveKey('meter')} /></div>
      {state !== 'gone' && <div data-testid="fee" {...(state === 'open' ? fee.rowPasteProps('building', mode === 'quick' ? 'pc1' : null) : {})} />}
      <span>{meter.attach.meter}</span>
    </>;
  };
  const url = 'https://example.test/meter.jpg';
  H.upload.mockReset().mockResolvedValue(url);
  const view = render(<Area state="open" />, { wrapper: wrapper() });
  fireEvent.focus(screen.getByLabelText('Số tiền điện'));
  fireEvent.mouseEnter(screen.getByTestId('fee'));
  await pasteReceipt();
  expect(H.upload).toHaveBeenCalledTimes(1);
  expect(screen.queryByText(url)).toBeNull();
  view.rerender(<Area state="locked" />);
  await pasteReceipt();
  expect(screen.getByText(url)).toBeTruthy();
  view.rerender(<Area state="open" />);
  fireEvent.mouseEnter(screen.getByTestId('fee'));
  view.rerender(<Area state="open" period="2031-10" />);
  await pasteReceipt();
  expect(H.upload).toHaveBeenCalledTimes(2);
  fireEvent.mouseEnter(screen.getByTestId('fee'));
  view.rerender(<Area state="open" period="2031-10" cat={1} />);
  await pasteReceipt();
  expect(H.upload).toHaveBeenCalledTimes(2);
  fireEvent.mouseEnter(screen.getByTestId('fee'));
  view.rerender(<Area state="gone" period="2031-10" cat={1} />);
  await pasteReceipt();
  expect(H.upload).toHaveBeenCalledTimes(2);
});

it.each(['panel', 'sheet'] as const)('%s hiện tiến độ đúng dòng và khoá đóng phí tới khi kho xác nhận', async (surface) => {
  let finish!: (url: string) => void;
  const pending = new Promise<string>(resolve => { finish = resolve; });
  H.upload.mockReturnValueOnce(pending);
  const view = render(surface === 'panel' ? <PeriodFeePanel {...props} /> : <PeriodFeeSheet {...props} show />, { wrapper: wrapper() });
  fireEvent.click(view.container.querySelector(surface === 'panel' ? '.ptt-trigger' : '.ptt-m-trigger')!);
  fireEvent.click(screen.getByRole('button', { name: /^Internet/ }));
  await waitFor(() => expect(view.container.querySelector('input[name="fee_amount_building"]')).toBeTruthy());
  const attach = view.container.querySelector(surface === 'panel' ? '.ud-attach' : '.ub-attach')!;
  const pay = view.container.querySelector<HTMLButtonElement>(surface === 'panel' ? '.ud-pay' : '.ub-paybtn')!;
  fireEvent.click(attach);
  fireEvent.change(view.container.querySelector('input[type=file]')!, { target: { files: [new File(['test'], 'bill.jpg', { type: 'image/jpeg' })] } });
  expect(pay.disabled).toBe(true);
  const progress = H.upload.mock.calls.at(-1)![2];
  act(() => progress({ phase: 'sending', loaded: 2, total: 5, attempt: 1 }));
  expect(screen.getByText(/40%/)).toBeTruthy();
  act(() => progress({ phase: 'offline', loaded: 0, total: 5, attempt: 1 }));
  expect(screen.getByText(/chờ kết nối mạng/)).toBeTruthy();
  act(() => progress({ phase: 'retrying', loaded: 0, total: 5, attempt: 2 }));
  expect(screen.getByText(/tải lại lần 2/)).toBeTruthy();
  act(() => progress({ phase: 'waiting', loaded: 5, total: 5, attempt: 2 }));
  expect(screen.getByText(/99%.*chờ xác nhận/i)).toBeTruthy();
  expect(pay.disabled).toBe(true);
  await act(async () => { finish('https://proof.test/bill.jpg'); await pending; });
  expect(pay.disabled).toBe(false);
  expect(attach.classList.contains('has')).toBe(true);
});

describe('Phí kỳ — hoãn dữ liệu ngoài Hợp đồng & quyết toán', () => {
  it.each([
    ['panel', 'building_fee_accounts'], ['panel', 'accounts'], ['panel', 'profiles'],
    ['sheet', 'building_fee_accounts'], ['sheet', 'accounts'], ['sheet', 'profiles'],
  ] as const)('%s không mở form phí khi %s còn pending', async (surface, table) => {
    let finish!: (value: { data: unknown; error: null }) => void;
    H.pending.set(table, new Promise(resolve => { finish = resolve; }));
    const view = render(surface === 'panel' ? <PeriodFeePanel {...props} /> : <PeriodFeeSheet {...props} show />, { wrapper: wrapper() });
    await waitFor(() => expect(H.readRpc).toHaveBeenCalled());
    const trigger = view.container.querySelector(surface === 'panel' ? '.ptt-trigger' : '.ptt-m-trigger')!;
    fireEvent.click(trigger); fireEvent.click(screen.getByRole('button', { name: /^Internet/ }));
    await waitFor(() => expect(H.reads).toContain(table));
    expect(view.container.querySelector('input[placeholder="Mã NCC"]')).toBeNull();
    expect(screen.getByText('Đang tải dữ liệu phí…')).toBeTruthy();
    await act(async () => { finish({ data: table === 'profiles' ? { ui_preferences: {} } : [], error: null }); });
    await waitFor(() => expect(view.container.querySelector('input[placeholder="Mã NCC"]')).not.toBeNull());
  });

  it('điện nước máy tính chờ danh sách sổ và cho thử lại khi đọc lỗi', async () => {
    let finish!: (value: { data: null; error: { message: string } }) => void;
    H.pending.set('accounts', new Promise(resolve => { finish = resolve; }));
    H.pending.set('building_utility_accounts', Promise.resolve({ data: [
      { id: 'meter-book', building_id: 'building', utility_type: 'ELECTRIC', provider_code: 'M1', account_holder: '' },
    ], error: null }));
    sessionStorage.setItem('flt:thu-tien:fee-cat', JSON.stringify('dien_nuoc'));
    const { container } = render(<PeriodFeePanel {...props} />, { wrapper: wrapper() });
    await waitFor(() => expect(H.reads).toContain('accounts'));
    await act(async () => { finish({ data: null, error: { message: 'offline' } }); });
    const retry = await screen.findByRole('button', { name: 'Thử lại dữ liệu điện nước' });
    expect(container.querySelector('.ub-bookbtn')).toBeNull();
    H.pending.delete('accounts');
    fireEvent.click(retry);
    await waitFor(() => expect(container.querySelector('.ub-bookbtn')).not.toBeNull());
  });

  it('menu sổ giữ nguyên khi nhận sự kiện cuộn cũ và đóng khi nút di chuyển', () => {
    const { container } = render(<UtilityBookMenu accounts={[]} valueId={null} defaultId={null} onPick={vi.fn()} />);
    const trigger = screen.getByRole('button', { name: /Chọn sổ/ });
    let top = 120;
    trigger.getBoundingClientRect = () => new DOMRect(20, top, 100, 30);
    fireEvent.click(trigger);
    expect(screen.getByRole('listbox')).toBeTruthy();
    fireEvent.scroll(container);
    expect(screen.getByRole('listbox')).toBeTruthy();
    top -= 30;
    fireEvent.scroll(container);
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('sheet không tạo synthetic meter hoặc mở mutation khi utility source mới bật còn pending/lỗi', async () => {
    let finish!: (value: { data: unknown; error: { message: string } | null }) => void;
    H.pending.set('building_utility_accounts', new Promise(resolve => { finish = resolve; }));
    const view = render(<PeriodFeeSheet {...props} show />, { wrapper: wrapper() });
    fireEvent.click(view.container.querySelector('.ptt-m-trigger')!);
    fireEvent.click(screen.getByRole('button', { name: /^Điện & Nước/ }));
    await waitFor(() => expect(H.reads).toContain('building_utility_accounts'));
    expect(screen.queryAllByRole('button', { name: /Tạo công tơ/ })).toHaveLength(0);
    expect(screen.getByText('Đang tải dữ liệu điện nước…')).toBeTruthy();
    await act(async () => { finish({ data: null, error: { message: 'offline' } }); });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Thử lại dữ liệu điện nước' })).toBeTruthy());
    expect(screen.queryAllByRole('button', { name: /Tạo công tơ/ })).toHaveLength(0);
    H.pending.delete('building_utility_accounts');
    fireEvent.click(screen.getByRole('button', { name: 'Thử lại dữ liệu điện nước' }));
    await waitFor(() => expect(screen.queryAllByRole('button', { name: /Tạo công tơ/ })).toHaveLength(2));
  });
  it.each(['panel', 'sheet'] as const)('%s giữ menu/badge; chỉ tải phí khi người dùng chuyển mục', async (surface) => {
    const view = render(surface === 'panel' ? <PeriodFeePanel {...props} /> : <PeriodFeeSheet {...props} show />, { wrapper: wrapper() });
    await waitFor(() => expect(H.readRpc).toHaveBeenCalledWith('get_period_fee_status', expect.any(Object)));
    await act(async () => {});
    expect(H.reads.filter((table) => costlyTables.includes(table))).toEqual([]);
    expect(H.readRpc.mock.calls.map(([name]) => name)).toEqual(['get_period_fee_status']);
    const trigger = view.container.querySelector(surface === 'panel' ? '.ptt-trigger' : '.ptt-m-trigger')!;
    fireEvent.click(trigger);
    const internet = screen.getByRole('button', { name: /^Internet/ });
    // Một tòa chưa đóng: badge vẫn là 1 dù toàn bộ detail fee đang hoãn.
    expect(within(internet).getByText('1')).toBeTruthy();
    expect(screen.getByRole('button', { name: /^Tiền nhà/ })).toBeTruthy();
    fireEvent.click(internet);
    await waitFor(() => expect(H.reads).toEqual(expect.arrayContaining(['building_fee_accounts', 'accounts', 'profiles'])));
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole('button', { name: /^Điện & Nước/ }));
    await waitFor(() => expect(H.reads).toEqual(expect.arrayContaining(['building_utility_accounts', 'income_expenses'])));
  });

  it.each([['panel', 'internet'], ['sheet', 'internet'], ['panel', 'dien_nuoc'], ['sheet', 'dien_nuoc']] as const)('Bảng chính mở từ một khoản: %s mục %s đưa đúng toà ra trước mắt', async (surface, cat) => {
    H.buildings.push({ id: 'b2', name: 'Toà Hai', is_virtual: false, has_elevator: true });
    sessionStorage.setItem('flt:thu-tien:fee-cat', JSON.stringify(cat));
    sessionStorage.setItem('flt:thu-tien:fee-bld', JSON.stringify('b2'));
    const view = render(surface === 'panel' ? <PeriodFeePanel {...props} /> : <PeriodFeeSheet {...props} show />, { wrapper: wrapper() });
    // Bảng máy tính chỉ còn đúng toà đó; tờ điện thoại không có ô chọn toà nên toà đó đứng đầu.
    await waitFor(() => expect(view.container.textContent).toContain(surface === 'panel' ? 'Thao tácToà Hai' : 'Chưa đóngToà Hai'));
    if (surface === 'panel') expect(view.container.querySelectorAll('tbody tr td:first-child')[1]?.textContent ?? '').not.toBe('A');
  });

  it('các state hooks tắt I/O khi enabled false và mặc định vẫn tải như caller cũ', async () => {
    const cat = FEE_CATEGORIES.find((c) => c.family === 'GRID')!;
    const hook = renderHook(({ enabled }: { enabled?: boolean }) => {
      const options = enabled === undefined ? undefined : { enabled };
      const fee = useFeeAccounts(options);
      usePeriodFeeState('2026-09', cat, H.buildings, () => undefined, fee.accountOf, options);
      useUtilityPayState('2026-09', H.buildings, options);
    }, { wrapper: wrapper(), initialProps: { enabled: false } });
    await act(async () => {});
    expect(H.reads).toEqual([]);
    hook.rerender({ enabled: undefined });
    await waitFor(() => expect(H.reads).toEqual(expect.arrayContaining(costlyTables)));
  });

  it('sheet đang đóng không gọi dữ liệu fee/utility phụ trợ', async () => {
    sessionStorage.setItem('flt:thu-tien:fee-cat', JSON.stringify('overview'));
    render(<PeriodFeeSheet {...props} show={false} />, { wrapper: wrapper() });
    await act(async () => {});
    expect(H.reads).toEqual([]);
    expect(H.readRpc).not.toHaveBeenCalled();
  });
});


it.each([NaN,Infinity])('manual pay chặn số tiền %s trước writer ở cả GRID/utility',async amount=>{
 const cat=FEE_CATEGORIES.find(c=>c.family==='GRID')!;
 const {result}=renderHook(()=>({fee:usePeriodFeeState('2026-12',cat,H.buildings,()=>undefined,()=>undefined,{enabled:false}),utility:useUtilityPayState('2026-12',H.buildings,{enabled:false})}),{wrapper:wrapper()});
 act(()=>{result.current.fee.setAmount('building',amount);result.current.utility.setAmount('meter',amount);});
 await act(async()=>{await result.current.fee.submitPay('building');await result.current.utility.submitPay({key:'meter',accountId:'m1',buildingId:'building',buildingName:'A',type:'electric',persistedCode:'',persistedHolder:'',isSynthetic:false,canDelete:false},'A');});
 expect(H.readRpc).not.toHaveBeenCalled();expect(result.current.fee.amountErrors.building).toBeTruthy();expect(result.current.utility.amountErrors.meter).toBeTruthy();
});

describe('Phí kỳ: phiếu trong ô mở đúng hộp chung và mở được ở trang Thu chi', () => {
  const phieu = (over: Record<string, unknown>) => ({
    id: 'pc1', amount: 500000, voucher_total: 500000, status: 'UNAPPROVED', posting_status: 'UNPOSTED', date: '2026-09-03', attachments: [], item_count: 1, ...over,
  });
  const nutMayChu = (state: string, over: Record<string, unknown> = {}) => ({
    voucherId: 'pc1', state, pay: { allowed: state === 'CHUA_CHI' }, undo: { allowed: state === 'DA_CHI' }, cancel: { allowed: true, mode: 'THUONG', effects: [] }, warnings: [], ...over,
  });
  const moInternet = async (surface: 'panel' | 'sheet', dong: Record<string, unknown>, nut: unknown) => {
    H.readRpc.mockImplementation(async (name: string) => ({
      data: name === 'get_period_fee_status' ? [{ building_id: 'building', category_key: 'internet', expected_amount: null, vouchers: [dong] }]
        : name === 'thu_chi_thao_tac_v1' ? [nut] : [],
      error: null,
    }));
    const view = render(<MemoryRouter>{surface === 'panel' ? <PeriodFeePanel {...props} /> : <PeriodFeeSheet {...props} show />}</MemoryRouter>, { wrapper: wrapper() });
    fireEvent.click(view.container.querySelector(surface === 'panel' ? '.ptt-trigger' : '.ptt-m-trigger')!);
    fireEvent.click(screen.getByRole('button', { name: /^Internet/ }));
    return view;
  };
  it.each(['panel', 'sheet'] as const)('%s: phiếu Chưa chi có nút Chi, Huỷ; không mời đóng thêm', async (surface) => {
    await moInternet(surface, phieu({}), nutMayChu('CHUA_CHI'));
    fireEvent.click(await screen.findByRole('button', { name: 'Huỷ' }));
    fireEvent.click(screen.getByRole('button', { name: 'Chi' }));
    expect(H.chi).toHaveBeenCalledWith(expect.objectContaining({ id: 'pc1' }));
    expect(H.huy).toHaveBeenCalledWith(expect.objectContaining({ id: 'pc1' }));
    expect(screen.queryByPlaceholderText('Số tiền')).toBeNull();
    expect(screen.getByRole('link', { name: /500\.000/ }).getAttribute('href')).toBe('/income-expense/voucher/pc1');
  });
  it.each(['panel', 'sheet'] as const)('%s: phiếu Đã chi có nút Hoàn tác', async (surface) => {
    await moInternet(surface, phieu({ status: 'APPROVED', posting_status: 'POSTED' }), nutMayChu('DA_CHI'));
    fireEvent.click(await screen.findByRole('button', { name: 'Hoàn tác' }));
    expect(H.hoanTac).toHaveBeenCalledWith(expect.objectContaining({ id: 'pc1' }));
  });
  it.each(['panel', 'sheet'] as const)('%s: phiếu cũ đã duyệt mà tiền chưa ra sổ vẫn là Chưa chi', async (surface) => {
    await moInternet(surface, phieu({ status: 'APPROVED' }), nutMayChu('CHUA_CHI'));
    expect(await screen.findByRole('button', { name: 'Chi' })).toBeTruthy();
  });
});

describe('Phí kỳ: phiếu đã chi sửa ghi chú, thêm ảnh qua cửa Sửa chung', () => {
  const daChi = {
    id: 'pc1', amount: 500_000, voucherTotal: 500_000, start: '2026-09-01', end: '2026-09-30', khoaTien: true, trangThai: 'DA_CHI', accountName: 'Sổ A',
    itemCount: 1, attachments: ['https://kho.test/cu.jpg'], notes: 'Kỳ 09', isAuto: false, updatedAt: '2026-09-03T00:00:00Z',
  } as unknown as PeriodFeeVoucher;
  const cat = FEE_CATEGORIES.find((c) => c.family === 'GRID')!;
  const mo = async () => {
    localStorage.setItem('ihomecrm.selectedOrganizationId', 'org1');
    const hook = renderHook(() => usePeriodFeeState('2026-09', cat, H.buildings, () => undefined, () => undefined, { enabled: false }), { wrapper: wrapper() });
    act(() => { hook.result.current.openEdit('building', daChi); });
    return hook;
  };
  const guiSua = () => H.readRpc.mock.calls.filter(([ten]) => ten === 'thu_chi_sua_v1').map(([, args]) => (args as { input: Record<string, unknown> }).input);
  afterEach(() => { localStorage.clear(); });

  it('đổi ghi chú: gửi một lần qua thu_chi_sua_v1, không đụng cửa sửa phí; xong thì đóng hộp', async () => {
    H.readRpc.mockResolvedValue({ data: { voucherId: 'pc1', changed: true, postingId: 'p1' }, error: null });
    const hook = await mo();
    await act(async () => { await hook.result.current.submitEdit({ isAdmin: true, amount: 900_000, notes: 'Kỳ 09. Đã đối chiếu.' }); });
    expect(guiSua()).toEqual([expect.objectContaining({ voucherId: 'pc1', attachmentUrls: [], patch: { notes: 'Kỳ 09. Đã đối chiếu.' } })]);
    expect(H.readRpc.mock.calls.map(([ten]) => ten)).toEqual(['thu_chi_sua_v1']);
    expect(hook.result.current.editTarget).toBeNull();
  });
  it('không đổi gì: đóng hộp, không gọi máy chủ', async () => {
    const hook = await mo();
    await act(async () => { await hook.result.current.submitEdit({ isAdmin: true, notes: 'Kỳ 09' }); });
    expect(H.readRpc).not.toHaveBeenCalled();
    expect(hook.result.current.editTarget).toBeNull();
  });
  it('máy chủ từ chối: hộp còn mở, nói nguyên lý do, bấm lại được', async () => {
    H.readRpc.mockResolvedValue({ data: null, error: { code: '55000', message: 'Tháng 09 đã chốt lợi nhuận.' } });
    const hook = await mo();
    await act(async () => { await hook.result.current.submitEdit({ isAdmin: true, notes: 'Kỳ 09. Bổ sung.' }); });
    expect(hook.result.current.editError).toBe('Tháng 09 đã chốt lợi nhuận.');
    expect(hook.result.current.editTarget).not.toBeNull();
    expect(hook.result.current.editBlocked).toBe(false);
  });
});

// Lưu phiếu tổng bảo trì: một câu theo kết quả thật (mấy phiếu đã chi, thiếu gì), không phải câu chung chung.
describe('Phí kỳ — lập phiếu tổng bảo trì', () => {
  afterEach(() => { vi.restoreAllMocks(); });
  it.each(['panel', 'sheet'] as const)('%s giữ ảnh đúng kỳ và bỏ kết quả đến sau khi hủy phiếu tổng', async surface => {
    let finish!: (url: string) => void;
    const pending = new Promise<string>(resolve => { finish = resolve; });
    H.upload.mockReturnValueOnce(pending);
    const form = (billingMonth: string) => surface === 'panel'
      ? <PeriodFeePanel {...props} billingMonth={billingMonth} />
      : <PeriodFeeSheet {...props} billingMonth={billingMonth} show />;
    const view = render(form('2026-09'), { wrapper: wrapper() });
    fireEvent.click(view.container.querySelector(surface === 'panel' ? '.ptt-trigger' : '.ptt-m-trigger')!);
    fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${FEE_CATEGORIES.find(c => c.family === 'MAINTENANCE_BATCH')!.label}`) }));
    fireEvent.click(await screen.findByRole('button', { name: /Tạo phiếu tổng/ }));
    const send = () => fireEvent.change(Array.from(view.container.querySelectorAll('input[type=file]')).at(-1)!, {
      target: { files: [new File(['test'], 'bill.jpg', { type: 'image/jpeg' })] },
    });
    send();
    view.rerender(form('2026-10'));
    expect(screen.queryByRole('button', { name: /^Lưu/ })).toBeNull();
    await act(async () => { finish('https://proof.test/sep.jpg'); await pending; });
    expect(screen.getByRole('button', { name: /Quay lại kỳ 2026-09/ })).toBeTruthy();
    view.rerender(form('2026-09'));
    expect(view.container.querySelector('.urt-has')).toBeTruthy();
    const late = new Promise<string>(resolve => { finish = resolve; });
    H.upload.mockReturnValueOnce(late);
    send();
    const signal = H.upload.mock.calls.at(-1)![3];
    fireEvent.click(screen.getByRole('button', { name: 'Hủy' }));
    expect(signal.aborted).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: /Tạo phiếu tổng/ }));
    await act(async () => { finish('https://proof.test/late.jpg'); await late; });
    expect(view.container.querySelector('.urt-has')).toBeNull();
  });

  it.each(['panel', 'sheet'] as const)('%s khoá lưu phiếu tổng khi tải, mở lại nếu ảnh lỗi', async surface => {
    let fail!: (error: Error) => void;
    const pending = new Promise<string>((_, reject) => { fail = reject; });
    H.upload.mockReturnValueOnce(pending);
    const view = render(surface === 'panel' ? <PeriodFeePanel {...props} /> : <PeriodFeeSheet {...props} show />, { wrapper: wrapper() });
    fireEvent.click(view.container.querySelector(surface === 'panel' ? '.ptt-trigger' : '.ptt-m-trigger')!);
    fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${FEE_CATEGORIES.find(c => c.family === 'MAINTENANCE_BATCH')!.label}`) }));
    fireEvent.click(await screen.findByRole('button', { name: /Tạo phiếu tổng/ }));
    const save = screen.getByRole('button', { name: /^Lưu/ }) as HTMLButtonElement;
    fireEvent.change(Array.from(view.container.querySelectorAll('input[type=file]')).at(-1)!, {
      target: { files: [new File(['test'], 'bill.jpg', { type: 'image/jpeg' })] },
    });
    act(() => H.upload.mock.calls.at(-1)![2]({ phase: 'sending', loaded: 3, total: 5, attempt: 1 }));
    expect(screen.getByText(/60%/)).toBeTruthy();
    expect(save.disabled).toBe(true);
    await act(async () => { fail(new Error('offline')); await pending.catch(() => {}); });
    expect(save.disabled).toBe(false);
    expect(screen.queryByText(/60%/)).toBeNull();
  });
  it.each(['panel', 'sheet'] as const)('%s: báo đúng câu máy chủ trả sau khi lưu', async (surface) => {
    const cau = 'Đã lưu phiếu tổng: 1 phiếu chưa chi (thiếu ảnh chứng từ).';
    H.lapBaoTri.mockReset().mockResolvedValue({ voucherCount: 1, ketQuaChi: { kind: 'warning', cau, canhBao: [], daChi: 0, chuaChi: 1 } });
    const canhBao = vi.spyOn(toast, 'warning').mockReturnValue(1), xong = vi.spyOn(toast, 'success').mockReturnValue(1);
    const view = render(surface === 'panel' ? <PeriodFeePanel {...props} /> : <PeriodFeeSheet {...props} show />, { wrapper: wrapper() });
    fireEvent.click(view.container.querySelector(surface === 'panel' ? '.ptt-trigger' : '.ptt-m-trigger')!);
    fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${FEE_CATEGORIES.find((c) => c.family === 'MAINTENANCE_BATCH')!.label}`) }));
    fireEvent.click(await screen.findByRole('button', { name: /Tạo phiếu tổng/ }));
    fireEvent.change(view.container.querySelector('input[name="batchLines.0.amount"]')!, { target: { value: '200000' } });
    fireEvent.click(screen.getByRole('button', { name: /^Lưu/ }));
    await waitFor(() => expect(canhBao).toHaveBeenCalledExactlyOnceWith(cau));
    expect(H.lapBaoTri).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ lines: [{ buildingId: 'building', subtype: 'ml', amount: 200_000 }] }));
    expect(xong).not.toHaveBeenCalled();
  });
});
