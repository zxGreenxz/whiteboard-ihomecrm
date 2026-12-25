import { describe, expect, it } from 'vitest';
import { FinancialWorkflowError } from '@/lib/financialWorkflowError';
import { cauKemCanhBao, cauLapPhieuChi, cauLapPhieuTong, conThieuGi, soDeChi, type DaChonKhiLap, type PhieuVuaLap } from '../lapPhieu';
import { loiLapPhieu } from '../loiLapPhieu';

const HOM_NAY = '2026-12-25';
const duHet: DaChonKhiLap = { accountId: 'a1', soAnh: 1, ngay: HOM_NAY };
const chuaChi: PhieuVuaLap = { code: 'PC01', type: 'EXPENSE', approval_status: 'UNAPPROVED', posting_status: 'UNPOSTED', total_amount: 1_250_000, account_id: null, warnings: [] };
const daChi: PhieuVuaLap = { ...chuaChi, approval_status: 'APPROVED', posting_status: 'POSTED', account_id: 'a1', account_name: 'Sổ tiền mặt' };
const vuotMuc = { code: 'VUOT_MUC', text: 'Khoản chi từ mức 500.000đ trở lên', at: null };

describe('câu báo sau khi lập một phiếu chi', () => {
  it('đã vào sổ: nói số tiền và tên sổ, không lặp chữ «sổ»', () => {
    expect(cauLapPhieuChi(daChi, duHet, HOM_NAY)).toEqual({ kind: 'success', cau: 'Đã chi 1.250.000 đ từ Sổ tiền mặt (phiếu PC01).', canhBao: [] });
    expect(cauLapPhieuChi({ ...daChi, account_name: 'Quỹ A' }, duHet, HOM_NAY).cau).toBe('Đã chi 1.250.000 đ từ sổ Quỹ A (phiếu PC01).');
  });
  it('vượt mức vẫn là đã chi, chỉ kèm cảnh báo', () => {
    const cau = cauLapPhieuChi({ ...daChi, warnings: [vuotMuc] }, duHet, HOM_NAY);
    expect(cau).toMatchObject({ kind: 'warning', cau: 'Đã chi 1.250.000 đ từ Sổ tiền mặt (phiếu PC01).' });
    expect(cauKemCanhBao(cau)).toBe('Đã chi 1.250.000 đ từ Sổ tiền mặt (phiếu PC01). Cảnh báo: Khoản chi từ mức 500.000đ trở lên.');
  });
  it.each([
    ['chưa có ảnh', { ...duHet, soAnh: 0 }, 'warning', 'Đã lưu phiếu PC01, chưa chi: thiếu ảnh chứng từ.'],
    ['không giữ sổ đã chọn', duHet, 'warning', 'Đã lưu phiếu PC01, chưa chi: bạn không giữ sổ này hoặc sổ đã chốt ngày đó.'],
    ['chưa chọn sổ (chủ động lưu trước, chi sau)', { ...duHet, accountId: null }, 'success', 'Đã lưu phiếu PC01, chưa chi: chưa chọn sổ quỹ.'],
    ['chưa chọn sổ và chưa có ảnh', { ...duHet, accountId: null, soAnh: 0 }, 'success', 'Đã lưu phiếu PC01, chưa chi: chưa chọn sổ quỹ, thiếu ảnh chứng từ.'],
    ['ngày phiếu ở tương lai', { ...duHet, ngay: '2026-12-26' }, 'warning', 'Đã lưu phiếu PC01, chưa chi: chưa tới ngày ghi trên phiếu.'],
  ])('chưa chi vì %s', (_ten, chon, kind, cau) => {
    expect(cauLapPhieuChi(chuaChi, chon, HOM_NAY)).toEqual({ kind, cau, canhBao: [] });
  });
  it('phiếu do nơi khác lập (không có form): nói theo dữ liệu trên phiếu', () => {
    expect(conThieuGi({ ...chuaChi, attachment_count: 0 }, undefined, HOM_NAY)).toEqual(['thiếu ảnh chứng từ']);
    expect(conThieuGi({ ...chuaChi, attachment_count: 2 }, undefined, HOM_NAY)).toEqual(['chưa chọn sổ quỹ bạn đang giữ']);
  });
  it('không đoán: chưa đọc được trạng thái vào sổ thì nhắc tải lại, chưa rõ vì sao thì chỉ nói chưa chi', () => {
    expect(cauLapPhieuChi({ code: 'PC01' }, duHet, HOM_NAY)).toMatchObject({ kind: 'warning', cau: 'Đã lưu phiếu PC01. Tải lại danh sách để xem phiếu đã chi chưa.' });
    expect(cauLapPhieuChi({ ...chuaChi, account_id: 'a1' }, duHet, HOM_NAY).cau).toBe('Đã lưu phiếu PC01, chưa chi. Bấm Chi khi trả tiền.');
  });
  it('sổ nội bộ: không nói đã trừ tiền', () => {
    expect(cauLapPhieuChi({ ...daChi, account_is_virtual: true }, duHet, HOM_NAY).cau).toBe('Đã lưu phiếu PC01. Ghi nhận nội bộ, không trừ sổ quỹ.');
  });
});

