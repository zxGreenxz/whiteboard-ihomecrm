import { describe, expect, it } from 'vitest';
import { suggestJobMaterials, toJobAnswerInput, type JobSuggestions } from '@/lib/materials/jobSuggest';
import { buildReceiptDraft } from '@/lib/materials/receiptDraft';
import type { FlowJob, FlowVoucher, MaterialMatchData } from '@/types/materialFlow';
import { duLieu, phieu, quyetDinh, viec, viecCu } from './mauKhoVatTu';

const goiY = (job: FlowJob, vouchers: FlowVoucher[] = [], data: MaterialMatchData = duLieu()) => suggestJobMaterials(job, vouchers, data);
const tich = (s: JobSuggestions) => s.items.filter(item => item.checked).map(item => item.material_id ?? item.name);
const chonHet = (s: JobSuggestions) => s.items.filter(item => item.checked).map(({ key, material_id, quantity }) => ({ key, material_id, quantity }));
const gui = (job: FlowJob, vouchers: FlowVoucher[], suggestions: JobSuggestions, picked = chonHet(suggestions)) => {
  const daXin: string[] = [];
  const input = toJobAnswerInput({ job, vouchers, suggestions, picked, requestIdFor: id => { daXin.push(id); return `yc-${id}`; } });
  expect(daXin.sort()).toEqual(input.receive.map(r => r.voucher_id).sort());
  return input;
};

