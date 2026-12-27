// @vitest-environment jsdom
// Các hộp hỏi trước khi ghi của bộ thao tác phiếu: Huỷ, Hoàn tác, Khôi phục, Huỷ cả đợt (25/12/2026). Mọi loại phiếu dùng
// chung: lương, hoa hồng, quyết toán, cọc, hoá đơn, chia lợi nhuận, phí, bàn giao, phiếu tay.
//
// Bộ thao tác thật và hộp thật; giả ở câu trả lời của máy chủ (nút nào, những gì đổi theo) và các cửa ghi.
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IncomeExpenseWithRelations } from '@/hooks/income-expenses/types';
import type { ThuChiNut } from '@/lib/thuChi/hopDong';

const H = vi.hoisted(() => ({
  nut: undefined as Record<string, unknown> | undefined,
  hoiHong: false,
  dangHoi: false,
  hoiLai: vi.fn(),
  huy: vi.fn(),
  hoanTac: vi.fn(),
  khoiPhuc: vi.fn(),
  huyDot: vi.fn(),
  dangGui: false,
}));
vi.mock('@/hooks/thu-chi/useThuChiNut', () => ({
  useThuChiNut: () => ({ data: H.nut, isPending: !H.nut && !H.hoiHong, isFetching: H.dangHoi, isError: H.hoiHong, refetch: H.hoiLai }),
}));
vi.mock('@/hooks/thu-chi/useThuChiHuy', () => ({ useThuChiHuy: () => ({ mutateAsync: H.huy, isPending: H.dangGui }) }));
vi.mock('@/hooks/thu-chi/useThuChiHoanTac', () => ({ useThuChiHoanTac: () => ({ mutateAsync: H.hoanTac, isPending: false }) }));
vi.mock('@/hooks/useIncomeExpenses', () => ({
  useStopRecurring: () => ({ mutateAsync: vi.fn() }),
  useRestoreIncomeExpense: () => ({ mutateAsync: H.khoiPhuc, isPending: false }),
  useCancelIncomeExpenseBatch: () => ({ mutateAsync: H.huyDot, isPending: false }),
}));
// Các hộp có bài kiểm riêng: thay bằng rỗng để không kéo request.
vi.mock('@/components/income-expenses/IncomeExpenseForm', () => ({ default: () => null }));
vi.mock('@/components/income-expenses/IncomeExpenseQuickEditDialog', () => ({ default: () => null }));
vi.mock('@/components/income-expenses/IncomeExpenseVerifyDialog', () => ({ default: () => null }));
vi.mock('@/components/income-expenses/IncomeExpensePostingDialog', () => ({ default: () => null }));
vi.mock('@/components/income-expenses/VoucherHistoryDialog', () => ({ default: () => null }));

import { VoucherActionDialogs } from '../VoucherActionDialogs';
import { useVoucherActions, type VoucherActions } from '@/hooks/income-expenses/useVoucherActions';
import { FinancialAlreadyRecordedError } from '@/lib/financialWorkflow';

const phieu = (p: Partial<IncomeExpenseWithRelations> = {}) => ({
  id: 'v-1', code: 'PC-9', name: 'Lương Trần Văn Mẫu', type: 'EXPENSE', total_amount: 300, account_name: 'Tiền mặt Mẫu',
  organization_id: 'org-1', approval_version: 3, posting_version: 1, system_source: null, ...p,
}) as unknown as IncomeExpenseWithRelations;

const nut = (p: { cancel?: Partial<ThuChiNut['cancel']>; undo?: Partial<ThuChiNut['undo']> } = {}): Record<string, ThuChiNut> => ({
  'v-1': {
    voucherId: 'v-1', state: 'DA_CHI', pay: { allowed: false, reason: null, lockedCashbookId: null, hasImage: true },
    undo: { allowed: true, reason: null, ...p.undo },
    cancel: { allowed: true, reason: null, mode: 'THUONG', effects: [], ...p.cancel }, warnings: [],
  },
});

const doi = vi.fn();
function Khung({ mo }: { mo: (a: VoucherActions) => void }) {
  const actions = useVoucherActions({ vouchers: [], onChanged: doi });
  return <><button onClick={() => mo(actions)}>Mở</button><VoucherActionDialogs actions={actions} /></>;
}
const moHop = (mo: (a: VoucherActions) => void) => { render(<Khung mo={mo} />); fireEvent.click(screen.getByText('Mở')); };
const nutBam = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement;
const ghiLyDo = (value: string) => fireEvent.change(screen.getByRole('textbox'), { target: { value } });
const daDong = () => waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());

