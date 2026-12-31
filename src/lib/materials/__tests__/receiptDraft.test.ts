import { describe, expect, it } from 'vitest';
import { buildReceiptDraft, draftBalance, toReceiveInput, validateReceiptDraft } from '../receiptDraft';
import { imageBelongs } from '../draftLines';
import { banDocAi, dongAi, duLieu, phieu } from './mauKhoVatTu';

describe('phiếu cần xem trước khi nhập kho', () => {
  const chuaChac = 'AI chưa chắc về món này.';
  const mon = dongAi({ source: 'image', material_id: 'xa-chen', quantity: 1, line_total: 80_000 });
  const doc = (note: string, confidence = 0.9) => banDocAi({
    doc_kind: 'shop_bill', note, lines: [{ ...mon, confidence }],
  });

  it('chỉ nhắc ghi chú của ảnh đã dùng, bỏ khoảng trắng và giới hạn 160 ký tự', () => {
    const note = 'á'.repeat(160);
    const draft = buildReceiptDraft(phieu(), duLieu(), doc(`   ${note}x   `));
    expect(draft).toMatchObject({ sure: false, reasons: [`AI nhắc: ${note}`], notes: null });
    expect(buildReceiptDraft(phieu(), duLieu(), doc('   '))).toMatchObject({ sure: true, reasons: [] });
    const khac = banDocAi({
      doc_kind: 'shop_bill', note: 'Xem lại', lines: [dongAi({ text: 'Áo mưa', line_total: 200_000, confidence: 0.1 })],
    });
    expect(buildReceiptDraft(phieu(), duLieu(), khac).reasons).toEqual(['Ảnh là đơn khác nên không dùng.']);
  });

  it('tên khớp chắc vẫn phải xem khi AI cho số lượng với điểm dưới 0,6', () => {
    const draft = buildReceiptDraft(phieu(), duLieu(), doc('', 0.59));
    expect(draft.lines[0]?.confidence).toBeGreaterThan(0.59);
    expect(draft).toMatchObject({ suggested: 'receive', sure: false, reasons: [chuaChac] });
    expect(buildReceiptDraft(phieu(), duLieu(), doc('', 0.6))).toMatchObject({ sure: true, reasons: [] });
  });

  it('dòng chỉ có trên ảnh cũng cần xem khi AI chấm 0', () => {
    const draft = buildReceiptDraft(phieu({ name: '' }), duLieu(), doc('', 0));
    expect(draft).toMatchObject({ sure: false, reasons: [chuaChac] });
  });

  it('chỉ tính điểm của dòng AI có góp số liệu vào bản nháp', () => {
    const voucher = phieu({ name: 'mua 2 bộ xả bồn rửa chén', total_amount: 160_000 });
    const ai = banDocAi({ note: 'Ảnh chuyển khoản', lines: [dongAi({ material_id: 'xa-chen', quantity: 5, confidence: 0.1 })] });
    expect(buildReceiptDraft(voucher, duLieu(), ai)).toMatchObject({ sure: true, reasons: [] });
    const laySo = buildReceiptDraft(phieu({ total_amount: 400_000 }), duLieu(), ai);
    expect(laySo.lines[0]?.quantity).toBe(5);
    expect(laySo.reasons).toEqual([chuaChac]);
  });

  it('dùng tiền AI đọc cho một trong hai món thì xét điểm của dòng đó', () => {
    const voucher = phieu({ name: 'mua 1 bộ xả bồn rửa chén + 1 băng keo lụa', total_amount: 100_000 });
    const ai = banDocAi({ lines: [dongAi({ line_total: 80_000, confidence: 0.5 })] });
    expect(buildReceiptDraft(voucher, duLieu(), ai).reasons).toContain(chuaChac);
  });

  it('phiếu một món lấy trọn tiền phiếu, không xét điểm của số tiền AI bị bỏ', () => {
    const voucher = phieu({ name: 'mua 2 bộ xả bồn rửa chén', total_amount: 160_000 });
    const ai = banDocAi({ lines: [dongAi({ line_total: 9_000, confidence: 0.2 })] });
    const draft = buildReceiptDraft(voucher, duLieu(), ai);
    expect(draft.lines[0]).toMatchObject({ quantity: 2, line_total: 160_000 });
    expect(draft).toMatchObject({ sure: true, reasons: [] });
  });

  it.each([50_000, 50_001, 490_000])('chỉ nhắc khoản ngoài kho %i khi trên 50.000 đ và có món nhập', tien => {
    const phi = dongAi({ source: 'image', text: 'phí', kind: 'fee', line_total: tien });
    const ai = banDocAi({ doc_kind: 'shop_bill', lines: [mon, phi] });
    const draft = buildReceiptDraft(phieu({ total_amount: 80_000 + tien }), duLieu(), ai);
    const reasons = tien > 50_000 ? [`Có ${tien.toLocaleString('vi-VN')} đ không vào kho, xem lại.`] : [];
    expect(draft).toMatchObject({ outside_amount: tien, sure: !reasons.length, reasons });
    const chiPhi = buildReceiptDraft(phieu({ name: '', total_amount: tien }), duLieu(), { ...ai, lines: [phi] });
    expect(chiPhi.reasons.join(' ')).not.toContain('không vào kho');
  });
});

it('gửi nhập kho chỉ có số thực dùng, không kèm use_wanted', () => {
  const voucher = phieu();
  const draft = buildReceiptDraft(voucher, duLieu(), null);
  draft.lines[0]!.use_wanted = 3;
  const input = toReceiveInput({ voucher, draft, requestId: 'nhap-1', expectedPurchaseId: null });
  expect(input.lines[0]?.use).toEqual({ target: 'PLACE', quantity: 1 });
  expect(input.lines[0]).not.toHaveProperty('use_wanted');
});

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
