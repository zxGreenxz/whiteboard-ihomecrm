import { describe, expect, it } from 'vitest';
import { buildMobileProfitAlerts, commissionAlertCounts, type MobileAlertsInput } from '@/lib/profitMobileAlerts';
import type { CommissionVoucherCheck, ProfitCommissionCheck } from '@/lib/profitCommissionChecks';
import { computeFixedFeeChecks, type ProfitReportChecksResult, type RoomNotesSummary } from '@/lib/profitReportChecks';

// Số liệu giả, tròn — không phải dữ liệu thật.
const fmt = (n: number) => `${n / 1_000_000}tr`;
const fixed = (over: Partial<ProfitReportChecksResult['fixedFees']> = {}): ProfitReportChecksResult['fixedFees'] => ({
  cells: [], issues: [], checkedBuildingCount: 3, missingBuildingCount: 0, duplicateBuildingCount: 0,
  overBuildingCount: 0, overCount: 0, reviewCount: 0, incompleteCount: 0, deferredCount: 0,
  missingCount: 0, shortCount: 0, duplicateCount: 0, unpricedMissingCount: 0, missingAmount: 0, excessAmount: 0, ...over,
});
const checks = (f = fixed(), staleCount = 0): ProfitReportChecksResult => ({
  fixedFees: f,
  stalePending: { thresholdDays: 30, vouchers: [], count: staleCount, income: 0, expense: staleCount * 1_000_000 },
  hasWarnings: f.issues.length > 0 || staleCount > 0,
});
const room = (over: Partial<RoomNotesSummary> = {}): RoomNotesSummary => ({
  vacantRooms: 0, missingInvoiceRooms: 0, unpaidInvoiceRooms: 0, unpaidInvoiceAmount: 0,
  overdueInvoiceRooms: 0, endedUnsettled: 0, endedUnsettledRemaining: 0, ...over,
});
const base = (over: Partial<MobileAlertsInput> = {}): MobileAlertsInput => ({
  checks: checks(), room: room(), postLock: { count: 0, income: 0, expense: 0, isError: false },
  commission: { status: 'ready', contracts: 0, vouchers: 0, missing: 0, unverified: 0, completeVisibility: true },
  pending: { count: 0, income: 0, expense: 0 }, verifyState: 'OK', pageLoading: false, unchecked: [], fmt, ...over,
});

