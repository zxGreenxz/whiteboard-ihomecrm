import { describe, expect, it } from 'vitest';
import {
  FIXED_FEE_KINDS,
  activeRoomNoteText,
  buildFeeKeyContext,
  endedUnsettledNoteText,
  fixedFeePrefillAmount,
  fixedFeeReviewNotice,
  classifyFixedFee,
  computeFixedFeeChecks,
  computeProfitReportChecks,
  daysBetween,
  findStalePendingVouchers,
  resolveFixedFeeKey,
  summarizeRoomNotes,
  type ProfitCheckBuilding,
  type ProfitCheckRow,
} from '@/lib/profitReportChecks';
import { FIXED_EXPENSE_CATEGORIES } from '@/lib/fixedExpenseCategories';
import { GRID_SERVER_KEYS } from '@/lib/feeCategories';
import type { VacantRoomNote } from '@/hooks/reports/types';

// Số liệu giả, tròn — không phải dữ liệu thật.
const ALL_KEYS = FIXED_FEE_KINDS.map((k) => k.key);
/** Toà chỉ bật đúng các khoản `keep` (còn lại "không áp dụng") để mỗi ca tập trung. */
const building = (id: string, keep: string[], extra: Partial<ProfitCheckBuilding> = {}): ProfitCheckBuilding => ({
  id,
  name: `Toà ${id}`,
  is_virtual: false,
  has_elevator: false,
  hidden_fixed_expenses: ALL_KEYS.filter((k) => !keep.includes(k)),
  status: 'ACTIVE',
  ...extra,
});

let seq = 0;
const row = (p: Partial<ProfitCheckRow> & { buildingId: string | null }): ProfitCheckRow => ({
  voucherId: p.voucherId ?? `v${++seq}`,
  voucherName: p.voucherName ?? 'Phiếu chi',
  buildingName: p.buildingName ?? null,
  voucherDate: p.voucherDate ?? '2026-10-05',
  typeId: p.typeId ?? null,
  typeName: p.typeName ?? 'Không có hạng mục',
  category: p.category ?? null,
  income: p.income ?? 0,
  expense: p.expense ?? 0,
  originalAmount: p.expense ?? 0,
  originalStart: '2026-10-01',
  originalEnd: '2026-10-31',
  cashState: 'PAID',
  countsInBusinessResult: p.countsInBusinessResult ?? true,
  approvalStatus: p.approvalStatus ?? 'APPROVED',
  countedInProfit: p.countedInProfit ?? (p.approvalStatus ?? 'APPROVED') === 'APPROVED',
  ...p,
});

const TYPES = [
  { id: 't-rent', fee_category: 'tien_nha' },
  { id: 't-elec', fee_category: 'dien' },
  { id: 't-rac', fee_category: null },
  { id: 't-fridge', fee_category: null },
];
const rent = (buildingId: string, expense: number, extra: Partial<ProfitCheckRow> = {}) =>
  row({ buildingId, expense, typeId: 't-rent', typeName: 'Tiền nhà', category: 'Tiền nhà', ...extra });

describe('khoá khoản chi cố định', () => {
  it('cùng khoá và thứ tự với FIXED_EXPENSE_CATEGORIES và GRID_SERVER_KEYS', () => {
    expect(ALL_KEYS).toEqual(FIXED_EXPENSE_CATEGORIES.map((c) => c.key));
    expect(ALL_KEYS).toEqual(GRID_SERVER_KEYS);
  });
});

describe('resolveFixedFeeKey — mirror SQL fee_type_matches + fee_category', () => {
  const ctx = buildFeeKeyContext(TYPES);
  it('hạng mục đã gắn khoá là nguồn đúng, kể cả khi tên nói khác', () => {
    expect(resolveFixedFeeKey({ typeId: 't-rent', typeName: 'Chi khác', category: null, voucherName: '' }, ctx)).toBe('tien_nha');
  });
  it('hạng mục CHƯA gắn khoá không được khớp theo tên cho khoản công ty đã gắn khoá', () => {
    expect(resolveFixedFeeKey({ typeId: 't-fridge', typeName: 'Mua tủ lạnh', category: 'Điện', voucherName: '' }, ctx)).toBeNull();
    expect(resolveFixedFeeKey({ typeId: 't-rac', typeName: 'Tiền nhà cũ', category: 'Tiền nhà', voucherName: '' }, ctx)).toBeNull();
  });
  it('khoản công ty chưa gắn khoá thì khớp theo tên', () => {
    expect(resolveFixedFeeKey({ typeId: 't-rac', typeName: 'Tiền rác', category: 'Rác', voucherName: '' }, ctx)).toBe('rac');
    const noMap = buildFeeKeyContext([]);
    expect(resolveFixedFeeKey({ typeId: 'x', typeName: 'Mua tủ lạnh', category: 'Điện', voucherName: '' }, noMap)).toBe('dien');
  });
  it('phiếu không có hạng mục dò theo tên phiếu (chỉ khoản chưa gắn khoá)', () => {
    const r = { typeId: null, typeName: 'Không có hạng mục', category: null, voucherName: 'Tiền rác (tự động lập)' };
    expect(resolveFixedFeeKey(r, ctx)).toBe('rac');
    expect(resolveFixedFeeKey({ ...r, voucherName: 'Tiền nhà (tự động lập)' }, ctx)).toBeNull();
  });
  it('hạng mục có tên chứa lương không vào Quản lý; hạng mục không liên quan trả null', () => {
    const noMap = buildFeeKeyContext([]);
    expect(resolveFixedFeeKey({ typeId: 'a', typeName: 'Lương quản lý', category: null, voucherName: '' }, noMap)).toBeNull();
    expect(resolveFixedFeeKey({ typeId: 'b', typeName: 'Hoa hồng', category: 'Hoa Hồng', voucherName: '' }, noMap)).toBeNull();
  });
});

