// @vitest-environment jsdom
// Hộp CHI của trang Thu chi (25/12/2026): chọn sổ, ngày, ảnh rồi bấm MỘT lần là tiền vào sổ, không có bước duyệt.
//
// Hộp thật chạy với hook gom ảnh thật; giả ở kho tệp, câu trả lời «nút nào bấm được» của máy chủ và ba cửa ghi (Chi, Chi
// nhiều, gán quản lý). Cửa ghi có bài kiểm riêng ở src/hooks/thu-chi/__tests__/cuaGhi.test.ts.
import { useState, type ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render as ve, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IncomeExpenseWithRelations } from '@/hooks/income-expenses/types';
import type { ThuChiNut } from '@/lib/thuChi/hopDong';

const USER = '00000000-0000-4000-8000-0000000000aa';

const H = vi.hoisted(() => ({
  goiMayChu: vi.fn(),
  taiLen: vi.fn(),
  xoaFile: vi.fn(),
  taoAnhXacNhan: vi.fn(),
  toastLoi: vi.fn(),
  /** Chuẩn bị đường tải (làm mới phiên + mở sẵn kết nối). */
  lamAm: vi.fn(),
  chi: vi.fn(),
  chiNhieu: vi.fn(),
  ganQuanLy: vi.fn(),
  dangGui: false,
  /** Câu trả lời của máy chủ theo mã phiếu; undefined = còn đang hỏi. */
  nut: {} as Record<string, unknown> | undefined,
  hoiHong: false,
  hoiLai: vi.fn(),
  so: [] as { id: string; name: string }[],
  soHong: false,
  taiLaiSo: vi.fn(),
  hoaHong: { staff: null as { staffId: string; displayName: string; alias: string | null } | null, cashbookBlocked: null as string | null, blockReason: null as string | null, failed: false, retry: vi.fn() },
  tenNhanVien: new Map<string, string>(),
  lanSua: [] as unknown[],
}));

vi.mock('@/integrations/supabase/client', () => ({ supabase: { rpc: (...a: unknown[]) => H.goiMayChu(...a) } }));
vi.mock('@/lib/storage', () => ({
  uploadFile: (...a: unknown[]) => H.taiLen(...a),
  // Hộp tải bằng uploadFileDetailed (có số đo); cùng giả lập `taiLen` trả URL kho.
  uploadFileDetailed: async (bucket: string, path: string, file: File, opts?: unknown) => {
    const url = (await H.taiLen(bucket, path, file, opts)) as string;
    const daNen = new File([file], file.name.replace(/\.[^.]+$/, '.webp'), { type: 'image/webp' });
    return { url, path, type: daNen.type, size: daNen.size, stats: { attempts: 1 }, file: daNen };
  },
  deleteFile: (...a: unknown[]) => H.xoaFile(...a),
  sanitizeStorageFileName: (ten: string) => ten,
}));
vi.mock('@/lib/storage/resilientUpload', () => ({ warmUploadConnection: () => H.lamAm() }));
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ data: { id: USER } }) }));
vi.mock('@/hooks/useProfile', () => ({ useProfile: () => ({ data: { id: USER, full_name: 'Nguyễn An' } }) }));
vi.mock('@/lib/postingConfirmationImage', () => ({ createPostingConfirmationImage: H.taoAnhXacNhan }));
vi.mock('@/components/ui/storage-image', () => ({
  StorageImage: ({ value, alt }: { value: string; alt: string }) => <img src={value} alt={alt} />,
}));
vi.mock('sonner', () => ({ toast: { error: (...a: unknown[]) => H.toastLoi(...a), warning: vi.fn(), success: vi.fn(), info: vi.fn() } }));
vi.mock('@/hooks/thu-chi/useThuChiNut', () => ({
  useThuChiNut: () => ({ data: H.nut, isPending: !H.nut && !H.hoiHong, isError: H.hoiHong, refetch: H.hoiLai }),
}));
vi.mock('@/hooks/thu-chi/useSoMinhGiu', () => ({
  useSoMinhGiu: () => ({ so: H.so, truyVan: [{ isLoading: false, isError: H.soHong, refetch: H.taiLaiSo }] }),
}));
vi.mock('@/hooks/thu-chi/useThuChiChi', () => ({ useCuaChi: () => ({ mutateAsync: H.chi, isPending: H.dangGui }) }));
vi.mock('@/hooks/thu-chi/useThuChiChiNhieu', () => ({ useThuChiChiNhieu: () => ({ mutateAsync: H.chiNhieu, isPending: false }) }));
vi.mock('@/hooks/useCommissionManager', () => ({ useAssignCommissionManager: () => ({ mutateAsync: H.ganQuanLy, isPending: false }) }));
vi.mock('@/hooks/income-expenses/commissionPayRoute', () => ({
  useCommissionPayCandidate: () => H.hoaHong,
  usePayrollCommissions: () => ({ staffNames: H.tenNhanVien, blockReason: null, failed: false, retry: vi.fn() }),
}));
vi.mock('@/hooks/income-expenses/revisions', () => ({ useIncomeExpenseRevisions: () => ({ data: H.lanSua, isLoading: false, isError: false }) }));

import IncomeExpensePostingDialog from '../IncomeExpensePostingDialog';
import { commitPostingAttachmentChanges } from '@/hooks/income-expenses/financeV2Mutations';
import { FinancialAlreadyRecordedError, FinancialWorkflowError } from '@/lib/financialWorkflow';
import { todayISO } from '@/lib/collect';

const PHIEU = '0f0f0f0f-0000-4000-8000-00000000000a';
const SO = '0d0d0d0d-0000-4000-8000-000000000001';
const SO_KHAC = '0d0d0d0d-0000-4000-8000-000000000002';
const BUCKET = 'income-expense-attachments';
const KHO = `https://kho.test/storage/v1/object/public/${BUCKET}/`;
const ANH_CU = `${KHO}nguoi-lap/1758700000000-hoa-don.png`;

const phieu = (p: Partial<IncomeExpenseWithRelations> = {}) => ({
  id: PHIEU, code: 'PC-TEST-01', name: 'Sửa máy bơm', type: 'EXPENSE', total_amount: 1_500_000, organization_id: 'org-1',
  approval_status: 'UNAPPROVED', posting_status: 'UNPOSTED', approval_version: 2, posting_version: 1,
  account_id: null, account_name: null, system_source: null, attachments: [], items: [], ...p,
}) as unknown as IncomeExpenseWithRelations;

