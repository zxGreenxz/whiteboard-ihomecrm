import { describe, it, expect } from 'vitest';
import {
  settlementStatusOf, detectIssues, isBlocker, supplementPending,
  sumOnVoucher, DAU_CAN_BO_SUNG, DAU_DA_BO_SUNG,
  viewStatusOf, matchStatus, fmtCompact, fmtMoney, fmtNgay, boDau, KIND_LABEL,
  STATUS_FILTER_LABEL, STATUS_STYLE,
  isOldPeriodWork, matchScope, normalisePeriodFilter,
  periodAxisOf, periodDateOf, periodScopeLabel, periodScopeOptions, statValue,
  VIEC_CHUA_XONG,
  type PeriodScope, type SettlementRow, type StatusFilter, type ViewStatus,
} from '@/lib/contractSettlement';

const goc = (p: Partial<SettlementRow> = {}): SettlementRow => ({
  key: 'commission:v1', kind: 'commission', voucherId: 'v1', voucherCode: 'PC1',
  // Mặc định: phân loại rõ ràng, không xung đột — các ca dưới đây nói về
  // vướng mắc/làn chứ không về phân loại, nên đừng để nhiễu CLASSIFICATION_REVIEW.
  kindSource: 'commission_kind', kindConflict: false,
  contractId: 'c1', contractNumber: 'HD-1', terminationId: null, roomId: 'r1',
  buildingName: 'A', roomName: '101', customerName: 'Khách', recipientName: 'Môi giới X',
  amount: 1_000_000, basis: { kind: 'matched', amount: 1_000_000 },
  status: 'unpaid', approvalStatus: 'UNAPPROVED', postingStatus: 'UNPOSTED',
  postingMode: null, bankAccount: '0123', bankName: 'NH mẫu',
  attachments: [], hasAttachment: false,
  eventDate: '2026-09-10', origin: 'contract', eventLabel: 'Ký mới',
  postedOn: null, bookName: null, issues: [], supplementPending: false,
  reviewState: 'PENDING', reviewVersion: 1, approvalVersion: 1, postingVersion: 1,
  organizationId: 'org1', buildingId: 'b1',
  notes: null, systemSource: null, commissionKind: 'broker',
  ...p,
});

describe('settlementStatusOf', () => {
  it('APPROVED + POSTED là đã chi', () => {
    expect(settlementStatusOf('APPROVED', 'POSTED')).toBe('paid');
  });
  it('ghi nhận nội bộ tách riêng khỏi đã chi', () => {
    expect(settlementStatusOf('APPROVED', 'NOT_APPLICABLE')).toBe('noncash');
    // Hoa hồng đã chuyển sang trả qua lương: phiếu ở sổ ảo, không còn là việc phải chi.
    expect(settlementStatusOf('UNAPPROVED', 'NOT_APPLICABLE', 'NON_CASH')).toBe('noncash');
  });
  // ĐỔI CÓ CHỦ Ý 25/12/2026: một đường Chi. Phiếu hoàn tác đã trả tiền về sổ nên
  // về lại Chưa chi và chi lại được, y như ở trang Thu chi.
  it.each([
    ['UNAPPROVED', 'UNPOSTED'], ['UNAPPROVED', null],
    ['APPROVED', 'UNPOSTED'], ['APPROVED', 'REVERSED'],
  ] as const)('%s + %s là Chưa chi', (duyet, so) => {
    expect(settlementStatusOf(duyet, so)).toBe('unpaid');
  });
  it('CANCELLED là đã huỷ', () => {
    expect(settlementStatusOf('CANCELLED', 'UNPOSTED')).toBe('cancelled');
  });
  it('trạng thái lạ KHÔNG được đoán là Chưa chi', () => {
    expect(settlementStatusOf('SOMETHING_ELSE', 'UNPOSTED')).toBe('unknown');
    expect(settlementStatusOf(null, null)).toBe('unknown');
  });
});

describe('detectIssues — blocker', () => {
  // Chi tiết của nhãn gộp nằm ở khối "thông tin thanh toán gộp một nhãn".
  it('lệch căn cứ là vướng', () => {
    expect(detectIssues(goc({ basis: { kind: 'mismatch', amount: 900_000 } }), '2026-09'))
      .toContain('AMOUNT_MISMATCH');
  });
  it('đọc căn cứ LỖI là vướng — không được coi là phiếu sạch', () => {
    expect(detectIssues(goc({ basis: { kind: 'unavailable', reason: 'không đủ quyền' } }), '2026-09'))
      .toContain('BASIS_UNAVAILABLE');
  });
  it('có yêu cầu bổ sung chưa xử lý là vướng', () => {
    expect(detectIssues(goc({ supplementPending: true }), '2026-09'))
      .toContain('SUPPLEMENT_PENDING');
  });
});