describe('classifyFixedFee — ngưỡng 70% / 130%', () => {
  it('thiếu hẳn chỉ ước giá không phải trần', () => {
    expect(classifyFixedFee(0, 1_000_000)).toEqual({ status: 'MISSING', gap: 1_000_000 });
    expect(classifyFixedFee(0, null)).toEqual({ status: 'MISSING', gap: 0 });
    expect(classifyFixedFee(0, 1_000_000, { basis: 'CEILING' })).toEqual({ status: 'MISSING', gap: 0 });
    expect(classifyFixedFee(0, 1_000_000, { utility: true })).toEqual({ status: 'MISSING', gap: 0 });
  });
  it('thiếu số dưới 70%, đúng 70% là đủ', () => {
    expect(classifyFixedFee(699_999, 1_000_000)).toEqual({ status: 'SHORT', gap: 300_001 });
    expect(classifyFixedFee(700_000, 1_000_000).status).toBe('OK');
  });
  it('trên 130% là vượt, đúng 130% không vượt', () => {
    expect(classifyFixedFee(1_300_001, 1_000_000)).toEqual({ status: 'OVER', gap: 300_001 });
    expect(classifyFixedFee(1_300_000, 1_000_000).status).toBe('OK');
  });
  it('ngưỡng truyền vào chỉ dùng với gợi ý', () => {
    expect(classifyFixedFee(800_000, 1_000_000, { shortRatio: 0.9 }).status).toBe('SHORT');
    expect(classifyFixedFee(1_100_000, 1_000_000, { overRatio: 1.05 }).status).toBe('OVER');
  });
  it.each(['CEILING','COMMITMENT'] as const)('chỉ so trên cho %s, không nới dù một đồng', basis => {
    expect(classifyFixedFee(1, 1_000_000, { basis }).status).toBe('OK');
    expect(classifyFixedFee(1_000_000, 1_000_000, { basis }).status).toBe('OK');
    expect(classifyFixedFee(1_000_001, 1_000_000, { basis })).toEqual({ status: 'OVER', gap: 1 });
  });
  it.each([-1, 1])('giá công bố so 2 chiều, dung sai 1.000 đ (hướng %i)', sign => {
    expect(classifyFixedFee(1_000_000 + sign * 1000, 1_000_000, {basis:'PUBLISHED'}).status).toBe('OK');
    expect(classifyFixedFee(1_000_000 + sign * 1001, 1_000_000, {basis:'PUBLISHED'}))
      .toEqual({status:sign > 0 ? 'OVER' : 'SHORT', gap:1001});
  });
});

