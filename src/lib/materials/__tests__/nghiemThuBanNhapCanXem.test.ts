// Nghiệm thu bản nháp «Nhập kho»: lúc AI tự nói không chắc, lúc nhiều tiền nằm ngoài kho, và lúc gõ lại số lượng.
import { describe, expect, it } from 'vitest';
import { setQuantity } from '@/components/materials/flow/ReceiptDraftUtils';
import { buildReceiptDraft, toReceiveInput } from '@/lib/materials/receiptDraft';
import type { LineUse, MaterialAiLine, MaterialAiReading, ReceiptDraft } from '@/types/materialFlow';
import { banDocAi, dongAi, duLieu, phieu, viecGan } from './mauKhoVatTu';

const nhan = (thay: Partial<MaterialAiReading> = {}) => banDocAi({ doc_kind: 'shop_bill', delivery: 'arrived', document_total: 80_000, lines: [mon()], ...thay });
const mon = (thay: Partial<MaterialAiLine> = {}) =>
  dongAi({ text: 'bộ xả bồn rửa chén', source: 'image', material_id: 'xa-chen', quantity: 1, line_total: 80_000, ...thay });
const dung = (ai: MaterialAiReading | null, thay: Parameters<typeof phieu>[0] = {}) =>
  buildReceiptDraft(phieu({ jobs: [viecGan()], ...thay }), duLieu(), ai);

describe('AI tự nói không chắc thì không được nhập một chạm', () => {
  it('đọc rõ, không nhắc gì: vẫn nhập một chạm như cũ', () => {
    expect(dung(nhan())).toMatchObject({ sure: true, reasons: [] });
  });

  it('AI có lời nhắc: nói lại đúng lời đó', () => {
    const d = dung(nhan({ note: 'Ảnh mờ, tiền đơn lệch tiền phiếu' }));
    expect(d.sure).toBe(false);
    expect(d.reasons).toContain('AI nhắc: Ảnh mờ, tiền đơn lệch tiền phiếu');
    expect(d.suggested).toBe('receive');
  });

  it('lời nhắc toàn khoảng trắng thì bỏ qua; lời nhắc quá dài thì cắt', () => {
    expect(dung(nhan({ note: '   ' }))).toMatchObject({ sure: true, reasons: [] });
    const dai = 'ảnh chụp nghiêng nên không đọc rõ dòng thứ hai '.repeat(10).trim();
    const [chu = ''] = dung(nhan({ note: dai })).reasons.filter(cau => cau.startsWith('AI nhắc: '));
    expect(chu.startsWith(`AI nhắc: ${dai.slice(0, 120)}`)).toBe(true);
    expect(chu.length).toBeLessThanOrEqual('AI nhắc: '.length + 161);
  });

  it('AI tự chấm món này thấp thì báo, dù tên phiếu khớp hẳn một món', () => {
    const d = dung(nhan({ lines: [mon({ confidence: 0.4 })] }));
    expect(d.sure).toBe(false);
    expect(d.reasons).toContain('AI chưa chắc về món này.');
    expect(dung(nhan({ lines: [mon({ confidence: 0.75 })] })).reasons).toEqual([]);
  });

  it('tên phiếu không nói mua gì, chỉ có AI đoán món với điểm thấp: phải xem lại', () => {
    const d = dung(nhan({ lines: [mon({ text: 'hàng hoá', confidence: 0.2 })] }), { name: 'chi phí G03' });
    expect(d.lines.map(line => line.material_id)).toEqual(['xa-chen']);
    expect(d.sure).toBe(false);
    expect(d.reasons).toContain('AI chưa chắc về món này.');
  });

  it('ảnh của đơn khác thì cả lời nhắc lẫn điểm của AI đều không tính', () => {
    const khac = nhan({ document_total: 990_000, note: 'Ảnh mờ', lines: [mon({ text: 'nồi cơm', material_id: null, new_name: 'nồi cơm', line_total: 990_000, confidence: 0.1 })] });
    const { reasons } = dung(khac);
    expect(reasons).toContain('Ảnh là đơn khác nên không dùng.');
    expect(reasons.filter(cau => /AI/.test(cau))).toEqual([]);
  });
});

