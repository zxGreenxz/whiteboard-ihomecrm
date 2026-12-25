import { describe, expect, it, vi } from 'vitest';
vi.mock('@/integrations/supabase/client', () => ({ supabase: {} }));
import { amountToSend, closingErrorText, yearEndClosingDate, type ClosingSheetRow } from '../cashbookYearEnd';
import { isInternalSource } from '../voucherSources';

const row = (p: Partial<ClosingSheetRow>): ClosingSheetRow => ({
  cashbook_id: 'a', cashbook_name: 'A', bank_name: null, holder_name: null, state: 'OPEN', system_balance: 10,
  counted_balance: null, stale: false, can_enter: true, can_close: true, ...p,
});

describe('chốt sổ cuối năm', () => {
  it('ngày chốt: từ 25/12 tới hết 31/01, luôn là 31/12 của năm vừa qua', () => {
    expect(['2026-12-24', '2026-12-25', '2026-12-31', '2027-01-01', '2027-01-31', '2027-02-01'].map(yearEndClosingDate))
      .toEqual([null, '2026-12-31', '2026-12-31', '2026-12-31', '2026-12-31', null]);
  });
  it('số gửi đi của một dòng', () => {
    expect(amountToSend(row({}), undefined)).toBeNull();
    expect(amountToSend(row({}), 0)).toBe(0);
    expect(amountToSend(row({}), null)).toBeNull();
    expect(amountToSend(row({}), Number.NaN)).toBeNull();
    expect(amountToSend(row({ can_enter: false }), 5)).toBeNull();
    expect(amountToSend(row({ state: 'CLOSED', counted_balance: 5 }), 5)).toBeNull();
    // chủ công ty: số người giữ đã gửi; số cũ thì phải nhập lại; tự gõ số khác thì theo số gõ
    expect(amountToSend(row({ state: 'PENDING', counted_balance: 5 }), undefined)).toBe(5);
    expect(amountToSend(row({ state: 'PENDING', counted_balance: 5, stale: true }), undefined)).toBeNull();
    expect(amountToSend(row({ state: 'PENDING', counted_balance: 5 }), 6)).toBe(6);
    // xoá trắng ô là không gửi dòng đó
    expect(amountToSend(row({ state: 'PENDING', counted_balance: 5 }), null)).toBeNull();
    // người giữ: số trùng với số đã gửi thì thôi
    expect(amountToSend(row({ state: 'PENDING', counted_balance: 5, can_close: false }), 5)).toBeNull();
    expect(amountToSend(row({ state: 'PENDING', counted_balance: 5, can_close: false }), undefined)).toBeNull();
    expect(amountToSend(row({ state: 'PENDING', counted_balance: 5, can_close: false, stale: true }), 5)).toBe(5);
  });
  it('câu lỗi: giữ câu máy chủ viết cho người bấm, lỗi kỹ thuật và mất mạng thì báo chưa rõ', () => {
    expect(closingErrorText({ code: 'PT409', message: 'Số trên máy vừa đổi vì có thu chi mới. Xem lại số thật rồi bấm lại.' })).toMatch(/^Số trên máy vừa đổi/);
    expect(closingErrorText({ code: '42703', message: 'column x does not exist' })).toMatch(/^Chưa rõ kết quả/);
    expect(closingErrorText(new TypeError('Failed to fetch'))).toMatch(/^Chưa rõ kết quả/);
  });
  it('phiếu chênh lệch chốt sổ nằm ngoài tổng Thu, tổng Chi', () => {
    expect(isInternalSource('cashbook.closing.diff')).toBe(true);
  });
});