describe('computeFixedFeeChecks — quét MỌI toà', () => {
  const rates = [
    { buildingId: 'A', feeCategory: 'tien_nha', defaultAmount: 30_000_000 },
    { buildingId: 'B', feeCategory: 'tien_nha', defaultAmount: 20_000_000 },
    { buildingId: 'C', feeCategory: 'tien_nha', defaultAmount: 10_000_000 },
    { buildingId: 'D', feeCategory: 'tien_nha', defaultAmount: 15_000_000 },
    { buildingId: 'A', feeCategory: 'dien', defaultAmount: null },
  ];
  const buildings = [
    building('A', ['tien_nha', 'dien']),
    building('B', ['tien_nha']),
    building('C', ['tien_nha']),
    building('D', ['tien_nha']),
    building('V', ['tien_nha'], { is_virtual: true }),
    building('I', ['tien_nha'], { status: 'INACTIVE' }),
  ];
  const rows: ProfitCheckRow[] = [
    rent('A', 30_000_000, { buildingName: 'Toà A' }),
    rent('B', 20_000_000, { voucherId: 'auto', voucherName: 'Tiền nhà (tự động lập)', approvalStatus: 'UNAPPROVED', cashState: 'UNPAID' }),
    rent('B', 20_000_000, { voucherId: 'tay', voucherName: 'Tiền nhà tháng 10' }),
    rent('C', 5_000_000),
    // Không được tính: dòng thu, dòng ngoài KQKD, dòng không có toà.
    rent('C', 9_000_000, { countsInBusinessResult: false }),
    row({ buildingId: 'C', income: 9_000_000, typeId: 't-rent', typeName: 'Tiền nhà' }),
    rent(null as unknown as string, 9_000_000, { buildingId: null }),
  ];
  const run = (over: Partial<Parameters<typeof computeFixedFeeChecks>[0]> = {}) =>
    computeFixedFeeChecks({ rows, buildings, feeRates: rates, expenseTypes: TYPES, ...over });
  const status = (res: ReturnType<typeof run>, b: string, k: string) =>
    res.cells.find((c) => c.buildingId === b && c.key === k)?.status;

  it('đủ / thiếu hẳn / thiếu số / có thể trùng', () => {
    const res = run();
    expect(status(res, 'A', 'tien_nha')).toBe('OK');
    expect(status(res, 'A', 'dien')).toBe('MISSING');
    expect(status(res, 'B', 'tien_nha')).toBe('OVER');
    expect(status(res, 'C', 'tien_nha')).toBe('SHORT');
    expect(status(res, 'D', 'tien_nha')).toBe('MISSING');
    const b = res.cells.find((c) => c.buildingId === 'B')!;
    expect(b).toMatchObject({ actual: 40_000_000, profitAmount: 20_000_000, paidAmount: 20_000_000,
      pendingAmount: 20_000_000, gap: 20_000_000, ratio: 2, duplicateReason: 'SAME_PERIOD_AMOUNT' });
    expect(b.vouchers.map((v) => [v.voucherId, v.pending])).toEqual([['auto', true], ['tay', false]]);
    const c = res.cells.find((x) => x.buildingId === 'C')!;
    expect(c).toMatchObject({ actual: 5_000_000, gap: 5_000_000 });
    // Dòng thu / dòng ngoài KQKD không lọt vào danh sách phiếu của khoản chi.
    expect(c.vouchers.map((v) => v.amount)).toEqual([5_000_000]);
  });

  it('tổng hợp: số toà, số khoản, số tiền thiếu/vượt', () => {
    const res = run();
    expect(res).toMatchObject({
      checkedBuildingCount: 4,
      missingBuildingCount: 3, // A (điện), C (thiếu số), D
      duplicateBuildingCount: 1,
      overBuildingCount: 1,
      overCount: 1,
      missingCount: 2,
      shortCount: 1,
      duplicateCount: 1,
      unpricedMissingCount: 1, // điện A chưa khai mức
      missingAmount: 5_000_000 + 15_000_000,
      excessAmount: 20_000_000,
    });
    expect(res.issues.every((c) => c.status !== 'OK')).toBe(true);
    expect(res.issues.map((c) => `${c.buildingId}:${c.key}`)).toEqual(['A:dien', 'B:tien_nha', 'C:tien_nha', 'D:tien_nha']);
  });

  it('bỏ qua toà ảo và toà ngừng hoạt động', () => {
    const res = run();
    expect(res.cells.some((c) => c.buildingId === 'V' || c.buildingId === 'I')).toBe(false);
  });

  it('khoản "không áp dụng" (hidden_fixed_expenses hoặc notApplicable) không bị đòi', () => {
    const res = run();
    expect(res.cells.some((c) => c.buildingId === 'B' && c.key === 'dien')).toBe(false);
    const na = run({ feeRates: [...rates, { buildingId: 'D', feeCategory: 'tien_nha', defaultAmount: 1, notApplicable: true }] });
    expect(na.cells.some((c) => c.buildingId === 'D' && c.key === 'tien_nha')).toBe(false);
  });

  it('toà vận hành cho chủ nhà (skipRentBuildingIds) không bị báo thiếu tiền nhà', () => {
    const res = run({ skipRentBuildingIds: ['D'] });
    expect(res.cells.some((c) => c.buildingId === 'D')).toBe(false);
    expect(res.missingBuildingCount).toBe(2);
    // Khoản khác của toà đó vẫn bị kiểm.
    const other = run({ skipRentBuildingIds: new Set(['A']) });
    expect(status(other, 'A', 'tien_nha')).toBeUndefined();
    expect(status(other, 'A', 'dien')).toBe('MISSING');
  });

  it('thang máy chỉ đòi khi toà bật has_elevator', () => {
    const off = computeFixedFeeChecks({ rows: [], buildings: [building('E', ['thang_may'])] });
    expect(off.cells).toEqual([]);
    const on = computeFixedFeeChecks({ rows: [], buildings: [building('E', ['thang_may'], { has_elevator: true })] });
    expect(on.cells.map((c) => [c.key, c.status])).toEqual([['thang_may', 'MISSING']]);
  });

  it('phạm vi toà đang lọc', () => {
    const res = run({ scopeBuildingIds: ['C'] });
    expect(res.checkedBuildingCount).toBe(1);
    expect(res.cells.map((c) => c.buildingId)).toEqual(['C']);
    expect(run({ scopeBuildingIds: [] }).checkedBuildingCount).toBe(4);
  });

  it('toà không có cấu hình phí: chỉ kiểm có/không, tên toà lấy từ dòng phiếu', () => {
    const res = computeFixedFeeChecks({
      rows: [rent('Z', 1_000, { buildingName: 'Toà từ phiếu' })],
      buildings: [{ id: 'Z', hidden_fixed_expenses: ALL_KEYS.filter((k) => k !== 'tien_nha') }],
      expenseTypes: TYPES,
    });
    expect(res.cells).toEqual([expect.objectContaining({ buildingName: 'Toà từ phiếu', status: 'REVIEW', incomplete: true, expected: null, ratio: null })]);
  });
});

