// Nghiệm thu phần tính của «Vật tư đã dùng»: đổi món, phiếu chờ hàng, bản đọc AI cũ, chống ghi đè người khác.
import { describe, expect, it } from 'vitest';
import { materialAiKey } from '@/lib/materials/aiRead';
import { suggestJobMaterials, toJobAnswerInput, type JobSuggestions } from '@/lib/materials/jobSuggest';
import { buildReceiptDraft } from '@/lib/materials/receiptDraft';
import type { FlowJob, FlowVoucher } from '@/types/materialFlow';
import { banDocAi, dongAi, duLieu, phieu, quyetDinh, viec } from './mauKhoVatTu';

type Chon = { key: string; material_id: string | null; quantity: number };
const goiY = (job: FlowJob, vouchers: FlowVoucher[] = []) => suggestJobMaterials(job, vouchers, duLieu());
const mon = (s: JobSuggestions, id: string) => {
  const thay = s.items.find(item => item.material_id === id || item.name === id);
  if (!thay) throw new Error(`không có gợi ý ${id}: ${s.items.map(item => item.name).join(', ')}`);
  return thay;
};
const chon = (s: JobSuggestions, id: string, thay: Partial<Chon> = {}): Chon => {
  const { key, material_id, quantity } = mon(s, id);
  return { key, material_id, quantity, ...thay };
};
const gui = (job: FlowJob, vouchers: FlowVoucher[], s: JobSuggestions, picked: Chon[]) =>
  toJobAnswerInput({ job, vouchers, suggestions: s, picked, requestIdFor: id => `yc-${id}` });
const xep = (lines: ReadonlyArray<{ material_id: string; quantity: number }>) =>
  [...lines].sort((a, b) => a.material_id.localeCompare(b.material_id));

describe('«Đổi món» rồi lưu', () => {
  it('dòng gợi ý từ kho: máy chủ nhận món mới, món cũ không còn', () => {
    const job = viec({ title: 'thay bóng đèn' });
    const s = goiY(job);
    expect(gui(job, [], s, [chon(s, 'bong-den', { material_id: 'ban-nguyet', quantity: 2 })]).lines).toEqual([{ material_id: 'ban-nguyet', quantity: 2 }]);
  });

  it('dòng của phiếu chi: phiếu nhập và việc cùng ghi món mới, tiền và số lượng của dòng giữ nguyên', () => {
    const job = viec({ voucher_ids: ['pc-1'] });
    const s = goiY(job, [phieu()]);
    const input = gui(job, [phieu()], s, [chon(s, 'xa-chen', { material_id: 'xa-mat' })]);
    expect(input.lines).toEqual([{ material_id: 'xa-mat', quantity: 1 }]);
    expect(input.receive).toHaveLength(1);
    expect(input.receive[0]?.lines).toEqual([expect.objectContaining({
      material_id: 'xa-mat', new_material: null, quantity: 1, line_total: 80_000, use: { target: 'JOB', job_id: 'cv-1', quantity: 1 },
    })]);
  });

  it('phiếu chi có món mới chưa có trong kho, đổi sang món có sẵn thì không tạo món mới nữa', () => {
    const p = phieu({ name: 'mua đệm cao su gắn cửa' });
    const job = viec({ title: 'sửa cửa toilet kêu', voucher_ids: ['pc-1'] });
    const s = goiY(job, [p]);
    const dong = s.items.find(item => item.source === 'voucher');
    if (!dong) throw new Error('phiếu chi phải có một dòng');
    const input = gui(job, [p], s, [{ key: dong.key, material_id: 'bang-keo', quantity: 1 }]);
    expect(input.lines).toEqual([{ material_id: 'bang-keo', quantity: 1 }]);
    expect(input.receive[0]?.lines[0]).toMatchObject({ material_id: 'bang-keo', new_material: null });
  });

  it('phiếu hai món, đổi một món và bỏ tích món kia: món bỏ tích vẫn nhập kho đúng tên, cất kho', () => {
    const p = phieu({ name: 'mua T Cầu + băng keo lụa' });
    const job = viec({ title: 'sửa T cầu rỉ nước', voucher_ids: ['pc-1'] });
    const s = goiY(job, [p]);
    const input = gui(job, [p], s, [chon(s, 't-cau', { material_id: 'ong-cap' })]);
    expect(input.lines).toEqual([{ material_id: 'ong-cap', quantity: 1 }]);
    const dong = input.receive[0]?.lines ?? [];
    expect(dong.map(line => [line.material_id, line.use?.quantity ?? 0]).sort()).toEqual([['bang-keo', 0], ['ong-cap', 1]]);
    expect(dong.reduce((sum, line) => sum + line.line_total, 0)).toBe(80_000);
  });

  it('hai dòng phiếu chi cùng về một món: việc được cả hai phần, mỗi phiếu nhập đúng phần của nó', () => {
    const p1 = phieu();
    const p2 = phieu({ id: 'pc-2', code: 'PC-2', name: 'mua bóng đèn', total_amount: 28_000 });
    const job = viec({ voucher_ids: ['pc-1', 'pc-2'] });
    const s = goiY(job, [p1, p2]);
    const input = gui(job, [p1, p2], s, [chon(s, 'xa-chen'), chon(s, 'bong-den', { material_id: 'xa-chen' })]);
    expect(input.lines).toEqual([{ material_id: 'xa-chen', quantity: 2 }]);
    expect(input.receive.map(r => [r.voucher_id, r.lines.map(line => line.material_id)])).toEqual([['pc-1', ['xa-chen']], ['pc-2', ['xa-chen']]]);
  });

  it('dùng ít hơn số mua: phiếu nhập đủ số mua, việc trừ đúng số dùng', () => {
    const p = phieu({ name: 'mua 5 bóng đèn', total_amount: 140_000 });
    const job = viec({ title: 'thay bóng đèn', voucher_ids: ['pc-1'] });
    const s = goiY(job, [p]);
    const input = gui(job, [p], s, [chon(s, 'bong-den', { material_id: 'ban-nguyet', quantity: 2 })]);
    expect(input.lines).toEqual([{ material_id: 'ban-nguyet', quantity: 2 }]);
    expect(input.receive[0]?.lines[0]).toMatchObject({ material_id: 'ban-nguyet', quantity: 5, use: { quantity: 2 } });
  });
});