describe('tiền không vào kho', () => {
  const coPhi = (phi: number) => dung(nhan({ document_total: 80_000 + phi, lines: [mon(), mon({ text: 'Phí khác', kind: 'fee', material_id: null, line_total: phi })] }), { total_amount: 80_000 + phi });

  it('phần ngoài kho lớn thì phải xem lại, nêu đúng số tiền', () => {
    const d = coPhi(490_000);
    expect(d.outside_amount).toBe(490_000);
    expect(d.sure).toBe(false);
    expect(d.reasons).toContain('Có 490.000 đ không vào kho, xem lại.');
  });

  it('phí ship bình thường thì vẫn nhập một chạm', () => {
    expect(coPhi(35_000)).toMatchObject({ outside_amount: 35_000, sure: true, reasons: [] });
    expect(coPhi(50_000).reasons).toEqual([]);
  });

  it('phiếu toàn tiền công thì đã là «không phải vật tư», không báo thêm', () => {
    const d = dung(null, { name: 'công thợ sửa điện', total_amount: 490_000 });
    expect(d.suggested).toBe('skip');
    expect(d.reasons.filter(cau => /không vào kho/.test(cau))).toEqual([]);
  });
});

describe('gõ lại số lượng mua không làm nhảy phần dùng ngay', () => {
  const PLACE = (quantity: number): LineUse => ({ target: 'PLACE', quantity });
  const muoiBong = (use: LineUse | null): ReceiptDraft => {
    const d = buildReceiptDraft(phieu({ name: '10 bóng đèn', total_amount: 280_000 }), duLieu(), null);
    return { ...d, lines: d.lines.map(line => ({ ...line, use })) };
  };
  const goSo = (d: ReceiptDraft, ...cacSo: Array<number | null>) =>
    cacSo.reduce((truoc, so) => setQuantity(truoc, truoc.lines[0]?.key ?? '', so), d).lines[0];

  it.each<[string, Array<number | null>, number, number]>([
    ['xoá một chữ số rồi gõ tiếp', [1, 12], 12, 3],
    ['xoá hết rồi gõ từng chữ số', [null, 1, 12], 12, 3],
    ['gõ số nhỏ hơn phần dùng', [2], 2, 2],
    ['gõ số nhỏ hơn rồi tăng lại', [2, 20], 20, 3],
  ])('đang ghi dùng 3 trong 10, %s', (_ten, cacSo, mua, dungNgay) => {
    const dong = goSo(muoiBong(PLACE(3)), ...cacSo);
    expect([dong?.quantity, dong?.use?.quantity]).toEqual([mua, dungNgay]);
  });

  it.each<[string, Array<number | null>, number]>([
    ['xoá một chữ số rồi gõ tiếp', [1, 12], 12],
    ['xoá hết rồi gõ từng chữ số', [null, 1, 12], 12],
  ])('đang dùng hết thì vẫn là dùng hết, %s', (_ten, cacSo, mua) => {
    const dong = goSo(muoiBong(PLACE(10)), ...cacSo);
    expect([dong?.quantity, dong?.use?.quantity]).toEqual([mua, mua]);
  });

  it('ô số lượng đang trống thì phần dùng ngay là 0; đang cất kho thì vẫn cất kho', () => {
    expect(goSo(muoiBong(PLACE(10)), null)?.use?.quantity).toBe(0);
    expect(goSo(muoiBong(null), null, 12)?.use).toBeNull();
  });

  it('số người dùng muốn chỉ để màn hình nhớ, không gửi lên máy chủ', () => {
    const voucher = phieu({ name: '10 bóng đèn', total_amount: 280_000 });
    const d = muoiBong(PLACE(3));
    const sau = setQuantity(setQuantity(d, d.lines[0]?.key ?? '', 1), d.lines[0]?.key ?? '', 12);
    const gui = toReceiveInput({ voucher, draft: sau, requestId: 'yc-1', expectedPurchaseId: null });
    expect(gui.lines[0]?.use).toEqual({ target: 'PLACE', quantity: 3 });
    expect(JSON.stringify(gui)).not.toContain('use_wanted');
  });
});