describe('kiểm chi theo kỳ, công tơ, mức áp dụng và hạn', () => {
  const testFee = (rows: ProfitCheckRow[], opts: Partial<Parameters<typeof computeFixedFeeChecks>[0]> = {}) =>
    computeFixedFeeChecks({
      rows, buildings: [building('A', ['tien_nha'], { organization_id: 'org' })], expenseTypes: TYPES,
      period: '2026-10-01', today: '2026-11-01',
      feeRates: [{buildingId:'A', feeCategory:'tien_nha', defaultAmount:1_000_000}], ...opts,
    });
  it('ưu tiên khoản chưa tính lợi nhuận dù chưa thấy sổ, giữ lý do nhưng chỉ đếm một lần', () => {
    const fee = rent('A', 1_000_000, { cashState: null, countedInProfit: false });
    const fees = testFee([fee]);
    expect(fees.issues[0]).toMatchObject({ status: 'REVIEW', profitAmount: 0, incomplete: true });
    expect(fees.issues[0].note).toContain('Chưa xác minh được ghi sổ');
    expect(fixedFeeReviewNotice(fees)).toMatchObject({ title: 'Nên đối chiếu · 1 khoản', needsReview: true });
    const paidUnknown = testFee([{ ...fee, countedInProfit: true }]);
    expect(fixedFeeReviewNotice(paidUnknown)).toMatchObject({ title: 'Chưa kiểm đủ · 1 khoản', needsReview: false });
  });
  const electric = (meter: string | null, amount: number, extra: Partial<ProfitCheckRow> = {}) =>
    row({ buildingId:'A', expense:amount, typeId:'t-elec', utilityType:'ELECTRIC', utilityAccountId:meter, ...extra });
  const utilities = (rows: ProfitCheckRow[]) => testFee(rows, {
    buildings:[building('A', ['dien'])], feeRates:[{buildingId:'A',feeCategory:'dien',defaultAmount:1_000_000}],
  });
  it('cùng kỳ gốc và tiền gốc chỉ nghi trùng khi tổng vượt 100% hoặc chưa có mức', () => {
    expect(testFee([rent('A',500_000),rent('A',500_000)]).issues).toEqual([]);
    const pair = [rent('A',600_000),rent('A',600_000)];
    expect(testFee(pair)).toMatchObject({ duplicateCount:1, overCount:0, excessAmount:0 });
    expect(testFee(pair,{feeRates:[]})).toMatchObject({ duplicateCount:1, incompleteCount:1, excessAmount:0 });
    expect(testFee(pair,{feeRates:[{buildingId:'A',feeCategory:'tien_nha',defaultAmount:0}]}).duplicateCount).toBe(1);
    expect(testFee(pair,{feeRates:[{buildingId:'A',feeCategory:'tien_nha',defaultAmount:1,basis:'UNVERIFIED'}]}))
      .toMatchObject({ duplicateCount:0, incompleteCount:1, excessAmount:0 });
    expect(testFee([rent('A',600_000),rent('A',600_001)]).duplicateCount).toBe(0);
  });
  it('không nhập nhằng giữa lần chi, dòng cùng phiếu và kỳ phân bổ', () => {
    const repeated = [rent('A',800_000,{voucherId:'one'}),rent('A',800_000,{voucherId:'one'})];
    const cell = testFee(repeated).cells[0];
    expect(cell).toMatchObject({status:'OVER',actual:1_600_000,gap:600_000});
    expect(cell.vouchers).toHaveLength(1);
    expect(cell.duplicateReason).toBeUndefined();
    expect(testFee([...repeated,rent('A',1_600_000)]).duplicateCount).toBe(1);
    const single = rent('A',600_000);
    const quarterly = rent('A',600_000,{originalAmount:1_800_000,originalStart:'2026-08-01'});
    expect(testFee([single,quarterly]).duplicateCount).toBe(0);
    expect(testFee([single,rent('A',600_000,{originalStart:null})]).cells[0]).toMatchObject({status:'REVIEW',incomplete:true});
    expect(testFee([single,rent('A',600_000,{organizationId:'other'})]).cells[0].actual).toBe(600_000);
    expect(testFee([single,rent('B',600_000)]).duplicateCount).toBe(0);
  });
  it('gợi ý điện chỉ điền lúc lập phiếu, không biến thành số ước thiếu', () => {
    const fee = utilities([]).cells[0];
    expect(fee).toMatchObject({ status: 'MISSING', gap: 0 });
    expect(fixedFeePrefillAmount(fee)).toBe(1_000_000);
  });

  it('điện nước chỉ lệch gợi ý ở chi tiết, nghi trùng cần cùng công tơ và kỳ', () => {
    const first = electric('X',900_000);
    expect(utilities([electric('X',1_500_000)])).toMatchObject({issues:[],excessAmount:0});
    expect(utilities([first,electric('Y',900_000)]).issues).toEqual([]);
    expect(utilities([first,electric('X',800_000)]).issues[0]).toMatchObject({status:'POSSIBLE_DUPLICATE',duplicateReason:'SAME_METER',gap:0});
    expect(utilities([first,electric('X',900_000,{originalEnd:'2026-11-30'})]).duplicateCount).toBe(0);
    expect(utilities([first,electric('X',900_000,{utilityType:'WATER'})])).toMatchObject({duplicateCount:0,incompleteCount:1});
    expect(utilities([first,electric(null,900_000)])).toMatchObject({duplicateCount:0,incompleteCount:1});
  });
  it('tách chi đã lập, lợi nhuận và chi qua sổ, không suy từ đã duyệt', () => {
    const unpaid = rent('A',1_000_000,{approvalStatus:'UNAPPROVED',countedInProfit:true,cashState:'UNPAID'});
    expect(testFee([unpaid]).cells[0]).toMatchObject({actual:1_000_000,profitAmount:1_000_000,paidAmount:0,status:'OK'});
    expect(testFee([{...unpaid,approvalStatus:'APPROVED'}]).cells[0].paidAmount).toBe(0);
    expect(testFee([{...unpaid,cashState:null}]).cells[0]).toMatchObject({paidAmount:null,status:'REVIEW'});
    expect(testFee([{...unpaid,cashState:'INTERNAL'}]).cells[0]).toMatchObject({paidAmount:0,pendingAmount:0});
    const needsReview = testFee([{...unpaid,needsReview:true,countedInProfit:false}]).cells[0];
    expect(needsReview).toMatchObject({status:'REVIEW',actual:1_000_000,profitAmount:0,paidAmount:0});
    expect(fixedFeePrefillAmount(needsReview)).toBe(0);
  });
  it('chỉ cam kết, không có giá thì không ước được tiền thiếu', () => {
    const fee = {buildingId:'A',feeCategory:'tien_nha',defaultAmount:null,amount:1_000_000,basis:'COMMITMENT' as const};
    const missing = testFee([],{feeRates:[fee]});
    expect(missing).toMatchObject({missingAmount:0,missingCount:1});
    expect(fixedFeePrefillAmount(missing.cells[0])).toBe(0);
    expect(testFee([rent('A',1_000_001)],{feeRates:[fee]}).excessAmount).toBe(1);
    expect(testFee([rent('A',1_000_001)],{feeRates:[{...fee,canReadLimits:false}]}).cells[0])
      .toMatchObject({expected:null,ratio:null,basis:'UNVERIFIED',incomplete:true,status:'REVIEW'});
  });
  it('có cam kết vẫn kiểm thiếu theo gợi ý, bỏ 130% và không nới một đồng cho cam kết', () => {
    const fee = {buildingId:'A',feeCategory:'tien_nha',defaultAmount:1_000_000,amount:1_500_000,basis:'COMMITMENT' as const};
    const review = (amount: number) => testFee(amount ? [rent('A',amount)] : [], {feeRates:[fee]}).cells[0];
    expect(review(0)).toMatchObject({status:'MISSING',basis:'SUGGESTION',gap:1_000_000});
    expect(review(699_999)).toMatchObject({status:'SHORT',gap:300_001});
    expect(review(700_000).status).toBe('OK');
    expect(review(1_500_000).status).toBe('OK');
    expect(review(1_500_001)).toMatchObject({status:'OVER',basis:'COMMITMENT',gap:1});
    const higher = testFee([],{feeRates:[{...fee,defaultAmount:2_000_000}]}).cells[0];
    expect(higher).toMatchObject({exceedsCommitment:true,gap:2_000_000});
    expect(fixedFeePrefillAmount(higher)).toBe(0);
  });
  it('so hai chiều theo giá công bố song song cam kết, chỉ tính chênh một lần', () => {
    const fee = {buildingId:'A',feeCategory:'tien_nha',defaultAmount:500_000,amount:1_500_000,
      basis:'COMMITMENT' as const,publishedAmount:1_000_000};
    const review = (amount: number) => testFee([rent('A',amount)], {feeRates:[fee]});
    expect(review(998_999).cells[0]).toMatchObject({status:'SHORT',basis:'PUBLISHED',gap:1001});
    expect(review(999_000).issues).toEqual([]);
    expect(review(1_001_000).issues).toEqual([]);
    expect(review(1_001_001).cells[0]).toMatchObject({status:'OVER',basis:'PUBLISHED',gap:1001});
    const both = review(1_500_001);
    expect(both).toMatchObject({overCount:1,excessAmount:1,cells:[{status:'OVER',basis:'COMMITMENT',gap:1}]});
    expect(both.cells[0].note).toContain('Giá công bố 1.000.000 đ · Vượt 500.001 đ');
  });
  it('không suy ra cam kết bị che từ gợi ý hoặc số giới hạn gửi nhầm', () => {
    const hidden = {buildingId:'A',feeCategory:'tien_nha',defaultAmount:1_000_000,amount:123_456,
      basis:'COMMITMENT' as const,canReadLimits:false};
    const feeRates = [hidden];
    const result = testFee([rent('A',2_000_000)],{feeRates}).cells[0];
    expect(result).toMatchObject({status:'REVIEW',basis:'SUGGESTION',expected:1_000_000,gap:0,incomplete:true});
    expect(result.note).not.toContain('123.456');
    expect(testFee([rent('A',500_000)],{feeRates}).cells[0]).toMatchObject({status:'SHORT',gap:500_000,incomplete:true});
    expect(testFee([rent('A',1_200_000)],{feeRates:[{...hidden,publishedAmount:1_000_000}]}).cells[0])
      .toMatchObject({status:'OVER',basis:'PUBLISHED',gap:200_000,incomplete:true});
  });
  const capped = (rows: ProfitCheckRow[], mode = 'TRAN') => testFee(rows, {
    buildings:[building('A',['dien'])], expenseTypes:[{id:'t-elec',fee_category:'dien',spend_mode:mode}],
    feeRates:[{buildingId:'A',feeCategory:'dien',defaultAmount:500_000,basis:'CEILING',amount:1_000_000}],
  });
  it('trần theo từng phiếu, không cộng nhiều công tơ hoặc bù phần dưới trần với phần vượt', () => {
    expect(fixedFeePrefillAmount(capped([]).cells[0])).toBe(500_000);
    expect(capped([]).missingAmount).toBe(0);
    const valid = capped([electric('X',800_000),electric('Y',800_000)]);
    expect(valid).toMatchObject({issues:[],excessAmount:0,cells:[{actual:1_600_000,ratio:null}]});
    const over = capped([electric('X',1_000_001),electric('Y',100_000),electric('Z',1_200_000)]);
    expect(over).toMatchObject({overCount:1,excessAmount:200_001,cells:[{gap:200_001,ratio:null}]});
    expect(over.cells[0].vouchers.find(v => v.utilityAccountId === 'X')?.ceilingCheck)
      .toEqual({amount:1_000_001,excess:1});
  });
  it('cộng đúng các dòng cùng phiếu và tháng bắt đầu gốc, không lấy phần phân bổ để so trần', () => {
    const multi = capped([electric('X',300_000,{voucherId:'p',originalAmount:600_000,originalEnd:'2026-11-30'}),
      electric('X',500_000,{voucherId:'p',originalStart:'2026-10-10'})]);
    expect(multi.cells[0]).toMatchObject({actual:800_000,status:'OVER',gap:100_000,
      vouchers:[{ceilingCheck:{amount:1_100_000,excess:100_000}}]});
    expect(capped([electric('X',1_000_000.49)]).overCount).toBe(0);
    expect(capped([electric('X',1_000_000.5)]).excessAmount).toBe(1);
  });
  it('không đoán trần khi thiếu công tơ, sai loại chi, thiếu kỳ hoặc kỳ bắt đầu ở tháng khác', () => {
    for (const result of [
      capped([electric(null,1_500_000)]), capped([electric('X',1_500_000)],'TUNG_PHIEU'),
      capped([electric('X',1_500_000,{originalStart:null})]),
      capped([electric('X',1_500_000,{originalStart:'2026-09-01'})]),
    ]) {
      expect(result).toMatchObject({incompleteCount:1,excessAmount:0,cells:[{status:'REVIEW',ratio:null}]});
      expect(result.cells[0].note).toContain('Chưa kiểm đủ trần');
    }
  });
  it('hạn ngày 31 trong tháng ngắn, sau hạn, chưa đặt hạn và chốt sớm', () => {
    const rate = {buildingId:'A',feeCategory:'tien_nha',defaultAmount:1_000_000,dueDay:31};
    const opts = {period:'2028-02-01',today:'2028-02-29',feeRates:[rate]};
    expect(testFee([],opts)).toMatchObject({issues:[],deferredCount:1,missingAmount:0,cells:[{dueDate:'2028-02-29'}]});
    expect(testFee([],{...opts,today:'2028-03-01'}).missingAmount).toBe(1_000_000);
    expect(testFee([],{...opts,closing:true}).missingCount).toBe(1);
    expect(testFee([],{...opts,feeRates:[]}).deferredCount).toBe(1);
    expect(testFee([],{...opts,feeRates:[{...rate,dueDay:15}],today:'2028-02-16'}).missingCount).toBe(1);
    expect(testFee([rent('A',1)],opts).issues).toEqual([]);
    expect(testFee([rent('A',2_000_000)],opts).overCount).toBe(1);
  });
  it('thiếu lịch sử của kỳ chỉ là một ghi chú, không biến từng phiếu thành việc phải rà', () => {
    const feeRates = ['A', 'B'].map(buildingId => ({
      buildingId, feeCategory: 'tien_nha', defaultAmount: 1_000_000, historyIncomplete: true,
    }));
    const buildings = ['A', 'B'].map(id => building(id, ['tien_nha']));
    const paid = [rent('A', 1_000_000), rent('B', 1_000_000)];
    const result = testFee(paid, { feeRates, buildings, closing: true });
    expect(result).toMatchObject({ historyIncomplete: true, incompleteCount: 0, reviewCount: 0, issues: [] });
    expect(result.cells.map(c => [c.status, c.note])).toEqual([['OK', ''], ['OK', '']]);
    const changed = testFee([rent('A', 600_000), rent('B', 1_000_000, { cashState: null })], { feeRates, buildings });
    expect(changed).toMatchObject({ historyIncomplete: true, incompleteCount: 1, shortCount: 1 });
    expect(fixedFeePrefillAmount(changed.cells[0])).toBe(400_000);
    expect(testFee(paid, { feeRates: [feeRates[1]], buildings, scopeBuildingIds: ['A'] }).historyIncomplete).toBe(false);
  });

  it('giữ căn cứ đúng kỳ và rà chi phát sinh ở khoản đã tắt', () => {
    const hidden = {buildingId:'A',feeCategory:'tien_nha',defaultAmount:1_000_000,notApplicable:true,ruleVersion:'v1'};
    expect(testFee([],{feeRates:[hidden]}).cells).toEqual([]);
    expect(testFee([rent('A',1_000_000)],{feeRates:[hidden]}).issues[0])
      .toMatchObject({status:'REVIEW',ruleVersion:'v1',gap:0});
    const prior = testFee([],{buildings:[building('A',[])],feeRates:[{...hidden,notApplicable:false,ruleVersion:'v0'}]});
    expect(prior.issues[0]).toMatchObject({status:'MISSING',ruleVersion:'v0',gap:1_000_000});
  });
});

