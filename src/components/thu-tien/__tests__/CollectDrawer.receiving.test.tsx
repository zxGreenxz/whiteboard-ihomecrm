// @vitest-environment jsdom
// Ngăn thu tiền (đợt 1 sửa phiếu, 25/09/2026): hoàn tác phải gõ lý do thật,
// thu lặp cùng số tiền trong 30 phút phải hỏi lại, thiếu sổ tiền mặt riêng thì
// bàn phím tiền mặt bị chặn kèm câu hướng dẫn.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { useCollectionQuestion } from '@/hooks/useCollectionQuestion';
import { CollectDrawer } from '../CollectDrawer';
import type { ComponentProps } from 'react';
import type { InvoiceWithRelations } from '@/types/invoice';

const mocks = vi.hoisted(() => ({
  collect: vi.fn(),
  undo: vi.fn(),
  huy: vi.fn(),
  phieuThu: vi.fn(),
  recent: vi.fn(),
  blockTm: null as string | null,
  credit: false,
  file: null as File | null,
  upload: vi.fn(),
  realForm: false,
}));

vi.mock('@/hooks/useQuickCollect', () => ({
  useQuickCollect: () => ({
    collect: mocks.collect,
    receiving: { loading: false, error: null, books: { TM: [{ id: 'cash', name: 'Hiệp Thu' }], TK: [], TT: [] } },
    receivingBlockFor: (m: string) => (m === 'TM' ? mocks.blockTm : null),
    changeAccountNameFor: () => 'Hiệp Thối',
    isCollecting: false,
  }),
}));
vi.mock('@/hooks/useDeletePayment', () => ({
  useDeletePayment: () => ({ mutate: mocks.undo, isPending: false }),
}));
vi.mock('@/components/thu-chi/useHopPhieu', () => ({ useHopPhieu: () => ({ huy: mocks.huy, hop: null }) }));
vi.mock('@/hooks/useCollectionTenders', () => ({ fetchRecentInvoiceCollections: mocks.recent, fetchCollectionVoucherId: mocks.phieuThu }));
vi.mock('@/hooks/useCollectionReport', () => ({ useInvoiceItemsLite: () => ({ data: [], isLoading: false, isError: false }) }));
vi.mock('@/hooks/useUpdateInvoiceNote', () => ({ useUpdateInvoiceNote: () => ({ mutate: vi.fn() }) }));
vi.mock('@/hooks/useInvoices', () => ({ useInvoice: () => ({ data: undefined, isLoading: false, isError: false }) }));
vi.mock('@/hooks/useMyPermissions', () => ({ useMyPermissions: () => ({ data: {} }) }));
vi.mock('@/lib/permissionPages', () => ({ canUse: () => false }));
vi.mock('@/lib/receiptUpload', () => ({ uploadReceiptToStorage: mocks.upload, validateReceiptFile: () => null }));
vi.mock('@/components/invoices/CustomerCreditRefund', () => ({ CustomerCreditRefund: () => null }));
vi.mock('@/components/bank-reconcile/TransferStatus', () => ({ TransferStatus: () => null }));
vi.mock('@/lib/paymentRecordRpc', () => ({ deriveInvoiceDepositDue: () => 0 }));
vi.mock('../InvoiceDetailCard', () => ({ InvoiceDetailCard: () => null }));
// Form thu báo một khoản thu hợp lệ 2.000 đ tiền mặt lên ngăn. Báo SAU một nhịp:
// effect của con chạy trước effect "làm mới khi đổi hoá đơn" của ngăn cha.
vi.mock('../CollectPayForm', async original => {
  const { useEffect } = await import('react');
  const { CollectPayForm: RealForm } = await original<typeof import('../CollectPayForm')>();
  type FormProps = ComponentProps<typeof RealForm>;
  const FixedForm = ({ onChange }: FormProps) => {
      useEffect(() => {
        const t = setTimeout(() => onChange({
          total: mocks.credit ? 40_000_000 : 2000,
          overpay: mocks.credit ? 36_000_000 : 0,
          keepAsCredit: mocks.credit,
          canSubmit: true,
          payload: {
            lines: mocks.credit ? [{ method: 'TK', amount: 40_000_000, accountId: 'bank' }]
              : [{ method: 'TM', amount: 2000, accountId: 'cash' }],
            keepAsCredit: mocks.credit,
            changeAmount: 0,
            paymentDate: '2026-09-25',
            receiptFile: mocks.file,
          },
        }), 0);
        return () => clearTimeout(t);
      }, [onChange]);
      return null;
  };
  return { CollectPayForm: (props: FormProps) => mocks.realForm ? <RealForm {...props} /> : <FixedForm {...props} /> };
});

