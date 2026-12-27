import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FinancialWorkflowError } from '@/lib/financialWorkflowError';

const io = vi.hoisted(() => ({ calls: [] as unknown[][], reply: { data: null as unknown, error: null as unknown }, matThis: false }));
vi.mock('@/integrations/supabase/client', () => {
  const supabase = {
    rest: 'https://test.invalid',
    async rpc(this: { rest?: string } | undefined, ...args: unknown[]) {
      if (!this?.rest) io.matThis = true;
      io.calls.push(args);
      return io.reply;
    },
  };
  return { supabase };
});

import { goiChi, goiChiNhieu, goiHoanTac, goiHuy, goiSua, goiThaoTac, goiTraLuong, laTrungMaKhacNoiDung } from '../cuaMayChu';

const chi = { voucherId: 'v1', cashbookId: 'a1', postedOn: '2026-12-25', evidenceIds: ['e1'], expectedApprovalVersion: 1, expectedPostingVersion: 1 };
const loi = (error: unknown) => { io.reply = { data: null, error }; };
const batLoi = async (viec: Promise<unknown>): Promise<unknown> => viec.then(() => { throw new Error('phải ném lỗi'); }, (error: unknown) => error);
beforeEach(() => { io.calls = []; io.reply = { data: null, error: null }; io.matThis = false; });

describe('mỗi thao tác đúng một hàm máy chủ, đầu vào nằm trọn trong `input` kèm mã yêu cầu', () => {
  it.each([
    ['chi', 'thu_chi_chi_v1', () => goiChi(chi, 'k1'), { input: { ...chi, idempotencyKey: 'k1' } }, { voucherId: 'v1', approvalStatus: 'APPROVED', postingStatus: 'POSTED' }],
    ['chi nhiều', 'thu_chi_chi_nhieu_v1', () => goiChiNhieu({ voucherIds: ['v1', 'v2'], cashbookId: 'a1', postedOn: '2026-12-25', evidenceIds: [] }, 'k1'),
      { input: { voucherIds: ['v1', 'v2'], cashbookId: 'a1', postedOn: '2026-12-25', evidenceIds: [], idempotencyKey: 'k1' } }, { count: 2, total: 2, results: [{ voucherId: 'v1' }, { voucherId: 'v2' }] }],
    ['hoàn tác', 'thu_chi_hoan_tac_v1', () => goiHoanTac({ voucherId: 'v1', reason: 'Chi nhầm sổ quỹ' }, 'k1'), { input: { voucherId: 'v1', reason: 'Chi nhầm sổ quỹ', idempotencyKey: 'k1' } }, { voucherId: 'v1', postingStatus: 'UNPOSTED' }],
    ['huỷ', 'thu_chi_huy_v1', () => goiHuy({ voucherId: 'v1', reason: 'Lập trùng phiếu' }, 'k1'), { input: { voucherId: 'v1', reason: 'Lập trùng phiếu', idempotencyKey: 'k1' } }, { voucherId: 'v1', changed: true }],
    ['sửa', 'thu_chi_sua_v1', () => goiSua({ voucherId: 'v1', patch: { account_id: 'a2' }, reason: 'Chi nhầm sổ quỹ', expectedApprovalVersion: 2, expectedPostingVersion: 3 }, 'k1'),
      { input: { voucherId: 'v1', patch: { account_id: 'a2' }, reason: 'Chi nhầm sổ quỹ', expectedApprovalVersion: 2, expectedPostingVersion: 3, idempotencyKey: 'k1' } }, { voucherId: 'v1', changed: true }],
    ['trả lương', 'thu_chi_tra_luong_v1', () => goiTraLuong({ staffId: 's1', periodMonth: '2026-12-01', takeHome: 1_000_000, cashbookId: 'a1', paidOn: '2026-12-25', evidenceIds: ['e1'] }, 'k1'),
      { input: { staffId: 's1', periodMonth: '2026-12-01', takeHome: 1_000_000, cashbookId: 'a1', paidOn: '2026-12-25', evidenceIds: ['e1'], idempotencyKey: 'k1' } }, { voucherId: 'v9' }],
    ['hỏi nút', 'thu_chi_thao_tac_v1', () => goiThaoTac(['v1', 'v2']), { p_ids: ['v1', 'v2'] }, []],
  ] as const)('%s', async (_ten, ham, goi, dauVao, traVe) => {
    io.reply = { data: traVe, error: null };
    await goi();
    expect(io.calls).toEqual([[ham, dauVao]]);
    expect(io.matThis).toBe(false);
  });
});