beforeEach(() => {
  for (const fn of [H.huy, H.hoanTac, H.khoiPhuc]) fn.mockReset().mockResolvedValue({});
  H.huyDot.mockReset().mockResolvedValue({ count: 3 });
  H.hoiLai.mockReset();
  doi.mockReset();
  H.nut = nut();
  H.hoiHong = false;
  H.dangHoi = false;
  H.dangGui = false;
});
afterEach(cleanup);

describe('Huỷ phiếu', () => {
  it('kể nguyên văn những gì đổi theo và phiếu huỷ theo, đòi lý do từ 8 ký tự, rồi gửi kèm hai phiên bản', async () => {
    H.nut = nut({ cancel: { effects: ['Trả 300 đ về sổ Tiền mặt Mẫu.', 'Huỷ theo phiếu thu PT-7 tiền phòng.', 'Gỡ lần trả lương tháng 11.'] } });
    moHop(a => a.cancel(phieu()));
    expect(screen.getByRole('heading', { name: 'Huỷ phiếu' })).toBeTruthy();
    expect(screen.getAllByRole('listitem').map(li => li.textContent)).toEqual(['Trả 300 đ về sổ Tiền mặt Mẫu.', 'Huỷ theo phiếu thu PT-7 tiền phòng.', 'Gỡ lần trả lương tháng 11.']);

    ghiLyDo('nhầm');
    fireEvent.click(nutBam('Huỷ phiếu'));
    expect(screen.getByText('Nhập lý do có ít nhất 8 ký tự.')).toBeTruthy();
    expect(H.huy).not.toHaveBeenCalled();

    ghiLyDo('Ghi nhầm người nhận');
    fireEvent.click(nutBam('Huỷ phiếu'));
    await daDong();
    expect(H.huy).toHaveBeenCalledExactlyOnceWith({ voucherId: 'v-1', reason: 'Ghi nhầm người nhận', expectedApprovalVersion: 3, expectedPostingVersion: 1 });
    expect(doi).toHaveBeenCalledTimes(1);
  });

  it('máy chủ chặn: hiện nguyên lý do, không bày ô nhập, nút Huỷ mờ', () => {
    H.nut = nut({ cancel: { allowed: false, reason: 'Kỳ lợi nhuận tháng 11 đã chốt. Hoàn tác chốt trước rồi huỷ.' } });
    moHop(a => a.cancel(phieu()));
    expect(screen.getByRole('alert').textContent).toBe('Kỳ lợi nhuận tháng 11 đã chốt. Hoàn tác chốt trước rồi huỷ.');
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(nutBam('Huỷ phiếu').disabled).toBe(true);
  });

  it('phiếu trong phiên bàn giao đã nhận: nói rõ là gửi yêu cầu', async () => {
    H.nut = nut({ cancel: { mode: 'BAN_GIAO' } });
    moHop(a => a.cancel(phieu()));
    expect(screen.getByText(/bên kia đồng ý thì phiếu mới huỷ/)).toBeTruthy();
    ghiLyDo('Ghi nhầm người nhận');
    fireEvent.click(nutBam('Gửi yêu cầu huỷ'));
    await waitFor(() => expect(H.huy).toHaveBeenCalledTimes(1));
  });

  it('chưa hỏi được máy chủ: báo tại chỗ kèm Thử lại', () => {
    H.nut = undefined;
    H.hoiHong = true;
    moHop(a => a.cancel(phieu()));
    expect(screen.getByRole('alert').textContent).toContain('Chưa kiểm được phiếu.');
    fireEvent.click(nutBam('Thử lại'));
    expect(H.hoiLai).toHaveBeenCalledTimes(1);
    expect(nutBam('Huỷ phiếu').disabled).toBe(true);
  });

  it('ghi lỗi: giữ hộp và lý do đã gõ; lần bấm trước đã ghi thì đóng và làm mới', async () => {
    H.huy.mockRejectedValueOnce({ code: 'P0001', message: 'Sổ quỹ đã chốt tới 30/11.' });
    moHop(a => a.cancel(phieu()));
    ghiLyDo('Ghi nhầm người nhận');
    fireEvent.click(nutBam('Huỷ phiếu'));
    await screen.findByRole('alert');
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('Ghi nhầm người nhận');
    expect(doi).not.toHaveBeenCalled();

    H.huy.mockRejectedValueOnce(new FinancialAlreadyRecordedError('Phiếu đã huỷ.', []));
    fireEvent.click(nutBam('Huỷ phiếu'));
    await daDong();
    expect(doi).toHaveBeenCalledTimes(1);
  });

  it('đang gửi thì không đóng được', () => {
    H.dangGui = true;
    moHop(a => a.cancel(phieu()));
    expect(nutBam('Đóng').disabled).toBe(true);
    fireEvent.keyDown(screen.getByRole('alertdialog'), { key: 'Escape' });
    expect(screen.getByRole('alertdialog')).toBeTruthy();
  });
});