describe('vật tư đang ghi mà màn hình thấy', () => {
  it('gửi kèm để máy chủ từ chối khi người khác vừa ghi: việc chưa ghi gì là danh sách rỗng', () => {
    const job = viec({ title: 'thay bóng đèn' });
    const s = goiY(job);
    expect(gui(job, [], s, [chon(s, 'bong-den')]).expected_used).toEqual([]);
  });

  it('việc đã ghi: gửi đúng mã món và số lượng, không kèm gì khác', () => {
    const job = viec({ title: 'thay bóng đèn', used: [
      { material_id: 'day-sen', material_name: 'dây sen', unit: 'cái', quantity: 1.5, manual_quantity: 1 },
      { material_id: 't-cau', material_name: 'T cầu', unit: 'cái', quantity: 2 },
    ] });
    const input = gui(job, [], goiY(job), [{ key: 'extra:ong-cap', material_id: 'ong-cap', quantity: 1 }]);
    expect(input.expected_used).toEqual([{ material_id: 'day-sen', quantity: 1.5 }, { material_id: 't-cau', quantity: 2 }]);
    expect(xep(input.lines)).toEqual([{ material_id: 'day-sen', quantity: 1.5 }, { material_id: 'ong-cap', quantity: 1 }, { material_id: 't-cau', quantity: 2 }]);
  });
});