describe('câu lỗi', () => {
  it.each(['22023', '42501', 'P0002', '55000', 'P0001', 'PT409'])('%s có câu tiếng Việt: hiện nguyên câu, là từ chối chắc chắn, giữ lỗi gốc', async code => {
    const goc = { code, message: 'Phiếu này đã chi rồi, tải lại trang để xem.' };
    loi(goc);
    const error = await batLoi(goiChi(chi, 'k1'));
    expect(error).toBeInstanceOf(FinancialWorkflowError);
    expect(error).toMatchObject({ message: goc.message, outcome: 'failure', completed: [], cause: goc });
  });
  it('kỳ sổ hoặc tháng lợi nhuận đã chốt: bỏ mã máy ở đầu câu', async () => {
    loi({ code: '55000', message: '[PROFIT_LOCKED] Tháng 11 đã chốt lợi nhuận.' });
    expect(await batLoi(goiHuy({ voucherId: 'v1', reason: 'Lập trùng phiếu' }, 'k1'))).toMatchObject({ message: 'Tháng 11 đã chốt lợi nhuận.', outcome: 'failure' });
  });
  it('mã sổ lợi nhuận: ra câu tiếng Việt, không lộ mã', async () => {
    loi({ code: '55000', message: 'PROFIT_LEDGER_ACCOUNT_LOCKED: cashbook mismatch' });
    const error = await batLoi(goiChi(chi, 'k1'));
    expect(error).toMatchObject({ outcome: 'failure', message: expect.stringContaining('sổ quỹ đã chọn lúc lập') });
    expect((error as Error).message).not.toMatch(/PROFIT_LEDGER/);
  });
  it.each([
    ['câu kỹ thuật tiếng Anh', { code: '55000', message: 'voucher not in an approvable state' }],
    ['hàm chưa có trên máy chủ', { code: 'PGRST202', message: 'Could not find the function public.thu_chi_chi_v1(input) in the schema cache' }],
    ['hết giờ', { code: '57014', message: 'canceling statement due to statement timeout' }],
    ['mất mạng', { code: '', message: 'TypeError: Failed to fetch' }],
  ])('%s: ném nguyên lỗi để lõi chống gửi trùng tự xét', async (_ten, goc) => {
    loi(goc);
    expect(await batLoi(goiChi(chi, 'k1'))).toBe(goc);
  });
  it('cùng mã yêu cầu mà khác nội dung: nói cần tải lại, không hiện câu tiếng Anh', async () => {
    loi({ code: '23505', message: 'finance_v2: idempotency key k1 reused with a different payload for thu_chi_chi' });
    expect(await batLoi(goiChi(chi, 'k1'))).toMatchObject({ outcome: 'failure', message: expect.stringContaining('Tải lại phiếu') });
  });
  it('kết quả sai hình dạng: báo lỗi rõ, không coi là đã chi', async () => {
    io.reply = { data: { voucherId: 'v2', approvalStatus: 'APPROVED', postingStatus: 'POSTED' }, error: null };
    expect(await batLoi(goiChi(chi, 'k1'))).toBeInstanceOf(TypeError);
  });
});

it('laTrungMaKhacNoiDung chỉ nhận đúng ca trùng mã yêu cầu, không nhận trùng khoá khác', () => {
  expect([
    { code: '23505', message: 'idempotency key x reused with a different payload' },
    { code: '23505', message: 'Lần bấm này đã gửi với nội dung khác. Tải lại trang rồi bấm lại.' },
    { code: '23505', message: 'Lần bấm này đã dùng để chi phiếu khác. Tải lại trang rồi bấm lại.' },
    { code: '23505', message: 'Lần bấm này đã dùng cho việc khác. Tải lại trang rồi bấm lại.' },
    { code: '23505', message: 'Mã yêu cầu đã dùng với nội dung khác' },
    { code: 'PT409', message: 'SALARY_REQUEST_CHANGED' },
  ].every(laTrungMaKhacNoiDung)).toBe(true);
  expect([null, undefined, new Error('x'), { code: '23505', message: 'duplicate key value violates unique constraint "x"' }, { code: 'PT409', message: 'Phiếu vừa đổi, tải lại.' }].some(laTrungMaKhacNoiDung)).toBe(false);
});
