import { describe, expect, it } from 'vitest';
import {
  allocateAmounts, buildReceiptDraft, defaultLineUse, draftBalance, draftFromReceipt, pickJobForVoucher, toReceiveInput,
  validateReceiptDraft,
} from '@/lib/materials/receiptDraft';
import type { FlowReceipt, FlowVoucher, MaterialAiReading, ReceiptDraft, ReceiptDraftLine } from '@/types/materialFlow';
import { banDocAi, DANH_MUC, dongAi, duLieu, phieu, quyetDinh, viecGan } from './mauKhoVatTu';

const TRUONG_CUA_DONG = ['amount_estimated', 'confidence', 'key', 'line_total', 'match', 'material_id', 'new_material', 'origin',
  'quantity', 'quantity_guessed', 'source_text', 'use'];
const tong = (draft: ReceiptDraft) => draft.lines.reduce((sum, line) => sum + (line.line_total ?? 0), 0);
const dungLuat = (draft: ReceiptDraft, voucher: FlowVoucher) => {
  // Tự cộng lấy, không nhờ draftBalance: máy chủ cũng cộng mọi dòng như vậy, lệch một đồng là từ chối.
  if (draft.lines.length) expect(tong(draft) + draft.outside_amount).toBe(voucher.total_amount);
  if (draft.lines.length) expect(draftBalance(draft, voucher.total_amount)).toBe(0);
  expect(new Set(draft.lines.map(line => line.key)).size).toBe(draft.lines.length);
  for (const line of draft.lines) {
    expect(Number.isSafeInteger(line.line_total) && (line.line_total ?? -1) >= 0).toBe(true);
    if (line.use) expect(line.use.quantity).toBeLessThanOrEqual(line.quantity ?? 0);
    expect(line.material_id !== null && line.new_material !== null).toBe(false);
  }
  expect(Number.isSafeInteger(draft.outside_amount) && draft.outside_amount >= 0).toBe(true);
  expect(draft.sure).toBe(draft.reasons.length === 0);
  if (draft.sure) {
    expect(draft.suggested).toBe('receive');
    expect(validateReceiptDraft(draft, voucher.total_amount)).toEqual([]);
  }
};
const dung = (voucher: FlowVoucher, ai: MaterialAiReading | null = null, data = duLieu()) => {
  const draft = buildReceiptDraft(voucher, data, ai);
  dungLuat(draft, voucher);
  return draft;
};
const khongGia = duLieu({ materials: DANH_MUC.map(m => ({ ...m, last_unit_price: null, avg_unit_cost: 0 })) });

describe('phiếu một món mua cho phòng', () => {
  it('nhận trọn số tiền, dùng ngay cho đúng việc; giá sát lần mua trước thì chắc chắn dù chưa có AI', () => {
    const draft = dung(phieu({ jobs: [viecGan()] }));
    expect(draft).toMatchObject({ suggested: 'receive', sure: true, reasons: [], outside_amount: 0, purchase_date: '2026-12-31' });
    expect(draft.lines).toEqual([expect.objectContaining({
      material_id: 'xa-chen', new_material: null, match: 'exact', origin: 'title', quantity: 1, quantity_guessed: true,
      line_total: 80_000, amount_estimated: false, use: { target: 'JOB', job_id: 'cv-1', quantity: 1 },
    })]);
  });

  it('chưa có giá cũ, chưa có AI: chưa chắc vì số lượng là đoán; AI cùng thấy một món thì chắc', () => {
    const voucher = phieu({ jobs: [viecGan()] });
    const may = dung(voucher, null, khongGia);
    expect(may).toMatchObject({ suggested: 'receive', sure: false });
    expect(may.reasons.join(' ')).toMatch(/số lượng/i);
    for (const quantity of [null, 1]) {
      expect(dung(voucher, banDocAi({ lines: [dongAi({ material_id: 'xa-chen', quantity })] }), khongGia).sure).toBe(true);
    }
  });

  it('tiền gấp nhiều lần giá mua gần nhất thì không bao giờ chắc chắn, kể cả khi AI đồng ý', () => {
    const voucher = phieu({ total_amount: 400_000, jobs: [viecGan()] });
    for (const ai of [null, banDocAi({ lines: [dongAi({ material_id: 'xa-chen', quantity: 1 })] })]) {
      const draft = dung(voucher, ai);
      expect(draft).toMatchObject({ suggested: 'receive', sure: false });
      expect(draft.reasons.join(' ')).toMatch(/giá/i);
    }
  });

  it('AI chọn món khác với món trùng tên: giữ món trùng tên và không chắc chắn', () => {
    const draft = dung(phieu({ jobs: [viecGan()] }), banDocAi({ lines: [dongAi({ material_id: 'xa-mat', quantity: 1 })] }));
    expect(draft.lines[0]).toMatchObject({ material_id: 'xa-chen' });
    expect(draft.sure).toBe(false);
  });

  it('mã vật tư AI trả không có trong danh mục thì bỏ qua', () => {
    const draft = dung(phieu({ name: 'silicon' }), banDocAi({ lines: [dongAi({ text: 'silicon', material_id: 'khong-co' })] }));
    expect(draft.lines[0]?.material_id).toBeNull();
  });
});