describe('phiếu chi chưa nhập của phòng', () => {
  it('phiếu đang chờ hàng về được đề nghị nhưng để người dùng tự tích; lưu là nhập kho và dùng cho việc trong cùng lượt', () => {
    const cho = phieu({ review: quyetDinh({ state: 'WAITING', expected_on: '2027-01-02' }) });
    const job = viec({ voucher_ids: ['pc-1'] });
    const s = goiY(job, [cho]);
    expect(s.blocked_voucher_ids).toEqual([]);
    expect(s.items.filter(item => item.source === 'voucher')).toEqual([expect.objectContaining({
      material_id: 'xa-chen', quantity: 1, checked: false, voucher_id: 'pc-1', voucher_code: 'PC-1', unit: 'cái',
    })]);
    expect(s.drafts['pc-1']?.lines[0]?.use).toEqual({ target: 'JOB', job_id: 'cv-1', quantity: 1 });
    const input = gui(job, [cho], s, s.items.filter(item => item.source === 'voucher').map(({ key, material_id, quantity }) => ({ key, material_id, quantity })));
    expect(input.job_id).toBe('cv-1');
    expect(input.lines).toEqual([{ material_id: 'xa-chen', quantity: 1 }]);
    expect(input.receive).toEqual([expect.objectContaining({
      request_id: 'yc-pc-1', voucher_id: 'pc-1', expected_total: 80_000, expected_purchase_id: null,
      lines: [expect.objectContaining({ material_id: 'xa-chen', quantity: 1, line_total: 80_000, use: { target: 'JOB', job_id: 'cv-1', quantity: 1 } })],
    })]);
  });

  it('dùng đúng bản nháp người dùng đã sửa lúc bấm «Hàng chưa về»', () => {
    const goc = phieu({ name: 'mua đồ nước', total_amount: 182_000 });
    const nhap = buildReceiptDraft(phieu({ total_amount: 182_000, name: 'mua 2 vòi nước bồn rửa mặt' }), duLieu(), null);
    const s = goiY(viec({ voucher_ids: ['pc-1'] }), [{ ...goc, review: quyetDinh({ state: 'WAITING', draft: nhap }) }]);
    expect(s.items.filter(item => item.source === 'voucher').map(item => [item.material_id, item.quantity])).toEqual([['rua-mat', 2]]);
  });

  it('chỉ lấy phiếu máy chủ đã gắn với việc này', () => {
    const s = goiY(viec({ voucher_ids: ['pc-1'] }), [phieu({ name: 'mua T cầu' }), phieu({ id: 'pc-2', code: 'PC-2', name: 'mua bóng đèn' })]);
    expect(s.items.filter(item => item.source === 'voucher').map(item => item.voucher_id)).toEqual(['pc-1']);
    expect(Object.keys(s.drafts)).toEqual(['pc-1']);
  });

  it('phiếu còn mơ hồ: báo phải mở ra xem, không đưa dòng nào để tích', () => {
    const s = goiY(viec({ voucher_ids: ['pc-1'] }), [phieu({ name: 'mua vòi nước bồn rửa' })]);
    expect(s.blocked_voucher_ids).toEqual(['pc-1']);
    expect(s.items.filter(item => item.source === 'voucher')).toEqual([]);
    expect(s.drafts).toEqual({});
  });

  it('món mới chưa có trong danh mục vẫn đề nghị được; máy chủ tự gộp nên không nằm trong lines', () => {
    const job = viec({ title: 'sửa cửa toilet kêu', voucher_ids: ['pc-1'] });
    const s = goiY(job, [phieu({ name: 'mua đệm cao su gắn cửa' })]);
    const dong = s.items.find(item => item.source === 'voucher');
    expect(dong).toMatchObject({ material_id: null, on_hand: null, checked: true });
    const input = gui(job, [phieu({ name: 'mua đệm cao su gắn cửa' })], s, dong ? [{ key: dong.key, material_id: null, quantity: 1 }] : []);
    expect(input.lines).toEqual([]);
    expect(input.receive[0]?.lines[0]).toMatchObject({ material_id: null, use: { target: 'JOB', job_id: 'cv-1', quantity: 1 } });
    expect(input.receive[0]?.lines[0]?.new_material?.name.toLowerCase()).toBe('đệm cao su gắn cửa');
  });

  it('hai phiếu cùng một món: hai dòng riêng, cộng đủ, nhập cả hai', () => {
    const hai = [phieu(), phieu({ id: 'pc-2', code: 'PC-2' })];
    const job = viec({ voucher_ids: ['pc-1', 'pc-2'] });
    const s = goiY(job, hai);
    expect(s.items.filter(item => item.source === 'voucher')).toHaveLength(2);
    expect(new Set(s.items.map(item => item.key)).size).toBe(s.items.length);
    const input = gui(job, hai, s);
    expect(input.lines).toEqual([{ material_id: 'xa-chen', quantity: 2 }]);
    expect(input.receive.map(r => r.voucher_id).sort()).toEqual(['pc-1', 'pc-2']);
  });

  it('phiếu nhiều món: bỏ tích món nào thì món đó cất kho; bỏ tích hết thì phiếu không bị nhập', () => {
    const haiMon = phieu({ name: 'mua T Cầu + băng keo lụa', total_amount: 80_000 });
    const job = viec({ title: 'sửa T cầu rỉ nước', voucher_ids: ['pc-1'] });
    const s = goiY(job, [haiMon]);
    const cau = s.items.find(item => item.material_id === 't-cau');
    const input = gui(job, [haiMon], s, cau ? [{ key: cau.key, material_id: cau.material_id, quantity: 1 }] : []);
    expect(input.receive[0]?.lines.map(line => [line.material_id, line.use?.target ?? null])).toEqual([['t-cau', 'JOB'], ['bang-keo', null]]);
    expect(input.lines).toEqual([{ material_id: 't-cau', quantity: 1 }]);
    expect(gui(job, [haiMon], s, []).receive).toEqual([]);
  });

  it('cần nhiều hơn số vừa mua: phần dư lấy từ kho', () => {
    const job = viec({ voucher_ids: ['pc-1'] });
    const s = goiY(job, [phieu()]);
    const dong = s.items.find(item => item.source === 'voucher');
    const input = gui(job, [phieu()], s, dong ? [{ key: dong.key, material_id: 'xa-chen', quantity: 3 }] : []);
    expect(input.lines).toEqual([{ material_id: 'xa-chen', quantity: 3 }]);
    expect(input.receive[0]?.lines[0]).toMatchObject({ quantity: 1, use: { target: 'JOB', job_id: 'cv-1', quantity: 1 } });
  });

  it('việc đã ghi tay món đó: chỉ thành số lớn hơn, không cộng hai lần', () => {
    const job = viec({ voucher_ids: ['pc-1'], used: [{ material_id: 'xa-chen', material_name: 'bộ xả bồn rửa chén', unit: 'cái', quantity: 1 }, { material_id: 'bang-keo', material_name: 'băng keo lụa', unit: 'cuộn', quantity: 2 }] });
    const input = gui(job, [phieu()], goiY(job, [phieu()]));
    expect([...input.lines].sort((a, b) => a.material_id.localeCompare(b.material_id))).toEqual([{ material_id: 'bang-keo', quantity: 2 }, { material_id: 'xa-chen', quantity: 1 }]);
  });

  it('món đã ghi dùng tại phòng lúc nhập kho: không tích sẵn và nói rõ', () => {
    const job = viec({ title: 'sửa thay T cầu', place_used: [{ material_id: 't-cau', material_name: 'T cầu', unit: 'cái', quantity: 1, usage_date: '2026-12-30', voucher_code: 'PC-9' }] });
    const cau = goiY(job).items.find(item => item.material_id === 't-cau');
    expect(cau?.checked).toBe(false);
    expect(cau?.reason).toMatch(/đã ghi/i);
  });
});