describe('Hoàn tác', () => {
  it('nói rõ tiền về sổ nào và phiếu về Chưa chi, gửi kèm công ty của phiếu', async () => {
    moHop(a => a.undo(phieu()));
    expect(screen.getByRole('heading', { name: 'Hoàn tác lần chi' })).toBeTruthy();
    expect(screen.getByText('Tiền trả lại sổ «Tiền mặt Mẫu», phiếu về Chưa chi.')).toBeTruthy();
    ghiLyDo('Chọn nhầm sổ quỹ');
    fireEvent.click(nutBam('Hoàn tác'));
    await daDong();
    expect(H.hoanTac).toHaveBeenCalledExactlyOnceWith({ voucherId: 'v-1', reason: 'Chọn nhầm sổ quỹ', expectedPostingVersion: 1, organizationId: 'org-1' });
    expect(H.huy).not.toHaveBeenCalled();
    expect(doi).toHaveBeenCalledTimes(1);
  });
});

describe('bấm ngay sau khi vừa chi, dòng danh sách chưa tải lại', () => {
  beforeEach(() => { H.nut = { 'v-1': { ...nut()['v-1'], approvalVersion: 4, postingVersion: 2, amount: 300 } as ThuChiNut }; });
  it('không cho hoàn tác bằng phiên bản cũ trong lúc tải lại, giữ lý do và chờ bản mới', async () => {
    H.dangHoi = true;
    const mo = (a: VoucherActions) => a.undo(phieu());
    const view = render(<Khung mo={mo} />);
    fireEvent.click(screen.getByText('Mở'));
    ghiLyDo('Chọn nhầm sổ quỹ');
    expect(nutBam('Hoàn tác').disabled).toBe(true);
    fireEvent.click(nutBam('Hoàn tác'));
    expect(H.hoanTac).not.toHaveBeenCalled();
    H.dangHoi = false;
    H.hoiHong = true;
    view.rerender(<Khung mo={mo} />);
    expect(nutBam('Hoàn tác').disabled).toBe(true);
    fireEvent.click(nutBam('Thử lại'));
    expect(H.hoiLai).toHaveBeenCalledOnce();
    H.hoiHong = false;
    H.nut = { 'v-1': { ...nut()['v-1'], approvalVersion: 4, postingVersion: 3, amount: 300 } };
    view.rerender(<Khung mo={mo} />);
    fireEvent.click(nutBam('Hoàn tác'));
    await daDong();
    expect(H.hoanTac).toHaveBeenCalledExactlyOnceWith({
      voucherId: 'v-1', reason: 'Chọn nhầm sổ quỹ', expectedPostingVersion: 3, organizationId: 'org-1',
    });
  });
  it('Hoàn tác gửi phiên bản máy chủ vừa trả, không nêu tên sổ của lần trước', async () => {
    moHop(a => a.undo(phieu({ account_name: 'Sổ lần trước' })));
    expect(screen.getByText('Tiền trả lại sổ quỹ cũ, phiếu về Chưa chi.')).toBeTruthy();
    ghiLyDo('Chọn nhầm sổ quỹ');
    fireEvent.click(nutBam('Hoàn tác'));
    await daDong();
    expect(H.hoanTac).toHaveBeenCalledExactlyOnceWith({ voucherId: 'v-1', reason: 'Chọn nhầm sổ quỹ', expectedPostingVersion: 2, organizationId: 'org-1' });
  });
  it('Huỷ cũng vậy', async () => {
    moHop(a => a.cancel(phieu()));
    ghiLyDo('Ghi nhầm người nhận');
    fireEvent.click(nutBam('Huỷ phiếu'));
    await daDong();
    expect(H.huy).toHaveBeenCalledExactlyOnceWith({ voucherId: 'v-1', reason: 'Ghi nhầm người nhận', expectedApprovalVersion: 4, expectedPostingVersion: 2 });
  });
});

