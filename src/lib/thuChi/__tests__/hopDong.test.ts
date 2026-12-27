import { describe, expect, it } from 'vitest';
import {
  chuTrangThai, docDanhSachNut, docKetQuaChi, docKetQuaChiNhieu, docKetQuaHoanTac, docKetQuaHuy, docKetQuaSua, docKetQuaTraLuong,
  duLyDo, gopCau, nhanTrangThai, phienBanGuiKem, suyTrangThai, trangThaiPhieu, TRANG_THAI_PHIEU, type DongPhieu, type TrangThaiPhieu,
} from '../hopDong';

describe('chữ trạng thái', () => {
  it('mỗi trạng thái đúng một chữ, phiếu chi không còn chữ «duyệt»', () => {
    expect(TRANG_THAI_PHIEU.map(state => [state, chuTrangThai(state)])).toEqual([
      ['CHUA_CHI', 'Chưa chi'], ['DA_CHI', 'Đã chi'], ['CHO_THU', 'Chờ thu'], ['DA_THU', 'Đã thu'], ['DA_HUY', 'Đã huỷ'], ['GHI_NHAN', 'Ghi nhận nội bộ'],
    ]);
  });
});

describe('suyTrangThai', () => {
  const chi = { type: 'EXPENSE', posting_mode: 'CASHBOOK' }, thu = { type: 'INCOME', posting_mode: 'CASHBOOK' };
  const ca: [string, DongPhieu, TrangThaiPhieu][] = [
    ['phiếu chi mới', { ...chi, approval_status: 'UNAPPROVED', posting_status: 'UNPOSTED' }, 'CHUA_CHI'],
    ['phiếu cũ đã duyệt, chưa vào sổ', { ...chi, approval_status: 'APPROVED', posting_status: 'UNPOSTED' }, 'CHUA_CHI'],
    ['phiếu cũ đã duyệt rồi hoàn tác', { ...chi, approval_status: 'APPROVED', posting_status: 'REVERSED' }, 'CHUA_CHI'],
    ['phiếu chi đã vào sổ', { ...chi, approval_status: 'APPROVED', posting_status: 'POSTED' }, 'DA_CHI'],
    ['phiếu chi huỷ sau khi hoàn tác', { ...chi, approval_status: 'CANCELLED', posting_status: 'REVERSED' }, 'DA_HUY'],
    ['phiếu thu chưa vào sổ', { ...thu, approval_status: 'UNAPPROVED', posting_status: 'UNPOSTED' }, 'CHO_THU'],
    ['phiếu thu đã duyệt, chưa vào sổ', { ...thu, approval_status: 'APPROVED', posting_status: 'UNPOSTED' }, 'CHO_THU'],
    ['phiếu thu đã vào sổ', { ...thu, approval_status: 'APPROVED', posting_status: 'POSTED' }, 'DA_THU'],
    ['phiếu thu đã huỷ', { ...thu, approval_status: 'CANCELLED', posting_status: 'UNPOSTED' }, 'DA_HUY'],
    ['phiếu không động sổ quỹ', { type: 'EXPENSE', posting_mode: 'NON_CASH', approval_status: 'APPROVED', posting_status: 'NOT_APPLICABLE' }, 'GHI_NHAN'],
    ['phiếu thu cọc cũ ghi «không động sổ» nhưng tiền nằm trong sổ quỹ', { type: 'INCOME', posting_mode: 'NON_CASH', approval_status: 'APPROVED', posting_status: 'POSTED' }, 'DA_THU'],
    ['phiếu chi ở sổ ảo', { ...chi, approval_status: 'APPROVED', posting_status: 'POSTED', account_is_virtual: true }, 'GHI_NHAN'],
    ['phiếu không động sổ quỹ đã huỷ', { type: 'EXPENSE', posting_mode: 'NON_CASH', approval_status: 'CANCELLED', posting_status: 'NOT_APPLICABLE' }, 'DA_HUY'],
    ['dòng đọc thiếu cột không bị coi là đã chi', { type: 'EXPENSE' }, 'CHUA_CHI'],
  ];
  it.each(ca)('%s', (_ten, row, state) => { expect(suyTrangThai(row)).toBe(state); });
});

