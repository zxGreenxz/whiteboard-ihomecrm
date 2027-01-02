// Nghiệm thu vòng cuối của bản nháp nhập kho: tiền ước tính tròn nghìn, phiếu chưa biết mua gì, việc không nhắc tới món.
import { describe, expect, it } from 'vitest';
import { splitVoucherTitle } from '@/lib/materials/text';
import { allocateAmounts, buildReceiptDraft, draftFromReceipt, splitEstimate, validateReceiptDraft } from '@/lib/materials/receiptDraft';
import type { FlowReceipt, FlowReceiptLine, FlowVoucher, MaterialAiReading, MaterialMatchData } from '@/types/materialFlow';
import { banDocAi, DANH_MUC, dongAi, duLieu, phieu, quyetDinh, viecGan } from './mauKhoVatTu';

const dung = (voucher: FlowVoucher, ai: MaterialAiReading | null = null, data: MaterialMatchData = duLieu()) => buildReceiptDraft(voucher, data, ai);
const tien = (draft: ReturnType<typeof dung>) => draft.lines.map(line => line.line_total);
const tong = (so: readonly number[]) => so.reduce((cong, x) => cong + x, 0);

describe('tiền ước tính', () => {
  it('tròn 1.000 đ, phần lẻ của phiếu dồn vào dòng lớn nhất', () => {
    expect(splitEstimate(100_000, [2, 1])).toEqual([67_000, 33_000]);
    expect(splitEstimate(85_500, [20, 60])).toEqual([21_000, 64_500]);
    expect(splitEstimate(90_000, [null, null])).toEqual([45_000, 45_000]);
    expect(splitEstimate(0, [1, 1])).toEqual([0, 0]);
    expect(splitEstimate(50_000, [])).toEqual([]);
  });

  it('tổng luôn đúng từng đồng, món nào cũng có tiền khi còn đủ để chia', () => {
    for (const total of [3, 999, 2_000, 2_999, 3_000, 47_350, 1_214_000]) {
      for (const weights of [[1, 1, 1], [900, 1, 1], [null, 5, null], [0, 0, 0]]) {
        for (const chia of [splitEstimate, allocateAmounts]) {
          const values = chia(total, weights);
          expect(tong(values), `${chia.name} ${total} ${weights}`).toBe(total);
          expect(values.every(value => Number.isInteger(value) && value > 0), `${chia.name} ${total} ${weights}: ${values}`).toBe(true);
        }
      }
    }
  });

  it('giá mua lần trước là số lẻ thì tiền dòng vẫn là số nguyên, lưu được', () => {
    const data = duLieu({ materials: DANH_MUC.map(m => m.id === 't-cau' ? { ...m, last_unit_price: 33_333.33 } : m) });
    const draft = dung(phieu({ name: 'mua T Cầu + kềm cắt cáp', total_amount: 100_000 }), null, data);
    expect(tien(draft)).toEqual([33_000, 67_000]);
    expect(validateReceiptDraft(draft, 100_000)).toEqual([]);
  });

  it('hoá đơn có đủ tiền từng món mà tổng lệch xa số đã chi: chia lại và nói rõ là ước tính', () => {
    const bill = banDocAi({ doc_kind: 'shop_bill', delivery: 'arrived', document_total: 80_000, lines: [
      dongAi({ text: 'T cầu', source: 'image', material_id: 't-cau', quantity: 1, line_total: 50_000 }),
      dongAi({ text: 'Băng keo lụa', source: 'image', material_id: 'bang-keo', quantity: 1, line_total: 30_000 }),
    ] });
    const draft = dung(phieu({ name: 'mua T Cầu + băng keo lụa', total_amount: 100_000 }), bill);
    expect(tien(draft)).toEqual([63_000, 37_000]);
    expect(draft).toMatchObject({ sure: false, lines: [{ amount_estimated: true }, { amount_estimated: true }] });
    expect(draft.reasons).toContain('Tiền từng món là ước tính.');
  });

  it('phiếu chi đổi tiền sau khi nhập: chia lại theo tỷ lệ cũ, tròn nghìn', () => {
    const dong = (id: string, line_total: number): FlowReceiptLine => ({
      id, material_id: 't-cau', material_name: 'T cầu', unit: 'cái', quantity: 1, unit_price: line_total, line_total, source_text: null,
      used_quantity: 0, used_added: 0, used_job_id: null, used_job_title: null, used_at_place: false,
    });
    const receipt: FlowReceipt = {
      purchase_id: 'pn-1', code: 'PN-1', purchase_date: '2026-12-31', vendor_name: null, notes: null, outside_amount: 0, voucher_total: 80_000,
      created_by_name: null, created_at: '2026-12-31T05:00:00Z', lines: [dong('a', 50_000), dong('b', 30_000)],
    };
    expect(tien(draftFromReceipt(phieu({ total_amount: 90_000 }), receipt))).toEqual([56_000, 34_000]);
    expect(tien(draftFromReceipt(phieu({ total_amount: 80_000 }), receipt))).toEqual([50_000, 30_000]);
  });
});