/** Nút xanh "Thu …" khi form đã báo khoản thu hợp lệ. */
async function nutThu() {
  const btn = (await screen.findByRole('button', { name: /^Thu / })) as HTMLButtonElement;
  await waitFor(() => expect(btn.disabled).toBe(false));
  return btn;
}

const invoice = {
  id: 'inv',
  status: 'APPROVED',
  paid_amount: 0,
  total_amount: 2000,
  notes: null,
  building_id: 'toa',
  invoice_items: [],
  payments: [],
} as unknown as InvoiceWithRelations;
const props = { invoice, show: true, mode: 'view' as const, canRecordPayment: true, prev: null, next: null, onClose: () => {}, onNavigate: () => {} };

afterEach(cleanup);
beforeEach(() => {
  vi.clearAllMocks();
  mocks.blockTm = null;
  mocks.credit = false;
  mocks.file = null;
  mocks.realForm = false;
  mocks.upload.mockReset();
  mocks.collect.mockResolvedValue({ ok: ['inv'], failures: [] });
  mocks.recent.mockResolvedValue([]);
});

it.each([true, false])('giữ ngày và ảnh khi máy khác thu 500.000, thu theo hợp đồng %s', async enabled => {
  mocks.realForm = true;
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL() { return 'blob:chung-tu'; }
    static revokeObjectURL() {}
  });
  try {
    const draw = (paid: number) => <CollectDrawer {...props}
      invoice={{ ...invoice, contract_id: 'c', billing_month: '2026-12', paid_amount: paid, total_amount: 2_000_000 }}
      contractDebts={enabled ? [{ contract_id: 'c', invoice_id: invoice.id, billing_month: '2026-12', total_amount: 2_000_000,
        paid_amount: paid, outstanding: 2_000_000 - paid, deposit_remaining: 0 }] : undefined} />;
    const view = render(draw(0));
    fireEvent.change(screen.getByLabelText('Ngày thanh toán'), { target: { value: '2026-12-20' } });
    fireEvent.change(view.container.querySelector('input[type=file]')!, { target: { files: [new File(['abc'], 'phieu.png', { type: 'image/png' })] } });
    expect(screen.getByAltText('Ảnh chứng từ')).toBeTruthy();
    view.rerender(draw(500_000));
    expect((screen.getByLabelText('Ngày thanh toán') as HTMLInputElement).value).toBe('2026-12-20');
    expect(screen.getByAltText('Ảnh chứng từ').getAttribute('src')).toBe('blob:chung-tu');
    await waitFor(() => expect((screen.getByLabelText('Số tiền dòng 1') as HTMLInputElement).value).toBe(enabled ? '1.500.000' : '2.000.000'));
    view.unmount();
  } finally { vi.unstubAllGlobals(); }
});

it('đọc công nợ lỗi thì cho thử lại, tờ không gắn hợp đồng vẫn thu được', async () => {
  const retry = vi.fn();
  const view = render(<CollectDrawer {...props} invoice={{ ...invoice, contract_id: 'c' }} contractStatus="failed" retryContractDebts={retry} />);
  fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }));
  expect(retry).toHaveBeenCalledTimes(1);
  view.rerender(<CollectDrawer {...props} contractStatus="failed" retryContractDebts={retry} />);
  expect(screen.queryByText(/Chưa tải được công nợ/)).toBeNull();
  expect(await nutThu()).toBeTruthy();
});

