// Bài nghiệm thu tầng gọi máy chủ: đúng hàm, đúng tham số, và nói đúng chuyện khi hỏng.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  answerJobMaterials, decideMaterialFlow, fetchMaterialFlowInbox, fetchMaterialMatchData, receiveVoucher, saveMaterialAi,
  saveMaterialFlowSettings, unreceiveVoucher,
} from '@/lib/materials/flowApi';
import type { FlowJob, JobAnswerInput, MaterialFlowInbox, ReceiveVoucherInput, ReceiveVoucherResult } from '@/types/materialFlow';
import { banDocAi, duLieu, phieu, viecGan } from './mauKhoVatTu';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('@/integrations/supabase/client', () => ({ supabase: { rpc } }));

const NHAP: ReceiveVoucherInput = {
  request_id: 'yc-1', voucher_id: 'pc-1', expected_total: 80_000, expected_purchase_id: null, purchase_date: '2026-12-31',
  vendor_name: null, notes: null, outside_amount: 0,
  lines: [{ material_id: 'day-sen', new_material: null, quantity: 2, line_total: 80_000, source_text: 'dây sen', use: null }],
};
const DA_NHAP: ReceiveVoucherResult = {
  voucher_id: 'pc-1', purchase_id: 'pn-1', purchase_code: 'MP-1', replayed: false, replaced: false, line_count: 1, used: [], created_materials: [],
};
const TRA_LOI: JobAnswerInput = { job_id: 'cv-1', lines: [{ material_id: 'day-sen', quantity: 1 }], receive: [] };
const CAI_DAT = { organization_id: 'cty', start_date: '2026-12-31', voucher_type_ids: ['l1'], job_type_ids: ['l2'] };
const DANH_SACH: MaterialFlowInbox = {
  settings: { ...CAI_DAT, is_default: true }, counts: { voucher_new: 0, voucher_waiting: 0, voucher_issue: 0, jobs: 0 }, vouchers: [], jobs: [],
};
const tra = (data: unknown) => rpc.mockResolvedValueOnce({ data, error: null });
const loi = (error: unknown) => rpc.mockResolvedValueOnce({ data: null, error });
const cauLoi = async (chay: () => Promise<unknown>): Promise<string> => {
  try {
    await chay();
  } catch (error) {
    expect(error).toBeInstanceOf(Error);
    return (error as Error).message;
  }
  throw new Error('Đáng lẽ phải báo lỗi.');
};
const GHI: Array<[string, () => Promise<unknown>]> = [
  ['nhập kho', () => receiveVoucher(NHAP)],
  ['gỡ nhập kho', () => unreceiveVoucher('pc-1', 'pn-1')],
  ['trả lời việc', () => answerJobMaterials(TRA_LOI)],
  ['quyết định', () => decideMaterialFlow({ organization_id: 'cty', kind: 'VOUCHER', ids: ['pc-1'], state: 'SKIP' } as never)],
  ['lưu cài đặt', () => saveMaterialFlowSettings(CAI_DAT)],
];

beforeEach(() => rpc.mockReset());