describe('detectIssues — chỉ cảnh báo, KHÔNG chặn', () => {
  it('tồn kỳ cũ là cảnh báo', () => {
    const issues = detectIssues(goc({ eventDate: '2026-08-31' }), '2026-09');
    expect(issues).toContain('OLD_PERIOD');
    expect(isBlocker('OLD_PERIOD')).toBe(false);
  });
  it('loại không có công thức căn cứ không bị chặn', () => {
    const r = goc({ kind: 'bonus', basis: { kind: 'not-applicable' } });
    expect(detectIssues(r, '2026-09')).toContain('BASIS_NOT_APPLICABLE');
    expect(isBlocker('BASIS_NOT_APPLICABLE')).toBe(false);
  });
  it('chưa tra được căn cứ ở mức danh sách không chặn', () => {
    const r = goc({ basis: { kind: 'not-found', reason: 'chưa tra ở danh sách' } });
    expect(detectIssues(r, '2026-09')).toContain('BASIS_NOT_FOUND');
    expect(isBlocker('BASIS_NOT_FOUND')).toBe(false);
  });
});

// Phân loại là việc HIỂN THỊ của khu này; phiếu thì vẫn là phiếu hợp lệ bên Thu
// chi, và ở đây không có cách nào "sửa phân loại".
describe('detectIssues — cần đối chiếu phân loại', () => {
  it('xung đột dấu phân loại ra nhãn cảnh báo, KHÔNG xếp vào Cần rà soát', () => {
    const r = goc({ kindConflict: true });
    expect(detectIssues(r, '2026-09')).toContain('CLASSIFICATION_REVIEW');
    expect(isBlocker('CLASSIFICATION_REVIEW')).toBe(false);
    expect(viewStatusOf({ ...r, issues: detectIssues(r, '2026-09') })).toBe('unpaid');
  });

  it('chưa xác định loại cũng ra nhãn đó, không mặc định về Hoàn khách', () => {
    const r = goc({
      kind: 'unknown', kindSource: 'none',
      basis: { kind: 'not-found', reason: 'Chưa xác định loại nên chưa tra được căn cứ' },
    });
    expect(detectIssues(r, '2026-09')).toContain('CLASSIFICATION_REVIEW');
  });

  it('phân loại rõ ràng thì KHÔNG gắn nhãn', () => {
    expect(detectIssues(goc(), '2026-09')).not.toContain('CLASSIFICATION_REVIEW');
  });

  it('nhãn phân loại đứng TRƯỚC nhãn căn cứ — bảng chỉ hiện issues[0]', () => {
    const r = goc({
      kind: 'unknown', kindConflict: true,
      basis: { kind: 'not-found', reason: 'chưa tra' },
    });
    expect(detectIssues(r, '2026-09')[0]).toBe('CLASSIFICATION_REVIEW');
  });

  it('tên loại "chưa xác định" là một nhãn riêng, không mượn nhãn của ba loại kia', () => {
    expect(KIND_LABEL.unknown).toBe('Chưa xác định loại');
    expect(new Set(Object.values(KIND_LABEL)).size).toBe(Object.keys(KIND_LABEL).length);
  });
});

describe('detectIssues — thông tin thanh toán gộp một nhãn', () => {
  const thieu = (p: Partial<SettlementRow>) => detectIssues(goc(p), '2026-09');

  it('thiếu BẤT KỲ mảnh nào cũng ra đúng MỘT nhãn chung', () => {
    for (const p of [
      { recipientName: null }, { recipientName: '  ' },
      { bankName: null }, { bankName: '' },
      { bankAccount: null }, { bankAccount: '' },
    ] as Partial<SettlementRow>[]) {
      expect(thieu(p), JSON.stringify(p)).toContain('MISSING_PAYMENT_INFO');
    }
  });

  it('thiếu cả ba vẫn chỉ MỘT nhãn, không phải ba', () => {
    const is = thieu({ recipientName: null, bankName: null, bankAccount: null });
    expect(is.filter((i) => i === 'MISSING_PAYMENT_INFO')).toHaveLength(1);
  });

  it('đủ cả ba thì không có nhãn nào', () => {
    expect(thieu({})).not.toContain('MISSING_PAYMENT_INFO');
  });

  it('ẢNH ĐÍNH KÈM miễn hẳn điều kiện này — phiếu không còn vướng', () => {
    const p = { recipientName: null, bankName: null, bankAccount: null };
    expect(thieu(p)).toContain('MISSING_PAYMENT_INFO');
    const coAnh = { ...p, attachments: ['anh.jpg'], hasAttachment: true };
    expect(thieu(coAnh)).not.toContain('MISSING_PAYMENT_INFO');
    expect(viewStatusOf(goc({ ...coAnh, issues: thieu(coAnh) }))).toBe('unpaid');
  });

  it('thiếu thông tin thanh toán LÀ blocker', () => {
    expect(isBlocker('MISSING_PAYMENT_INFO')).toBe(true);
  });
});