describe('findStalePendingVouchers — phiếu chưa vào lợi nhuận quá 30 ngày', () => {
  const today = '2026-10-22';
  it('daysBetween theo lịch, sai dạng trả null', () => {
    expect(daysBetween('2026-09-22', today)).toBe(30);
    expect(daysBetween('2026-02-28', '2026-03-01')).toBe(1);
    expect(daysBetween('', today)).toBeNull();
    expect(daysBetween('2026-09-22', null)).toBeNull();
  });
  it('chỉ phiếu chưa tính lợi nhuận có ngày phiếu cũ hơn 30 ngày; gộp theo phiếu; cũ nhất trước', () => {
    const rows = [
      row({ buildingId: 'A', voucherId: 'p1', voucherDate: '2026-09-21', expense: 1_000_000, approvalStatus: 'UNAPPROVED' }),
      row({ buildingId: 'A', voucherId: 'p1', voucherDate: '2026-09-21', expense: 500_000, approvalStatus: 'UNAPPROVED' }),
      row({ buildingId: 'B', voucherId: 'p0', voucherDate: '2026-08-01', income: 2_000_000, approvalStatus: 'UNAPPROVED' }),
      row({ buildingId: 'A', voucherId: 'p2', voucherDate: '2026-09-22', expense: 9_000_000, approvalStatus: 'UNAPPROVED' }),
      row({ buildingId: 'A', voucherId: 'ok', voucherDate: '2026-07-01', expense: 9_000_000, approvalStatus: 'APPROVED' }),
      row({ buildingId: 'A', voucherId: 'nodate', voucherDate: null, expense: 9_000_000, approvalStatus: 'UNAPPROVED' }),
    ];
    const res = findStalePendingVouchers(rows, today);
    expect(res.vouchers.map((v) => [v.voucherId, v.ageDays])).toEqual([['p0', 82], ['p1', 31]]);
    expect(res).toMatchObject({ thresholdDays: 30, count: 2, income: 2_000_000, expense: 1_500_000 });
    expect(findStalePendingVouchers(rows, today, 90).count).toBe(0);
  });
  it('phiếu chi Chưa chi để lâu: kỳ T11 còn báo, kỳ T12 đã tính lợi nhuận nên không báo; phiếu thu chờ thu vẫn báo', () => {
    const cu = { buildingId: 'A', voucherDate: '2026-12-01', approvalStatus: 'UNAPPROVED' as const };
    const rows = [
      row({ ...cu, voucherId: 'chi-t11', voucherDate: '2026-11-30', expense: 1_000_000 }),
      row({ ...cu, voucherId: 'chi-t12', expense: 2_000_000, countedInProfit: true }),
      row({ ...cu, voucherId: 'thu-t12', income: 3_000_000 }),
    ];
    const res = findStalePendingVouchers(rows, '2027-01-20');
    expect(res.vouchers.map((v) => v.voucherId)).toEqual(['chi-t11', 'thu-t12']);
    expect(res).toMatchObject({ count: 2, income: 3_000_000, expense: 1_000_000 });
  });
});