describe('gọi đúng hàm, đúng tham số', () => {
  it('đọc danh sách và danh mục', async () => {
    tra(DANH_SACH);
    await expect(fetchMaterialFlowInbox('cty', { voucherIds: ['pc-1'] })).resolves.toEqual(DANH_SACH);
    expect(rpc).toHaveBeenLastCalledWith('material_flow_inbox_v1', expect.objectContaining({ p_organization_id: 'cty', p_voucher_ids: ['pc-1'], p_job_ids: null }));
    tra(DANH_SACH);
    await fetchMaterialFlowInbox('cty', { limit: 0 });
    expect(rpc).toHaveBeenLastCalledWith('material_flow_inbox_v1', { p_organization_id: 'cty', p_voucher_ids: null, p_job_ids: null, p_limit: 0 });
    tra(duLieu());
    await expect(fetchMaterialMatchData('cty')).resolves.toEqual(duLieu());
    expect(rpc).toHaveBeenLastCalledWith('material_match_data_v1', { p_organization_id: 'cty' });
  });

  it('ghi: gửi nguyên nội dung', async () => {
    tra(DA_NHAP);
    await expect(receiveVoucher(NHAP)).resolves.toEqual(DA_NHAP);
    expect(rpc).toHaveBeenLastCalledWith('material_receive_voucher_v1', { p: NHAP });
    tra({ job_id: 'cv-1', usage_id: 'px-1', lines: [], received: [] });
    await answerJobMaterials(TRA_LOI);
    expect(rpc).toHaveBeenLastCalledWith('material_job_answer_v1', { p: TRA_LOI });
    tra({ voucher_id: 'pc-1', purchase_id: 'pn-1', usage_removed: 1 });
    await unreceiveVoucher('pc-1', 'pn-1');
    expect(rpc).toHaveBeenLastCalledWith('material_unreceive_voucher_v1', { p_voucher_id: 'pc-1', p_purchase_id: 'pn-1' });
    tra({ saved: true });
    await saveMaterialAi({ voucherId: 'pc-1', aiKey: 'k', reading: banDocAi(), model: 'm' });
    expect(rpc).toHaveBeenLastCalledWith('material_ai_save_v1', { p_voucher_id: 'pc-1', p_ai_key: 'k', p_ai: banDocAi(), p_model: 'm' });
    tra({ ...CAI_DAT, is_default: false });
    await saveMaterialFlowSettings(CAI_DAT);
    expect(rpc).toHaveBeenLastCalledWith('material_flow_settings_save_v1', {
      p_organization_id: 'cty', p_start_date: '2026-12-31', p_voucher_type_ids: ['l1'], p_job_type_ids: ['l2'],
    });
  });
});

describe('kiểm khuôn câu trả lời của máy chủ', () => {
  const VIEC: FlowJob = {
    id: 'cv-1', code: 'CV-1', title: 'sửa vòi', status: 'COMPLETED', completed_at: null, type_id: null, type_name: null, eligible: true,
    building_id: null, building_name: null, room_id: null, room_name: null, assignee_name: null, review: null, used: [], voucher_ids: [], place_used: [],
  };
  const day: MaterialFlowInbox = { ...DANH_SACH, vouchers: [phieu({ jobs: [viecGan()] })], jobs: [VIEC] };

  it('danh sách đủ khuôn, máy chủ thêm trường mới: vẫn đọc được', async () => {
    tra({ ...day, truong_moi: 1, vouchers: [{ ...day.vouchers[0], truong_moi: 'x' }] });
    const doc = await fetchMaterialFlowInbox('cty');
    expect(doc.vouchers[0]).toMatchObject({ id: day.vouchers[0]!.id, jobs: day.vouchers[0]!.jobs });
    expect(doc.jobs[0]).toMatchObject(VIEC);
  });

  it('gỡ nhập kho trả lại số lẻ (1,5 mét dây) là thành công', async () => {
    tra({ voucher_id: 'pc-1', purchase_id: 'pn-1', usage_removed: 1.5 });
    await expect(unreceiveVoucher('pc-1', 'pn-1')).resolves.toMatchObject({ usage_removed: 1.5 });
  });

  const thieu = <T extends object>(goc: T, truong: keyof T): Partial<T> => {
    const con: Partial<T> = { ...goc };
    delete con[truong];
    return con;
  };
  const LECH: Array<[string, unknown]> = [
    ['phiếu thiếu danh sách việc', { ...day, vouchers: [thieu(day.vouchers[0]!, 'jobs')] }],
    ['tiền phiếu là chữ', { ...day, vouchers: [{ ...day.vouchers[0], total_amount: '80000' }] }],
    ['phiếu thiếu ảnh', { ...day, vouchers: [thieu(day.vouchers[0]!, 'attachments')] }],
    ['việc thiếu vật tư đã ghi', { ...day, jobs: [thieu(VIEC, 'used')] }],
    ['việc thiếu tên', { ...day, jobs: [thieu(VIEC, 'title')] }],
    ['thiếu số đếm', { ...day, counts: { voucher_new: 1 } }],
  ];

  it.each(LECH)('trả lời lệch khuôn ở bên trong (%s): «Không tải được», không để màn hình vỡ', async (_ten, data) => {
    tra(data);
    expect(await cauLoi(() => fetchMaterialFlowInbox('cty'))).toMatch(/^Không tải được/);
  });

  it('danh mục có món thiếu tên, lịch sử việc thiếu món: cũng vậy', async () => {
    tra({ ...duLieu(), materials: [thieu(duLieu().materials[0]!, 'name')] });
    expect(await cauLoi(() => fetchMaterialMatchData('cty'))).toMatch(/^Không tải được/);
    tra({ ...duLieu(), job_history: [{ title: 'x', type_id: null, used_on: '2026-12-31' }] });
    expect(await cauLoi(() => fetchMaterialMatchData('cty'))).toMatch(/^Không tải được/);
  });

  it('biên nhận nhập kho thiếu mã phiếu, biên nhận việc có dòng hỏng: «Chưa rõ kết quả»', async () => {
    tra(thieu(DA_NHAP, 'purchase_code'));
    expect(await cauLoi(() => receiveVoucher(NHAP))).toMatch(/^Chưa rõ kết quả/);
    tra({ job_id: 'cv-1', usage_id: 'px-1', lines: [{ material_id: 'day-sen' }], received: [] });
    expect(await cauLoi(() => answerJobMaterials(TRA_LOI))).toMatch(/^Chưa rõ kết quả/);
  });
});