describe('detectIssues — trạng thái đã đóng', () => {
  it('dòng đã chi không mang vướng mắc nhắc việc', () => {
    const issues = detectIssues(
      goc({ status: 'paid', bankAccount: '', recipientName: null, eventDate: '2026-01-01' }),
      '2026-09');
    expect(issues).not.toContain('MISSING_PAYMENT_INFO');
    expect(issues).not.toContain('OLD_PERIOD');
  });
  it('dòng đã huỷ không mang vướng mắc nào', () => {
    expect(detectIssues(goc({ status: 'cancelled', bankAccount: '' }), '2026-09')).toEqual([]);
  });
  it('thuần: gọi hai lần cho kết quả giống nhau', () => {
    const r = goc({ bankAccount: '' });
    expect(detectIssues(r, '2026-09')).toEqual(detectIssues(r, '2026-09'));
  });
});

describe('supplementPending', () => {
  const n = (s: string) => ({ note: s });
  it('không ghi chú nào thì không treo', () => {
    expect(supplementPending([])).toBe(false);
  });
  it('ghi chú thường không đổi làn', () => {
    expect(supplementPending([n('Đã gọi cho sale')])).toBe(false);
  });
  it('dấu cần bổ sung làm treo', () => {
    expect(supplementPending([n(`${DAU_CAN_BO_SUNG} thiếu ảnh chứng từ`)])).toBe(true);
  });
  it('dấu đã bổ sung gỡ treo', () => {
    expect(supplementPending([
      n(`${DAU_CAN_BO_SUNG} thiếu ảnh`), n(`${DAU_DA_BO_SUNG} đã đính ảnh`),
    ])).toBe(false);
  });
  it('yêu cầu lần hai sau khi đã bổ sung thì treo lại', () => {
    expect(supplementPending([
      n(`${DAU_CAN_BO_SUNG} thiếu ảnh`), n(`${DAU_DA_BO_SUNG} đã đính`),
      n(`${DAU_CAN_BO_SUNG} ảnh mờ, chụp lại`),
    ])).toBe(true);
  });
  it('ghi chú thường xen giữa không làm mất dấu', () => {
    expect(supplementPending([
      n(`${DAU_CAN_BO_SUNG} thiếu ảnh`), n('Đang liên hệ chủ nhà'),
    ])).toBe(true);
  });
  it('dấu phải ở ĐẦU, nằm giữa thì không tính', () => {
    expect(supplementPending([n(`ghi chú ${DAU_CAN_BO_SUNG} gì đó`)])).toBe(false);
  });
  it('ghi chú null không nổ', () => {
    expect(supplementPending([{ note: null }])).toBe(false);
  });
});

describe('sumOnVoucher', () => {
  it('cộng số trên phiếu, không cộng số căn cứ', () => {
    expect(sumOnVoucher([
      goc({ amount: 100, basis: { kind: 'mismatch', amount: 999 } }),
      goc({ key: 'k2', amount: 50 }),
    ])).toBe(150);
  });
  it('bỏ qua dòng đã huỷ', () => {
    expect(sumOnVoucher([
      goc({ amount: 100 }), goc({ key: 'k2', amount: 50, status: 'cancelled' }),
    ])).toBe(100);
  });
  it('danh sách rỗng ra 0', () => {
    expect(sumOnVoucher([])).toBe(0);
  });
});

// ── Từ vựng hiển thị (bản thiết kế 03) ─────────────────────────────────────

describe('viewStatusOf', () => {
  const xem = (p: Partial<SettlementRow>) => {
    const r = goc(p);
    return viewStatusOf({ ...r, issues: detectIssues(r, '2026-09') });
  };
  it('phiếu Chưa chi còn vướng thì xếp vào Cần rà soát, chữ trạng thái vẫn là Chưa chi', () => {
    expect(xem({ recipientName: null })).toBe('review');
    expect(xem({ basis: { kind: 'unavailable', reason: 'lỗi mạng' } })).toBe('review');
    expect(STATUS_STYLE.review.nhan).toBe('Chưa chi');
    expect(STATUS_STYLE.unpaid.nhan).toBe('Chưa chi');
  });
  it('chỉ có CẢNH BÁO (tồn kỳ cũ, chưa có căn cứ) thì không phải rà soát', () => {
    expect(xem({ eventDate: '2026-07-15' })).toBe('unpaid');
    expect(xem({ kind: 'bonus', basis: { kind: 'not-applicable' } })).toBe('unpaid');
    expect(xem({ basis: { kind: 'not-found', reason: 'chưa tra' } })).toBe('unpaid');
  });
  it('chưa đối chiếu xong hoặc đối chiếu lỗi thì xếp vào Cần rà soát', () => {
    expect(viewStatusOf(goc({ validationState: 'loading' }))).toBe('review');
    expect(viewStatusOf(goc({ validationState: 'error' }))).toBe('review');
    expect(viewStatusOf(goc({ validationState: 'ready' }))).toBe('unpaid');
  });
  it('phiếu đã xong thì giữ nguyên trạng thái, không có Cần rà soát', () => {
    for (const status of ['paid', 'noncash', 'cancelled', 'unknown'] as const) {
      expect(viewStatusOf(goc({ status, issues: ['MISSING_PAYMENT_INFO'] })), status).toBe(status);
    }
  });
});

