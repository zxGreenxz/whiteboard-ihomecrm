import { describe, expect, it } from 'vitest';
import { buildReceiptDraft, draftBalance, validateReceiptDraft } from '../receiptDraft';
import { imageBelongs } from '../draftLines';
import { banDocAi, dongAi, duLieu, phieu } from './mauKhoVatTu';

describe('tiền và số lượng trong bản nháp', () => {
  it('phiếu chỉ có phí vẫn đưa đủ tiền ra ngoài kho khi ảnh đọc thiếu một đồng', () => {
    const voucher = phieu({ name: '', total_amount: 2 });
    const ai = banDocAi({ doc_kind: 'shop_bill', lines: [dongAi({ source: 'image', text: 'phí', kind: 'fee', line_total: 1 })] });
    expect(buildReceiptDraft(voucher, duLieu(), ai)).toMatchObject({ suggested: 'skip', lines: [], outside_amount: 2 });
  });

  it('ảnh ghi ba số lẻ thì làm tròn cả số mua và dùng ngay', () => {
    const ai = banDocAi({ doc_kind: 'shop_bill', lines: [dongAi({ source: 'image', quantity: 1.239 })] });
    const draft = buildReceiptDraft(phieu(), duLieu(), ai);
    expect(draft.lines[0]).toMatchObject({ quantity: 1.24, use: { target: 'PLACE', quantity: 1.24 } });
  });

  it.each([0, -1, 0.001, NaN])('ảnh ghi số lượng không dùng được (%s) thì giữ số mua ghi trên phiếu', quantity => {
    const voucher = phieu({ name: 'mua 2 bộ xả bồn rửa chén' });
    const ai = banDocAi({ doc_kind: 'shop_bill', lines: [dongAi({ source: 'image', quantity })] });
    expect(buildReceiptDraft(voucher, duLieu(), ai).lines[0]).toMatchObject({ quantity: 2, quantity_guessed: false });
  });

  it('hai món mua cho phòng dùng tại chỗ và khớp từng đồng', () => {
    const voucher = phieu({ name: 'mua 2 vòi nước bồn rửa mặt G03-12AB + băng keo lụa', total_amount: 25 });
    const draft = buildReceiptDraft(voucher, duLieu(), null);
    expect(draft.lines.map(line => line.use)).toEqual([{ target: 'PLACE', quantity: 2 }, { target: 'PLACE', quantity: 1 }]);
    expect(draftBalance(draft, 25)).toBe(0);
    expect(validateReceiptDraft(draft, 25)).toEqual([]);
  });

  it('uses the sum of AI line totals when the document total is missing', () => {
    const voucher = phieu({ name: '', total_amount: 10_000 });
    const ai = banDocAi({
      doc_kind: 'shop_bill',
      document_total: null,
      lines: [dongAi({ text: 'beta', material_id: 't-cau', source: 'image', line_total: 10_000 })],
    });
    expect(imageBelongs(voucher, ai, duLieu())).toBe(true);
  });

  it('merges an AI line with the title line by material id', () => {
    const voucher = phieu({ total_amount: 100 });
    const ai = banDocAi({
      doc_kind: 'shop_bill',
      document_total: 100,
      lines: [
        dongAi({ text: 'other one', material_id: 'xa-chen', source: 'image', line_total: 50 }),
        dongAi({ text: 'other two', material_id: 'bang-keo', source: 'image', line_total: 50 }),
      ],
    });
    const lines = buildReceiptDraft(voucher, duLieu(), ai).lines;
    expect(lines).toHaveLength(2);
    expect(lines[1]?.source_text).toBe('other two');
  });

  it('subtracts outside-kho money when checking the draft balance', () => {
    const draft = buildReceiptDraft(phieu({ name: 'phi', total_amount: 100 }), duLieu(), null);
    expect(draft.outside_amount).toBe(100);
    expect(draftBalance(draft, 100)).toBe(0);
  });
});
