// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import ProfitReportChecks from '../ProfitReportChecks';
import { computeProfitReportChecks, type ProfitCheckRow } from '@/lib/profitReportChecks';

afterEach(cleanup);

// Số liệu giả, tròn — không phải dữ liệu thật.
const KEEP_ONLY_RENT = ['dien', 'nuoc', 'internet', 'quan_ly', 've_sinh', 'cong_an', 'rac', 'thang_may'];
const rentRow = (buildingId: string, voucherId: string, expense: number, extra: Partial<ProfitCheckRow> = {}): ProfitCheckRow => ({
  voucherId, voucherName: `Tiền nhà ${voucherId}`, buildingId, buildingName: null, voucherDate: '2026-10-05',
  typeId: 't-rent', typeName: 'Tiền nhà', category: 'Tiền nhà', income: 0, expense,
  countsInBusinessResult: true, approvalStatus: 'APPROVED', countedInProfit: true, ...extra,
});
const checks = computeProfitReportChecks({
  rows: [
    rentRow('B', 'tu-lap', 20_000_000, { approvalStatus: 'UNAPPROVED', countedInProfit: false, voucherDate: '2026-09-01' }),
    rentRow('B', 'lap-tay', 20_000_000),
  ],
  buildings: ['A', 'B'].map((id) => ({ id, name: `Toà ${id}`, hidden_fixed_expenses: KEEP_ONLY_RENT })),
  feeRates: [
    { buildingId: 'A', feeCategory: 'tien_nha', defaultAmount: 30_000_000 },
    { buildingId: 'B', feeCategory: 'tien_nha', defaultAmount: 20_000_000 },
  ],
  expenseTypes: [{ id: 't-rent', fee_category: 'tien_nha' }],
  today: '2026-10-22',
});