describe('buildMobileProfitAlerts', () => {
  it('kỳ cũ chỉ hiện một ghi chú trung tính, không đếm thành mục cần kiểm hoặc báo đủ', () => {
    const result = buildMobileProfitAlerts(base({ checks: checks(fixed({ historyIncomplete: true })) }));
    expect(result.counts).toEqual({ skew: 0, todo: 0, info: 0 });
    expect(result.bar).toMatchObject({ kind: 'alerts', tone: 'neutral', lead: 'Lưu ý về quy tắc của kỳ cũ' });
    expect(result.footnotes).toHaveLength(1);
    expect(result.footnotes[0]).toContain('chưa lưu đủ quy tắc chi phí');
    expect(result.footnotes[0]).not.toContain('Chi cố định đủ');
  });

  it('không có cảnh báo: chi cố định đủ vẫn hiện thành dải trắng (không lẫn với "chưa kiểm"); không có gì thì không hiện', () => {
    const a = buildMobileProfitAlerts(base());
    expect(a.bar).toEqual({ kind: 'ok', text: 'Chi cố định đủ ở 3 toà' });
    expect(a.items).toEqual([]);
    expect(buildMobileProfitAlerts(base({ checks: null })).bar).toEqual({ kind: 'none' });
  });

  it('hoa hồng không có gì cần đối chiếu vẫn có lối xem, nhưng không đếm vào dải', () => {
    const a = buildMobileProfitAlerts(base({ checks: null,
      commission: { status: 'ready', contracts: 3, vouchers: 0, missing: 0, unverified: 0, completeVisibility: true } }));
    expect(a.items).toMatchObject([{ key: 'commission', group: 'info', counted: false, detail: 'commission', value: '3 HĐ' }]);
    expect(a.counts).toEqual({ skew: 0, todo: 0, info: 0 });
    expect(a.bar).toEqual({ kind: 'ok', text: 'Không có cảnh báo' });
  });

  it('bộ dò lỗi tải ⇒ "chưa kiểm tra được", không im lặng; còn đang tải thì dải ghi "đang kiểm tra thêm"', () => {
    const a = buildMobileProfitAlerts(base({ checks: null, unchecked: [{ source: 'chi cố định', group: 'todo' }] }));
    expect(a.items).toMatchObject([{ group: 'todo', title: 'Chưa kiểm tra được chi cố định', counted: true }]);
    expect(a.bar).toEqual({ kind: 'alerts', tone: 'amber', lead: '1 mục nên đối chiếu', rest: null });
    const b = buildMobileProfitAlerts(base({ room: room({ vacantRooms: 1 }), commission: { status: 'pending' } }));
    expect(b.bar).toEqual({ kind: 'alerts', tone: 'neutral', lead: '1 ghi chú về số liệu', rest: 'đang kiểm tra thêm' });
  });

  it('thiếu nguồn sổ và công tơ vẫn giữ kết quả phiếu chờ, không báo lệch tổng', () => {
    const a = buildMobileProfitAlerts(base({
      checks: checks(fixed(), 1), unchecked: [{ source: 'sổ và công tơ', group: 'info' }],
    }));
    expect(a.items).toMatchObject([
      { group: 'info', title: 'Chưa kiểm tra được sổ và công tơ' },
      { key: 'stale', group: 'todo' },
    ]);
    expect(a.counts.skew).toBe(0);
  });

  it('trước hạn tách khoản có lịch với khoản chưa đặt lịch, không đếm thiếu', () => {
    const fees = computeFixedFeeChecks({
      rows: [], period: '2026-12-01', today: '2026-12-06',
      buildings: [{ id: 'a', name: 'A', hidden_fixed_expenses: ['dien', 'nuoc', 'internet', 'quan_ly', 've_sinh', 'cong_an', 'thang_may'] }],
      feeRates: [{ buildingId: 'a', feeCategory: 'rac', defaultAmount: 200_000, dueDay: 12 }],
    });
    const a = buildMobileProfitAlerts(base({ checks: checks(fees) }));
    const text = 'Chưa ghi nhận · 1 khoản · Chưa đến lịch · 1 khoản';
    expect(a.items).toMatchObject([{ key: 'review', title: text, group: 'info', counted: false }]);
    expect(a.items[0].sub).not.toContain('Chưa ghi nhận');
    const withReview = buildMobileProfitAlerts(base({ checks: checks({ ...fees, incompleteCount: 1 }) }));
    expect(withReview.items).toMatchObject([{
      key: 'review', title: 'Chưa kiểm đủ · 1 khoản', value: null, sub: expect.stringContaining(text),
    }]);
    expect(a.bar).toEqual({ kind: 'ok', text });
    expect(a.counts).toEqual({ skew: 0, todo: 0, info: 0 });
  });

  it('chưa kiểm xong (trang đang tải / hoa hồng đang tải) ⇒ "đang kiểm tra", không im lặng', () => {
    expect(buildMobileProfitAlerts(base({ pageLoading: true })).bar.kind).toBe('checking');
    expect(buildMobileProfitAlerts(base({ commission: { status: 'pending' } })).bar.kind).toBe('checking');
  });

  it('mục làm lệch lợi nhuận ⇒ dải đỏ, đếm cả việc cần xử lý; mỗi mục đúng nhóm', () => {
    const missing = computeFixedFeeChecks({
      rows: [], buildings: ['a', 'b', 'c'].map(id => ({ id, name: id })),
      feeRates: [{ buildingId: 'a', feeCategory: 'tien_nha', defaultAmount: 18_500_000 }],
    }).issues.filter(c => c.key === 'tien_nha');
    const a = buildMobileProfitAlerts(base({
      verifyState: 'ERROR',
      checks: checks(fixed({ missingBuildingCount: 3, missingAmount: 18_500_000, duplicateBuildingCount: 1, excessAmount: 2_400_000,
        issues: missing }), 2),
      room: room({ missingInvoiceRooms: 4, unpaidInvoiceRooms: 6, unpaidInvoiceAmount: 21_500_000, overdueInvoiceRooms: 2, endedUnsettled: 1, vacantRooms: 5 }),
      commission: { status: 'ready', contracts: 4, vouchers: 1, missing: 2, unverified: 0, completeVisibility: true },
      postLock: { count: 2, income: 300_000, expense: 0, isError: false },
      pending: { count: 3, income: 4_500_000, expense: 8_200_000 },
    }));
    expect(a.counts).toEqual({ skew: 1, todo: 8, info: 2 });
    expect(a.bar).toEqual({ kind: 'alerts', tone: 'red', lead: '1 cần kiểm chứng', rest: '8 nên đối chiếu' });
    expect(a.items.map((it) => `${it.group}:${it.key}`)).toEqual([
      'skew:verify', 'todo:missing', 'todo:duplicate',
      'todo:no-invoice', 'todo:unpaid', 'todo:ended', 'todo:stale', 'todo:commission', 'todo:post-lock',
      'info:vacant', 'info:pending',
    ]);
    expect(a.items.find((it) => it.key === 'missing')?.value).toBe('≈18.5tr');
    expect(a.items.find((it) => it.key === 'stale')?.title).toBe('Phiếu chưa chi quá 30 ngày');
    expect(a.items.find((it) => it.key === 'pending')?.title).toBe('Phiếu chờ thu / chưa chi trong tổng');
    expect(a.items.find((it) => it.key === 'unpaid')?.sub).toBe('6 hoá đơn · 2 quá hạn');
    expect(a.items.find((it) => it.key === 'commission')?.sub).toBe('2 HĐ thiếu phiếu · 1 phiếu cần đối chiếu');
    expect(a.footnotes).toEqual([]);
  });

  it('chỉ có việc cần xử lý ⇒ dải vàng cam; chỉ có ghi chú ⇒ dải trắng', () => {
    expect(buildMobileProfitAlerts(base({ checks: null, room: room({ endedUnsettled: 1, vacantRooms: 2 }) })).bar)
      .toEqual({ kind: 'alerts', tone: 'amber', lead: '1 mục nên đối chiếu', rest: '1 ghi chú' });
    expect(buildMobileProfitAlerts(base({ checks: null, room: room({ vacantRooms: 2 }) })).bar)
      .toEqual({ kind: 'alerts', tone: 'neutral', lead: '1 ghi chú về số liệu', rest: null });
  });

  it.each(['UNAVAILABLE', 'ERROR'] as const)('mất nguồn sau chốt chỉ báo một lần, kể cả còn kết quả %s của lần so trước', verifyState => {
    const a = buildMobileProfitAlerts(base({ verifyState, commission: { status: 'error' },
      postLock: { count: 1, income: 0, expense: 100, isError: true } }));
    expect(a.items.map((it) => `${it.group}:${it.key}:${it.detail}`)).toEqual(['todo:post-lock-error:verify', 'todo:commission:commission']);
    expect(a.bar.kind === 'alerts' && a.bar.tone).toBe('amber');
  });

  it('mất nguồn đối chiếu số tổng không gắn nhãn lệch và không lẫn với lỗi sổ riêng', () => {
    const a = buildMobileProfitAlerts(base({ verifyState: 'UNAVAILABLE',
      unchecked: [{ source: 'sổ và công tơ', group: 'info' }] }));
    expect(a.items).toMatchObject([
      { key: 'verify', group: 'todo', title: 'Chưa kiểm chứng được số tổng', detail: 'verify' },
      { group: 'info', title: 'Chưa kiểm tra được sổ và công tơ' },
    ]);
    expect(a.bar).toMatchObject({ kind: 'alerts', tone: 'amber' });
  });

  it('hoa hồng thiếu quyền xem toàn bộ vẫn báo dù không đếm được mục', () => {
    const a = buildMobileProfitAlerts(base({ commission: { status: 'ready', contracts: 0, vouchers: 0, missing: 0, unverified: 0, completeVisibility: false } }));
    expect(a.items).toMatchObject([{ key: 'commission', sub: 'giới hạn quyền xem', value: null }]);
  });
});