describe('gợi ý từ tên việc và việc giống trước đây', () => {
  it.each([
    ['sửa thay bộ xả bồn rửa chén bị rỉ nước', ['xa-chen']], ['sửa thay T cầu rỉ nước', ['t-cau']], ['sửa vòi nước bồn rửa mặt bị rỉ nước', ['rua-mat']],
    ['thay bóng đèn nhà vệ sinh', ['bong-den']], ['sửa thay acquy cửa vân tay', ['acquy']], ['sửa cụm củ sen nóng lạnh', ['sen-nong']],
    ['sửa thay dây sen và bát sen', ['bat-sen', 'day-sen']], ['sửa lắp thêm ổ điện', ['o-cam']],
  ])('«%s» tích sẵn %j', (title, mong) => {
    const s = goiY(viec({ title }));
    expect(tich(s).sort()).toEqual([...mong].sort());
    for (const item of s.items) expect(item.key).toBe(`stock:${item.material_id}`);
  });

  it.each(['thông cống nhà tắm', 'sửa máy lạnh không lạnh', 'sửa decor phòng', 'sửa khiêng tủ lạnh lên tầng', 'sửa đăng ký tạm trú', 'sửa bồn rửa mặt bị nghẹt', 'sửa khoá cửa toilet bị rớt ra', 'sửa kiểm tra máy giặt toà nhà'])('«%s» không tích gì', title => {
    expect(tich(goiY(viec({ title })))).toEqual([]);
  });

  it('không rải danh mục: tối đa 5 món ngoài phiếu chi, không món nào vô can', () => {
    for (const title of ['sửa vòi nước', 'sửa đồ nước toilet', 'sửa bộ vòi bồn rửa', 'sửa điện phòng']) {
      const s = goiY(viec({ title }));
      expect(s.items.length, title).toBeLessThanOrEqual(5);
      expect(s.items.map(item => item.material_id), title).not.toEqual(expect.arrayContaining(['tui-thom']));
    }
    expect(goiY(viec({ title: 'sửa máy lạnh không lạnh' })).items.map(item => item.material_id)).not.toContain('sen-lanh');
  });

  const cu = (title: string, ...items: string[][]) => items.map(ids => viecCu(title, ids));

  it('việc giống trước đây đa số dùng món nào thì tích món đó, kể cả khi tên việc gọi tên món khác', () => {
    const job_history = [...cu('sửa vòi xịt toilet', ['day-sen'], ['day-sen'], ['bo-xit'], ['day-sen']), viecCu('sửa vòi xịt toilet rỉ nước', ['day-sen'])];
    const s = goiY(viec({ title: 'sửa vòi xịt toilet' }), [], duLieu({ job_history }));
    expect(tich(s)).toEqual(['day-sen']);
    expect(s.items.find(item => item.material_id === 'day-sen')).toMatchObject({ source: 'history', key: 'stock:day-sen' });
    expect(s.items.find(item => item.material_id === 'bo-xit')?.checked).toBe(false);
  });

  it('một lần duy nhất thì chỉ gợi ý, chưa tích', () => {
    const s = goiY(viec({ title: 'sửa quạt trần kêu' }), [], duLieu({ job_history: [viecCu('sửa quạt trần kêu to', ['t-cau'])] }));
    expect(s.items.find(item => item.material_id === 't-cau')).toMatchObject({ source: 'history', checked: false });
  });

  it('việc giống mà đa số không dùng gì (items rỗng) thì không tích', () => {
    const job_history = cu('sửa bồn rửa chén bị nghẹt', [], [], [], [], ['xa-chen'], ['xa-chen']);
    expect(tich(goiY(viec({ title: 'sửa bồn rửa chén bị nghẹt' }), [], duLieu({ job_history })))).toEqual([]);
  });

  it('việc khác hẳn không kéo vật tư sang; chữ sửa, thay, bị, phòng không tính là giống', () => {
    const job_history = cu('sửa thay bóng đèn bị hư trong phòng', ['bong-den'], ['bong-den'], ['bong-den']);
    expect(goiY(viec({ title: 'sửa thay ổ khoá bị hư trong phòng' }), [], duLieu({ job_history })).items.map(item => item.material_id)).not.toContain('bong-den');
  });

  it('món đã ghi cho việc thì không gợi ý lại; món có trong phiếu chi thì không lặp dòng kho', () => {
    const used = [{ material_id: 't-cau', material_name: 'T cầu', unit: 'cái', quantity: 1 }];
    expect(goiY(viec({ title: 'sửa thay T cầu', used })).items.map(item => item.material_id)).not.toContain('t-cau');
    const s = goiY(viec({ voucher_ids: ['pc-1'] }), [phieu()]);
    expect(s.items.filter(item => item.material_id === 'xa-chen')).toHaveLength(1);
  });
});