describe('câu báo sau khi lập phiếu tổng chi', () => {
  it('đủ ảnh và đúng sổ: đếm phiếu, cộng tiền, kèm cảnh báo của từng phiếu', () => {
    expect(cauLapPhieuTong([daChi, { ...daChi, code: 'PC02', total_amount: 750_000, warnings: [vuotMuc] }], 2, duHet, HOM_NAY)).toEqual({
      daChi: 2, chuaChi: 0, kind: 'warning', cau: 'Đã lưu phiếu tổng: 2 phiếu đã chi, tổng 2.000.000 đ từ Sổ tiền mặt.', canhBao: [vuotMuc],
    });
  });
  it('cả đợt chưa chi: nêu thiếu gì đúng một lần', () => {
    expect(cauLapPhieuTong([chuaChi, { ...chuaChi, code: 'PC02' }], 2, { ...duHet, soAnh: 0 }, HOM_NAY)).toEqual({
      daChi: 0, chuaChi: 2, kind: 'warning', cau: 'Đã lưu phiếu tổng: 2 phiếu chưa chi (thiếu ảnh chứng từ).', canhBao: [],
    });
  });
  it('một phần đã chi: nói cả hai số, không gán bừa lý do cho phần chưa chi', () => {
    expect(cauLapPhieuTong([daChi, { ...chuaChi, code: 'PC02' }], 2, duHet, HOM_NAY)).toMatchObject({
      daChi: 1, chuaChi: 1, kind: 'warning', cau: 'Đã lưu phiếu tổng: 1 phiếu đã chi, tổng 1.250.000 đ từ Sổ tiền mặt; 1 phiếu chưa chi.',
    });
  });
  it('đọc lại thiếu phiếu: không báo số thiếu, nhắc tải lại', () => {
    expect(cauLapPhieuTong([daChi], 3, duHet, HOM_NAY)).toMatchObject({ kind: 'warning', cau: 'Đã lưu phiếu tổng gồm 3 phiếu. Tải lại danh sách để xem phiếu nào đã chi.' });
  });
});

describe('sổ đưa ra khi lập phiếu chi', () => {
  const so = [{ id: 'giu' }, { id: 'biet' }, { id: 'la' }, { id: 'ao', is_virtual: true }];
  const vai = [{ cashbook_id: 'giu', possession_kind: 'CUSTODIAN' }, { cashbook_id: 'biet', possession_kind: 'KNOWER' }, { cashbook_id: 'ao', possession_kind: 'CUSTODIAN' }];
  it('chỉ sổ tiền thật mình đang giữ; không giữ sổ nào thì rỗng, không trả cả danh sách', () => {
    expect(soDeChi(so, vai).map(item => item.id)).toEqual(['giu']);
    expect(soDeChi(so, [])).toEqual([]);
  });
  it('phiếu cũ đang ghi sổ khác thì giữ lại sổ đó để không mất chữ trên form', () => {
    expect(soDeChi(so, vai, 'la').map(item => item.id)).toEqual(['giu', 'la']);
  });
  it('chưa tải xong vai giữ sổ: tạm đưa mọi sổ tiền thật, máy chủ là nơi quyết', () => {
    expect(soDeChi(so, undefined).map(item => item.id)).toEqual(['giu', 'biet', 'la']);
  });
});

describe('lỗi lúc lập phiếu', () => {
  it.each([
    ['55000', 'Tháng 11/2026 của toà A đã chốt lợi nhuận, không lập phiếu chi cho tháng đó được. Nhờ chủ công ty mở khoá tháng.', 'Tháng 11/2026 của toà A đã chốt lợi nhuận, không lập phiếu chi cho tháng đó được. Nhờ chủ công ty mở khoá tháng.'],
    ['P0001', '[PROFIT_LOCKED] Tháng 11/2026 của toà A đã chốt lợi nhuận.', 'Tháng 11/2026 của toà A đã chốt lợi nhuận.'],
    ['P0001', '[CASHBOOK_CLOSED] Sổ quỹ "X" đã chốt tới ngày 30/11/2026.', 'Sổ quỹ "X" đã chốt tới ngày 30/11/2026.'],
  ])('%s vì tháng hoặc sổ đã chốt: hiện nguyên câu, bỏ mã máy, là từ chối chắc chắn', (code, message, cau) => {
    const goc = { code, message };
    const error = loiLapPhieu(goc);
    expect(error).toBeInstanceOf(FinancialWorkflowError);
    expect(error).toMatchObject({ message: cau, outcome: 'failure', completed: [], cause: goc });
  });
  it.each([
    ['câu kỹ thuật', { code: '55000', message: 'canonical income expense is frozen' }],
    ['thiếu quyền', { code: '42501', message: 'Không có quyền sử dụng sổ quỹ này' }],
    ['mất mạng', new TypeError('Failed to fetch')],
    ['rỗng', null],
  ])('%s: trả nguyên lỗi cũ', (_ten, error) => { expect(loiLapPhieu(error)).toBe(error); });
});