describe('trangThaiPhieu: nhãn đi cùng nút', () => {
  const chuaChi = { type: 'EXPENSE', posting_mode: 'CASHBOOK', approval_status: 'UNAPPROVED', posting_status: 'UNPOSTED' };
  it('chưa có câu trả lời của máy chủ thì suy từ dòng; có rồi thì theo máy chủ dù dòng chưa kịp tải lại', () => {
    expect(trangThaiPhieu(chuaChi, undefined)).toBe('CHUA_CHI');
    expect(trangThaiPhieu(chuaChi, { state: 'DA_CHI' })).toBe('DA_CHI');
    expect(trangThaiPhieu({ ...chuaChi, approval_status: 'APPROVED', posting_status: 'POSTED' }, { state: 'CHUA_CHI' })).toBe('CHUA_CHI');
  });
  it('phiếu chi ở sổ ảo vẫn là ghi nhận nội bộ (máy chủ không xét sổ ảo), trừ khi đã huỷ', () => {
    const soAo = { ...chuaChi, posting_status: 'POSTED', account_is_virtual: true };
    expect(trangThaiPhieu(soAo, { state: 'DA_CHI' })).toBe('GHI_NHAN');
    expect(trangThaiPhieu(soAo, { state: 'DA_HUY' })).toBe('DA_HUY');
    expect(trangThaiPhieu({ ...soAo, type: 'INCOME' }, { state: 'DA_THU' })).toBe('DA_THU');
  });
});

describe('nhanTrangThai: hoa hồng trả qua lương có chữ riêng', () => {
  const noiBo = { type: 'EXPENSE', posting_mode: 'NON_CASH', approval_status: 'APPROVED', posting_status: 'NOT_APPLICABLE' };
  it('chỉ hoa hồng không ra tiền mới là «Trả qua lương»', () => {
    expect(nhanTrangThai({ ...noiBo, system_source: 'contract.commission' })).toBe('Trả qua lương');
    expect(nhanTrangThai({ ...noiBo, commission_kind: 'sale' })).toBe('Trả qua lương');
    expect(nhanTrangThai({ ...noiBo, system_source: 'termination.offset' })).toBe('Ghi nhận nội bộ');
    expect(nhanTrangThai({ ...noiBo, commission_kind: 'sale', account_is_virtual: true })).toBe('Ghi nhận nội bộ');
  });
  it('hoa hồng chi từ sổ hoặc đã huỷ thì mang chữ thường', () => {
    expect(nhanTrangThai({ ...noiBo, commission_kind: 'broker' }, 'DA_CHI')).toBe('Đã chi');
    expect(nhanTrangThai({ ...noiBo, commission_kind: 'broker', approval_status: 'CANCELLED' })).toBe('Đã huỷ');
  });
});

it('duLyDo: từ 8 ký tự, không tính khoảng trắng hai đầu', () => {
  expect([null, undefined, '', '   ', 'Sai sổ', '  Sai sổ  '].map(duLyDo)).toEqual(Array(6).fill(false));
  expect(duLyDo('Chi nhầm')).toBe(true);
});