describe('Hoàn tác có câu dặn của máy chủ', () => {
  it('kể thêm nguyên văn dưới câu tiền về sổ nào', () => {
    H.nut = nut({ undo: { effects: ['Lương này đã trừ 100 đ tiền phòng, khớp lại khi chi lại hoặc huỷ phiếu.'] } });
    moHop(a => a.undo(phieu()));
    expect(screen.getAllByRole('listitem').map(li => li.textContent)).toEqual([
      'Tiền trả lại sổ «Tiền mặt Mẫu», phiếu về Chưa chi.',
      'Lương này đã trừ 100 đ tiền phòng, khớp lại khi chi lại hoặc huỷ phiếu.',
    ]);
  });
  it('hộp Huỷ không lẫn câu của Hoàn tác', () => {
    H.nut = nut({ undo: { effects: ['Câu của hoàn tác.'] }, cancel: { effects: ['Câu của huỷ.'] } });
    moHop(a => a.cancel(phieu()));
    expect(screen.getAllByRole('listitem').map(li => li.textContent)).toEqual(['Câu của huỷ.']);
  });
});

describe('Khôi phục phiếu đã huỷ', () => {
  it('phiếu thường: bấm là khôi phục, không hỏi lý do', async () => {
    moHop(a => a.restore(phieu()));
    expect(screen.queryByRole('textbox')).toBeNull();
    fireEvent.click(nutBam('Khôi phục'));
    await daDong();
    expect(H.khoiPhuc).toHaveBeenCalledExactlyOnceWith({ id: 'v-1', reason: undefined });
    expect(doi).toHaveBeenCalledTimes(1);
  });

  it('phiếu hoa hồng: đòi lý do để lưu lịch sử hoa hồng', async () => {
    moHop(a => a.restore(phieu({ system_source: 'contract.commission' })));
    fireEvent.click(nutBam('Khôi phục'));
    expect(screen.getByRole('alert').textContent).toBe('Nhập lý do khôi phục từ 8 đến 2.000 ký tự.');
    expect(H.khoiPhuc).not.toHaveBeenCalled();
    ghiLyDo('Huỷ nhầm phiếu hoa hồng');
    fireEvent.click(nutBam('Khôi phục'));
    await waitFor(() => expect(H.khoiPhuc).toHaveBeenCalledWith({ id: 'v-1', reason: 'Huỷ nhầm phiếu hoa hồng' }));
  });
});

describe('Huỷ cả đợt', () => {
  it('đòi lý do rồi gửi mã đợt', async () => {
    moHop(a => a.cancelBatch('dot-1'));
    fireEvent.click(nutBam('Huỷ cả đợt'));
    expect(H.huyDot).not.toHaveBeenCalled();
    ghiLyDo('Lập trùng đợt tháng 12');
    fireEvent.click(nutBam('Huỷ cả đợt'));
    await daDong();
    expect(H.huyDot).toHaveBeenCalledExactlyOnceWith({ batchId: 'dot-1', reason: 'Lập trùng đợt tháng 12' });
    expect(doi).toHaveBeenCalledTimes(1);
  });

  it('còn phiếu chưa huỷ được: nói số lượng, giữ hộp để bấm lại, vẫn làm mới danh sách', async () => {
    H.huyDot.mockResolvedValueOnce({ count: 2, failures: [{ id: 'c' }] });
    moHop(a => a.cancelBatch('dot-1'));
    ghiLyDo('Lập trùng đợt tháng 12');
    fireEvent.click(nutBam('Huỷ cả đợt'));
    expect((await screen.findByRole('alert')).textContent).toContain('Đã huỷ 2 phiếu, còn 1 phiếu chưa huỷ được.');
    expect(doi).toHaveBeenCalledTimes(1);
    expect(nutBam('Huỷ cả đợt').disabled).toBe(false);
  });
});