describe('món chưa có trong danh mục', () => {
  it('món lạ hẳn: điền sẵn tên món mới, vẫn nhập được nhưng không tự coi là chắc', () => {
    const draft = dung(phieu({ name: 'mua đệm cao su gắn cửa' }));
    expect(draft).toMatchObject({ suggested: 'receive', sure: false });
    expect(draft.lines[0]).toMatchObject({ material_id: null, match: 'none', new_material: { unit: 'cái', category_id: null } });
    expect(draft.lines[0]?.new_material?.name.toLowerCase()).toBe('đệm cao su gắn cửa');
  });

  it('còn mơ hồ giữa vài món có sẵn: để trống cho người chọn, không tạo món trùng', () => {
    const draft = dung(phieu({ name: 'mua vòi nước bồn rửa' }));
    expect(draft).toMatchObject({ suggested: 'review', sure: false });
    expect(draft.lines[0]).toMatchObject({ material_id: null, new_material: null });
    expect(draft.reasons.length).toBeGreaterThan(0);
  });

  it('dùng tên gọn và đơn vị AI đề nghị', () => {
    const draft = dung(phieu({ name: 'vòi bếp dài - mua vật tư nước' }), banDocAi({ lines: [dongAi({ text: 'vòi bếp dài', new_name: 'Vòi bếp dài', unit: 'bộ' })] }));
    expect(draft.lines[0]).toMatchObject({ material_id: null, new_material: { name: 'Vòi bếp dài', unit: 'bộ', category_id: null } });
    expect(draft).toMatchObject({ suggested: 'receive', sure: false });
  });

  it('AI chỉ ra món có sẵn mà máy không đoán được', () => {
    const draft = dung(phieu({ name: 'mua cụm vòi nước' }), banDocAi({ lines: [dongAi({ text: 'cụm vòi nước', material_id: 'sen-lanh' })] }));
    expect(draft.lines[0]).toMatchObject({ material_id: 'sen-lanh', new_material: null, match: 'ai' });
    expect(draft.sure).toBe(false);
  });
});