describe('ProfitReportChecks', () => {
  it('hiện trần từng phiếu điện và số vượt theo tiền gốc, không so tổng tháng với một trần', () => {
    const bills = computeProfitReportChecks({
      today:'2026-11-01', period:'2026-10-01', buildings:[{id:'A',name:'Toà A'}],
      expenseTypes:[{id:'e',fee_category:'dien',spend_mode:'TRAN'}],
      feeRates:[{buildingId:'A',feeCategory:'dien',defaultAmount:null,basis:'CEILING',amount:1_000_000}],
      rows:['X','Y'].map((meter,i) => rentRow('A',meter,600_000,{
        typeId:'e',typeName:'Điện',voucherName:'Điện '+meter,utilityAccountId:meter,utilityType:'ELECTRIC',
        originalStart:'2026-10-01',originalEnd:i ? '2026-10-31' : '2026-11-30',
        originalAmount:i ? 600_000 : 1_200_000,cashState:'PAID',
      })),
    });
    render(<ProfitReportChecks checks={bills} variant="mobile" />);
    fireEvent.click(screen.getByRole('button',{name:/Vượt trần mỗi phiếu/}));
    const title = screen.getByText(/Trần mỗi phiếu 1\.000\.000/);
    expect(title.textContent).toMatch(/Tổng phần vượt trần 200\.000/);
    expect(title.textContent).not.toContain('%');
    expect(screen.getByText(/Tiền gốc 1\.200\.000.*Vượt 200\.000/)).toBeTruthy();
    expect(screen.getByText(/Tiền gốc 600\.000.*Trong trần/)).toBeTruthy();
  });

  it('hero: chip tóm tắt, không có chip "đủ" khi còn cảnh báo', () => {
    render(<div className="ph"><ProfitReportChecks checks={checks} /></div>);
    expect(screen.getByRole('button', { name: /Thiếu chi cố định: 1 toà · ≈30tr/ }).className).toContain('ph-chip--amber');
    expect(screen.getByRole('button', { name: /Chưa kiểm đủ/ }).className).toBe('ph-chip');
    expect(screen.getByRole('button', { name: /Vượt gợi ý: 1 toà · ≈20tr · 2 phiếu/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /1 phiếu chưa chi quá 30 ngày · 20tr/ })).toBeTruthy();
    expect(screen.queryByText(/Nghi trùng/)).toBeNull();
    expect(screen.queryByText(/Chi cố định đủ/)).toBeNull();
    expect(document.querySelector('.ph-chip--ok')).toBeNull();
  });

  it('khi chưa đặt lịch và chưa đến hạn vẫn được lập phiếu sớm theo quyền từng tòa', () => {
    const onCreateExpense = vi.fn();
    const result = computeProfitReportChecks({
      today: '2026-10-06', period: '2026-10-01', rows: [],
      buildings: ['A', 'B'].map(id => ({ id, name: 'Toà ' + id, hidden_fixed_expenses: KEEP_ONLY_RENT })),
      feeRates: [{ buildingId: 'A', feeCategory: 'tien_nha', defaultAmount: 30_000_000, dueDay: 15 }],
    });
    render(<ProfitReportChecks checks={result} variant="mobile" actionsFor={id => id === 'A' ? { onCreateExpense } : {}} />);
    expect(screen.queryByText(/Thiếu chi cố định/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Chưa ghi nhận · 1 khoản · Chưa đến lịch · 1 khoản/ }));
    fireEvent.click(screen.getByText(/0 phiếu.*Chưa đến lịch · hạn 15\/10\/2026/));
    fireEvent.click(screen.getByText(/0 phiếu.*Chưa ghi nhận/));
    fireEvent.click(screen.getByRole('button', { name: 'Lập phiếu' }));
    expect(onCreateExpense).toHaveBeenCalledWith(expect.objectContaining({
      buildingId: 'A', key: 'tien_nha', deferred: true, gap: 0, entrySuggestion: 30_000_000,
    }));
  });

  it('mobile: bấm chip xổ chi tiết toà × khoản × mức/đã có, có nút lập phiếu', () => {
    const onCreate = vi.fn();
    render(<ProfitReportChecks checks={checks} variant="mobile" actionsFor={() => ({ onCreateExpense: onCreate })} />);
    fireEvent.click(screen.getByRole('button', { name: /Thiếu chi cố định/ }));
    expect(screen.getByText('Toà A')).toBeTruthy();
    expect(screen.getByText(/chưa có phiếu · mức 30\.000\.000/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Lập phiếu' }));
    expect(onCreate).toHaveBeenCalledWith(expect.objectContaining({ buildingId: 'A', key: 'tien_nha', status: 'MISSING' }));

    fireEvent.click(screen.getByRole('button', { name: /Vượt gợi ý/ }));
    expect(screen.getByText(/Tiền nhà tu-lap · 01\/09\/2026 · 20\.000\.000.* · chưa xác minh sổ/)).toBeTruthy();
    expect(screen.getByText(/Tiền nhà lap-tay/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /phiếu chưa chi quá 30 ngày/ }));
    expect(screen.getByText(/ngày phiếu 01\/09\/2026 · đã 51 ngày/)).toBeTruthy();
  });

  it('tách chưa có phiếu khỏi thấp hơn gợi ý, chỉ cho mở và lập theo quyền từng nhà', () => {
    const onVoucher = vi.fn();
    const onCreateExpense = vi.fn();
    const result = computeProfitReportChecks({
      today: '2026-11-01', period: '2026-10-01',
      buildings: ['A', 'B'].map(id => ({ id, name: 'Toà ' + id, hidden_fixed_expenses: KEEP_ONLY_RENT })),
      feeRates: ['A', 'B'].map(buildingId => ({ buildingId, feeCategory: 'tien_nha', defaultAmount: 1_000_000 })),
      rows: [rentRow('B', 'one', 600_000, { voucherCode: 'PC-01', cashState: 'PAID' })],
    });
    render(<ProfitReportChecks checks={result} variant="mobile"
      actionsFor={id => id === 'B' ? { onVoucher, onCreateExpense } : {}} />);
    fireEvent.click(screen.getByRole('button', { name: /Thiếu chi cố định: 1 toà · ≈1tr/ }));
    expect(screen.queryByText('Toà B')).toBeNull();
    expect(screen.queryByText('Lập phiếu')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Thấp hơn gợi ý: 1 toà · ≈400k · 1 phiếu/ }));
    expect(screen.queryByText('Toà A')).toBeNull();
    fireEvent.click(screen.getByText('Xem phiếu PC-01'));
    expect(onVoucher).toHaveBeenCalledWith('one');
    fireEvent.click(screen.getByText('Lập phiếu phần còn thiếu'));
    expect(onCreateExpense).toHaveBeenCalledWith(expect.objectContaining({ status: 'SHORT', gap: 400000 }));
  });

  it('phiếu cần sửa có lối mở theo quyền, không mời lập thêm', () => {
    const onVoucher = vi.fn();
    const result = computeProfitReportChecks({
      today: '2026-11-01', buildings: ['A', 'B'].map(id => ({ id, name: 'Toà ' + id, hidden_fixed_expenses: KEEP_ONLY_RENT })),
      feeRates: ['A', 'B'].map(buildingId => ({ buildingId, feeCategory: 'tien_nha', defaultAmount: 1_000_000 })),
      rows: ['A', 'B'].map(id => rentRow(id, id, 600_000, { voucherCode: 'PC-' + id, countedInProfit: false,
        needsReview: true, cashState: 'UNPAID' })),
    });
    render(<ProfitReportChecks checks={result} variant="mobile"
      actionsFor={id => id === 'B' ? { onVoucher, onCreateExpense: vi.fn() } : {}} />);
    fireEvent.click(screen.getByRole('button', { name: /Nên đối chiếu/ }));
    expect(screen.queryByText('Xem phiếu PC-A')).toBeNull();
    expect(screen.queryByText(/Lập phiếu/)).toBeNull();
    fireEvent.click(screen.getByText('Xem phiếu PC-B'));
    expect(onVoucher).toHaveBeenCalledWith('B');
  });

  it('không cảnh báo: chip trung tính, không xanh "khớp"; chip phòng từ roomSummary', () => {
    const clean = computeProfitReportChecks({
      rows: [rentRow('A', 'x', 30_000_000, { cashState: 'PAID' })],
      buildings: [{ id: 'A', name: 'Toà A', hidden_fixed_expenses: KEEP_ONLY_RENT }],
      feeRates: [{ buildingId: 'A', feeCategory: 'tien_nha', defaultAmount: 30_000_000 }],
      today: '2026-10-22',
    });
    render(
      <ProfitReportChecks
        checks={clean}
        roomSummary={{
          vacantRooms: 4, missingInvoiceRooms: 11, unpaidInvoiceRooms: 8, unpaidInvoiceAmount: 36_800_000,
          overdueInvoiceRooms: 4, endedUnsettled: 1, endedUnsettledRemaining: 0,
        }}
      />,
    );
    expect(screen.getByText('Chi cố định đủ · 1 toà').className).toBe('ph-chip');
    expect(screen.getByText('11 phòng chưa có hoá đơn')).toBeTruthy();
    expect(screen.getByText('8 hoá đơn chưa thu · 36,8tr (4 quá hạn)')).toBeTruthy();
    expect(screen.getByText('1 HĐ kết thúc chưa thanh lý')).toBeTruthy();
    expect(screen.getByText('4 phòng trống')).toBeTruthy();
  });

  it('chưa có kết quả và không có chip phòng thì không vẽ gì', () => {
    const { container } = render(<ProfitReportChecks checks={undefined} variant="mobile" />);
    expect(container.innerHTML).toBe('');
  });
});