describe('computeProfitReportChecks', () => {
  it('hasWarnings chỉ false khi không còn cảnh báo nào', () => {
    const clean = computeProfitReportChecks({
      rows: [rent('A', 30_000_000)],
      buildings: [building('A', ['tien_nha'])],
      feeRates: [{ buildingId: 'A', feeCategory: 'tien_nha', defaultAmount: 30_000_000 }],
      expenseTypes: TYPES,
      today: '2026-10-22',
    });
    expect(clean.hasWarnings).toBe(false);
    const stale = computeProfitReportChecks({
      rows: [rent('A', 30_000_000, { approvalStatus: 'UNAPPROVED', voucherDate: '2026-08-01' })],
      buildings: [building('A', ['tien_nha'])],
      feeRates: [{ buildingId: 'A', feeCategory: 'tien_nha', defaultAmount: 30_000_000 }],
      expenseTypes: TYPES,
      today: '2026-10-22',
    });
    expect(stale.fixedFees.issues).toEqual([expect.objectContaining({ status: 'REVIEW', actual: 30_000_000, profitAmount: 0 })]);
    expect(stale.stalePending.count).toBe(1);
    expect(stale.hasWarnings).toBe(true);
  });
});

describe('summarizeRoomNotes', () => {
  it('đếm phòng trống theo ghi chú vacant và tách chưa có / chưa thu hoá đơn', () => {
    const base = { roomName: 'P', buildingId: 'A', buildingName: 'Toà A' };
    const notes = new Map<string, VacantRoomNote>([
      ['r1', { ...base, roomId: 'r1', kind: 'vacant', reason: 'Thanh lý HĐ' }],
      ['r2', { ...base, roomId: 'r2', kind: 'vacant' }],
      ['r3', { ...base, roomId: 'r3', kind: 'active', invoiceState: 'none' }],
      ['r4', { ...base, roomId: 'r4', kind: 'active', invoiceState: 'unpaid', invoiceRemaining: 3_000_000, invoiceOverdue: true }],
      ['r5', { ...base, roomId: 'r5', kind: 'active', invoiceState: 'unpaid', invoiceRemaining: 2_000_000 }],
      ['r6', { ...base, roomId: 'r6', kind: 'active', invoiceState: 'paid' }],
      ['ended:c1', { ...base, roomId: 'r6', kind: 'ended_unsettled', finalInvoiceRemaining: 1_000_000 }],
    ]);
    expect(summarizeRoomNotes(notes)).toEqual({
      vacantRooms: 2,
      missingInvoiceRooms: 1,
      unpaidInvoiceRooms: 2,
      unpaidInvoiceAmount: 5_000_000,
      overdueInvoiceRooms: 1,
      endedUnsettled: 1,
      endedUnsettledRemaining: 1_000_000,
    });
    expect(summarizeRoomNotes(undefined).vacantRooms).toBe(0);
  });
});