describe('ảnh chuyển khoản: món lấy theo tên phiếu', () => {
  it('AI bịa thêm món thì không thêm dòng', () => {
    const draft = dung(phieu(), banDocAi({ lines: [dongAi({ material_id: 'xa-chen' }), dongAi({ text: 'phí', new_name: 'Phí' }), dongAi({ text: 'vòi', material_id: 'rua-mat' })] }));
    expect(draft.lines.map(line => line.material_id)).toEqual(['xa-chen']);
  });

  it('nhiều món: chia theo giá mua gần nhất, tròn nghìn, tổng đúng từng đồng và ghi rõ là ước tính', () => {
    const draft = dung(phieu({ name: 'mua T Cầu + băng keo lụa', total_amount: 85_001 }));
    expect(draft.lines.map(line => line.material_id)).toEqual(['t-cau', 'bang-keo']);
    expect(draft.lines.map(line => line.line_total)).toEqual([64_001, 21_000]);
    expect(draft.lines.every(line => line.amount_estimated)).toBe(true);
    expect(draft).toMatchObject({ suggested: 'receive', sure: false });
  });

  it('một món biết giá, một món lạ: món biết giá nhận đúng giá cũ, phần còn lại cho món lạ', () => {
    const draft = dung(phieu({ name: 'mua T Cầu + kềm cắt cáp', total_amount: 100_000 }));
    expect(draft.lines.map(line => line.line_total)).toEqual([60_000, 40_000]);
    const it = dung(phieu({ name: 'mua T Cầu + kềm cắt cáp', total_amount: 50_000 }));
    expect(it.lines.every(line => (line.line_total ?? 0) > 0)).toBe(true);
  });

  it('không biết giá món nào thì chia đều', () => {
    expect(dung(phieu({ name: 'mua T Cầu + băng keo lụa', total_amount: 85_001 }), null, khongGia).lines.map(line => line.line_total)).toEqual([43_001, 42_000]);
  });

  it('tên phiếu trống: dùng món AI đọc; không có gì thì bảo người xem lại, không tự bỏ qua', () => {
    const co = dung(phieu({ name: '' }), banDocAi({ doc_kind: 'product_photo', lines: [dongAi({ text: 'Bóng đèn', source: 'image', material_id: 'bong-den', quantity: 2 })] }));
    expect(co.lines).toEqual([expect.objectContaining({ material_id: 'bong-den', quantity: 2, line_total: 80_000 })]);
    const trong = dung(phieu({ name: '' }));
    expect(trong).toMatchObject({ suggested: 'review', sure: false });
    expect(validateReceiptDraft(trong, 80_000)[0]).toMatchObject({ key: trong.lines[0]?.key, field: 'material' });
  });
});

