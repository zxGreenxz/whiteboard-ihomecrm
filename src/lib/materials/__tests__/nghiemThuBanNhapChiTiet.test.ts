import { describe, expect, it } from 'vitest';
import { buildReceiptDraft, draftBalance, validateReceiptDraft } from '@/lib/materials/receiptDraft';
import type { FlowVoucher, MaterialAiReading, MaterialDocKind, ReceiptDraft } from '@/types/materialFlow';
import { banDocAi, DANH_MUC, dongAi, duLieu, phieu, viecGan } from './mauKhoVatTu';

const khongGia = duLieu({ materials: DANH_MUC.map(m => ({ ...m, last_unit_price: null, avg_unit_cost: 0 })) });
const dung = (voucher: FlowVoucher, ai: MaterialAiReading | null = null, data = duLieu()): ReceiptDraft => {
  const draft = buildReceiptDraft(voucher, data, ai);
  if (draft.lines.length) expect(draftBalance(draft, voucher.total_amount)).toBe(0);
  expect(draft.sure).toBe(draft.reasons.length === 0);
  // Mỗi lý do nói rõ người xem phải nhìn vào đâu, không nói chuyện bên trong máy.
  for (const reason of draft.reasons) {
    expect(reason).toMatch(/món|việc|giá|số lượng|ảnh|tiền|hàng/i);
    expect(reason).not.toMatch(/phân bổ|bản nháp|dòng được|độ tin|Cần kiểm tra món, giá/i);
    expect(reason.length).toBeLessThanOrEqual(90);
  }
  return draft;
};
const lyDo = (draft: ReceiptDraft) => draft.reasons.join(' | ');
const khoChung = (thay: Partial<FlowVoucher> = {}) => phieu({ building_name: 'Kho Văn Phòng Chung', building_code: null, building_is_virtual: true, room_id: null, room_name: null, ...thay });

describe('tiền của phiếu một món', () => {
  it('phiếu một món: tiền món là tiền phiếu, không bao giờ là ước tính, giá lạ hay chưa có giá cũng vậy', () => {
    for (const [voucher, data] of [[phieu(), khongGia], [phieu({ total_amount: 400_000 }), duLieu()], [phieu({ name: 'mua đệm cao su gắn cửa' }), duLieu()]] as const) {
      const draft = dung(voucher, null, data);
      expect(draft.lines).toEqual([expect.objectContaining({ line_total: voucher.total_amount, amount_estimated: false })]);
    }
  });

  it('giá một cái ngoài khoảng một nửa tới gấp đôi lần mua trước thì hỏi lại giá, trong khoảng thì thôi', () => {
    const voucher = (total_amount: number) => phieu({ name: 'mua 2 bộ xả bồn rửa chén G03-12AB', total_amount, jobs: [viecGan()] });
    for (const total of [70_000, 340_000]) expect(lyDo(dung(voucher(total)))).toMatch(/giá/i);
    for (const total of [90_000, 162_000, 300_000]) expect(dung(voucher(total))).toMatchObject({ sure: true });
  });

  it('kho chung: trùng tên, số lượng ghi rõ, giá quen thì chắc chắn và cất kho', () => {
    const draft = dung(khoChung({ name: 'mua 5 bộ nhấn xả bồn cầu', total_amount: 305_000 }));
    expect(draft).toMatchObject({ suggested: 'receive', sure: true });
    expect(draft.lines[0]).toMatchObject({ quantity: 5, quantity_guessed: false, use: null });
  });
});

