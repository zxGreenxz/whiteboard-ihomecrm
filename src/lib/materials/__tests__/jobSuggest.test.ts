import { describe, expect, it } from 'vitest';
import { daDoc } from '@/components/materials/flow/__tests__/mayChuKhoGia';
import type { FlowVoucher, ReceiptDraft } from '@/types/materialFlow';
import { suggestJobMaterials, toJobAnswerInput } from '../jobSuggest';
import { buildReceiptDraft } from '../receiptDraft';
import { banDocAi, dongAi, duLieu, phieu, quyetDinh, viec } from './mauKhoVatTu';

const job = viec({ title: 'sửa phòng', voucher_ids: ['pc-1'] });
const data = duLieu();
const suggest = (voucher: FlowVoucher) => suggestJobMaterials(job, [voucher], data);
const waiting = (draft: ReceiptDraft | null) => phieu({ review: quyetDinh({ state: 'WAITING', draft }) });
const saved = buildReceiptDraft(phieu({ name: 'mua 2 dây sen' }), data, null);

describe('phiếu chờ hàng của phòng', () => {
  it('hiện nháp chờ đúng tiền, chỉ nhập khi người dùng tích', () => {
    const voucher = waiting({ ...saved, suggested: 'waiting' });
    const suggestions = suggest(voucher);
    expect(suggestions.blocked_voucher_ids).toEqual([]);
    expect(suggestions.items).toMatchObject([{
      material_id: 'day-sen', quantity: 2, checked: false, reason: 'Phiếu PC-1 đang chờ hàng về.',
    }]);
    const args = { job, vouchers: [voucher], suggestions, requestIdFor: () => 'yc-1' };
    expect(toJobAnswerInput({ ...args, picked: [] }).receive).toEqual([]);
    const input = toJobAnswerInput({ ...args, picked: [suggestions.items[0]!] });
    expect(input.receive[0]?.lines).toMatchObject([{ material_id: 'day-sen', use: { target: 'JOB', job_id: job.id, quantity: 2 } }]);
  });

  it('dựng lại nháp lệch tiền nhưng không tích sẵn hàng chờ', () => {
    const voucher = { ...waiting(saved), total_amount: saved.lines[0]!.line_total! + 1000 };
    const result = suggest(voucher);
    expect(result.items).toMatchObject([{ material_id: 'xa-chen', checked: false }]);
    expect(result.items[0]?.reason).toContain('Phiếu PC-1 đang chờ hàng về.');
    expect(result.drafts[voucher.id]?.lines[0]?.line_total).toBe(voucher.total_amount);
  });

  it('dùng nháp đã chọn đủ món dù lúc đầu cần kiểm tra', () => {
    const result = suggest(waiting({ ...saved, suggested: 'review' }));
    expect(result.items).toMatchObject([{ material_id: 'day-sen', checked: false }]);
  });

  it('một dòng chưa rõ món thì cả phiếu chờ cần kiểm tra', () => {
    const draft = buildReceiptDraft(phieu({ name: 'mua T cầu + băng keo lụa' }), data, null);
    const lines = [draft.lines[0]!, { ...draft.lines[1]!, material_id: null, new_material: null }];
    const voucher = waiting({ ...draft, lines });
    expect(suggest(voucher)).toEqual({ blocked_voucher_ids: [voucher.id], items: [], drafts: {} });
  });
});

describe('nguồn gợi ý của dòng phiếu chi', () => {
  it('dùng bản đọc đúng phiếu, bỏ bản cũ khi thay ảnh', () => {
    const voucher = daDoc(phieu(), banDocAi({
      doc_kind: 'shopee_order', delivery: 'arrived', document_total: 80_000,
      lines: [dongAi({ source: 'image', material_id: 'xa-chen', quantity: 3, line_total: 80_000 })],
    }));
    expect(suggest(voucher).items).toMatchObject([{ material_id: 'xa-chen', quantity: 3 }]);
    expect(suggest({ ...voucher, attachments: ['anh-khac.jpg'] }).items).toMatchObject([{ material_id: 'xa-chen', quantity: 1 }]);
  });

  it('báo số lượng đang đoán và món mới ngay trên từng dòng', () => {
    expect(suggest(phieu()).items[0]?.reason).toBe('Phiếu PC-1 mua cho phòng này. Số lượng đang đoán.');
    const item = suggest(phieu({ name: 'mua đệm cao su gắn cửa' })).items[0];
    expect(item?.reason).toBe('Phiếu PC-1 mua cho phòng này. Số lượng đang đoán. Món mới, sẽ tạo trong kho.');
    expect(suggest(phieu({ name: 'mua 2 dây sen' })).items[0]?.reason).toBe('Phiếu PC-1 mua cho phòng này.');
  });
});