describe('máy chủ từ chối: giữ nguyên câu tiếng Việt, không nói «chưa rõ»', () => {
  const CAU = 'Phiếu chi vừa đổi số tiền 1.502.000 đ. Tải lại rồi nhập.';

  it.each(['42501', 'P0001', 'PT409', 'P0002', '22023', '23514', '40001', '55000'])('mã %s', async code => {
    for (const [ten, chay] of GHI) {
      loi({ code, message: CAU, details: null, hint: null });
      expect(await cauLoi(chay), ten).toBe(CAU);
    }
    loi({ code, message: CAU });
    expect(await cauLoi(() => fetchMaterialFlowInbox('cty'))).toBe(CAU);
  });

  it.each([
    ['23505', 'duplicate key value violates unique constraint "uq_material_purchases_voucher"'],
    ['23503', 'insert or update on table "material_usage_items" violates foreign key constraint "x"'],
    ['22P02', 'invalid input syntax for type uuid: "abc"'],
    ['42501', 'permission denied for table material_purchases'],
    ['PGRST202', 'Could not find the function public.material_receive_voucher_v1(p) in the schema cache'],
    ['42883', 'operator does not exist: uuid = text'],
  ])('câu tiếng Anh mã %s đổi thành câu tiếng Việt dễ hiểu', async (code, message) => {
    loi({ code, message });
    const cau = await cauLoi(() => receiveVoucher(NHAP));
    expect(cau).toMatch(/[À-ỹ]/);
    expect(cau).not.toMatch(/constraint|syntax|uuid|permission|function|operator|schema|uq_|_v1/i);
    expect(cau).not.toMatch(/chưa rõ kết quả/i);
  });
});

describe('rớt mạng', () => {
  const HONG: Array<[string, () => void]> = [
    ['mất mạng khi gửi', () => loi({ message: 'TypeError: Failed to fetch', details: '', hint: '', code: '' })],
    ['iPhone mất mạng', () => loi({ message: 'TypeError: Load failed', details: '', hint: '', code: '' })],
    ['cổng máy chủ quá hạn', () => loi({ message: '<html><body>504 Gateway Time-out</body></html>' })],
    ['câu lệnh quá hạn', () => loi({ code: '57014', message: 'canceling statement due to statement timeout' })],
    ['thư viện ném lỗi', () => rpc.mockRejectedValueOnce(new TypeError('Failed to fetch'))],
    ['trả lời sai khuôn', () => tra({ la: 'gì đó' })],
  ];

  it.each(HONG)('ghi, %s: «Chưa rõ kết quả», bấm lại không ghi hai lần', async (_ten, dat) => {
    for (const [ten, chay] of GHI) {
      dat();
      const cau = await cauLoi(chay);
      expect(cau, ten).toMatch(/^Chưa rõ kết quả/);
      expect(cau, ten).toMatch(/bấm lại/i);
    }
  });

  it.each(HONG)('đọc, %s: «Không tải được», không doạ người dùng là chưa rõ kết quả', async (_ten, dat) => {
    for (const chay of [() => fetchMaterialFlowInbox('cty'), () => fetchMaterialMatchData('cty')]) {
      dat();
      const cau = await cauLoi(chay);
      expect(cau).toMatch(/^Không tải được/);
      expect(cau).not.toMatch(/fetch|html|statement/i);
    }
  });
});