describe('số lượng', () => {
  it('tên phiếu ghi 5 thì là 5, AI để trống hay đọc khác cũng không đổi', () => {
    for (const quantity of [null, 1]) {
      const draft = dung(khoChung({ name: 'mua 5 bộ nhấn xả bồn cầu', total_amount: 305_000 }), banDocAi({ lines: [dongAi({ text: 'bộ nhấn xả bồn cầu', material_id: 'nhan-xa', quantity })] }));
      expect(draft.lines[0]).toMatchObject({ quantity: 5, quantity_guessed: false });
    }
  });

  it('tên phiếu không ghi số, AI đọc được thì lấy của AI; cả hai không ghi thì là 1 và nói là đoán', () => {
    const doc = (quantity: number | null) => dung(khoChung({ name: 'mua bộ nhấn xả bồn cầu', total_amount: 305_000 }), banDocAi({ lines: [dongAi({ text: 'nhấn xả', material_id: 'nhan-xa', quantity })] }));
    expect(doc(5).lines[0]).toMatchObject({ quantity: 5, quantity_guessed: false });
    expect(doc(null).lines[0]).toMatchObject({ quantity: 1, quantity_guessed: true });
    expect(doc(null).sure).toBe(false);
  });

  it('ảnh đơn hàng ghi số khác tên phiếu thì theo ảnh', () => {
    const draft = dung(khoChung({ name: 'mua bóng đèn', total_amount: 84_000 }), banDocAi({ doc_kind: 'shopee_order', delivery: 'arrived', document_total: 84_000,
      lines: [dongAi({ text: 'Bóng Đèn LED 40W Siêu Sáng', source: 'image', material_id: 'bong-den', quantity: 3, line_total: 84_000 })] }));
    expect(draft.lines).toEqual([expect.objectContaining({ material_id: 'bong-den', quantity: 3, quantity_guessed: false, line_total: 84_000 })]);
    expect(draft.lines[0]?.source_text.toLowerCase()).toBe('bóng đèn');
    expect(draft.sure).toBe(true);
  });
});

describe('chọn món: tên đã học, trùng tên, AI, gần giống, món mới', () => {
  const xit = (material_id: string | null, thay = {}) => banDocAi({ lines: [dongAi({ text: 'vòi xịt', material_id, quantity: 1, ...thay })] });

  it('máy chỉ đoán gần giống mà AI chọn món khác thì theo AI, và để người xem lại món', () => {
    const voucher = phieu({ name: 'mua vòi xịt', total_amount: 41_000 });
    expect(dung(voucher).lines[0]).toMatchObject({ material_id: 'bo-xit', match: 'fuzzy' });
    const draft = dung(voucher, xit('dau-xit'));
    expect(draft.lines[0]).toMatchObject({ material_id: 'dau-xit', new_material: null, match: 'ai' });
    expect(draft.sure).toBe(false);
    expect(lyDo(draft)).toMatch(/món/i);
  });

  it('tên đã học thắng cả AI', () => {
    const data = duLieu({ aliases: [{ alias_norm: 'voi xit', material_id: 'dau-xit', hits: 2 }] });
    expect(dung(phieu({ name: 'mua vòi xịt', total_amount: 41_000 }), xit('bo-xit'), data).lines[0]).toMatchObject({ material_id: 'dau-xit', match: 'alias' });
  });

  it('mọi loại ảnh không phải đơn hàng đều được góp ý món cho tên phiếu', () => {
    for (const doc_kind of ['bank_transfer', 'product_photo', 'other', 'none'] as MaterialDocKind[]) {
      const draft = dung(phieu({ name: 'mua phụ kiện chậu', total_amount: 81_000 }), banDocAi({ doc_kind, lines: [dongAi({ text: 'phụ kiện chậu', material_id: 'xa-chen', quantity: 1 })] }));
      expect(draft.lines).toEqual([expect.objectContaining({ material_id: 'xa-chen', match: 'ai', line_total: 81_000 })]);
    }
  });

  it('món đã có mà AI đề nghị tên mới thì không tạo món mới', () => {
    expect(dung(phieu(), banDocAi({ lines: [dongAi({ new_name: 'Bộ xả chậu rửa' })] })).lines[0]).toMatchObject({ material_id: 'xa-chen', new_material: null });
  });
});

describe('phiếu chỉ ghi chung chung', () => {
  it('không bịa món tên «vật tư điện», không cho máy học tên chung; để người chọn món', () => {
    for (const name of ['mua vật tư điện', 'mua đồ điện nước nhà 12AB', 'mua vật tư', 'vật tư nước']) {
      const draft = dung(phieu({ name }));
      expect(draft).toMatchObject({ suggested: 'review', sure: false });
      expect(draft.lines.every(line => line.source_text === '' && !line.new_material && !line.material_id)).toBe(true);
      expect(lyDo(draft)).toMatch(/món/i);
    }
  });

  it('phiếu ghi chung mà ảnh đơn hàng có món thì lấy món và chữ trên ảnh', () => {
    const draft = dung(phieu({ name: 'mua vật tư điện', total_amount: 84_000 }), banDocAi({ doc_kind: 'shop_bill', delivery: 'arrived', document_total: 84_000,
      lines: [dongAi({ text: 'Bóng đèn', source: 'image', material_id: 'bong-den', quantity: 3, line_total: 84_000 })] }));
    expect(draft.lines).toEqual([expect.objectContaining({ material_id: 'bong-den', source_text: 'Bóng đèn', origin: 'image' })]);
  });
});