const nut = (id: string, pay: Partial<ThuChiNut['pay']> = {}, warnings: string[] = []): ThuChiNut => ({
  voucherId: id, state: 'CHUA_CHI',
  pay: { allowed: true, reason: null, lockedCashbookId: null, hasImage: false, ...pay },
  undo: { allowed: false, reason: null }, cancel: { allowed: true, reason: null, mode: 'THUONG', effects: [] },
  warnings: warnings.map(text => ({ code: 'VUOT_MUC', text, at: null })),
});

const xong = vi.fn();
const render = (ui: ReactNode) => ve(<QueryClientProvider client={new QueryClient()}>{ui}</QueryClientProvider>);
function Khung({ vouchers = [phieu()] }: { vouchers?: IncomeExpenseWithRelations[] }) {
  const [mo, setMo] = useState(true);
  return <IncomeExpensePostingDialog open={mo} onOpenChange={setMo} vouchers={vouchers} onDone={() => { xong(); setMo(false); }} />;
}
const nutBam = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement;

/** Ô ảnh theo URL kho — ảnh vừa thêm vẽ từ URL tạm trên máy nên không tra theo src. */
const oAnh = (url: string) =>
  Array.from(document.querySelectorAll<HTMLElement>('[data-evidence-url]')).find(o => o.dataset.evidenceUrl === url) ?? null;

/** Chọn một ảnh mới qua ô "Thêm chứng từ"; trả URL + đường dẫn trong kho. */
async function themAnh(ten = 'bien-lai.png') {
  const soLanTruoc = H.taiLen.mock.calls.length;
  const input = document.querySelector('input[type="file"]') as HTMLInputElement;
  fireEvent.change(input, { target: { files: [new File(['x'], ten, { type: 'image/png' })] } });
  await waitFor(() => expect(H.taiLen).toHaveBeenCalledTimes(soLanTruoc + 1));
  const [bucket, path] = H.taiLen.mock.calls[soLanTruoc] as [string, string];
  const url = `https://kho.test/storage/v1/object/public/${bucket}/${path}`;
  await waitFor(() => expect(oAnh(url)).not.toBeNull());
  return { url, path };
}
function bamGo(url: string) {
  fireEvent.click(within(oAnh(url)!).getByRole('button', { name: 'Gỡ chứng từ' }));
}

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  for (const fn of [H.goiMayChu, H.toastLoi, H.lamAm, H.hoiLai, H.taiLaiSo, xong]) fn.mockReset();
  for (const fn of [H.chi, H.chiNhieu, H.ganQuanLy, H.xoaFile]) fn.mockReset().mockResolvedValue({});
  H.taiLen.mockReset().mockImplementation(async (bucket: string, path: string) => `https://kho.test/storage/v1/object/public/${bucket}/${path}`);
  H.taoAnhXacNhan.mockReset().mockImplementation(async () => new File(['x'], 'xac-nhan.png', { type: 'image/png' }));
  H.dangGui = false;
  H.lanSua = [];
  H.nut = { [PHIEU]: nut(PHIEU) };
  H.hoiHong = false;
  H.so = [{ id: SO, name: 'Tiền mặt Mẫu' }];
  H.soHong = false;
  Object.assign(H.hoaHong, { staff: null, cashbookBlocked: null, blockReason: null, failed: false });
  H.tenNhanVien = new Map();
});
afterEach(cleanup);