it('tờ tháng 12 phân biệt số nợ tới tháng đang xem với tổng mọi tháng', () => {
  const debts = ['2026-11', '2026-12', '2027-01'].map((billing_month, index) => ({
    contract_id: 'c', invoice_id: index === 1 ? invoice.id : String(index), billing_month,
    total_amount: (index + 1) * 1_000_000, paid_amount: 0, outstanding: (index + 1) * 1_000_000, deposit_remaining: 0,
  }));
  render(<CollectDrawer {...props} invoice={{ ...invoice, contract_id: 'c', billing_month: '2026-12', total_amount: 2_000_000 }} contractDebts={debts} />);
  expect(screen.getByText('Nợ đến hết tháng 12').nextElementSibling?.textContent).toBe('3.000.000 đ');
  expect(screen.getByText(/Tổng mọi tháng 6.000.000 đ/)).toBeTruthy();
});

describe('CollectDrawer — thu trùng', () => {
  it('giữ nguyên nội dung hộp khi đóng, kể cả khi bước kế tiếp sẽ hỏi thu trùng', () => {
    const { result } = renderHook(() => useCollectionQuestion<{ tender?: string; question: string }>());
    const amount = { tender: '4,173 tỷ', question: 'Khách đưa 4,173 tỷ?' };
    act(() => result.current[1](amount));
    expect(result.current[2]).toBe(true);
    act(() => result.current[1](null));
    expect(result.current[2]).toBe(false);
    expect(result.current[0]).toBe(amount);
    act(() => result.current[1]({ question: 'Thu trùng?' }));
    expect(result.current[0]).toEqual({ question: 'Thu trùng?' });
  });

  it('rớt mạng khi dò trùng, bấm lại cùng số thì vẫn dò trùng nhưng không hỏi dư lần hai', async () => {
    mocks.recent.mockRejectedValueOnce(new Error('Mất mạng')).mockResolvedValueOnce([{
      invoice_id: 'inv', status: 'ACTIVE', gross_amount: 4_173_000_000, created_at: new Date().toISOString(),
      collector_name: 'Người thu thử',
    }]);
    render(<CollectDrawer {...props} mode="keypad" invoice={{ ...invoice, total_amount: 4_173_000 }} />);
    for (const name of ['4', '1', '7', '3', '000']) fireEvent.click(screen.getByRole('button', { name }));
    const send = screen.getByRole('button', { name: /^Thu đủ/ });
    fireEvent.click(send);
    expect(screen.getByText(/Khách đưa 4,173 tỷ\?/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Đúng, khách đưa 4,173 tỷ' }));
    await screen.findByText(/Chưa kiểm tra được các khoản thu gần đây/);
    fireEvent.click(send);
    fireEvent.click(await screen.findByRole('button', { name: 'Vẫn thu tiếp' }));
    await waitFor(() => expect(mocks.collect).toHaveBeenCalledOnce());
    expect(mocks.recent).toHaveBeenCalledTimes(2);
    expect(mocks.collect.mock.lastCall?.[0].lines[0].amount).toBe(4_173_000_000);
  });

  it('đổi số hoặc đóng ngăn thì huỷ lần đã đồng ý dù sau đó gõ lại số cũ', async () => {
    mocks.recent.mockRejectedValue(new Error('Mất mạng'));
    const data = { ...props, mode: 'keypad' as const, invoice: { ...invoice, total_amount: 4_173_000 } };
    const view = render(<CollectDrawer {...data} />);
    for (const name of ['2', '0', '000']) fireEvent.click(screen.getByRole('button', { name }));
    const send = screen.getByRole('button', { name: /^Thu đủ/ });
    fireEvent.click(send);
    fireEvent.click(screen.getByRole('button', { name: 'Đúng, khách đưa 20 triệu' }));
    await screen.findByText(/Chưa kiểm tra được các khoản thu gần đây/);
    view.rerender(<CollectDrawer {...data} show={false} />);
    view.rerender(<CollectDrawer {...data} show />);
    fireEvent.click(send);
    fireEvent.click(screen.getByRole('button', { name: 'Sửa lại' }));
    fireEvent.click(screen.getByRole('button', { name: '0' }));
    fireEvent.click(send);
    expect(screen.getByRole('button', { name: 'Đúng, khách đưa 200 triệu' })).toBeTruthy();
    expect(mocks.recent).toHaveBeenCalledOnce();
  });

  it('bàn phím nghìn đồng hỏi dư lớn trước dò trùng, sửa vẫn giữ số, bấm nhanh chỉ ghi một lần', async () => {
    mocks.recent.mockResolvedValue([{
      invoice_id: 'inv', status: 'ACTIVE', gross_amount: 2_000_000_000, created_at: new Date().toISOString(),
      collector_name: 'Người thu thử',
    }]);
    render(<CollectDrawer {...props} mode="keypad" invoice={{ ...invoice, total_amount: 4_000_000 }} />);
    for (const name of ['2', '000', '000']) fireEvent.click(screen.getByRole('button', { name }));
    const send = screen.getByRole('button', { name: /^Thu đủ/ });
    fireEvent.click(send);
    fireEvent.click(send);
    expect(screen.getAllByRole('alertdialog')).toHaveLength(1);
    expect(screen.getByText(/Khách đưa 2 tỷ\?/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Sửa lại' }));
    expect(mocks.recent).not.toHaveBeenCalled();
    expect(mocks.collect).not.toHaveBeenCalled();
    fireEvent.click(send);
    fireEvent.click(screen.getByRole('button', { name: 'Đúng, khách đưa 2 tỷ' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Vẫn thu tiếp' }));
    await waitFor(() => expect(mocks.collect).toHaveBeenCalledOnce());
    expect(mocks.recent).toHaveBeenCalledOnce();
    expect(mocks.collect.mock.lastCall?.[0].lines[0].amount).toBe(2_000_000_000);
  });

  it('form chuyển khoản hỏi rõ phần giữ lại', async () => {
    mocks.credit = true;
    render(<CollectDrawer {...props} invoice={{ ...invoice, total_amount: 4_000_000, contract_id: 'contract' }} />);
    fireEvent.click(await nutThu());
    expect(await screen.findByText(/giữ lại 36\.000\.000 đ/)).toBeTruthy();
    expect(mocks.recent).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Đúng, khách đưa 40 triệu' }));
    await waitFor(() => expect(mocks.collect).toHaveBeenCalledOnce());
    expect(mocks.collect.mock.lastCall?.[0].keepAsCredit).toBe(true);
  });
  it('không có khoản thu trùng: thu luôn, không hỏi', async () => {
    render(<CollectDrawer {...props} />);
    fireEvent.click(await nutThu());
    await waitFor(() => expect(mocks.collect).toHaveBeenCalledTimes(1));
    expect(mocks.recent).toHaveBeenCalledWith(['inv']);
    expect(mocks.collect.mock.lastCall?.[0]).toMatchObject({
      invoice,
      lines: [{ method: 'TM', amount: 2000, accountId: 'cash' }],
      accountOverrides: { TM: 'cash' },
    });
  });

  it('vừa thu cùng số tiền trong 30 phút: hỏi lại, chỉ thu khi bấm "Vẫn thu tiếp"', async () => {
    mocks.recent.mockResolvedValue([
      {
        id: 'c1',
        invoice_id: 'inv',
        status: 'ACTIVE',
        actor_id: 'u1',
        gross_amount: 2000,
        created_at: new Date(Date.now() - 5 * 60_000).toISOString(),
        collector_name: 'Hiển',
      },
    ]);
    render(<CollectDrawer {...props} />);
    fireEvent.click(await nutThu());
    expect(await screen.findByText(/Hoá đơn này vừa được thu 2\.000 đ lúc \d\d:\d\d bởi Hiển\. Vẫn thu tiếp\?/)).toBeTruthy();
    expect(mocks.collect).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Vẫn thu tiếp' }));
    await waitFor(() => expect(mocks.collect).toHaveBeenCalledTimes(1));
  });

  it('bấm "Không thu" thì không ghi gì', async () => {
    mocks.recent.mockResolvedValue([
      { id: 'c1', invoice_id: 'inv', status: 'ACTIVE', actor_id: 'u1', gross_amount: 2000, created_at: new Date().toISOString(), collector_name: 'Hiển' },
    ]);
    render(<CollectDrawer {...props} />);
    fireEvent.click(await nutThu());
    fireEvent.click(await screen.findByRole('button', { name: 'Không thu' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Vẫn thu tiếp' })).toBeNull());
    expect(mocks.collect).not.toHaveBeenCalled();
  });

  it('không đọc được lịch sử thu: giữ form và dừng trước khoản thu', async () => {
    mocks.recent.mockRejectedValue(new Error('SQL secret table'));
    render(<CollectDrawer {...props} />);
    fireEvent.click(await nutThu());
    expect(await screen.findByText(/Chưa kiểm tra được các khoản thu gần đây/)).toBeTruthy();
    expect(screen.queryByRole('button',{name:'Vẫn thu tiếp'})).toBeNull();
    expect(document.body.textContent).not.toContain('SQL');
    expect(mocks.collect).not.toHaveBeenCalled();
  });
  it('hiển thị bước tải ảnh và chỉ gửi khoản thu khi nhận được URL', async () => {
    mocks.file = new File(['image'], 'bien-lai.jpg', { type: 'image/jpeg' });
    let finishUpload!: (url: string) => void;
    mocks.upload.mockReturnValue(new Promise<string>(resolve => { finishUpload = resolve; }));
    render(<CollectDrawer {...props} />);
    fireEvent.click(await nutThu());
    const uploading = await screen.findByRole('button', { name: 'Đang tải chứng từ…' });
    expect((uploading as HTMLButtonElement).disabled).toBe(true);
    expect(mocks.collect).not.toHaveBeenCalled();
    finishUpload('https://storage.test/receipt.webp');
    await waitFor(() => expect(mocks.collect).toHaveBeenCalledOnce());
    expect(mocks.collect.mock.lastCall?.[0].receiptImageUrl).toBe('https://storage.test/receipt.webp');
  });

  it('upload chứng từ lỗi không được gọi thu tiền không ảnh',async()=>{
    mocks.file=new File(['image'],'chung-tu.png',{type:'image/png'});
    mocks.upload.mockRejectedValue({code:'42501',message:'RLS storage bucket'});
    render(<CollectDrawer {...props}/>);
    fireEvent.click(await nutThu());
    expect(await screen.findByText(/Chưa tải được chứng từ chung-tu.png/)).toBeTruthy();
    expect(mocks.collect).not.toHaveBeenCalled();
    expect(document.body.textContent).not.toMatch(/RLS|bucket/);
  });
  // 29/12/2026: ở bàn phím trên điện thoại, nút đứng mãi ở «Đang ghi…» còn câu báo nằm khuất phía trên.
  it.each(['view','keypad'] as const)('kết quả thu chưa rõ (%s): câu báo được kéo vào tầm mắt, khoá nút mà không nói đang ghi',async mode=>{
    mocks.collect.mockResolvedValue({ok:[],failures:[{invoice_id:'inv',message:'Chưa xác nhận được kết quả thu tiền.',outcomeUnknown:true}]});
    const scroll=vi.fn();HTMLElement.prototype.scrollIntoView=scroll;
    const onClose=vi.fn();
    render(<CollectDrawer {...props} mode={mode} onClose={onClose}/>);
    if(mode==='keypad')fireEvent.click(screen.getByRole('button',{name:'2'}));
    fireEvent.click(await nutThu());
    const notice=await screen.findByText(/Chưa xác nhận được kết quả thu tiền/);
    expect(scroll.mock.contexts).toEqual([notice]);
    await waitFor(()=>expect((screen.getByRole('button',{name:/^Thu /}) as HTMLButtonElement).disabled).toBe(true));
    expect(screen.queryByText(/Đang ghi/)).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe('CollectDrawer — huỷ lần thu', () => {
  const daThu = (collection_id: string | null) => ({
    ...invoice,
    organization_id: 'org',
    paid_amount: 1000,
    payments: [{ id: 'p1', amount: 1000, payment_date: '2026-09-25', collection_id, reversed_at: null }],
  }) as unknown as InvoiceWithRelations;
  const paid = daThu(null);

  it('lần thu kiểu mới: mở đúng hộp Huỷ của phiếu thu, không đi cửa hoàn tác riêng', async () => {
    mocks.phieuThu.mockResolvedValue('phieu-thu');
    render(<CollectDrawer {...props} invoice={daThu('c1')} />);
    fireEvent.click(screen.getByRole('button', { name: 'Huỷ lần thu gần nhất' }));
    await waitFor(() => expect(mocks.huy).toHaveBeenCalledWith({ id: 'phieu-thu', organizationId: 'org' }));
    expect(mocks.phieuThu).toHaveBeenCalledWith('c1');
    expect(screen.queryByRole('textbox', { name: 'Lý do hoàn tác' })).toBeNull();
    expect(mocks.undo).not.toHaveBeenCalled();
  });

  it('khoản thu kiểu cũ: mở ô lý do, chỉ cho xác nhận khi đủ 8 ký tự, gửi đúng lý do đã gõ', () => {
    render(<CollectDrawer {...props} invoice={paid} />);
    fireEvent.click(screen.getByRole('button', { name: 'Hoàn tác' }));
    const xacNhan = screen.getByRole('button', { name: 'Xác nhận hoàn tác' }) as HTMLButtonElement;
    expect(xacNhan.disabled).toBe(false);
    fireEvent.click(xacNhan);
    const reason = screen.getByRole('textbox', { name: 'Lý do hoàn tác' });
    expect(reason.getAttribute('aria-invalid')).toBe('true');
    expect(document.activeElement).toBe(reason);
    expect(mocks.undo).not.toHaveBeenCalled();
    fireEvent.change(reason, { target: { value: 'ngắn' } });
    fireEvent.click(xacNhan);
    expect(screen.getByRole('alert').textContent).toContain('ít nhất 8 ký tự');
    fireEvent.change(screen.getByRole('textbox', { name: 'Lý do hoàn tác' }), { target: { value: '  Thu trùng với anh Hiển  ' } });
    expect(xacNhan.disabled).toBe(false);
    fireEvent.click(xacNhan);
    expect(mocks.undo).toHaveBeenCalledWith(
      { payment_id: 'p1', reason: 'Thu trùng với anh Hiển' },
      expect.objectContaining({ onSuccess: expect.any(Function) }),
    );
  });
});

describe('CollectDrawer — bàn phím tiền mặt', () => {
  it('thiếu sổ tiền mặt riêng: thay bàn phím bằng câu hướng dẫn', () => {
    mocks.blockTm = 'Người thu chưa có sổ tiền mặt riêng — nhờ chủ công ty cài ở Sổ nhận tiền.';
    render(<CollectDrawer {...props} mode="keypad" />);
    expect(screen.queryByRole('button', { name: '000' })).toBeNull();
    expect(screen.getByRole('alert').textContent).toBe(mocks.blockTm);
  });

  it('có sổ tiền mặt riêng: hiện bàn phím', () => {
    render(<CollectDrawer {...props} mode="keypad" />);
    expect(screen.getByRole('button', { name: '000' })).toBeTruthy();
  });
});

it('giữ ngăn và hóa đơn hiện tại khi đang chờ ghi nhận khoản thu', async () => {
  let finish!: (value: unknown) => void;
  mocks.collect.mockReturnValue(new Promise(resolve => { finish = resolve; }));
  const onClose = vi.fn(); const onNavigate = vi.fn();
  const { container } = render(<CollectDrawer {...props} onClose={onClose} onNavigate={onNavigate} next={{...invoice,id:'next'}} />);
  fireEvent.click(await nutThu());
  await waitFor(() => expect(mocks.collect).toHaveBeenCalledTimes(1));
  fireEvent.click(container.querySelector('.sheet-scrim')!);
  fireEvent.click(container.querySelector('.is-nav:not(.prev)')!);
  expect(onClose).not.toHaveBeenCalled();
  expect(onNavigate).not.toHaveBeenCalled();
  finish({ok:['inv'],failures:[]});
  await waitFor(() => expect((container.querySelector('.is-nav:not(.prev)') as HTMLButtonElement).disabled).toBe(false));
});