describe('«Chọn món khác» và món lấy từ kho', () => {
  it('món người dùng tự chọn không nằm trong gợi ý vẫn được ghi', () => {
    const job = viec({ title: 'thông cống nhà tắm' });
    const s = goiY(job);
    expect(gui(job, [], s, [{ key: 'stock:day-sen', material_id: 'day-sen', quantity: 2 }])).toEqual({
      job_id: 'cv-1', expected_used: [], lines: [{ material_id: 'day-sen', quantity: 2 }], receive: [],
    });
  });

  it('chọn thêm món việc đã ghi sẵn thì cộng thêm; hai lần chọn một món thì gộp', () => {
    const job = viec({ title: 'thông cống nhà tắm', used: [{ material_id: 'day-sen', material_name: 'dây sen', unit: 'cái', quantity: 1 }] });
    const input = gui(job, [], goiY(job), [{ key: 'stock:day-sen', material_id: 'day-sen', quantity: 1 }, { key: 'stock:t-cau', material_id: 't-cau', quantity: 1 }, { key: 'them-1', material_id: 't-cau', quantity: 1 }]);
    expect([...input.lines].sort((a, b) => a.material_id.localeCompare(b.material_id))).toEqual([{ material_id: 'day-sen', quantity: 2 }, { material_id: 't-cau', quantity: 2 }]);
  });

  it('số lượng hỏng thì từ chối bằng câu đọc được, không lặng lẽ bỏ món', () => {
    const job = viec({ title: 'thông cống nhà tắm' });
    for (const quantity of [0, -1, Number.NaN]) {
      expect(() => gui(job, [], goiY(job), [{ key: 'stock:day-sen', material_id: 'day-sen', quantity }])).toThrow(/số lượng/i);
    }
  });
});