describe('ảnh Shopee và hoá đơn cửa hàng', () => {
  const kho = phieu({ name: 'mua 5 bộ nhấn xả bồn cầu', total_amount: 300_000, building_name: 'Kho Văn Phòng Chung', building_code: null, building_is_virtual: true, room_id: null, room_name: null });
  const shopee = (thay: Partial<MaterialAiReading> = {}) => banDocAi({
    doc_kind: 'shopee_order', delivery: 'not_arrived', vendor_name: 'Cửa Hàng Một', document_total: 299_800,
    lines: [dongAi({ text: 'Bộ Nhấn Xả Bồn Cầu Hai Nút…', source: 'image', material_id: 'nhan-xa', quantity: 5, line_total: 299_800 })], ...thay,
  });

  it('chưa giao ⇒ chờ hàng về, bản nháp vẫn đủ món, số và tiền', () => {
    const draft = dung(kho, shopee());
    expect(draft).toMatchObject({ suggested: 'waiting', sure: false, vendor_name: 'Cửa Hàng Một', outside_amount: 0 });
    expect(draft.lines).toEqual([expect.objectContaining({ material_id: 'nhan-xa', quantity: 5, quantity_guessed: false, line_total: 300_000, amount_estimated: false, use: null })]);
    // Tên phiếu một món, ảnh một món: nhớ theo tên phiếu, vì lần sau nhân viên lại gõ như vậy.
    expect(draft.lines[0]?.source_text).toMatch(/nhấn xả bồn cầu/i);
  });

  it('đã bấm chờ hàng rồi mở lại: việc nên làm là nhập kho, nhưng không vào nhóm nhập hàng loạt', () => {
    const draft = dung({ ...kho, review: quyetDinh({ state: 'WAITING', expected_on: '2027-01-03' }) }, shopee());
    expect(draft).toMatchObject({ suggested: 'receive', sure: false });
  });

  it('đã giao, đủ số và tiền ⇒ chắc chắn', () => {
    expect(dung(kho, shopee({ delivery: 'arrived' }))).toMatchObject({ suggested: 'receive', sure: true });
  });

  it('nhiều món có tiền riêng: giữ đúng tiền từng dòng, không nhân thêm số lượng; phí ship để ngoài kho', () => {
    const voucher = phieu({ name: 'mua đồ nước', total_amount: 170_000 });
    const draft = dung(voucher, banDocAi({
      doc_kind: 'shop_bill', delivery: 'arrived', document_total: 170_000, lines: [
        dongAi({ text: 'T cầu', source: 'image', material_id: 't-cau', quantity: 2, line_total: 100_000 }),
        dongAi({ text: 'Băng keo lụa', source: 'image', material_id: 'bang-keo', quantity: 1, line_total: 50_000 }),
        dongAi({ text: 'Phí ship', source: 'image', kind: 'fee', quantity: 1, line_total: 20_000 }),
      ],
    }));
    expect(draft.lines.map(line => [line.material_id, line.quantity, line.line_total, line.amount_estimated])).toEqual([['t-cau', 2, 100_000, false], ['bang-keo', 1, 50_000, false]]);
    expect(draft.outside_amount).toBe(20_000);
  });

  it('ảnh có đơn khác hẳn phiếu này: bỏ ảnh, dùng tên phiếu và nói lý do', () => {
    const draft = dung(phieu(), shopee({ document_total: 512_000, lines: [dongAi({ text: 'Áo mưa người lớn', source: 'image', new_name: 'Áo mưa', quantity: 3, line_total: 512_000 })] }));
    expect(draft.lines).toEqual([expect.objectContaining({ material_id: 'xa-chen', quantity: 1, line_total: 80_000 })]);
    expect(draft.suggested).toBe('receive');
    expect(draft.sure).toBe(false);
    expect(draft.reasons.join(' ')).toMatch(/ảnh/i);
  });

  it('phí đọc nhầm lớn hơn cả phiếu thì không làm tiền món thành 0 hay âm', () => {
    const draft = dung(phieu(), banDocAi({ doc_kind: 'shop_bill', document_total: 80_000, lines: [dongAi({ source: 'image', material_id: 'xa-chen', quantity: 1, line_total: 80_000 }), dongAi({ text: 'ship', source: 'image', kind: 'fee', line_total: 400_000 })] }));
    expect(tong(draft)).toBeGreaterThan(0);
  });

  it('dòng nháp chỉ mang các trường của hợp đồng, không giấu cờ riêng để tính tiền kiểu khác', () => {
    const ai = banDocAi({ doc_kind: 'shop_bill', delivery: 'arrived', lines: [dongAi({ source: 'image', material_id: 'xa-chen', quantity: 1, line_total: 80_000 })] });
    for (const line of [...dung(phieu()).lines, ...dung(phieu(), ai).lines]) expect(Object.keys(line).sort()).toEqual(TRUONG_CUA_DONG);
  });

  it('một đơn có cả tài sản lẫn vật tư: vật tư thành dòng, tiền tài sản vào phần ngoài kho, không tính hai lần', () => {
    const ai = banDocAi({ doc_kind: 'shop_bill', delivery: 'arrived', document_total: 1_580_000, lines: [
      dongAi({ text: 'Tủ quần áo', source: 'image', kind: 'asset', new_name: 'Tủ quần áo', quantity: 1, line_total: 1_500_000 }),
      dongAi({ text: 'Bộ xả bồn rửa chén', source: 'image', material_id: 'xa-chen', quantity: 1, line_total: 80_000 })] });
    const draft = dung(phieu({ name: 'mua tủ quần áo + bộ xả bồn rửa chén', total_amount: 1_580_000 }), ai);
    expect(draft.lines.map(line => [line.material_id, line.line_total])).toEqual([['xa-chen', 80_000]]);
    expect(draft).toMatchObject({ outside_amount: 1_500_000, suggested: 'receive' });
  });

  it('món đã có trong danh mục vật tư thì luôn là vật tư, kể cả khi AI gọi nó là tài sản', () => {
    const ai = banDocAi({ lines: [dongAi({ text: 'bộ xả bồn rửa chén', kind: 'asset', material_id: 'xa-chen', quantity: 1 })] });
    const draft = dung(phieu({ jobs: [viecGan()] }), ai);
    expect(draft).toMatchObject({ suggested: 'receive', outside_amount: 0 });
    expect(draft.lines[0]).toMatchObject({ material_id: 'xa-chen', line_total: 80_000 });
  });

  it('toàn tài sản ⇒ gợi ý «Không phải vật tư», nhưng vẫn còn dòng để ai muốn thì nhập', () => {
    const draft = dung(phieu({ name: 'mua máy giặt 417MN', building_code: '417MN', room_id: null, room_name: null, total_amount: 5_000_000 }), banDocAi({ lines: [dongAi({ text: 'máy giặt', kind: 'asset', new_name: 'Máy giặt' })] }));
    expect(draft).toMatchObject({ suggested: 'skip', sure: false });
    expect(draft.lines).toHaveLength(1);
    expect(draft.lines[0]).toMatchObject({ line_total: 5_000_000 });
  });
});

