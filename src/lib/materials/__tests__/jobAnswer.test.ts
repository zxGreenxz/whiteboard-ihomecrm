import { beforeEach, describe, expect, it, vi } from 'vitest';
import { datLaiMayChu, flowApiGia, mayChu } from '@/components/materials/flow/__tests__/mayChuKhoGia';
import { suggestJobMaterials, toJobAnswerInput } from '../jobSuggest';
import { defaultLineUse } from '../voucherJob';
import { duLieu, phieu, viec } from './mauKhoVatTu';

const voucher = phieu({ name: 'mua T cầu + băng keo lụa' });
const job = viec({ voucher_ids: [voucher.id] });
const vouchers = [voucher];
const suggestions = suggestJobMaterials(job, vouchers, duLieu());
const items = suggestions.items.filter(item => item.source === 'voucher');
const args = { job, vouchers, suggestions, requestIdFor: (id: string) => `yc-${id}` };

describe('lưu lựa chọn của người làm', () => {
  beforeEach(datLaiMayChu);

  it('đổi món từ kho thì ghi mã người dùng chọn', () => {
    const task = viec({ title: 'thay bóng đèn' });
    const stock = suggestJobMaterials(task, [], duLieu());
    const lamp = stock.items.find(item => item.material_id === 'bong-den')!;
    const picked = [{ key: lamp.key, material_id: 'ban-nguyet', quantity: 2 }];
    const input = toJobAnswerInput({ ...args, job: task, vouchers: [], suggestions: stock, picked });
    expect(input.lines).toEqual([{ material_id: 'ban-nguyet', quantity: 2 }]);
    expect(input.receive).toEqual([]);
  });

  it('nhập và dùng cùng món đã đổi, cất dòng bỏ tích', async () => {
    mayChu.phieu = structuredClone(vouchers);
    mayChu.viec = [structuredClone(job)];
    const picked = [{ key: items[0]!.key, material_id: 'day-sen', quantity: 2 }];
    const input = toJobAnswerInput({ ...args, picked });
    const result = await flowApiGia.answerJobMaterials(input);
    expect(result.received[0]?.used).toMatchObject([{ material_id: 'day-sen', job_id: job.id, quantity: 2 }]);
    expect(mayChu.viec[0]?.used).toMatchObject([{ material_id: 'day-sen', quantity: 2 }]);
    expect(mayChu.phieu[0]?.receipt?.lines).toMatchObject([
      { material_id: 'day-sen', used_quantity: 2 },
      { material_id: 'bang-keo', used_quantity: 0 },
    ]);
    expect(suggestions.drafts[voucher.id]?.lines[0]?.material_id).toBe('t-cau');
  });

  it('đổi món mới sang món có sẵn thì không tạo thêm vật tư', () => {
    const pending = phieu({ name: 'mua đệm cao su gắn cửa' });
    const proposed = suggestJobMaterials(job, [pending], duLieu());
    const line = proposed.items.find(item => item.source === 'voucher')!;
    expect(line.material_id).toBeNull();
    const picked = [{ key: line.key, material_id: 'bang-keo', quantity: 0.5 }];
    const input = toJobAnswerInput({ ...args, suggestions: proposed, vouchers: [pending], picked });
    expect(input.receive[0]?.lines).toMatchObject([{ material_id: 'bang-keo', new_material: null, use: { quantity: 0.5 } }]);
    expect(input.lines).toEqual([{ material_id: 'bang-keo', quantity: 0.5 }]);
  });

  it('gửi đúng vật tư trước khi sửa, kể cả khi chưa ghi', () => {
    const picked = [{ key: 'stock:day-sen', material_id: 'day-sen', quantity: 2 }];
    const used = [{ material_id: 'day-sen', material_name: 'Dây sen', unit: 'cái', quantity: 1.5, manual_quantity: 1 }];
    const input = toJobAnswerInput({ ...args, job: viec({ used }), picked });
    expect(input.expected_used).toEqual([{ material_id: 'day-sen', quantity: 1.5 }]);
    expect(input.lines).toEqual([{ material_id: 'day-sen', quantity: 3.5 }]);
    expect(toJobAnswerInput({ ...args, picked }).expected_used).toEqual([]);
  });
});

describe('vật tư của việc', () => {
  it('hai món cùng phiếu chỉ xin mã và nhập một lần, lấy phần thiếu từ kho', () => {
    const requestIdFor = vi.fn(args.requestIdFor);
    const picked = items.map((item, index) => ({ ...item, quantity: index === 0 ? 3 : 0.5 }));
    const input = toJobAnswerInput({ ...args, picked, requestIdFor });
    expect(requestIdFor).toHaveBeenCalledExactlyOnceWith(voucher.id);
    expect(input.lines).toEqual([{ material_id: 't-cau', quantity: 3 }, { material_id: 'bang-keo', quantity: 0.5 }]);
    expect(input.receive).toMatchObject([{
      request_id: 'yc-pc-1', voucher_id: voucher.id,
      lines: [
        { material_id: 't-cau', use: { target: 'JOB', job_id: job.id, quantity: 1 } },
        { material_id: 'bang-keo', use: { target: 'JOB', job_id: job.id, quantity: 0.5 } },
      ],
    }]);
  });

  it('cộng 0,1 và 0,2 của cùng dòng ra đúng 0,3 ở cả phiếu nhập và việc', () => {
    const picked = [0.1, 0.2].map(quantity => ({ ...items[0]!, quantity }));
    const input = toJobAnswerInput({ ...args, picked });
    expect(input.lines).toEqual([{ material_id: 't-cau', quantity: 0.3 }]);
    expect(input.receive[0]?.lines.map(line => line.use?.quantity ?? null)).toEqual([0.3, null]);
  });

  it('cộng số lấy trong kho với số đã ghi không sinh phần lẻ thừa', () => {
    const used = [{ material_id: 't-cau', material_name: 'T cầu', unit: 'cái', quantity: 0.1 }];
    const picked = [{ key: 'stock:t-cau', material_id: 't-cau', quantity: 0.2 }];
    const input = toJobAnswerInput({ ...args, job: viec({ used }), picked });
    expect(input.lines).toEqual([{ material_id: 't-cau', quantity: 0.3 }]);
    expect(input.receive).toEqual([]);
  });

  it.each([0, -1, NaN, Infinity, 0.001])('không gửi số lượng chọn sai (%s)', quantity => {
    expect(() => toJobAnswerInput({ ...args, picked: [{ ...items[0]!, quantity }] })).toThrow(/số lượng/i);
  });

  it('uses one item at the voucher place when no room is set', () => {
    const voucherWithoutRoom = phieu({ room_id: null });
    expect(defaultLineUse(voucherWithoutRoom, 1, null)).toEqual({ target: 'PLACE', quantity: 1 });
    expect(defaultLineUse(voucherWithoutRoom, 2, null)).toBeNull();
  });
});
