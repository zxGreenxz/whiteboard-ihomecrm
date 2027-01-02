import { describe, expect, it } from 'vitest';
import type { ReceiptDraft, ReceiptDraftLine } from '@/types/materialFlow';
import { duLieu, phieu, quyetDinh } from '@/lib/materials/__tests__/mauKhoVatTu';
import { setQuantity, waitingDraft } from '../ReceiptDraftUtils';

const line = (over: Partial<ReceiptDraftLine>): ReceiptDraftLine => ({
  key: 'a', source_text: 'ổ cắm', origin: 'title', material_id: 'm1', new_material: null, match: 'exact', confidence: 1,
  quantity: 3, quantity_guessed: true, line_total: 90_000, amount_estimated: false,
  use: { target: 'JOB', job_id: 'j1', quantity: 3 },
  ...over,
});
const draft = (over: Partial<ReceiptDraftLine>): ReceiptDraft => ({
  lines: [line(over), line({ key: 'b' })], outside_amount: 0, vendor_name: null, purchase_date: '2026-12-31', notes: null,
  suggested: 'receive', sure: false, reasons: [],
});
const first = (value: ReceiptDraft) => value.lines[0];

describe('đổi số lượng mua của một món', () => {
  it('đang dùng hết thì phần dùng theo số mua mới', () => {
    const next = first(setQuantity(draft({}), 'a', 5));
    expect(next).toMatchObject({ quantity: 5, quantity_guessed: false, use: { quantity: 5 } });
  });

  it('xoá trống ô số lượng rồi gõ lại vẫn là dùng hết', () => {
    const empty = setQuantity(draft({}), 'a', null);
    expect(first(empty)).toMatchObject({ quantity: null, use: { quantity: 0 } });
    expect(first(setQuantity(empty, 'a', 4))).toMatchObject({ quantity: 4, use: { quantity: 4 } });
  });

  it('đã đặt tay phần dùng ít hơn thì giữ nguyên, kể cả khi xoá trống rồi gõ lại', () => {
    const manual = draft({ use: { target: 'JOB', job_id: 'j1', quantity: 1 } });
    const empty = setQuantity(manual, 'a', null);
    expect(first(empty)).toMatchObject({ use_wanted: 1, use: { quantity: 0 } });
    expect(first(setQuantity(empty, 'a', 6))).toMatchObject({ quantity: 6, use: { quantity: 1 } });
  });

  it('mua ít hơn phần đang dùng thì phần dùng không vượt số mua', () => {
    const manual = draft({ use: { target: 'JOB', job_id: 'j1', quantity: 2 } });
    expect(first(setQuantity(manual, 'a', 1)).use?.quantity).toBe(1);
  });

  it('mua 10 dùng 3, xoá rồi gõ 1 và 12 vẫn dùng 3', () => {
    const start = draft({ quantity: 10, use: { target: 'PLACE', quantity: 3 } });
    const empty = setQuantity(start, 'a', null);
    const one = setQuantity(empty, 'a', 1);
    expect(first(one)).toMatchObject({ use: { quantity: 1 }, use_wanted: 3 });
    expect(first(setQuantity(one, 'a', 12))).toMatchObject({ use: { quantity: 3 }, line_total: 90_000 });
  });

  it('mở lại phiếu chờ hàng không có use_wanted, giữ số dùng lẻ sau khi giảm rồi tăng số mua', () => {
    const saved = draft({ quantity: 10, use: { target: 'JOB', job_id: 'j1', quantity: 2.5 } });
    const voucher = phieu({ total_amount: 180_000, review: quyetDinh({ state: 'WAITING', draft: saved }) });
    const opened = waitingDraft(voucher, duLieu(), null);
    expect(opened).toMatchObject({ suggested: 'receive', sure: false, lines: saved.lines });
    const next = setQuantity(setQuantity(opened, 'a', 2), 'a', 12);
    expect(first(next).use).toEqual({ target: 'JOB', job_id: 'j1', quantity: 2.5 });
  });

  it('món cất kho không tự thành món đang dùng, các món khác giữ nguyên', () => {
    const next = setQuantity(draft({ use: null }), 'a', 9);
    expect(first(next)).toMatchObject({ quantity: 9, use: null });
    expect(next.lines[1]).toEqual(line({ key: 'b' }));
  });
});