describe('phép đọc kết quả: đúng phiếu, đúng trạng thái mới là xong', () => {
  const chi = { voucherId: 'v1', postingId: 'p1', approvalStatus: 'APPROVED', postingStatus: 'POSTED', approvalVersion: 2, postingVersion: '3' };
  it('chi: đọc đủ ô; số phiên bản dạng chuỗi vẫn thành số; thiếu mã bút toán không làm hỏng', () => {
    expect(docKetQuaChi(chi, 'v1')).toEqual({ ...chi, postingVersion: 3, warnings: [] });
    expect(docKetQuaChi({ voucherId: 'v1', approvalStatus: 'APPROVED', postingStatus: 'POSTED' }, 'v1')).toMatchObject({ postingId: null, approvalVersion: null, postingVersion: null });
  });
  it.each([null, [], 'ok', {}, { ...chi, voucherId: 'v2' }, { ...chi, postingStatus: 'UNPOSTED' }, { ...chi, approvalStatus: undefined }])('chi: %j không phải kết quả', value => {
    expect(() => docKetQuaChi(value, 'v1')).toThrow(TypeError);
  });
  it('chi: có cảnh báo thì giữ câu, dòng không có câu thì bỏ; cảnh báo không làm hỏng lần chi', () => {
    const cau = { code: 'VUOT_MUC', text: 'Khoản chi từ mức 500.000đ trở lên.' };
    expect(docKetQuaChi({ ...chi, warnings: [cau, { code: 'VUOT_MUC' }, null] }, 'v1').warnings).toEqual([{ ...cau, at: null }]);
    expect(docKetQuaChi({ ...chi, warnings: 'x' }, 'v1').warnings).toEqual([]);
    expect(docKetQuaChiNhieu({ results: [{ voucherId: 'v1', warnings: [cau] }] }, ['v1']).results).toEqual([{ voucherId: 'v1', postingId: null, warnings: [{ ...cau, at: null }] }]);
  });
  it('chi nhiều: danh sách trả về phải đúng bằng danh sách đã gửi, thứ tự nào cũng được', () => {
    expect(docKetQuaChiNhieu({ count: 2, total: '300000', results: [{ voucherId: 'v2', postingId: 'p2' }, { voucherId: 'v1' }] }, ['v1', 'v2']))
      .toEqual({ count: 2, total: 300_000, results: [{ voucherId: 'v2', postingId: 'p2', warnings: [] }, { voucherId: 'v1', postingId: null, warnings: [] }] });
    for (const results of [undefined, [], [{ voucherId: 'v1' }], [{ voucherId: 'v1' }, { voucherId: 'v1' }], [{ voucherId: 'v1' }, { voucherId: 'v3' }], [{ voucherId: 'v1' }, { voucherId: 'v2' }, { voucherId: 'v3' }]]) {
      expect(() => docKetQuaChiNhieu({ count: 2, total: 1, results }, ['v1', 'v2'])).toThrow(TypeError);
    }
  });
  it('hoàn tác: nhận cả UNPOSTED lẫn REVERSED, không nhận phiếu còn trong sổ', () => {
    expect(docKetQuaHoanTac({ voucherId: 'v1', postingStatus: 'UNPOSTED', approvalStatus: 'UNAPPROVED' }, 'v1')).toMatchObject({ postingStatus: 'UNPOSTED', approvalStatus: 'UNAPPROVED' });
    expect(docKetQuaHoanTac({ voucherId: 'v1', postingStatus: 'REVERSED' }, 'v1').postingStatus).toBe('REVERSED');
    for (const value of [null, { voucherId: 'v1', postingStatus: 'POSTED' }, { voucherId: 'v2', postingStatus: 'UNPOSTED' }]) expect(() => docKetQuaHoanTac(value, 'v1')).toThrow(TypeError);
  });
  it('huỷ: giữ nguyên câu tác động, phiếu huỷ theo; phiên bàn giao là đang chờ', () => {
    expect(docKetQuaHuy({ voucherId: 'v1', changed: true, pending: false, mode: 'LUONG', effects: ['Bảng lương về chưa trả', '', 5], alsoCancelled: [{ voucherId: 'v2', code: 'PT01' }, {}] }, 'v1'))
      .toEqual({ voucherId: 'v1', changed: true, pending: false, mode: 'LUONG', effects: ['Bảng lương về chưa trả'], alsoCancelled: [{ voucherId: 'v2', code: 'PT01' }] });
    expect(docKetQuaHuy({ voucherId: 'v1', changed: true, mode: 'BAN_GIAO' }, 'v1').pending).toBe(true);
    expect(docKetQuaHuy({ voucherId: 'v1', changed: true, mode: 'LOAI_MOI' }, 'v1').mode).toBeNull();
    for (const value of [null, {}, { voucherId: 'v1' }, { voucherId: 'v2', changed: true }]) expect(() => docKetQuaHuy(value, 'v1')).toThrow(TypeError);
  });
  it('sửa: đúng phiếu và có `changed` mới là xong; có bút toán ngược là sổ quỹ vừa đổi', () => {
    expect(docKetQuaSua({ voucherId: 'v1', changed: true, revisionNo: '2', postingId: 'p2', reversalPostingId: 'r1', approvalVersion: 4, postingVersion: 5, changedFields: ['items'] }, 'v1'))
      .toEqual({ voucherId: 'v1', changed: true, revisionNo: 2, postingId: 'p2', reversalPostingId: 'r1', approvalVersion: 4, postingVersion: 5, warnings: [] });
    expect(docKetQuaSua({ voucherId: 'v1', changed: false }, 'v1')).toMatchObject({ changed: false, revisionNo: null, postingId: null, reversalPostingId: null });
    for (const value of [null, {}, { voucherId: 'v1' }, { voucherId: 'v2', changed: true }]) expect(() => docKetQuaSua(value, 'v1')).toThrow(TypeError);
  });
  it('trả lương: có mã phiếu lương mới là xong', () => {
    expect(docKetQuaTraLuong({ voucherId: 'v1', postingId: 'p1', rentOffset: 0 })).toEqual({ voucherId: 'v1', postingId: 'p1', rentOffset: 0 });
    for (const value of [null, {}, { voucherId: '' }]) expect(() => docKetQuaTraLuong(value)).toThrow(TypeError);
  });
});