// Hợp đồng/phiếu giả tối giản — chỉ các trường commissionNeedsReview đọc.
const contract = (id: string, state: ProfitCommissionCheck['state'], vouchers: Partial<CommissionVoucherCheck>[] = []): ProfitCommissionCheck => ({
  contract: { id } as ProfitCommissionCheck['contract'], state, reason: null, complete: true,
  vouchers: vouchers.map((v) => ({ voucher: {} as CommissionVoucherCheck['voucher'], status: 'paid', postedOn: '2026-11-03', periods: [], conflict: false, ...v })),
});

describe('commissionAlertCounts', () => {
  it('đếm như dòng tóm tắt cũ: phiếu cần đối chiếu gồm phiếu chưa gắn HĐ; chưa xác minh chỉ tính HĐ chưa có phiếu', () => {
    const counts = commissionAlertCounts({
      rows: [
        contract('a', 'MISSING'),
        contract('b', 'DUPLICATE', [{}, {}]),
        contract('c', 'UNVERIFIED'),
        contract('d', 'UNVERIFIED', [{ status: 'unknown' }]),
        contract('e', 'ONE', [{ conflict: true }]),
        contract('f', 'ONE', [{}]),
      ],
      orphans: [{} as never],
      completeVisibility: true,
    });
    expect(counts).toEqual({ status: 'ready', contracts: 6, vouchers: 1 + 2 + 1 + 1, missing: 1, unverified: 1, completeVisibility: true });
  });
});