describe('matchStatus', () => {
  it('bộ lọc "Chưa chi" gồm mọi phiếu Chưa chi, kể cả phiếu cần rà soát', () => {
    expect(matchStatus('review', 'open')).toBe(true);
    expect(matchStatus('unpaid', 'open')).toBe(true);
    for (const v of ['paid', 'cancelled', 'noncash', 'unknown'] as const) {
      expect(matchStatus(v, 'open')).toBe(false);
    }
  });
  // ⚠ ĐỔI CÓ CHỦ Ý (T5, plan §3.4). Bản trước cho 'noncash' lọt vào bộ lọc
  // 'paid' trong khi THẺ SỐ chỉ cộng 'paid' — nên thẻ hiện 0đ/0 phiếu ngay trên
  // một cái bảng đang có ba dòng. Ghi nhận nội bộ là bộ lọc/stat RIÊNG.
  it('"Đã chi" KHÔNG nuốt phiếu ghi nhận nội bộ — hai bộ lọc tách hẳn', () => {
    expect(matchStatus('paid', 'paid')).toBe(true);
    expect(matchStatus('noncash', 'paid')).toBe(false);
    expect(matchStatus('noncash', 'noncash')).toBe(true);
    expect(matchStatus('paid', 'noncash')).toBe(false);
  });
  it('"Tất cả" nhận mọi trạng thái, KỂ CẢ không xác định', () => {
    for (const v of ['review', 'unpaid', 'noncash', 'paid', 'cancelled', 'unknown'] as ViewStatus[]) {
      expect(matchStatus(v, 'all'), v).toBe(true);
    }
  });
  it('không xác định có bộ lọc riêng để soi, không bị giấu', () => {
    expect(matchStatus('unknown', 'unknown')).toBe(true);
    expect(matchStatus('paid', 'unknown')).toBe(false);
    expect(STATUS_FILTER_LABEL.unknown).toBeTruthy();
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// BA PHẠM VI KỲ (plan §3.4) — chủ đã chốt: việc chưa xong có ba lựa chọn, còn
// Đã chi chỉ có hai. Phạm vi là ENUM; kỳ tham chiếu là `period` của trang. Không
// có bản sao chuỗi tháng nào trong state, nên đổi kỳ chung không để lại rác.
// ═══════════════════════════════════════════════════════════════════════════

describe('periodScopeOptions', () => {
  const BA: PeriodScope[] = ['current', 'prior', 'all'];
  const HAI: PeriodScope[] = ['current', 'all'];

  it('việc chưa xong có đủ ba phạm vi', () => {
    for (const f of ['open', 'review'] as StatusFilter[]) {
      expect(periodScopeOptions(f), f).toEqual(BA);
    }
  });

  it('Đã chi chỉ có Kỳ hiện tại và Tất Cả — KHÔNG có Tồn Cũ', () => {
    expect(periodScopeOptions('paid')).toEqual(HAI);
    expect(periodScopeOptions('paid')).not.toContain('prior');
  });

  it('các trạng thái lịch sử khác cũng chỉ hai', () => {
    for (const f of ['noncash', 'cancelled', 'unknown'] as StatusFilter[]) {
      expect(periodScopeOptions(f), f).toEqual(HAI);
    }
  });

  it('Tất cả trạng thái vẫn mở Tồn Cũ (chọn xong sẽ về Chưa chi)', () => {
    expect(periodScopeOptions('all')).toEqual(BA);
  });
});

describe('periodScopeLabel', () => {
  it('nhãn kỳ hiện tại mang đúng kỳ tham chiếu của trang', () => {
    expect(periodScopeLabel('current', '2026-09')).toBe('Kỳ hiện tại (09/2026)');
    expect(periodScopeLabel('current', '2026-12')).toBe('Kỳ hiện tại (12/2026)');
    expect(periodScopeLabel('prior', '2026-09')).toBe('Tồn Cũ');
    expect(periodScopeLabel('all', '2026-09')).toBe('Tất Cả');
  });
});

// MỘT normalizer duy nhất cho thẻ số, dropdown trạng thái và chip — nếu mỗi chỗ
// tự chữa theo cách riêng thì sẽ có chỗ quên, và chỗ quên đó để lại scope 'prior'
// ẩn sau một trạng thái lịch sử ⇒ bảng rỗng mà không ai hiểu vì sao.
describe('normalisePeriodFilter', () => {
  it('Tồn Cũ + Đã chi: phạm vi tự về Kỳ hiện tại', () => {
    expect(normalisePeriodFilter({ scope: 'prior', status: 'paid' }))
      .toEqual({ scope: 'current', status: 'paid' });
  });

  it('cùng luật đó cho Ghi nhận nội bộ / Đã huỷ / Không xác định', () => {
    for (const status of ['noncash', 'cancelled', 'unknown'] as StatusFilter[]) {
      expect(normalisePeriodFilter({ scope: 'prior', status }), status)
        .toEqual({ scope: 'current', status });
    }
  });

  it('Tồn Cũ + Tất cả trạng thái: về Chưa chi, GIỮ phạm vi Tồn Cũ', () => {
    expect(normalisePeriodFilter({ scope: 'prior', status: 'all' }))
      .toEqual({ scope: 'prior', status: 'open' });
  });

  it('việc chưa xong ở Tồn Cũ thì giữ nguyên', () => {
    for (const status of ['open', 'review'] as StatusFilter[]) {
      expect(normalisePeriodFilter({ scope: 'prior', status }), status)
        .toEqual({ scope: 'prior', status });
    }
  });

  it('Kỳ hiện tại và Tất Cả không bị đụng vào', () => {
    for (const scope of ['current', 'all'] as PeriodScope[]) {
      for (const status of ['open', 'paid', 'noncash', 'all'] as StatusFilter[]) {
        expect(normalisePeriodFilter({ scope, status }), `${scope}/${status}`)
          .toEqual({ scope, status });
      }
    }
  });

  it('thuần và bất động: chạy hai lần bằng chạy một lần', () => {
    for (const scope of ['current', 'prior', 'all'] as PeriodScope[]) {
      for (const status of ['open', 'all', 'review', 'paid', 'noncash', 'cancelled', 'unknown'] as StatusFilter[]) {
        const mot = normalisePeriodFilter({ scope, status });
        expect(normalisePeriodFilter(mot), `${scope}/${status}`).toEqual(mot);
        // Và kết quả phải luôn là một tổ hợp HỢP LỆ theo bảng lựa chọn.
        expect(periodScopeOptions(mot.status), `${scope}/${status}`).toContain(mot.scope);
      }
    }
  });
});

describe('periodAxisOf — trục ngày xét kỳ theo trạng thái', () => {
  it('Đã chi xét theo ngày GHI SỔ, không phải ngày phiếu', () => {
    expect(periodAxisOf('paid')).toBe('posted');
  });
  it('mọi trạng thái còn lại xét theo ngày phiếu', () => {
    for (const v of ['review', 'unpaid', 'noncash', 'cancelled', 'unknown'] as ViewStatus[]) {
      expect(periodAxisOf(v), v).toBe('voucher');
    }
  });
  it('phiếu chưa chi không mang nhãn ngày chi', () => {
    expect(periodDateOf(goc({ status: 'noncash', postedOn: '2026-09-09' }), 'noncash'))
      .toBe('2026-09-10');
  });
});

describe('matchScope', () => {
  const chuaChi = (p: Partial<SettlementRow> = {}) => goc({ status: 'unpaid', ...p });
  const daChi = (p: Partial<SettlementRow> = {}) =>
    goc({ status: 'paid', approvalStatus: 'APPROVED', postingStatus: 'POSTED', ...p });

  it('Tất Cả không loại ngầm thứ gì — kể cả đã huỷ và không xác định', () => {
    for (const r of [
      chuaChi(), daChi({ postedOn: '2020-01-01' }),
      goc({ status: 'cancelled' }), goc({ status: 'unknown' }),
      goc({ status: 'noncash' }),
      chuaChi({ eventDate: null }), daChi({ postedOn: null }),
    ]) {
      expect(matchScope(r, 'all', '2026-09'), r.status).toBe('in');
    }
  });

  it('Kỳ hiện tại: việc chưa xong xét theo ngày phiếu, chuẩn ở mốc 31/08–01/09', () => {
    expect(matchScope(chuaChi({ eventDate: '2026-08-31' }), 'current', '2026-09')).toBe('out');
    expect(matchScope(chuaChi({ eventDate: '2026-09-01' }), 'current', '2026-09')).toBe('in');
    expect(matchScope(chuaChi({ eventDate: '2026-09-30' }), 'current', '2026-09')).toBe('in');
    expect(matchScope(chuaChi({ eventDate: '2026-10-01' }), 'current', '2026-09')).toBe('out');
  });

  // Đây là cái sai số 3 trong bản cũ: chọn tháng thì query lọc `voucher_date`,
  // nên phiếu lập tháng 8 mà CHI tháng 9 biến mất khỏi kỳ 9.
  it('Đã chi xét theo posted_on: phiếu tháng 8 chi tháng 9 thuộc kỳ 9', () => {
    const r = daChi({ eventDate: '2026-08-20', postedOn: '2026-09-03' });
    expect(matchScope(r, 'current', '2026-09')).toBe('in');
    expect(matchScope(r, 'current', '2026-08')).toBe('out');
  });

  it('Đã chi mà không đọc được posted_on là CHƯA XÁC ĐỊNH, không phải ngoài kỳ', () => {
    const r = daChi({ eventDate: '2026-08-20', postedOn: null });
    expect(matchScope(r, 'current', '2026-09')).toBe('undetermined');
    // và tuyệt đối không bị đẩy thành tồn kỳ cũ theo ngày phiếu.
    expect(matchScope(r, 'prior', '2026-09')).toBe('out');
    expect(isOldPeriodWork(r, '2026-09')).toBe(false);
  });

  it('ngày phiếu null là CHƯA XÁC ĐỊNH ở cả hai phạm vi lọc kỳ', () => {
    expect(matchScope(chuaChi({ eventDate: null }), 'current', '2026-09')).toBe('undetermined');
    expect(matchScope(chuaChi({ eventDate: null }), 'prior', '2026-09')).toBe('undetermined');
  });

  it('ngày tương lai không bị nhét vào kỳ hiện tại, cũng không thành tồn cũ', () => {
    const r = chuaChi({ eventDate: '2027-03-01' });
    expect(matchScope(r, 'current', '2026-09')).toBe('out');
    expect(matchScope(r, 'prior', '2026-09')).toBe('out');
    expect(matchScope(r, 'all', '2026-09')).toBe('in');
  });

  it('Tồn Cũ: chỉ việc CHƯA XONG và ngày phiếu trước đầu kỳ', () => {
    expect(matchScope(chuaChi({ eventDate: '2026-08-31' }), 'prior', '2026-09')).toBe('in');
    expect(matchScope(chuaChi({ eventDate: '2026-09-01' }), 'prior', '2026-09')).toBe('out');
    // Cần rà soát vẫn là phiếu Chưa chi ⇒ vẫn là việc chưa xong.
    const raSoat = goc({ eventDate: '2026-07-01', issues: ['MISSING_PAYMENT_INFO'] });
    expect(viewStatusOf(raSoat)).toBe('review');
    expect(matchScope(raSoat, 'prior', '2026-09')).toBe('in');
  });

  it('Tồn Cũ KHÔNG chứa đã chi / ghi nhận nội bộ / đã huỷ / không xác định', () => {
    for (const status of ['paid', 'noncash', 'cancelled', 'unknown'] as const) {
      const r = goc({ status, eventDate: '2026-05-05', postedOn: '2026-05-06' });
      expect(matchScope(r, 'prior', '2026-09'), status).toBe('out');
    }
  });

  it('Kỳ hiện tại + Tồn Cũ KHÁC Tất Cả — Tất Cả còn chứa lịch sử đã xong', () => {
    const daXong = daChi({ eventDate: '2026-05-01', postedOn: '2026-05-02' });
    expect(matchScope(daXong, 'current', '2026-09')).toBe('out');
    expect(matchScope(daXong, 'prior', '2026-09')).toBe('out');
    expect(matchScope(daXong, 'all', '2026-09')).toBe('in');
  });

  it('hoàn tác rồi chi lại: phiếu là ĐÃ CHI của kỳ ghi sổ mới', () => {
    const daDao = goc({ status: 'unpaid', postingStatus: 'REVERSED', eventDate: '2026-08-10' });
    const chiLai = daChi({ eventDate: '2026-08-10', postedOn: '2026-09-05' });
    expect(matchScope(daDao, 'current', '2026-08')).toBe('in');
    expect(matchScope(daDao, 'current', '2026-09')).toBe('out');
    expect(matchScope(chiLai, 'current', '2026-09')).toBe('in');
  });
});

// Ma trận mọi phạm vi × mọi trạng thái × mọi loại khoản. Bất biến cần ghim:
// LOẠI KHOẢN KHÔNG BAO GIỜ đổi việc xếp kỳ. Hoàn khách, hoa hồng, thưởng sale
// hay "chưa xác định loại" đều đi theo cùng một trục ngày của trạng thái.
describe('ma trận phạm vi × trạng thái × loại khoản', () => {
  const SCOPES: PeriodScope[] = ['current', 'prior', 'all'];
  const TRANG_THAI = [
    { status: 'unpaid', issues: [] as SettlementRow['issues'] },
    { status: 'unpaid', issues: ['MISSING_PAYMENT_INFO'] as SettlementRow['issues'] },
    { status: 'paid', issues: [] as SettlementRow['issues'] },
    { status: 'noncash', issues: [] as SettlementRow['issues'] },
    { status: 'cancelled', issues: [] as SettlementRow['issues'] },
    { status: 'unknown', issues: [] as SettlementRow['issues'] },
  ] as const;
  const LOAI = ['refund', 'commission', 'bonus', 'unknown'] as const;
  const NGAY = [
    { eventDate: '2026-08-31', postedOn: '2026-08-31' },
    { eventDate: '2026-09-01', postedOn: '2026-09-01' },
    { eventDate: '2026-08-20', postedOn: '2026-09-03' },
    { eventDate: '2027-01-01', postedOn: '2027-01-01' },
    { eventDate: null, postedOn: null },
    { eventDate: '2026-09-05', postedOn: null },
  ];

  it('loại khoản không ảnh hưởng phép xếp kỳ ở bất kỳ ô nào', () => {
    for (const scope of SCOPES) {
      for (const tt of TRANG_THAI) {
        for (const ngay of NGAY) {
          const ket = LOAI.map((kind) =>
            matchScope(goc({ ...tt, ...ngay, kind }), scope, '2026-09'));
          expect(new Set(ket).size, `${scope}/${tt.status}/${JSON.stringify(ngay)}`).toBe(1);
        }
      }
    }
  });

  it('mọi ô trả đúng một trong ba kết quả, và Tất Cả luôn là "in"', () => {
    for (const scope of SCOPES) {
      for (const tt of TRANG_THAI) {
        for (const ngay of NGAY) {
          const r = goc({ ...tt, ...ngay });
          const k = matchScope(r, scope, '2026-09');
          expect(['in', 'out', 'undetermined'], `${scope}/${tt.status}`).toContain(k);
          if (scope === 'all') expect(k, `${scope}/${tt.status}`).toBe('in');
          // Tồn Cũ chỉ chứa việc chưa xong — không ô nào phá luật này.
          if (scope === 'prior' && k === 'in') {
            expect(VIEC_CHUA_XONG.has(viewStatusOf(r)), tt.status).toBe(true);
          }
        }
      }
    }
  });
});

describe('isOldPeriodWork — nhãn tồn chỉ gắn cho việc còn phải làm', () => {
  it('việc chưa xong của kỳ trước là tồn', () => {
    expect(isOldPeriodWork(goc({ eventDate: '2026-08-31' }), '2026-09')).toBe(true);
  });
  it('phiếu đã xong KHÔNG bị gắn nhãn tồn', () => {
    for (const status of ['paid', 'noncash', 'cancelled', 'unknown'] as const) {
      expect(isOldPeriodWork(goc({ status, eventDate: '2026-01-01' }), '2026-09'), status).toBe(false);
    }
  });
  it('việc chưa xong của chính kỳ này không phải tồn', () => {
    expect(isOldPeriodWork(goc({ eventDate: '2026-09-01' }), '2026-09')).toBe(false);
  });
  it('ngày phiếu null không bị suy thành tồn kỳ cũ', () => {
    expect(isOldPeriodWork(goc({ eventDate: null }), '2026-09')).toBe(false);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// THẺ SỐ KHI KHÔNG ĐỌC ĐƯỢC BÚT TOÁN
//
// Đo thật trên org THẬT: tài khoản chủ công ty thấy 1139 phiếu chi đã ghi sổ
// nhưng 0 dòng `income_expense_postings` (policy đòi binding CUSTODIAN đúng sổ).
// Nên "không đọc được ngày chi" phải là một TRẠNG THÁI của thẻ, không phải số 0.
// ═══════════════════════════════════════════════════════════════════════════

describe('statValue', () => {
  const daChi = (postedOn: string | null, amount = 1_000_000, key = 'k') =>
    goc({ key, status: 'paid', postedOn, amount });

  it('Tồn Cũ: thẻ lịch sử nói KHÔNG ÁP DỤNG, không nói 0đ', () => {
    expect(statValue({
      rows: [daChi('2026-09-02')], views: ['paid'], scope: 'prior', period: '2026-09', needsPosting: true,
    })).toEqual({ kind: 'na' });
  });

  it('Tồn Cũ: thẻ VIỆC CHƯA XONG vẫn phải có số thật', () => {
    expect(statValue({
      rows: [goc({ amount: 500_000, eventDate: '2026-08-15' })],
      views: ['review', 'unpaid'], scope: 'prior', period: '2026-09', needsPosting: false,
    })).toEqual({ kind: 'number', count: 1, total: 500_000 });
  });

  it('Kỳ hiện tại mà thiếu posted_on: CHƯA ĐỦ DỮ LIỆU, không phải 0đ', () => {
    expect(statValue({
      rows: [daChi(null)], views: ['paid'], scope: 'current', period: '2026-09', needsPosting: true,
    })).toEqual({ kind: 'insufficient' });
  });

  // ⚠ TÁCH CHỨNG MINH ĐƯỢC KHỎI CHƯA CHỨNG MINH ĐƯỢC — không gộp rồi dán nhãn.
  //
  // Bản trước cộng CẢ phiếu không đọc được ngày ghi sổ vào "Đã chi thực tế" rồi
  // treo một chữ "(chưa xác minh)" lên tổng. Hai hệ quả, cái nào cũng tệ:
  //   A. Tài khoản chủ công ty (đo thật: 1139 phiếu POSTED, 0 dòng bút toán) sẽ
  //      thấy mệnh giá của cả 1139 phiếu hiện ra dưới nhãn tiền đã rời két,
  //      trong khi KHÔNG một đồng nào chứng minh được.
  //   B. 499/500 phiếu đọc được ngày, một phiếu không: cả 500 sập vào một con số
  //      dưới một cái nhãn — mất luôn 499 phiếu lẽ ra đối chiếu được.
  // Tiền chỉ cộng phần CHỨNG MINH ĐƯỢC; phần còn lại là một SỐ ĐẾM, không tiền.
  it('Tất Cả: tiền chỉ cộng phần chứng minh được, phần còn lại là SỐ ĐẾM', () => {
    expect(statValue({
      rows: [daChi(null, 1_000_000, 'a'), daChi('2026-09-02', 2_000_000, 'b')],
      views: ['paid'], scope: 'all', period: '2026-09', needsPosting: true,
    })).toEqual({ kind: 'unverified', count: 1, total: 2_000_000, unverifiedCount: 1 });
  });

  it('499 phiếu đối chiếu được KHÔNG bị một phiếu thiếu ngày kéo sập', () => {
    const ds = Array.from({ length: 499 }, (_, i) => daChi('2026-09-02', 1_000, `ok${i}`));
    ds.push(daChi(null, 777_000, 'thieu'));
    expect(statValue({
      rows: ds, views: ['paid'], scope: 'all', period: '2026-09', needsPosting: true,
    })).toEqual({ kind: 'unverified', count: 499, total: 499_000, unverifiedCount: 1 });
  });

  it('không chứng minh được phiếu nào: tiền là 0 NHƯNG số đếm nói rõ còn bao nhiêu', () => {
    const ds = Array.from({ length: 3 }, (_, i) => daChi(null, 5_000_000, `x${i}`));
    expect(statValue({
      rows: ds, views: ['paid'], scope: 'all', period: '2026-09', needsPosting: true,
    })).toEqual({ kind: 'unverified', count: 0, total: 0, unverifiedCount: 3 });
  });

  it('Tất Cả mà đọc đủ ngày thì là con số thật, không treo nhãn chưa xác minh', () => {
    expect(statValue({
      rows: [daChi('2026-05-02', 1_000_000, 'a'), daChi('2026-09-02', 2_000_000, 'b')],
      views: ['paid'], scope: 'all', period: '2026-09', needsPosting: true,
    })).toEqual({ kind: 'number', count: 2, total: 3_000_000 });
  });

  it('đọc đủ ngày chi thì là một con số thật', () => {
    expect(statValue({
      rows: [daChi('2026-09-02', 1_000_000, 'a'), daChi('2026-09-03', 2_000_000, 'b')],
      views: ['paid'], scope: 'current', period: '2026-09', needsPosting: true,
    })).toEqual({ kind: 'number', count: 2, total: 3_000_000 });
  });

  it('không có phiếu đã chi nào thì 0 là kết quả THẬT, không phải thiếu dữ liệu', () => {
    expect(statValue({
      rows: [goc()], views: ['paid'], scope: 'current', period: '2026-09', needsPosting: true,
    })).toEqual({ kind: 'number', count: 0, total: 0 });
  });

  it('thẻ không phụ thuộc bút toán thì không bao giờ báo thiếu dữ liệu', () => {
    expect(statValue({
      rows: [goc({ status: 'noncash', amount: 9_000_000 })],
      views: ['noncash'], scope: 'all', period: '2026-09', needsPosting: false,
    })).toEqual({ kind: 'number', count: 1, total: 9_000_000 });
  });

  it('phiếu đã chi KHÔNG bị hạ xuống Chưa chi chỉ vì thiếu bút toán', () => {
    const r = daChi(null);
    expect(viewStatusOf(r)).toBe('paid');
    expect(matchStatus(viewStatusOf(r), 'open')).toBe(false);
  });
});

describe('định dạng', () => {
  it('fmtCompact rút gọn từ 1 triệu trở lên', () => {
    expect(fmtCompact(13_472_000)).toBe('13,47 tr');
    expect(fmtCompact(999_000)).toBe('999.000 đ');
  });
  it('fmtMoney làm tròn, không để số lẻ lọt ra giao diện tiền', () => {
    expect(fmtMoney(1_234_567.89)).toBe('1.234.568 đ');
  });
  it('fmtNgay đọc được cả chuỗi ISO có giờ', () => {
    expect(fmtNgay('2026-09-13')).toBe('13/09/2026');
    expect(fmtNgay('2026-09-13T17:00:00.000Z')).toBe('13/09/2026');
    expect(fmtNgay(null)).toBe('—');
  });
  it('boDau cho phép gõ không dấu vẫn tìm ra', () => {
    expect(boDau('Nguyễn Minh An')).toBe('nguyen minh an');
  });
});