it('gopCau: mỗi câu đúng một dấu chấm dù máy chủ có chấm hay không, bỏ câu trống và câu trùng', () => {
  expect(gopCau(['Trả lại 500.000đ vào sổ «A».', 'Hoá đơn nợ lại 500.000đ', ' ', 'Hoá đơn nợ lại 500.000đ.'])).toBe('Trả lại 500.000đ vào sổ «A». Hoá đơn nợ lại 500.000đ.');
  expect(gopCau([])).toBe('');
});

describe('phienBanGuiKem', () => {
  const dongCu = { approval_version: 2, posting_version: 1, total_amount: 1_500_000 };
  const nut = docDanhSachNut([{ voucherId: 'v1', state: 'DA_CHI', approvalVersion: 3, postingVersion: '2', amount: '1500000', pay: { allowed: false }, undo: { allowed: true }, cancel: { allowed: true } }]).v1;
  it('dòng danh sách chưa kịp tải lại: gửi phiên bản đi cùng bộ nút', () => {
    expect(phienBanGuiKem(dongCu, nut)).toEqual({ expectedApprovalVersion: 3, expectedPostingVersion: 2 });
    expect(phienBanGuiKem({}, nut)).toEqual({ expectedApprovalVersion: 3, expectedPostingVersion: 2 });
  });
  it('số tiền trên dòng đã khác, hoặc có người vừa sửa phiếu: gửi phiên bản của dòng để máy chủ từ chối', () => {
    expect(phienBanGuiKem({ ...dongCu, total_amount: 900_000 }, nut)).toEqual({ expectedApprovalVersion: 2, expectedPostingVersion: 1 });
    expect(phienBanGuiKem(dongCu, nut && { ...nut, postingVersion: 1 })).toEqual({ expectedApprovalVersion: 2, expectedPostingVersion: 1 });
  });
  it('chưa có câu trả lời hoặc thiếu phiên bản: dùng của dòng', () => {
    expect(phienBanGuiKem(dongCu, undefined)).toEqual({ expectedApprovalVersion: 2, expectedPostingVersion: 1 });
    expect(phienBanGuiKem(dongCu, nut && { ...nut, postingVersion: null })).toEqual({ expectedApprovalVersion: 2, expectedPostingVersion: 1 });
  });
});