describe('chọn việc và nơi dùng', () => {
  const ten = (voucher: FlowVoucher, ...texts: string[]) => pickJobForVoucher(voucher, texts)?.id ?? null;

  it('cùng phòng, cùng hợp tên thì việc gần ngày hơn thắng; cùng ngày là gần nhất', () => {
    const jobs = [viecGan({ id: 'xa', near_on: '2026-12-28' }), viecGan({ id: 'gan', near_on: '2026-12-31' })];
    expect(ten(phieu({ jobs }), 'bộ xả bồn rửa chén')).toBe('gan');
    expect(ten(phieu({ jobs: [...jobs].reverse() }), 'bộ xả bồn rửa chén')).toBe('gan');
  });

  it('chữ trong tên việc thắng ngày gần', () => {
    const jobs = [viecGan({ id: 'cung-ngay', title: 'sửa khiêng tủ lạnh lên tầng' }), viecGan({ id: 'dung-mon', near_on: '2026-12-26' })];
    expect(ten(phieu({ jobs }), 'bộ xả bồn rửa chén')).toBe('dung-mon');
  });

  it('cùng phòng mà không hợp tên: chỉ nhận khi là việc duy nhất và cùng ngày, và phiếu đó không được coi là chắc', () => {
    const khac = (thay = {}) => viecGan({ title: 'sửa máy lạnh không lạnh', ...thay });
    expect(ten(phieu({ jobs: [khac()] }), 'bộ xả bồn rửa chén')).toBe('cv-1');
    expect(dung(phieu({ jobs: [khac()] })).sure).toBe(false);
    expect(ten(phieu({ jobs: [khac({ near_on: '2026-12-28' })] }), 'bộ xả bồn rửa chén')).toBeNull();
    expect(ten(phieu({ jobs: [khac(), khac({ id: 'cv-2', title: 'sửa tủ bếp hư bản lề' })] }), 'bộ xả bồn rửa chén')).toBeNull();
  });

  it('khác phòng thì phải hợp tên món; chữ chung chung như toilet, sửa, nước không tính; so theo từng từ', () => {
    const toa = (title: string) => phieu({ room_id: null, room_name: null, name: 'x', jobs: [viecGan({ title, same_room: false, room_id: 'p9', room_name: 'L09' })] });
    expect(ten(toa('sửa bóng đèn toilet'), 'vòi xịt toilet')).toBeNull();
    expect(ten(toa('sửa bồn cầu bị chảy nước'), 'ống cấp nước')).toBeNull();
    expect(ten(toa('sửa sensor cửa'), 'sen')).toBeNull();
    expect(ten(toa('sửa thay bóng đèn khu giặt'), 'bóng đèn')).toBe('cv-1');
  });

  it('tên phiếu nhắc đúng phòng của việc thì coi như cùng phòng', () => {
    const jobs = [viecGan({ id: 'khac', same_room: false, room_id: 'p9', room_name: 'L09', title: 'sửa lắp thêm ổ điện' }), viecGan({ id: 'dung', same_room: false, room_id: 'p5', room_name: 'L05', title: 'sửa lắp thêm ổ điện', near_on: '2026-12-29' })];
    const voucher = phieu({ name: 'mua ổ điện L05-12AB', room_id: null, room_name: null, jobs });
    expect(ten(voucher, 'ổ điện')).toBe('dung');
    expect(dung(voucher).lines[0]?.use).toEqual({ target: 'JOB', job_id: 'dung', quantity: 1 });
  });

  it('phiếu ghi rõ phòng thì không gán cho việc của phòng khác, dù tên việc hợp', () => {
    const voucher = phieu({ jobs: [viecGan({ id: 'phong-khac', same_room: false, room_id: 'p9', room_name: 'L09' })] });
    expect(ten(voucher, 'bộ xả bồn rửa chén')).toBeNull();
    expect(dung(voucher).lines[0]?.use).toEqual({ target: 'PLACE', quantity: 1 });
  });

  it('phiếu chỉ có toà: trùng một chữ lẻ chưa đủ để gán việc', () => {
    const jobs = [viecGan({ title: 'sửa cụm dây sen', same_room: false, room_id: 'p9', room_name: 'L09' })];
    expect(ten(phieu({ room_id: null, room_name: null, name: 'x', jobs }), 'dây cấp nước máy giặt')).toBeNull();
    expect(ten(phieu({ room_id: null, room_name: null, name: 'x', jobs }), 'dây sen')).toBe('cv-1');
  });

  it('hai món của hai việc khác nhau trong phòng thì mỗi món về đúng việc của nó', () => {
    const draft = dung(phieu({ name: 'mua bộ xả bồn rửa mặt + bóng đèn', jobs: [viecGan({ id: 'cv-bon', title: 'sửa hư bộ xả bồn rửa mặt' }), viecGan({ id: 'cv-den', title: 'sửa bóng đèn' })] }));
    expect(draft.lines.map(line => line.use)).toEqual([{ target: 'JOB', job_id: 'cv-bon', quantity: 1 }, { target: 'JOB', job_id: 'cv-den', quantity: 1 }]);
  });

  it('nơi dùng mặc định', () => {
    expect(defaultLineUse(phieu({ building_is_virtual: true, room_id: null }), 5, viecGan())).toBeNull();
    expect(defaultLineUse(phieu(), 3, viecGan())).toEqual({ target: 'JOB', job_id: 'cv-1', quantity: 3 });
    expect(defaultLineUse(phieu(), 3, null)).toEqual({ target: 'PLACE', quantity: 3 });
    expect(defaultLineUse(phieu({ room_id: null, room_name: null }), 1, null)).toEqual({ target: 'PLACE', quantity: 1 });
    expect(defaultLineUse(phieu({ room_id: null, room_name: null }), 3, null)).toBeNull();
    expect(defaultLineUse(phieu({ building_id: null, room_id: null, room_name: null }), 1, null)).toBeNull();
  });
});