describe('phiếu chưa cho biết mua món gì', () => {
  it.each(['NGUYEN VAN AN', 'cty TNHH Điện Nước Một Hai', '', 'mua vật tư điện'])('«%s»: để sẵn đúng một dòng trống mang đủ tiền, chỉ còn việc chọn món', name => {
    const draft = dung(phieu({ name }));
    expect(draft).toMatchObject({ suggested: 'review', sure: false, outside_amount: 0, reasons: ['Tên phiếu chưa cho biết mua món gì.'] });
    expect(draft.lines).toEqual([expect.objectContaining({
      source_text: '', material_id: null, new_material: null, quantity: 1, line_total: 80_000, amount_estimated: false, use: { target: 'PLACE', quantity: 1 },
    })]);
    expect(validateReceiptDraft(draft, 80_000).map(loi => [loi.key, loi.field])).toEqual([[draft.lines[0]?.key, 'material']]);
  });

  it('dòng trống vẫn chọn sẵn việc duy nhất của phòng trong ngày', () => {
    expect(dung(phieu({ name: 'NGUYEN VAN AN', jobs: [viecGan()] })).lines[0]?.use).toEqual({ target: 'JOB', job_id: 'cv-1', quantity: 1 });
  });

  it('tiền công, phí: không có dòng nào, toàn bộ tiền nằm ngoài kho', () => {
    expect(dung(phieu({ name: 'tiền công thợ sửa ống nước' }))).toMatchObject({ lines: [], outside_amount: 80_000, suggested: 'skip' });
  });
});

describe('việc có nhắc tới món vừa mua không', () => {
  const nhac = (title: string) => !dung(phieu({ jobs: [viecGan({ title })] })).reasons.some(chu => /không nhắc tới/.test(chu));
  it('tên việc gõ không dấu, viết hoa vẫn nhận ra', () => expect(nhac('SUA BO XA BON RUA CHEN BI NGHET')).toBe(true));
  it('chỉ trùng chữ chung như «bộ» thì không tính là nhắc tới', () => expect(nhac('sửa bộ bàn ghế')).toBe(false));
});

describe('mã nơi chốn trong tên phiếu', () => {
  it('ghi «phòng-toà» hay «toà-phòng» đều là nơi của phiếu, không bỏ mất món', () => {
    for (const ma of ['G03-12AB', '12AB-G03', '12AB - G03']) {
      expect(splitVoucherTitle(`mua bóng đèn ${ma} + băng keo lụa`, { buildingCode: '12AB', roomName: 'G03' }).map(part => part.text), ma).toEqual(['bóng đèn', 'băng keo lụa']);
    }
  });
});

describe('phiếu đang chờ hàng', () => {
  it('ảnh cũ ghi chưa giao không kéo phiếu về «chờ» khi người dùng báo hàng đã về', () => {
    const don = banDocAi({ doc_kind: 'shopee_order', delivery: 'not_arrived', document_total: 80_000, lines: [dongAi({ source: 'image', material_id: 'xa-chen', quantity: 1, line_total: 80_000 })] });
    expect(dung(phieu(), don).suggested).toBe('waiting');
    expect(dung(phieu({ review: quyetDinh({ state: 'WAITING' }) }), don).suggested).toBe('receive');
  });
});