describe('docDanhSachNut', () => {
  const nut = {
    voucherId: 'v1', state: 'CHUA_CHI', approvalVersion: 2, postingVersion: 1, amount: 1_500_000, pay: { allowed: true, reason: null, lockedCashbookId: null, hasImage: true }, undo: { allowed: false, reason: 'Phiếu chưa chi.', effects: ['Sổ nhận lại đủ tiền phiếu'] },
    cancel: { allowed: true, reason: null, mode: 'THUONG', effects: ['Hoá đơn nợ lại'] }, warnings: [{ code: 'VUOT_TRAN', text: 'Vượt mức của người lập', at: '2026-12-25T01:00:00Z' }],
  };
  it('tra theo mã phiếu; mảng rỗng là không phiếu nào nhìn thấy được', () => {
    expect(docDanhSachNut([nut])).toEqual({ v1: nut });
    expect(docDanhSachNut([])).toEqual({});
  });
  it('thiếu phần phụ vẫn đọc được: không cảnh báo, không câu lý do', () => {
    expect(docDanhSachNut([{ voucherId: 'v1', state: 'DA_CHI', pay: { allowed: false }, undo: { allowed: true }, cancel: { allowed: false } }]).v1)
      .toEqual({ voucherId: 'v1', state: 'DA_CHI', approvalVersion: null, postingVersion: null, amount: null, pay: { allowed: false, reason: null, lockedCashbookId: null, hasImage: false }, undo: { allowed: true, reason: null, effects: [] }, cancel: { allowed: false, reason: null, mode: null, effects: [] }, warnings: [] });
  });
  it('câu dặn khi hoàn tác: sai kiểu thì coi như không có, giữ các câu đọc được', () => {
    const doc = (effects: unknown) => docDanhSachNut([{ ...nut, undo: { allowed: true, effects } }]).v1?.undo.effects;
    expect(doc('x')).toEqual([]);
    expect(doc(['Câu một.', '', null, 3, 'Câu hai.'])).toEqual(['Câu một.', 'Câu hai.']);
  });
  it('nút Sửa: nhóm ô khoá kèm lý do; câu khoá trống vẫn là khoá, nhóm lạ thì bỏ; máy chủ chưa có cửa Sửa thì không có nút', () => {
    const doc = (edit: unknown) => docDanhSachNut([{ ...nut, edit }]).v1?.edit;
    expect(doc({ allowed: true, reason: null, locked: { amount: 'Số tiền theo bảng lương.', date: null, la: 'x' }, needReason: true, postedOn: '2026-12-20', cashbookId: 'a1' }))
      .toEqual({ allowed: true, reason: null, locked: { amount: 'Số tiền theo bảng lương.', date: 'Không sửa được ở đây.' }, needReason: true, postedOn: '2026-12-20', cashbookId: 'a1' });
    expect(doc({ allowed: false, reason: 'Sổ quỹ đã chốt.' })).toEqual({ allowed: false, reason: 'Sổ quỹ đã chốt.', locked: {}, needReason: false, postedOn: null, cashbookId: null });
    for (const edit of [undefined, null, {}, 'x']) expect(doc(edit)).toBeUndefined();
  });
  it.each([null, {}, [{}], [{ ...nut, state: 'KHAC' }], [{ ...nut, pay: {} }], [{ ...nut, voucherId: null }]])('%j là kết quả hỏng, không đoán nút', value => {
    expect(() => docDanhSachNut(value)).toThrow(TypeError);
  });
});

it('giữ đủ tác động và mã chân kia khi chủ lùi từ phiếu bỏ cọc', () => {
  const receipt = { voucherId: 'v1', changed: true, pending: false, mode: 'BO_COC',
    effects: ['Cọc về 2.800.000đ', 'Hoá đơn HD-A nợ lại 500.000đ.', 'Sổ quỹ không đổi.'],
    alsoCancelled: [{ voucherId: 'v2', code: 'PC02' }] };
  expect(docKetQuaHuy(receipt, 'v1')).toMatchObject(receipt);
});