describe('phiếu chi đang chờ hàng về', () => {
  const cho = (thay: Partial<FlowVoucher> = {}, review: Parameters<typeof quyetDinh>[0] = {}) =>
    phieu({ review: quyetDinh({ state: 'WAITING', expected_on: '2027-01-08', ...review }), ...thay });

  it('hiện món nhưng không tích sẵn, nói rõ vì sao; không bị coi là phiếu cần kiểm', () => {
    const s = goiY(viec({ voucher_ids: ['pc-1'] }), [cho()]);
    const dong = mon(s, 'xa-chen');
    expect([dong.source, dong.checked]).toEqual(['voucher', false]);
    expect(dong.reason).toMatch(/^Phiếu PC-1 đang chờ hàng về\./);
    expect(s.blocked_voucher_ids).toEqual([]);
    expect(s.items.filter(item => item.checked)).toEqual([]);
  });

  it('tích vào rồi lưu thì vừa nhập kho vừa ghi cho việc, theo đúng bản nháp đã lưu lúc để chờ', () => {
    const nhap = buildReceiptDraft(phieu({ name: 'mua 3 bóng đèn' }), duLieu(), null);
    const p = cho({ name: 'mua đồ điện' }, { draft: { ...nhap, suggested: 'waiting' } });
    const job = viec({ voucher_ids: ['pc-1'] });
    const s = goiY(job, [p]);
    expect(s.blocked_voucher_ids).toEqual([]);
    const input = gui(job, [p], s, [chon(s, 'bong-den')]);
    expect(input.lines).toEqual([{ material_id: 'bong-den', quantity: 3 }]);
    expect(input.receive[0]?.lines[0]).toMatchObject({ material_id: 'bong-den', quantity: 3, line_total: 80_000 });
  });

  it('bản nháp lệch tiền phiếu thì dựng lại từ phiếu, không dùng bản cũ', () => {
    const cu = buildReceiptDraft(phieu({ name: 'mua 3 bóng đèn', total_amount: 60_000 }), duLieu(), null);
    const s = goiY(viec({ voucher_ids: ['pc-1'] }), [cho({}, { draft: cu })]);
    expect(s.items.filter(item => item.source === 'voucher').map(item => item.material_id)).toEqual(['xa-chen']);
  });

  it('bản nháp còn dòng chưa rõ món thì vẫn phải mở phiếu ra kiểm', () => {
    const s = goiY(viec({ voucher_ids: ['pc-1'] }), [cho({ name: 'mua vòi nước bồn rửa' })]);
    expect(s.blocked_voucher_ids).toEqual(['pc-1']);
    expect(s.items.filter(item => item.source === 'voucher')).toEqual([]);
  });
});

describe('bản đọc của AI', () => {
  const doc = banDocAi({ doc_kind: 'shop_bill', document_total: 80_000, lines: [
    dongAi({ text: 'bộ xả bồn rửa chén', source: 'image', material_id: 'xa-chen', quantity: 4, line_total: 80_000 }),
  ] });

  it('chỉ dùng khi còn đúng nội dung phiếu; phiếu đổi tên, đổi tiền, đổi ảnh thì bỏ', () => {
    const goc = phieu();
    const dung = { ...goc, review: quyetDinh({ ai: doc, ai_key: materialAiKey(goc) }) };
    expect(mon(goiY(viec({ voucher_ids: ['pc-1'] }), [dung]), 'xa-chen').quantity).toBe(4);
    for (const doi of [{ name: 'mua bộ xả bồn rửa chén' }, { total_amount: 81_000 }, { attachments: ['anh-2.jpg'] }]) {
      expect(mon(goiY(viec({ voucher_ids: ['pc-1'] }), [{ ...dung, ...doi }]), 'xa-chen').quantity).toBe(1);
    }
  });
});

describe('câu nói vì sao có món này', () => {
  const cau = (p: FlowVoucher) => goiY(viec({ voucher_ids: [p.id] }), [p]).items.filter(item => item.source === 'voucher').map(item => item.reason);
  it('đủ rõ thì chỉ nói từ phiếu nào', () => {
    expect(cau(phieu({ name: 'mua 2 bóng đèn', total_amount: 56_000 }))).toEqual(['Phiếu PC-1 mua cho phòng này.']);
  });
  it('số lượng máy tự đoán thì nói ra', () => {
    expect(cau(phieu({ name: 'mua bóng đèn', total_amount: 280_000 }))).toEqual(['Phiếu PC-1 mua cho phòng này. Số lượng đang đoán.']);
  });
  it('món sẽ được tạo mới trong kho thì nói ra', () => {
    const [chu] = cau(phieu({ name: 'mua đệm cao su gắn cửa' }));
    expect(chu).toMatch(/^Phiếu PC-1 mua cho phòng này\./);
    expect(chu).toMatch(/Món mới, sẽ tạo trong kho\.$/);
  });
});