describe('số điền sẵn khi "Lập phiếu" từ ô chi cố định', () => {
  it('thiếu hẳn ⇒ nguyên mức; thiếu số ⇒ phần còn thiếu (không cộng trùng phần đã có); chưa khai mức ⇒ 0', () => {
    expect(fixedFeePrefillAmount({ status: 'MISSING', expected: 5_000_000, gap: 5_000_000 })).toBe(5_000_000);
    expect(fixedFeePrefillAmount({ status: 'SHORT', expected: 132_000_000, gap: 62_000_000 })).toBe(62_000_000);
    expect(fixedFeePrefillAmount({ status: 'MISSING', expected: null, gap: 0 })).toBe(0);
  });
});

describe('chữ ghi chú phòng (desktop + mobile dùng chung)', () => {
  const base = { roomName: 'P', buildingId: 'A', buildingName: 'Toà A', roomId: 'r1' } as const;
  it('còn HĐ: chưa có hoá đơn / có hoá đơn chưa thu (kèm quá hạn)', () => {
    expect(activeRoomNoteText({ ...base, kind: 'active', invoiceState: 'none' } as VacantRoomNote)).toBe('Chưa có hoá đơn tháng này');
    const t = activeRoomNoteText({ ...base, kind: 'active', invoiceState: 'unpaid', invoiceRemaining: 3_000_000, invoiceOverdue: true } as VacantRoomNote);
    expect(t).toMatch(/^Có hoá đơn, chưa thu 3[.,]000[.,]000 đ — quá hạn$/);
    expect(activeRoomNoteText({ ...base, kind: 'active', invoiceState: 'unpaid', invoiceTotal: 500_000 } as VacantRoomNote)).not.toMatch(/quá hạn/);
  });
  it('HĐ kết thúc chưa thanh lý: ngày kết thúc, lý do, số còn phải thu', () => {
    expect(endedUnsettledNoteText({ ...base, kind: 'ended_unsettled', contractNumber: 'HD01', endedOn: '2026-10-15', missingTermination: true } as VacantRoomNote))
      .toBe('HĐ HD01 kết thúc 15/10 — chưa thanh lý');
    expect(endedUnsettledNoteText({ ...base, kind: 'ended_unsettled', endedOn: '2026-10-20', missingTermination: false, finalInvoiceRemaining: 1_000_000 } as VacantRoomNote))
      .toMatch(/^HĐ kết thúc 20\/10 — thanh lý chưa xong, chưa có hoá đơn cuối · còn phải thu 1[.,]000[.,]000 đ$/);
  });
});