describe('tên phiếu là người, cửa hàng hay tiền công', () => {
  it('tên người, cửa hàng: không thành món, kể cả khi có ảnh chuyển khoản mà AI không đọc ra món', () => {
    for (const name of ['NGUYEN VAN AN', 'TRAN THI BINH', 'HOÀNG MINH CHÂU', 'cty TNHH Điện Nước Một Hai', 'Cửa hàng điện nước 43', 'siêu thị điện máy Một', 'Shop Đồ Nhà Tắm', 'Gia Dụng Official Store']) {
      for (const ai of [null, banDocAi(), banDocAi({ lines: [dongAi({ text: name })] })]) {
        const draft = dung(phieu({ name }), ai);
        expect(draft, name).toMatchObject({ suggested: 'review', sure: false });
        expect(draft.lines.filter(line => line.new_material || line.material_id), name).toEqual([]);
        expect(lyDo(draft), name).toMatch(/món/i);
      }
    }
  });

  it('chữ in hoa hay chữ «shopee» không làm món thành tên người, tên cửa hàng', () => {
    for (const [name, id] of [['BÓNG ĐÈN', 'bong-den'], ['ĐÈN BÁN NGUYỆT 60CM', 'ban-nguyet'], ['T CẦU', 't-cau'], ['mua shopee băng keo lụa', 'bang-keo'], ['mua hàng shopee bóng đèn', 'bong-den']] as const) {
      expect(dung(khoChung({ name })).lines.map(line => line.material_id), name).toEqual([id]);
    }
    expect(dung(khoChung({ name: 'MÁY KHOAN CẦM TAY' })).lines[0]?.new_material?.name.toLowerCase()).toBe('máy khoan cầm tay');
  });

  it('tên phiếu là cửa hàng nhưng có ảnh đơn hàng đúng tiền thì lấy món trên ảnh', () => {
    const draft = dung(khoChung({ name: 'cty TNHH Điện Nước Một Hai', total_amount: 84_000 }), banDocAi({ doc_kind: 'shop_bill', delivery: 'arrived', vendor_name: 'Điện Nước Một Hai', document_total: 84_000,
      lines: [dongAi({ text: 'Bóng đèn', source: 'image', material_id: 'bong-den', quantity: 3, line_total: 84_000 })] }));
    expect(draft).toMatchObject({ suggested: 'receive', vendor_name: 'Điện Nước Một Hai' });
    expect(draft.lines).toEqual([expect.objectContaining({ material_id: 'bong-den', quantity: 3, line_total: 84_000 })]);
  });

  it('tiền công, phí ship, cà phê: gợi ý «Không phải vật tư»; AI thấy chỉ có tiền công cũng vậy', () => {
    for (const name of ['tiền công thợ sửa ống nước', 'phí ship tủ lạnh', 'tiền cf cho thợ', 'công thợ lắp máy lạnh', 'tiền vận chuyển máy giặt']) expect(dung(phieu({ name })).suggested, name).toBe('skip');
    const draft = dung(phieu({ name: 'thông nghẹt bồn cầu phòng G03' }), banDocAi({ lines: [dongAi({ text: 'thông nghẹt bồn cầu', kind: 'service', quantity: 1 })] }));
    expect(draft).toMatchObject({ suggested: 'skip', sure: false });
    expect(lyDo(draft)).toMatch(/tiền công|không phải/i);
  });
});