describe('chi một phiếu', () => {
  it('chọn ảnh rồi bấm Chi MỘT lần: gửi đúng sổ mình giữ, ngày hôm nay, đường dẫn ảnh và hai phiên bản đang xem', async () => {
    render(<Khung />);
    const { url } = await themAnh();
    expect(H.chi).not.toHaveBeenCalled();
    fireEvent.click(nutBam('Chi'));
    await waitFor(() => expect(xong).toHaveBeenCalledTimes(1));
    expect(H.chi).toHaveBeenCalledExactlyOnceWith({
      organizationId: 'org-1', voucherId: PHIEU, cashbookId: SO, postedOn: todayISO(), evidenceIds: [], attachmentUrls: [url],
      expectedApprovalVersion: 2, expectedPostingVersion: 1,
    });
    // Ảnh do máy chủ đính cùng lần chi: không tự đăng ký chứng từ, chi xong không xoá tệp.
    expect(H.goiMayChu).not.toHaveBeenCalled();
    expect(H.xoaFile).not.toHaveBeenCalled();
  });

  it.each([
    ['vừa hoàn tác, dòng danh sách chưa tải lại: gửi phiên bản máy chủ vừa trả', 1_500_000, { expectedApprovalVersion: 3, expectedPostingVersion: 3 }],
    ['số tiền máy chủ thấy đã khác số trên hộp: gửi phiên bản cũ để bị từ chối', 1_900_000, { expectedApprovalVersion: 2, expectedPostingVersion: 1 }],
  ])('%s', async (_ten, amount, phienBan) => {
    H.nut = { [PHIEU]: { ...nut(PHIEU, { hasImage: true }), approvalVersion: 3, postingVersion: 3, amount } };
    render(<Khung />);
    fireEvent.click(nutBam('Chi'));
    await waitFor(() => expect(H.chi).toHaveBeenCalledTimes(1));
    expect(H.chi.mock.calls[0]?.[0]).toMatchObject(phienBan);
  });

  it('phiếu đã có ảnh thì không bắt thêm ảnh; ảnh của phiếu không có nút gỡ', async () => {
    H.nut = { [PHIEU]: nut(PHIEU, { hasImage: true }) };
    render(<Khung vouchers={[phieu({ attachments: [ANH_CU] })]} />);
    expect(within(oAnh(ANH_CU)!).queryByRole('button', { name: 'Gỡ chứng từ' })).toBeNull();
    fireEvent.click(nutBam('Chi'));
    await waitFor(() => expect(H.chi).toHaveBeenCalledTimes(1));
    expect(H.chi.mock.calls[0]?.[0]).toMatchObject({ evidenceIds: [], attachmentUrls: [] });
  });

  it('thiếu ảnh, thiếu sổ: báo dưới đúng ô và đưa con trỏ tới ô đầu tiên, không gửi gì', async () => {
    H.so = [{ id: SO, name: 'Sổ A' }, { id: SO_KHAC, name: 'Sổ B' }];
    render(<Khung />);
    fireEvent.click(nutBam('Chi'));
    expect(screen.getByText('Chọn sổ quỹ.')).toBeTruthy();
    expect(screen.getByText('Thêm ít nhất một ảnh chứng từ.')).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('combobox')));
    expect(H.chi).not.toHaveBeenCalled();
  });

  it('giữ nhiều sổ mà phiếu đã ghi sẵn một sổ mình giữ thì chọn sẵn sổ đó', async () => {
    H.so = [{ id: SO, name: 'Sổ A' }, { id: SO_KHAC, name: 'Sổ B' }];
    H.nut = { [PHIEU]: nut(PHIEU, { hasImage: true }) };
    render(<Khung vouchers={[phieu({ account_id: SO_KHAC })]} />);
    fireEvent.click(nutBam('Chi'));
    await waitFor(() => expect(H.chi).toHaveBeenCalledTimes(1));
    expect(H.chi.mock.calls[0]?.[0]).toMatchObject({ cashbookId: SO_KHAC });
  });

  it('máy chủ bắt chi từ một sổ: khoá sẵn sổ đó và nói vì sao', async () => {
    H.nut = { [PHIEU]: nut(PHIEU, { hasImage: true, lockedCashbookId: SO_KHAC }) };
    render(<Khung vouchers={[phieu({ account_id: SO_KHAC, account_name: 'Quỹ lợi nhuận', system_source: 'profit.ledger_payout' })]} />);
    expect((screen.getByRole('combobox') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('Phiếu chia lợi nhuận chỉ chi từ sổ đã chọn lúc lập phiếu.')).toBeTruthy();
    fireEvent.click(nutBam('Chi'));
    await waitFor(() => expect(H.chi).toHaveBeenCalledTimes(1));
    expect(H.chi.mock.calls[0]?.[0]).toMatchObject({ cashbookId: SO_KHAC });
  });

  it('máy chủ nói chưa chi được: hiện nguyên câu, khoá nút Chi, không bày ô nhập', () => {
    H.nut = { [PHIEU]: nut(PHIEU, { allowed: false, reason: 'Bạn không giữ sổ quỹ nào của công ty này.' }) };
    render(<Khung />);
    expect(screen.getByText('Bạn không giữ sổ quỹ nào của công ty này.')).toBeTruthy();
    expect(nutBam('Chi').disabled).toBe(true);
    expect(screen.queryByRole('combobox')).toBeNull();
  });

  it('vượt mức chỉ cảnh báo, vẫn chi được', async () => {
    H.nut = { [PHIEU]: nut(PHIEU, { hasImage: true }, ['Vượt mức 1.000.000 đ của hạng mục Sửa chữa.']) };
    render(<Khung />);
    expect(screen.getByRole('note').textContent).toContain('Vượt mức 1.000.000 đ của hạng mục Sửa chữa.');
    fireEvent.click(nutBam('Chi'));
    await waitFor(() => expect(H.chi).toHaveBeenCalledTimes(1));
  });

  it('phiếu từng bị sửa sau khi lập: người chi thấy số tiền đổi từ đâu sang đâu, ai sửa, vì sao; vẫn chi được', async () => {
    const truoc = { name: 'Sửa máy bơm', total_amount: 1_200_000 };
    H.lanSua = [{
      id: 'r1', income_expense_id: PHIEU, revision_no: 1, kind: 'EDIT_PENDING', actor_id: USER, actor_name: 'Trần Bình', reason: 'Thợ báo giá lại',
      changed_fields: ['total_amount'], before_snapshot: truoc, after_snapshot: { ...truoc, total_amount: 1_500_000 }, created_at: '2026-12-24T03:00:00Z',
    }];
    H.nut = { [PHIEU]: nut(PHIEU, { hasImage: true }) };
    render(<Khung />);
    expect(screen.getByText('Phiếu đã được sửa 1 lần')).toBeTruthy();
    expect(screen.getByText('Lý do: Thợ báo giá lại')).toBeTruthy();
    const hop = screen.getByRole('dialog').textContent ?? '';
    expect(hop).toContain('Trần Bình');
    expect(hop).toMatch(/1[.,]200[.,]000/);
    fireEvent.click(nutBam('Chi'));
    await waitFor(() => expect(H.chi).toHaveBeenCalledTimes(1));
  });

  it('chưa hỏi được máy chủ: báo tại chỗ kèm Thử lại, chưa cho Chi', () => {
    H.nut = undefined;
    H.hoiHong = true;
    render(<Khung />);
    expect(screen.getByRole('alert').textContent).toContain('Chưa kiểm được phiếu có chi được không.');
    fireEvent.click(nutBam('Thử lại'));
    expect(H.hoiLai).toHaveBeenCalledTimes(1);
    expect(nutBam('Chi').disabled).toBe(true);
  });

  it('phiếu Chờ thu dùng cùng hộp với chữ Thu', async () => {
    H.nut = { [PHIEU]: { ...nut(PHIEU, { hasImage: true }), state: 'CHO_THU' } };
    render(<Khung vouchers={[phieu({ type: 'INCOME' })]} />);
    expect(screen.getByRole('heading', { name: 'Thu tiền' })).toBeTruthy();
    fireEvent.click(nutBam('Thu'));
    await waitFor(() => expect(H.chi).toHaveBeenCalledTimes(1));
  });

  it('máy chủ từ chối: hộp giữ nguyên kèm câu báo, ảnh còn đó để bấm lại', async () => {
    H.chi.mockRejectedValueOnce({ code: '55000', message: 'PROFIT_LEDGER_ACCOUNT_LOCKED: chỉ ghi sổ bằng sổ quỹ lúc lập', details: null });
    render(<Khung />);
    const { url } = await themAnh();
    fireEvent.click(nutBam('Chi'));
    const cau = await screen.findByText('Phiếu này chỉ chi được từ sổ quỹ đã chọn lúc lập.');
    // Câu báo nằm trong chân hộp dính đáy, chiếm riêng một dòng trên hàng nút; nằm ngoài thì màn hẹp bị chân hộp che.
    // jsdom không dựng hình nên chỉ kiểm được vị trí trong cây và kiểu.
    const chan = nutBam('Chi').parentElement!;
    expect(cau.parentElement).toBe(chan);
    expect([chan.classList.contains('sticky'), chan.firstElementChild === cau, cau.classList.contains('basis-full')]).toEqual([true, true, true]);
    expect(xong).not.toHaveBeenCalled();
    expect(oAnh(url)).not.toBeNull();
    fireEvent.click(nutBam('Chi'));
    await waitFor(() => expect(H.chi).toHaveBeenCalledTimes(2));
    expect(H.chi.mock.calls[1]?.[0]).toMatchObject({ attachmentUrls: [url] });
  });

  it('mất mạng giữa lúc ghi: đóng hộp không xoá ảnh, vì ảnh có thể đã nằm trên phiếu', async () => {
    H.chi.mockRejectedValueOnce(new FinancialWorkflowError('Chưa xác nhận được kết quả chi phiếu.', 'unknown', []));
    render(<Khung />);
    await themAnh();
    fireEvent.click(nutBam('Chi'));
    await screen.findByText(/Chưa xác nhận được kết quả chi phiếu/);
    fireEvent.click(nutBam('Đóng'));
    expect(H.xoaFile).not.toHaveBeenCalled();
  });

  it('lần bấm trước đã ghi: đóng hộp và làm mới, không báo lỗi', async () => {
    H.nut = { [PHIEU]: nut(PHIEU, { hasImage: true }) };
    H.chi.mockRejectedValueOnce(new FinancialAlreadyRecordedError('Phiếu đã ở trạng thái Đã chi.', []));
    render(<Khung />);
    fireEvent.click(nutBam('Chi'));
    await waitFor(() => expect(xong).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('đang gửi thì không đóng được hộp và không thêm ảnh được', () => {
    H.dangGui = true;
    render(<Khung />);
    expect(nutBam('Đóng').disabled).toBe(true);
    expect(nutBam('Thêm chứng từ').disabled).toBe(true);
    expect((screen.getByRole('combobox') as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('ảnh xác nhận khi không có chứng từ', () => {
  it('tạo ảnh theo người đang chi và phiếu đang mở, chi bằng chính ảnh đó', async () => {
    render(<Khung />);
    fireEvent.click(nutBam('Không có ảnh? Dùng ảnh xác nhận của tôi'));
    await waitFor(() => expect(H.taiLen).toHaveBeenCalledTimes(1));
    expect(H.taoAnhXacNhan).toHaveBeenCalledWith({ actorId: USER, actorName: 'Nguyễn An', voucherId: PHIEU, voucherCode: 'PC-TEST-01', amount: 1_500_000 });
    const url = KHO + H.taiLen.mock.calls[0]![1];
    await waitFor(() => expect(oAnh(url)).not.toBeNull());
    fireEvent.click(nutBam('Chi'));
    await waitFor(() => expect(H.chi).toHaveBeenCalledTimes(1));
    expect(H.chi.mock.calls[0]?.[0]).toMatchObject({ attachmentUrls: [url] });
  });

  it('đóng hộp khi đang tạo ảnh thì bỏ kết quả đến trễ', async () => {
    let traAnh!: (file: File) => void;
    H.taoAnhXacNhan.mockImplementation(() => new Promise<File>(resolve => { traAnh = resolve; }));
    render(<Khung />);
    fireEvent.click(nutBam('Không có ảnh? Dùng ảnh xác nhận của tôi'));
    fireEvent.click(nutBam('Đóng'));
    await act(async () => traAnh(new File(['x'], 'tre.png', { type: 'image/png' })));
    expect(H.taiLen).not.toHaveBeenCalled();
  });

  it('phiếu đã có ảnh, hoặc phiếu thu, thì không mời ảnh xác nhận', () => {
    H.nut = { [PHIEU]: nut(PHIEU, { hasImage: true }) };
    render(<Khung />);
    expect(screen.queryByRole('button', { name: /ảnh xác nhận/ })).toBeNull();
    cleanup();
    H.nut = { [PHIEU]: { ...nut(PHIEU), state: 'CHO_THU' } };
    render(<Khung vouchers={[phieu({ type: 'INCOME' })]} />);
    expect(screen.queryByRole('button', { name: /ảnh xác nhận/ })).toBeNull();
  });
});

describe('hoa hồng của nhân viên hưởng lương', () => {
  beforeEach(() => { H.hoaHong.staff = { staffId: 'nv-1', displayName: 'Trần Văn Mẫu', alias: 'Nathan' }; H.nut = { [PHIEU]: nut(PHIEU, { hasImage: true }) }; });

  it('phải chọn cách trả trước khi bấm; chưa chọn thì chưa hỏi sổ, chưa gửi gì', () => {
    render(<Khung />);
    expect(screen.queryByRole('combobox')).toBeNull();
    fireEvent.click(nutBam('Chi'));
    expect(screen.getByRole('alert').textContent).toContain('Chọn trả qua lương hay chi từ sổ quỹ');
    expect(H.chi).not.toHaveBeenCalled();
    expect(H.ganQuanLy).not.toHaveBeenCalled();
  });

  it('trả qua lương: gán quản lý đúng phiên bản đang xem, không chi từ sổ', async () => {
    render(<Khung />);
    fireEvent.click(screen.getByRole('radio', { name: /Trả qua lương/ }));
    fireEvent.click(nutBam('Trả qua lương'));
    await waitFor(() => expect(xong).toHaveBeenCalledTimes(1));
    expect(H.ganQuanLy).toHaveBeenCalledWith(expect.objectContaining({ voucherId: PHIEU, managerId: 'nv-1', expectedVersion: 2 }));
    expect(H.chi).not.toHaveBeenCalled();
  });

  it('chi từ sổ quỹ: hiện ô sổ, ngày, ảnh rồi chi như mọi phiếu', async () => {
    render(<Khung />);
    fireEvent.click(screen.getByRole('radio', { name: /Chi từ sổ quỹ/ }));
    fireEvent.click(nutBam('Chi'));
    await waitFor(() => expect(H.chi).toHaveBeenCalledTimes(1));
    expect(H.ganQuanLy).not.toHaveBeenCalled();
  });

  it('chưa kiểm được người nhận: khoá nút, có Thử lại', () => {
    Object.assign(H.hoaHong, { staff: null, blockReason: 'Chưa kiểm được người nhận hoa hồng.', failed: true });
    render(<Khung />);
    expect(nutBam('Chi').disabled).toBe(true);
    fireEvent.click(nutBam('Thử lại'));
    expect(H.hoaHong.retry).toHaveBeenCalled();
  });
});

describe('chi nhiều phiếu một lần', () => {
  const ba = [
    phieu({ id: 'a', code: 'PC-A', name: 'Rác', total_amount: 100 }),
    phieu({ id: 'b', code: 'PC-B', name: 'Internet', total_amount: 200 }),
    phieu({ id: 'c', code: 'PC-C', name: 'Hoa hồng', total_amount: 400 }),
  ];

  it('một sổ, một ngày, ảnh tải MỘT lần dùng chung cho mọi phiếu', async () => {
    H.nut = { a: nut('a'), b: nut('b'), c: nut('c') };
    render(<Khung vouchers={ba} />);
    const { url } = await themAnh();
    fireEvent.click(nutBam('Chi 3 phiếu'));
    await waitFor(() => expect(xong).toHaveBeenCalledTimes(1));
    expect(H.taiLen).toHaveBeenCalledTimes(1);
    expect(H.chiNhieu).toHaveBeenCalledExactlyOnceWith({
      organizationId: 'org-1', voucherIds: ['a', 'b', 'c'], cashbookId: SO, postedOn: todayISO(), evidenceIds: [], attachmentUrls: [url], expectedTotal: 700,
      expectedVersions: ['a', 'b', 'c'].map(id => ({ voucherId: id, expectedApprovalVersion: 2, expectedPostingVersion: 1 })),
    });
    expect(H.chi).not.toHaveBeenCalled();
  });

  it('hộp đang mở mà có người sửa một phiếu: vẫn gửi phiên bản đang thấy để máy chủ từ chối; bị từ chối rồi thì gửi phiên bản mới', async () => {
    const co = (id: string, approvalVersion: number, amount: number) => ({ ...nut(id, { hasImage: true }), approvalVersion, postingVersion: 1, amount });
    H.nut = { a: co('a', 2, 100), b: co('b', 2, 200) };
    H.chiNhieu.mockRejectedValueOnce(new FinancialWorkflowError('PC-B: Phiếu vừa có người đổi. Tải lại rồi bấm Chi lần nữa.', 'failure', []));
    const hai = ba.slice(0, 2), { rerender } = render(<Khung vouchers={hai} />);
    // Bộ nút tự làm mới sau khi người khác sửa phiếu b; dòng phiếu trên hộp còn số cũ.
    H.nut = { a: co('a', 2, 100), b: co('b', 3, 250) };
    rerender(<QueryClientProvider client={new QueryClient()}><Khung vouchers={[...hai]} /></QueryClientProvider>);
    fireEvent.click(nutBam('Chi 2 phiếu'));
    expect(await screen.findByText(/PC-B: Phiếu vừa có người đổi/)).toBeTruthy();
    const phienBan = (lan: number) => H.chiNhieu.mock.calls[lan]?.[0].expectedVersions.map((x: { expectedApprovalVersion: number }) => x.expectedApprovalVersion);
    expect(phienBan(0)).toEqual([2, 2]);
    // Câu báo gọi phiếu bằng mã, nên danh sách trong hộp cũng hiện mã.
    expect(screen.getByText('PC-B · Internet')).toBeTruthy();
    // Danh sách tải lại: hộp hiện số mới, lần bấm sau gửi phiên bản mới.
    rerender(<QueryClientProvider client={new QueryClient()}><Khung vouchers={[hai[0]!, phieu({ id: 'b', code: 'PC-B', name: 'Internet', total_amount: 250, approval_version: 3 })]} /></QueryClientProvider>);
    fireEvent.click(nutBam('Chi 2 phiếu'));
    await waitFor(() => expect(H.chiNhieu).toHaveBeenCalledTimes(2));
    expect(phienBan(1)).toEqual([2, 3]);
  });

  it('phiếu không chi được thì nằm ngoài lượt kèm lý do; tổng tiền và nút chỉ tính các phiếu còn lại', async () => {
    H.nut = { a: nut('a', { hasImage: true }), b: nut('b', { allowed: false, reason: 'Phiếu đã chi rồi.' }), c: nut('c', { hasImage: true }) };
    H.tenNhanVien = new Map([['c', 'Trần Văn Mẫu']]);
    render(<Khung vouchers={ba} />);
    expect(screen.getByText('Không chi trong lượt này. Phiếu đã chi rồi.')).toBeTruthy();
    expect(screen.getByText(/Không chi trong lượt này\. Trần Văn Mẫu hưởng lương/)).toBeTruthy();
    expect(screen.getByText('Tổng tiền 1 phiếu').nextSibling?.textContent).toMatch(/^100/);
    fireEvent.click(nutBam('Chi 1 phiếu'));
    await waitFor(() => expect(H.chiNhieu).toHaveBeenCalledTimes(1));
    expect(H.chiNhieu.mock.calls[0]?.[0]).toMatchObject({ voucherIds: ['a'], expectedTotal: 100, expectedVersions: [{ voucherId: 'a' }] });
  });

  it('còn phiếu chưa có ảnh thì phải thêm ảnh chung', () => {
    H.nut = { a: nut('a', { hasImage: true }), b: nut('b'), c: nut('c') };
    render(<Khung vouchers={ba} />);
    expect(screen.getByText(/2 phiếu chưa có ảnh/)).toBeTruthy();
    fireEvent.click(nutBam('Chi 3 phiếu'));
    expect(screen.getByText('Thêm ít nhất một ảnh chứng từ.')).toBeTruthy();
    expect(H.chiNhieu).not.toHaveBeenCalled();
  });

  it('hai phiếu bắt buộc hai sổ khác nhau thì không chi chung', () => {
    H.nut = { a: nut('a', { lockedCashbookId: SO }), b: nut('b', { lockedCashbookId: SO_KHAC }), c: nut('c') };
    render(<Khung vouchers={ba} />);
    expect(screen.getByText('Các phiếu này phải chi từ hai sổ khác nhau. Chi riêng từng phiếu.')).toBeTruthy();
    expect(nutBam('Chi 3 phiếu').disabled).toBe(true);
  });
});

describe('ảnh thêm ở hộp Chi chỉ thuộc phiếu khi đã chi', () => {
  it('đóng hộp: xoá đúng tệp vừa tải, không gửi gì', async () => {
    render(<Khung />);
    const { path } = await themAnh();
    expect(path.startsWith(`${USER}/`)).toBe(true);
    fireEvent.click(nutBam('Đóng'));
    await waitFor(() => expect(H.xoaFile).toHaveBeenCalledExactlyOnceWith(BUCKET, path));
    expect(H.chi).not.toHaveBeenCalled();
  });

  it('gỡ ảnh vừa thêm: xoá tệp ngay và ảnh đó không đi theo lệnh Chi', async () => {
    render(<Khung />);
    const bo = await themAnh('nham.png');
    const giu = await themAnh('dung.png');
    bamGo(bo.url);
    await waitFor(() => expect(H.xoaFile).toHaveBeenCalledWith(BUCKET, bo.path));
    fireEvent.click(nutBam('Chi'));
    await waitFor(() => expect(H.chi).toHaveBeenCalledTimes(1));
    expect(H.chi.mock.calls[0]?.[0]).toMatchObject({ attachmentUrls: [giu.url] });
  });

  it('không tải được danh sách sổ quỹ: báo dưới ô sổ, có nút tải lại', () => {
    H.so = [];
    H.soHong = true;
    render(<Khung />);
    fireEvent.click(nutBam('Tải lại sổ quỹ'));
    expect(H.taiLaiSo).toHaveBeenCalledTimes(1);
  });
});

// Ảnh vừa chọn vẽ NGAY từ file trên máy (URL tạm), không phải ký URL rồi tải ngược
// cả ảnh từ kho mới hiện được ô 80×80. Đóng hộp thì thu hồi URL tạm.
describe('ô ảnh vừa thêm hiện ngay từ máy', () => {
  const taoUrlTam = vi.fn();
  const thuHoi = vi.fn();
  beforeEach(() => {
    let dem = 0;
    taoUrlTam.mockReset().mockImplementation(() => `blob:anh-tren-may-${++dem}`);
    thuHoi.mockReset();
    // URL tạm đoán trước được + theo dõi thu hồi. Lớp con giữ `new URL(...)` chạy được
    // (stub bằng object thường như `{...URL}` làm hỏng nó).
    class UrlCoXemTruoc extends URL {
      static createObjectURL = taoUrlTam;
      static revokeObjectURL = thuHoi;
    }
    vi.stubGlobal('URL', UrlCoXemTruoc);
  });
  afterEach(() => vi.unstubAllGlobals());

  const coAnh = (src: string) => screen.queryAllByRole('img').some((i) => i.getAttribute('src') === src);
  const chonAnh = () => {
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(input, { target: { files: [new File(['x'], 'bill.png', { type: 'image/png' })] } });
  };

  it('vẽ bằng URL tạm của file trên máy, đóng hộp thì thu hồi', async () => {
    render(<Khung />);
    chonAnh();
    await waitFor(() => expect(coAnh('blob:anh-tren-may-1')).toBe(true));
    // Không ô nào phải chờ ký URL kho cho ảnh vừa thêm.
    expect(screen.queryAllByRole('img').some((i) => (i.getAttribute('src') ?? '').startsWith(KHO))).toBe(false);
    expect(thuHoi).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Đóng' }));
    await waitFor(() => expect(thuHoi).toHaveBeenCalledWith('blob:anh-tren-may-1'));
  });

  it('bấm X trên ảnh vừa thêm thì thu hồi URL tạm của đúng ảnh đó', async () => {
    render(<Khung />);
    chonAnh();
    await waitFor(() => expect(coAnh('blob:anh-tren-may-1')).toBe(true));
    const o = screen.queryAllByRole('img').find((i) => i.getAttribute('src') === 'blob:anh-tren-may-1')!.parentElement!;
    fireEvent.click(within(o).getByRole('button', { name: 'Gỡ chứng từ' }));
    await waitFor(() => expect(coAnh('blob:anh-tren-may-1')).toBe(false));
    expect(thuHoi).toHaveBeenCalledWith('blob:anh-tren-may-1');
  });

  it('không tạo được URL tạm: ảnh vẫn vào danh sách chờ, ô ảnh đọc từ kho, không vỡ luồng tải', async () => {
    taoUrlTam.mockImplementation(() => { throw new Error('không tạo được URL tạm'); });
    render(<Khung />);
    const { url } = await themAnh();
    expect(oAnh(url)).not.toBeNull();
    expect(coAnh(url)).toBe(true); // StorageImage (giả) vẽ bằng URL kho
    // Ảnh vẫn đi cùng lệnh Chi như mọi ảnh vừa thêm.
    fireEvent.click(screen.getByRole('button', { name: 'Chi' }));
    await waitFor(() => expect(H.chi).toHaveBeenCalledTimes(1));
    expect(H.chi.mock.calls[0]?.[0]).toMatchObject({ attachmentUrls: [url] });
  });

  it('ảnh trên máy không vẽ được thì ô ảnh quay về đọc từ kho', async () => {
    render(<Khung />);
    chonAnh();
    await waitFor(() => expect(coAnh('blob:anh-tren-may-1')).toBe(true));
    const [, duongDan] = H.taiLen.mock.calls[0] as [string, string];
    const anh = screen.queryAllByRole('img').find((i) => i.getAttribute('src') === 'blob:anh-tren-may-1')!;
    fireEvent.error(anh);
    await waitFor(() => expect(coAnh(`${KHO}${duongDan}`)).toBe(true));
    expect(coAnh('blob:anh-tren-may-1')).toBe(false);
    expect(thuHoi).toHaveBeenCalledWith('blob:anh-tren-may-1');
  });
});

// Ảnh trong hộp mới chỉ TẢI LÊN KHO, chưa gắn vào phiếu nào: tải quá hạn thì lần
// tải lại dùng tên file mới, file lỡ tải xong muộn bị xoá (uploadToStorageWithDeadline)
// ⇒ tải lại an toàn. Câu báo chung "không tải lại tệp này khi kết quả còn chưa rõ"
// (dành cho giao dịch) sai với ca này và khiến người chi kẹt, không chi được.
describe('ảnh chứng từ tải quá hạn', () => {
  it('báo mạng chậm và mời tải lại — không bảo "đừng tải lại"', async () => {
    const { UploadTimeoutError } = await import('@/lib/uploadDeadline');
    // Đúng hình dạng storage.ts ném: lỗi giao dịch "chưa rõ" bọc UploadTimeoutError.
    H.taiLen.mockImplementationOnce(async () => {
      throw new FinancialWorkflowError(
        'Tải file quá lâu. Chưa xác nhận được tệp đã tải. Giữ tệp và đường dẫn để đối chiếu; không tải lại tệp này khi kết quả còn chưa rõ.',
        'unknown', [], new UploadTimeoutError(20_000));
    });
    render(<Khung />);
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(input, { target: { files: [new File(['x'], 'bill.png', { type: 'image/png' })] } });
    await waitFor(() => expect(H.toastLoi).toHaveBeenCalled());
    const loi = String(H.toastLoi.mock.calls[0]?.[0]);
    expect(loi).toMatch(/Mạng chậm — quá 20 giây chưa tải xong “bill\.png”/);
    expect(loi).toMatch(/Ảnh chưa gắn vào phiếu — tải lại ảnh này/);
    expect(loi).not.toMatch(/không tải lại/);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Thêm chứng từ' })).toBeTruthy());
  });

  it('tệp lớn được chờ lâu hơn: câu báo nói đúng số giây đã chờ', async () => {
    const { UploadTimeoutError } = await import('@/lib/uploadDeadline');
    // PDF 2,5 MB: 20 giây + 20 giây mỗi MB vượt 1 MB = 60 giây (uploadDeadlineMs).
    H.taiLen.mockImplementationOnce(async () => { throw new UploadTimeoutError(60_000); });
    render(<Khung />);
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(input, { target: { files: [new File(['x'], 'hoa-don.pdf', { type: 'application/pdf' })] } });
    await waitFor(() => expect(H.toastLoi).toHaveBeenCalled());
    const loi = String(H.toastLoi.mock.calls[0]?.[0]);
    expect(loi).toMatch(/Mạng chậm — quá 60 giây chưa tải xong “hoa-don\.pdf”/);
    expect(loi).toMatch(/tải lại ảnh này/);
  });
});

// Chủ chốt 03/10/2026 "làm sao upload nhanh nhất": ô ảnh hiện ngay lúc chọn kèm %,
// tải song song, mạng hỏng thì giữ tệp để Thử lại, bấm Chi lúc ảnh còn đang tải
// thì hộp tự chờ — và gỡ ảnh / đóng hộp là huỷ THẬT lệnh tải.
type TuyChonTai = {
  imagePolicy?: string;
  maxBytes?: number;
  resilient?: { signal?: AbortSignal; onProgress?: (p: unknown) => void };
};

/** Một lệnh tải CHƯA xong: test tự báo %, tự cho xong. */
function taiCho() {
  let xong: (url: string) => void = () => {};
  let opts: TuyChonTai = {};
  let duongDan = '';
  H.taiLen.mockImplementationOnce((_bucket: string, path: string, _file: File, o?: TuyChonTai) => {
    opts = o ?? {};
    duongDan = path;
    return new Promise<string>((resolve) => { xong = resolve; });
  });
  return {
    url: () => `${KHO}${duongDan}`,
    opts: () => opts,
    xong: () => act(() => xong(`${KHO}${duongDan}`)),
    baoTien: (loaded: number, total: number) =>
      act(() => opts.resilient?.onProgress?.({ loaded, total, attempt: 1, phase: 'sending' })),
  };
}

describe('tải ảnh nhanh và chịu mạng chập chờn', () => {
  const oDangTai = () => document.querySelector<HTMLElement>('[data-evidence-pending]');
  const chon = (...ten: string[]) => {
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    const files = (ten.length ? ten : ['bill.png']).map((t) => new File(['x'], t, { type: 'image/png' }));
    fireEvent.change(input, { target: { files } });
  };

  it('mở hộp là chuẩn bị đường tải ngay; chạm "Thêm chứng từ" chuẩn bị lại', () => {
    render(<Khung />);
    expect(H.lamAm).toHaveBeenCalled();
    const truoc = H.lamAm.mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: 'Thêm chứng từ' }));
    expect(H.lamAm.mock.calls.length).toBeGreaterThan(truoc);
  });

  it('ô ảnh hiện NGAY lúc chọn kèm %, tải xong hiện cỡ ảnh và thời gian; tải bằng đường chịu mạng chập chờn', async () => {
    const tai = taiCho();
    render(<Khung />);
    chon();
    expect(oDangTai()).not.toBeNull(); // chưa gửi byte nào đã thấy ô ảnh
    await waitFor(() => expect(H.taiLen).toHaveBeenCalledTimes(1));
    expect(tai.opts()).toMatchObject({ imagePolicy: 'evidence', maxBytes: 5 * 1024 * 1024 });
    expect(tai.opts().resilient?.signal).toBeInstanceOf(AbortSignal);

    tai.baoTien(40, 100);
    await waitFor(() => expect(oDangTai()!.textContent).toContain('40%'));
    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('40');

    tai.xong();
    await waitFor(() => expect(oDangTai()).toBeNull());
    expect(oAnh(tai.url())!.textContent).toMatch(/^1 KB · \d+,\ds$/);
  });

  it('bấm Chi khi ảnh còn đang tải: nút báo đang chờ, ảnh xong thì tự chi', async () => {
    const tai = taiCho();
    render(<Khung />);
    chon();
    await waitFor(() => expect(H.taiLen).toHaveBeenCalledTimes(1));
    const nut = screen.getByRole('button', { name: 'Chi' }) as HTMLButtonElement;
    expect(nut.disabled).toBe(false); // ảnh đang tải không khoá nút

    fireEvent.click(nut);
    await screen.findByRole('button', { name: 'Đang chờ ảnh tải xong…' });
    expect(H.chi).not.toHaveBeenCalled();

    tai.xong();
    await waitFor(() => expect(H.chi).toHaveBeenCalledTimes(1));
    expect(H.chi.mock.calls[0]?.[0]).toMatchObject({ attachmentUrls: [tai.url()] });
  });

  it('tải hỏng: giữ tệp, bấm Chi bị chặn có lý do; "Thử lại" tải lại đúng tệp đó rồi Chi được', async () => {
    H.nut = { [PHIEU]: nut(PHIEU, { hasImage: true }) };
    H.taiLen.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    render(<Khung />);
    chon('bill-hong.png');
    await waitFor(() => expect(oDangTai()?.dataset.phase).toBe('failed'));
    expect(H.toastLoi).toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Chi' }));
    await screen.findByText(/Còn 1 ảnh chưa tải được/);
    expect(H.chi).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Thử lại bill-hong.png' }));
    await waitFor(() => expect(H.taiLen).toHaveBeenCalledTimes(2));
    expect((H.taiLen.mock.calls[1]![2] as File).name).toBe('bill-hong.png');
    await waitFor(() => expect(oDangTai()).toBeNull());

    fireEvent.click(screen.getByRole('button', { name: 'Chi' }));
    await waitFor(() => expect(H.chi).toHaveBeenCalledTimes(1));
    const [, duongDan] = H.taiLen.mock.calls[1] as [string, string];
    expect(H.chi.mock.calls[0]?.[0]).toMatchObject({ attachmentUrls: [`${KHO}${duongDan}`] });
  });

  it('gỡ ảnh đang tải: huỷ THẬT lệnh tải; máy chủ lỡ nhận xong thì xoá, ảnh không lên phiếu', async () => {
    H.nut = { [PHIEU]: nut(PHIEU, { hasImage: true }) };
    const tai = taiCho();
    render(<Khung />);
    chon('bill.png');
    await waitFor(() => expect(H.taiLen).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole('button', { name: 'Gỡ ảnh bill.png' }));
    expect(tai.opts().resilient?.signal?.aborted).toBe(true);
    await waitFor(() => expect(oDangTai()).toBeNull());

    tai.xong();
    await waitFor(() => expect(H.xoaFile).toHaveBeenCalledWith(BUCKET, tai.url().slice(KHO.length)));
    fireEvent.click(screen.getByRole('button', { name: 'Chi' }));
    await waitFor(() => expect(H.chi).toHaveBeenCalledTimes(1));
    expect(H.chi.mock.calls[0]?.[0]).toMatchObject({ attachmentUrls: [] });
  });

  it('đã bấm Chi, đang chờ ảnh: ô Ngày / Sổ quỹ KHOÁ — tiền đi đúng sổ lúc bấm, không đổi được giữa chừng', async () => {
    const tai = taiCho();
    render(<Khung />);
    chon();
    await waitFor(() => expect(H.taiLen).toHaveBeenCalledTimes(1));
    const oSo = screen.getByRole('combobox') as HTMLButtonElement;
    expect(oSo.matches(':disabled')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Chi' }));
    await screen.findByRole('button', { name: 'Đang chờ ảnh tải xong…' });
    expect(oSo.matches(':disabled')).toBe(true);
    const oNgay = Array.from(document.querySelectorAll('form input:not([type="file"])')) as HTMLInputElement[];
    expect(oNgay.length).toBeGreaterThan(0);
    expect(oNgay.every((i) => i.matches(':disabled'))).toBe(true);
    tai.xong();
    await waitFor(() => expect(H.chi).toHaveBeenCalledTimes(1));
    expect(H.chi.mock.calls[0]?.[0]).toMatchObject({ cashbookId: SO });
  });

  it('phiếu chưa có ảnh, ảnh duy nhất tải hỏng: bấm Chi ra đúng câu "còn ảnh chưa tải được"', async () => {
    H.taiLen.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    render(<Khung />);
    chon('bill-hong.png');
    await waitFor(() => expect(oDangTai()?.dataset.phase).toBe('failed'));
    fireEvent.click(screen.getByRole('button', { name: 'Chi' }));
    await screen.findByText(/Còn 1 ảnh chưa tải được/);
    expect(screen.queryByText('Thêm ít nhất một ảnh chứng từ.')).toBeNull();
    expect(H.chi).not.toHaveBeenCalled();
  });

  it('đang chờ ảnh mà gỡ ảnh đó: hộp thôi chờ nhưng KHÔNG tự chi bằng ảnh còn lại — phải bấm lại', async () => {
    H.nut = { [PHIEU]: nut(PHIEU, { hasImage: true }) };
    const tai = taiCho();
    render(<Khung />);
    chon('bill.png');
    await waitFor(() => expect(H.taiLen).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole('button', { name: 'Chi' }));
    await screen.findByRole('button', { name: 'Đang chờ ảnh tải xong…' });
    fireEvent.click(screen.getByRole('button', { name: 'Gỡ ảnh bill.png' }));
    expect(tai.opts().resilient?.signal?.aborted).toBe(true);
    await screen.findByText(/Bạn vừa gỡ ảnh trong lúc chờ tải/);
    expect(H.chi).not.toHaveBeenCalled();
    // Người dùng xem lại rồi bấm lần nữa: chi bằng ảnh đang có trên phiếu.
    fireEvent.click(screen.getByRole('button', { name: 'Chi' }));
    await waitFor(() => expect(H.chi).toHaveBeenCalledTimes(1));
    expect(H.chi.mock.calls[0]?.[0]).toMatchObject({ attachmentUrls: [] });
  });

  it('đóng hộp khi ảnh đang tải: huỷ thật lệnh tải', async () => {
    const tai = taiCho();
    render(<Khung />);
    chon();
    await waitFor(() => expect(H.taiLen).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole('button', { name: 'Đóng' }));
    await waitFor(() => expect(tai.opts().resilient?.signal?.aborted).toBe(true));
    expect(H.chi).not.toHaveBeenCalled();
  });

  it('chọn 4 ảnh: tải cùng lúc tối đa 3 tấm, xong một tấm thì tấm thứ tư mới đi', async () => {
    const lenh = [taiCho(), taiCho(), taiCho(), taiCho()];
    render(<Khung />);
    chon('a.png', 'b.png', 'c.png', 'd.png');
    expect(document.querySelectorAll('[data-evidence-pending]')).toHaveLength(4);
    await waitFor(() => expect(H.taiLen).toHaveBeenCalledTimes(3));
    await act(() => new Promise((r) => setTimeout(r, 30)));
    expect(H.taiLen).toHaveBeenCalledTimes(3);
    lenh[0]!.xong();
    await waitFor(() => expect(H.taiLen).toHaveBeenCalledTimes(4));
    expect((H.taiLen.mock.calls[3]![2] as File).name).toBe('d.png');
  });
});

/** Ghi ảnh lên phiếu, còn dùng ở hộp chốt chi lợi nhuận. */
const nhanGhiAnh = () => H.goiMayChu.mockImplementation((fn: string) => Promise.resolve(fn === 'adopt_voucher_attachments_as_evidence_v2'
  ? { data: { evidence_ids: ['ev-1'], skipped: [] }, error: null } : { data: { id: PHIEU, changed: true }, error: null }));
const lenhGhiAnh = () => H.goiMayChu.mock.calls.filter(([fn]) => fn === 'annotate_income_expense_v1');

it('commit add-only của hoa hồng giữ lý do đúng và không gọi writer thiếu lý do',async()=>{
  nhanGhiAnh();
  const url=`${KHO}nguoi-lap/anh-moi.png`;
  const invalid=await commitPostingAttachmentChanges(PHIEU,{add:[url],remove:[],commissionReason:'   '});
  expect(invalid.ok).toBe(false);expect(H.goiMayChu).not.toHaveBeenCalled();
  const result=await commitPostingAttachmentChanges(PHIEU,{add:[url],remove:[],commissionReason:'  Bổ sung bằng chứng đúng kỳ  '});
  expect(result.ok).toBe(true);
  expect(H.goiMayChu).toHaveBeenCalledWith('intervene_commission_v1',expect.objectContaining({p_stage:'ANNOTATE',p_reason:'Bổ sung bằng chứng đúng kỳ',p_payload:expect.objectContaining({add_attachments:[url],remove_attachments:[]})}));
  expect(lenhGhiAnh()).toHaveLength(0);
});

it('ảnh đã ghi lên phiếu nhưng đọc lại chứng từ hỏng: vẫn báo ảnh đã lưu, không báo hỏng cả lượt',async()=>{
  const cau=vi.spyOn(console,'error').mockImplementation(()=>undefined);
  H.goiMayChu.mockImplementation((fn: string) => Promise.resolve(fn === 'adopt_voucher_attachments_as_evidence_v2'
    ? { data: null, error: { code: '42501', message: 'permission denied' } } : { data: { id: PHIEU, changed: true }, error: null }));
  const result=await commitPostingAttachmentChanges(PHIEU,{add:[`${KHO}nguoi-lap/anh-moi.png`],remove:[]});
  expect(result).toMatchObject({ok:true,evidenceReadFailed:true,evidenceIds:[],message:expect.stringContaining('Ảnh đã lưu trên phiếu')});
  expect(lenhGhiAnh()).toHaveLength(1);
  cau.mockRestore();
});