describe('chia tiền, kiểm lỗi, gửi máy chủ', () => {
  it('chia tiền luôn đủ tổng', () => {
    expect(allocateAmounts(10, [null, null, null])).toEqual([4, 3, 3]);
    expect(allocateAmounts(100, [0, 0])).toEqual([50, 50]);
    expect(allocateAmounts(100, [2, 1])).toEqual([67, 33]);
    expect(allocateAmounts(0, [2, 1])).toEqual([0, 0]);
    expect(allocateAmounts(50, [])).toEqual([]);
    for (let total = 1; total < 4000; total += 37) for (const weights of [[1, 2, 3], [7, 0, 11, 13], [0.1, 0.2, 0.7], [1e9, 1, 1]]) {
      const parts = allocateAmounts(total, weights);
      expect(parts.reduce((a, b) => a + b, 0)).toBe(total);
      expect(parts.every(part => Number.isSafeInteger(part) && part >= 0)).toBe(true);
    }
  });

  const dong = (thay: Partial<ReceiptDraftLine> = {}): ReceiptDraftLine => ({ key: 'd1', source_text: ' bộ xả ', origin: 'manual', material_id: 'xa-chen', new_material: null, match: 'manual', confidence: 1, quantity: 1, quantity_guessed: false, line_total: 80_000, amount_estimated: false, use: null, ...thay });
  const nhap = (thay: Partial<ReceiptDraft> = {}): ReceiptDraft => ({ lines: [dong()], outside_amount: 0, vendor_name: ' ', purchase_date: '2026-12-31', notes: '', suggested: 'receive', sure: false, reasons: ['x'], ...thay });

  it('số lệch = tiền phiếu − tiền món − tiền ngoài kho', () => {
    expect(draftBalance(nhap(), 100_000)).toBe(20_000);
    expect(draftBalance(nhap({ outside_amount: 30_000 }), 100_000)).toBe(-10_000);
    expect(draftBalance(nhap({ outside_amount: 20_000 }), 100_000)).toBe(0);
  });

  it('bắt từng lỗi chặn lưu, gắn đúng dòng và đúng ô', () => {
    const loi = (draft: ReceiptDraft, total = 80_000) => validateReceiptDraft(draft, total).map(problem => [problem.key, problem.field]);
    expect(loi(nhap())).toEqual([]);
    expect(loi(nhap({ lines: [] }))[0]).toEqual([null, 'lines']);
    expect(loi(nhap({ lines: [dong({ material_id: null })] }))).toEqual([['d1', 'material']]);
    expect(loi(nhap({ lines: [dong({ material_id: null, new_material: { name: ' a ', unit: 'cái', category_id: null } })] }))).toEqual([['d1', 'material']]);
    for (const quantity of [null, 0, -1, Number.NaN, 1.234]) expect(loi(nhap({ lines: [dong({ quantity })] })), String(quantity)).toEqual([['d1', 'quantity']]);
    expect(loi(nhap({ lines: [dong({ quantity: 2.5 })] }))).toEqual([]);
    expect(loi(nhap({ lines: [dong({ use: { target: 'PLACE', quantity: 2 } })] }))).toEqual([['d1', 'use']]);
    expect(loi(nhap({ lines: [dong({ line_total: null })] }))[0]).toEqual(['d1', 'amount']);
    expect(loi(nhap({ purchase_date: '2026-02-30' }))).toEqual([[null, 'date']]);
    expect(loi(nhap(), 90_000)).toEqual([[null, 'total']]);
    expect(validateReceiptDraft(nhap(), 90_000)[0]?.message).toContain('10.000');
  });

  it('gửi máy chủ: gọn chữ, đúng số tiền đang hiện, còn lỗi thì ném câu lỗi đầu tiên', () => {
    const voucher = phieu();
    const input = toReceiveInput({ voucher, draft: nhap({ lines: [dong({ use: { target: 'PLACE', quantity: 1 } })] }), requestId: 'yc-1', expectedPurchaseId: 'pn-1' });
    expect(input).toEqual({
      request_id: 'yc-1', voucher_id: 'pc-1', expected_total: 80_000, expected_purchase_id: 'pn-1', purchase_date: '2026-12-31', vendor_name: null, notes: null, outside_amount: 0,
      lines: [{ material_id: 'xa-chen', new_material: null, quantity: 1, line_total: 80_000, source_text: 'bộ xả', use: { target: 'PLACE', quantity: 1 } }],
    });
    const moi = toReceiveInput({ voucher, draft: nhap({ lines: [dong({ material_id: null, source_text: '', new_material: { name: '  Đầu nối ', unit: ' cái ', category_id: null } })] }), requestId: 'yc-2', expectedPurchaseId: null });
    expect(moi.lines[0]).toMatchObject({ material_id: null, source_text: null, new_material: { name: 'Đầu nối', unit: 'cái', category_id: null } });
    expect(() => toReceiveInput({ voucher, draft: nhap({ outside_amount: 5 }), requestId: 'yc-3', expectedPurchaseId: null })).toThrow(/5/);
  });

  const phieuNhap = (thay: Partial<FlowReceipt> = {}): FlowReceipt => ({
    purchase_id: 'pn-1', code: 'PN-1', purchase_date: '2026-12-29', vendor_name: 'Cửa Hàng Một', notes: 'ghi chú', outside_amount: 20_000, voucher_total: 100_000, created_by_name: null, created_at: '2026-12-29T03:00:00Z',
    lines: [
      { id: 'l1', material_id: 't-cau', material_name: 'T cầu', unit: 'cái', quantity: 1, unit_price: 60_000, line_total: 60_000, source_text: 'T Cầu', used_quantity: 1, used_added: 0, used_job_id: 'cv-1', used_job_title: 'sửa T cầu', used_at_place: false },
      { id: 'l2', material_id: 'bang-keo', material_name: 'băng keo lụa', unit: 'cuộn', quantity: 2, unit_price: 10_000, line_total: 20_000, source_text: null, used_quantity: 0, used_added: 0, used_job_id: null, used_job_title: null, used_at_place: false },
    ], ...thay,
  });

  it('mở lại phiếu đã nhập: giữ ngày nhập, món, tiền và nơi dùng đang ghi', () => {
    const voucher = phieu({ total_amount: 100_000 });
    const draft = draftFromReceipt(voucher, phieuNhap());
    expect(draft).toMatchObject({ purchase_date: '2026-12-29', vendor_name: 'Cửa Hàng Một', notes: 'ghi chú', outside_amount: 20_000, suggested: 'receive' });
    expect(draft.lines.map(line => [line.origin, line.material_id, line.quantity, line.line_total, line.use])).toEqual([
      ['saved', 't-cau', 1, 60_000, { target: 'JOB', job_id: 'cv-1', quantity: 1 }], ['saved', 'bang-keo', 2, 20_000, null],
    ]);
    expect(validateReceiptDraft(draft, 100_000)).toEqual([]);
  });

  it('phiếu chi đổi tiền sau khi nhập: chia lại theo tỉ lệ để khớp tiền mới và bảo người xem lại', () => {
    const draft = draftFromReceipt(phieu({ total_amount: 140_000, issue: 'AMOUNT_CHANGED' }), phieuNhap());
    expect(draft.outside_amount).toBe(20_000);
    expect(draft.lines.map(line => line.line_total)).toEqual([90_000, 30_000]);
    expect(draft.sure).toBe(false);
    expect(draft.reasons.join(' ')).toMatch(/tiền/i);
    const giam = draftFromReceipt(phieu({ total_amount: 15_000, issue: 'AMOUNT_CHANGED' }), phieuNhap());
    expect(draftBalance(giam, 15_000)).toBe(0);
    expect(giam.lines.every(line => (line.line_total ?? -1) >= 0)).toBe(true);
  });

  it('trộn đủ kiểu tên phiếu, tiền và bản đọc AI: không ném lỗi, không lệch đồng nào', () => {
    const tens = ['mua T Cầu + băng keo lụa', 'mua 5 bộ nhấn xả bồn cầu', 'silicon', 'mua hai bóng đèn và 3 cuộn băng keo lụa', '', 'mua vòi xịt + sen'];
    const ais: Array<MaterialAiReading | null> = [null, banDocAi(), banDocAi({ doc_kind: 'none' }),
      banDocAi({ doc_kind: 'shopee_order', delivery: 'not_arrived', lines: [dongAi({ source: 'image', quantity: 0.5, line_total: 7 }), dongAi({ source: 'image', kind: 'service', line_total: 3 })] }),
      banDocAi({ doc_kind: 'shop_bill', lines: [dongAi({ source: 'image', material_id: 't-cau', quantity: null, line_total: null }), dongAi({ source: 'image', text: 'băng keo', material_id: 'bang-keo', quantity: 3, line_total: 0 })] }),
      banDocAi({ doc_kind: 'product_photo', lines: [dongAi({ source: 'image', kind: 'asset' })] })];
    for (const name of tens) for (const total_amount of [0, 1, 7, 85_000, 1_234_567]) for (const ai of ais) for (const building_is_virtual of [true, false]) {
      dung(phieu({ name, total_amount, building_is_virtual, jobs: building_is_virtual ? [] : [viecGan()] }), ai);
    }
  });
});