describe('ảnh có thuộc phiếu này không', () => {
  const don = (thay: Partial<MaterialAiReading> = {}) => banDocAi({ doc_kind: 'shopee_order', delivery: 'arrived', vendor_name: 'Cửa Hàng Một',
    lines: [dongAi({ text: 'Bộ siphon chậu inox', source: 'image', material_id: 'xa-chen', quantity: 1, line_total: 80_000 })], ...thay });

  it('không đọc được tổng đơn thì cộng các dòng để so với tiền phiếu', () => {
    const draft = dung(khoChung({ name: 'mua đồ thay', total_amount: 80_000 }), don({ document_total: null }));
    expect(draft).toMatchObject({ suggested: 'receive', vendor_name: 'Cửa Hàng Một' });
    expect(draft.lines).toEqual([expect.objectContaining({ material_id: 'xa-chen', line_total: 80_000 })]);
  });

  it('ảnh của đơn khác thì không lấy gì của ảnh, kể cả tên cửa hàng và chuyện chưa giao', () => {
    const draft = dung(phieu(), don({ delivery: 'not_arrived', document_total: 512_000, lines: [dongAi({ text: 'Áo mưa', source: 'image', new_name: 'Áo mưa', quantity: 3, line_total: 512_000 })] }));
    expect(draft).toMatchObject({ suggested: 'receive', vendor_name: null });
    expect(lyDo(draft)).toMatch(/ảnh/i);
  });

  it('tên phiếu có hai món mà ảnh chỉ có một: giữ cả hai, món kia nhận phần tiền còn lại', () => {
    const draft = dung(khoChung({ name: 'mua bộ xả bồn rửa chén + băng keo lụa', total_amount: 100_000 }), don({ document_total: 80_000 }));
    expect(draft.lines.map(line => [line.material_id, line.line_total])).toEqual([['xa-chen', 80_000], ['bang-keo', 20_000]]);
  });

  it('AI chỉ đọc được tiền của một trong hai món: món đó giữ đúng tiền, món kia nhận phần còn lại', () => {
    const draft = dung(khoChung({ name: 'mua T cầu + băng keo lụa', total_amount: 100_000 }), banDocAi({ lines: [dongAi({ text: 'T cầu', material_id: 't-cau', quantity: 1, line_total: 75_000 }), dongAi({ text: 'băng keo lụa', material_id: 'bang-keo', quantity: 1 })] }));
    expect(draft.lines.map(line => line.line_total)).toEqual([75_000, 25_000]);
  });
});

describe('ghi chú và lý do', () => {
  it('ghi chú phiếu nhập là ghi chú của phiếu chi, không phải lời AI', () => {
    const ai = banDocAi({ note: 'Ảnh là biên lai chuyển khoản, không thấy tên món.', lines: [dongAi({ material_id: 'xa-chen', quantity: 1 })] });
    expect(dung(phieu({ jobs: [viecGan()] }), ai).notes).toBeNull();
    expect(dung(phieu({ notes: 'lấy ở tiệm gần nhà', jobs: [viecGan()] }), ai).notes).toBe('lấy ở tiệm gần nhà');
  });

  it('mỗi chỗ chưa chắc có đúng lý do của nó', () => {
    expect(lyDo(dung(phieu({ name: 'mua đệm cao su gắn cửa' })))).toMatch(/món mới|chưa có trong kho/i);
    expect(lyDo(dung(phieu({ name: 'mua vòi nước bồn rửa' })))).toMatch(/món/i);
    expect(lyDo(dung(phieu(), null, khongGia))).toMatch(/số lượng/i);
    expect(lyDo(dung(phieu({ name: 'mua T cầu + băng keo lụa' })))).toMatch(/tiền/i);
    expect(lyDo(dung(phieu({ jobs: [viecGan({ title: 'sửa máy lạnh không lạnh' })] })))).toMatch(/việc/i);
    const hai = [viecGan({ id: 'a', title: 'sửa máy lạnh' })];
    expect(lyDo(dung(phieu({ jobs: hai }), banDocAi({ lines: [dongAi({ material_id: 'xa-chen', quantity: 1 })] })))).toMatch(/việc/i);
  });

  it('phiếu chắc chắn thì qua được phép kiểm trước khi lưu', () => {
    const draft = dung(phieu({ jobs: [viecGan()] }));
    expect(draft.sure).toBe(true);
    expect(validateReceiptDraft(draft, 80_000)).toEqual([]);
  });
});
