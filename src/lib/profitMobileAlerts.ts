// =============================================================================
// Gom cảnh báo của Báo cáo Lợi Nhuận bản ĐIỆN THOẠI (tab BC Thu Chi) — chủ yêu cầu 05/12/2026:
// "các mục thông báo, báo động ở đầu quá nhiều … gom lại, cần thì bấm vào để xem, tập trung cho
// hiển thị thu chi số liệu". Thiết kế: claude.ai/artifact MGecEpFsadUB7jAVBVioAh.
//
// Đầu màn chỉ còn MỘT dải (màu theo mục nặng nhất); chạm dải mở tấm liệt kê mọi mục, chia 3 nhóm:
//   - "skew": đã so và số tổng thực sự lệch.
//   - "todo": việc nên đối chiếu, bao gồm nguồn chưa tải được.
//   - "info": để biết.
// Module thuần — không tự tải dữ liệu; trang truyền kết quả các bộ dò đã có vào.
// =============================================================================

import { commissionNeedsReview, type CommissionCheckVoucher, type ProfitCommissionCheck } from '@/lib/profitCommissionChecks';
import { FEE_HISTORY_NOTE, fixedFeeNotice, fixedFeeReviewNotice, type ProfitReportChecksResult, type RoomNotesSummary } from '@/lib/profitReportChecks';
import { pendingVoucherLabel, type ProfitVerificationVisualState } from '@/lib/profitVerification';

export type MobileAlertGroup = 'skew' | 'todo' | 'info';
/** Phần chi tiết mở khi chạm mục; null = mục chỉ để đọc. */
export type MobileAlertDetail = 'verify' | 'missing' | 'short' | 'duplicate' | 'over' | 'review' | 'stale' | 'postLock' | 'commission' | `room-${string}` | null;

export interface MobileAlertItem {
  key: string;
  group: MobileAlertGroup;
  title: string;
  sub: string;
  /** Số/tiền gọn ở cột phải (vd "≈18,5tr", "4 phòng"). */
  value: string | null;
  detail: MobileAlertDetail;
  /** false: chỉ là lối vào để xem (vd danh sách hoa hồng không có gì cần đối chiếu) — không đếm vào dải. */
  counted: boolean;
}

export type CommissionAlertState =
  | { status: 'off' }
  | { status: 'pending' }
  | { status: 'error' }
  | { status: 'ready'; contracts: number; vouchers: number; missing: number; unverified: number; completeVisibility: boolean };

/** Đếm như dòng tóm tắt của ProfitCommissionChecks (reviewSummary): phiếu cần đối chiếu gồm cả phiếu chưa gắn
 *  hợp đồng; "chưa xác minh" chỉ tính hợp đồng chưa có phiếu nào. */
export function commissionAlertCounts(data: {
  rows: readonly ProfitCommissionCheck[]; orphans: readonly CommissionCheckVoucher[]; completeVisibility: boolean;
}): Extract<CommissionAlertState, { status: 'ready' }> {
  const issues = data.rows.filter(commissionNeedsReview);
  return {
    status: 'ready',
    contracts: data.rows.length,
    vouchers: issues.reduce((n, row) => n + row.vouchers.length, data.orphans.length),
    missing: data.rows.filter((row) => row.state === 'MISSING').length,
    unverified: issues.filter((row) => row.state === 'UNVERIFIED' && row.vouchers.length === 0).length,
    completeVisibility: data.completeVisibility,
  };
}

export interface MobileAlertsInput {
  checks: ProfitReportChecksResult | null | undefined;
  room: RoomNotesSummary | null | undefined;
  roomItems?: readonly MobileAlertItem[];
  postLock: { count: number; income: number; expense: number; isError: boolean };
  commission: CommissionAlertState;
  pending: { count: number; income: number; expense: number };
  /** Đối chiếu số tổng, tách lỗi nguồn khỏi số liệu lệch. */
  verifyState: ProfitVerificationVisualState;
  /** Số liệu trang hoặc dữ liệu của bộ dò còn đang tải ⇒ chưa được báo "không có gì". */
  pageLoading: boolean;
  /** Bộ dò không chạy được vì lỗi tải (vd "chi cố định") ⇒ báo ra, không im lặng. */
  unchecked: readonly { source: string; group: 'info' | 'todo' }[];
  fmt: (n: number) => string;
}

export type MobileAlertBar =
  | { kind: 'none' }
  | { kind: 'checking'; text: string }
  /** Không có cảnh báo nhưng có thứ để xem (chi cố định đủ, danh sách hoa hồng) — dải trắng, chạm mở tấm. */
  | { kind: 'ok'; text: string }
  | { kind: 'alerts'; tone: 'red' | 'amber' | 'neutral'; lead: string; rest: string | null };

export interface MobileAlerts {
  items: MobileAlertItem[];
  counts: Record<MobileAlertGroup, number>;
  bar: MobileAlertBar;
  /** Dòng trấn an ở cuối tấm (vd "Chi cố định đủ ở 5 toà") — không đếm vào dải. */
  footnotes: string[];
}

export function buildMobileProfitAlerts(input: MobileAlertsInput): MobileAlerts {
  const { checks, room, postLock, commission, pending, fmt } = input;
  const feeReview = checks && fixedFeeReviewNotice(checks.fixedFees);
  const items: MobileAlertItem[] = [];
  const push = (it: Omit<MobileAlertItem, 'counted'> & { counted?: boolean }) => items.push({ counted: true, ...it });

  // ── Làm lệch số lợi nhuận ──
  if (!postLock.isError && input.verifyState === 'ERROR') {
    push({ key: 'verify', group: 'skew', title: 'Số tổng đang lệch', sub: 'Chạm để mở thanh đối chiếu', value: null, detail: 'verify' });
  }
  if (checks) {
    const f = checks.fixedFees;
    for (const key of ['missing', 'short', 'over'] as const) {
      const n = fixedFeeNotice(f, key);
      if (!n.cells.length) continue;
      push({ key, group: 'todo', title: n.title, detail: key,
        sub: `${n.buildings} toà · ${n.cells.length} khoản · ${n.vouchers ? n.vouchers + ' phiếu' : 'chưa có phiếu'}`,
        value: n.amount > 0 ? `≈${fmt(n.amount)}` : null });
    }
    if (f.duplicateBuildingCount > 0) {
      push({ key: 'duplicate', group: 'todo', title: 'Nghi trùng chứng từ',
        sub: `${f.duplicateBuildingCount} toà · kiểm tra kỳ gốc và các lần trả`, value: null, detail: 'duplicate' });
    }
    if (f.cells.length && feeReview) {
      const schedule = feeReview.title !== feeReview.deferred ? feeReview.deferred : '';
      push({ key: 'review', group: feeReview.needsReview ? 'todo' : 'info',
        title: feeReview.title,
        sub: [schedule, 'Đã lập, tính chi phí, đã chi và kỳ gốc từng phiếu'].filter(Boolean).join(' · '),
        value: null, detail: 'review',
        counted: Boolean(f.reviewCount || f.incompleteCount) });
    }
  }
  // Sau chốt lỗi thì phép so tổng cũng bị dừng. Chỉ hiện nguồn gây lỗi, vẫn mở được thanh.
  if (postLock.isError) {
    push({
      key: 'post-lock-error', group: 'todo', title: 'Chưa tải được khoản phát sinh sau chốt',
      sub: 'Tháng đã chốt có thể đang cộng cả khoản phát sinh sau chốt. Chạm để mở thanh đối chiếu.', value: null, detail: 'verify',
    });
  } else if (input.verifyState === 'UNAVAILABLE') {
    push({ key: 'verify', group: 'todo', title: 'Chưa kiểm chứng được số tổng', sub: 'Chạm để mở thanh đối chiếu', value: null, detail: 'verify' });
  }

  // ── Việc cần xử lý ──
  input.unchecked.forEach(({ source, group }, i) => push({
    key: `unchecked-${i}`, group, title: `Chưa kiểm tra được ${source}`,
    sub: 'Chưa tải được dữ liệu — tải lại trang để thử lại', value: null, detail: null,
  }));
  if (input.roomItems) items.push(...input.roomItems);
  if (room && !input.roomItems) {
    if (room.missingInvoiceRooms > 0) {
      push({ key: 'no-invoice', group: 'todo', title: 'Phòng chưa có hoá đơn', sub: 'Còn hợp đồng, chưa lập hoá đơn kỳ này', value: `${room.missingInvoiceRooms} phòng`, detail: null });
    }
    if (room.unpaidInvoiceRooms > 0) {
      push({
        key: 'unpaid', group: 'todo', title: 'Hoá đơn chưa thu',
        sub: `${room.unpaidInvoiceRooms} hoá đơn` + (room.overdueInvoiceRooms > 0 ? ` · ${room.overdueInvoiceRooms} quá hạn` : ''),
        value: fmt(room.unpaidInvoiceAmount), detail: null,
      });
    }
    if (room.endedUnsettled > 0) {
      push({ key: 'ended', group: 'todo', title: 'Hợp đồng kết thúc chưa thanh lý', sub: 'Kết thúc trong tháng, chưa quyết toán', value: `${room.endedUnsettled} HĐ`, detail: null });
    }
  }
  if (checks && checks.stalePending.count > 0) {
    const s = checks.stalePending;
    push({
      key: 'stale', group: 'todo', title: `Phiếu ${pendingVoucherLabel(s)} quá ${s.thresholdDays} ngày`,
      sub: `${s.count} phiếu · số chốt lợi nhuận chưa tính`, value: fmt(s.income + s.expense), detail: 'stale',
    });
  }
  if (commission.status === 'error') {
    push({ key: 'commission', group: 'todo', title: 'Hoa hồng theo hợp đồng', sub: 'Chưa tải được kết quả đối chiếu — chạm để thử lại', value: null, detail: 'commission' });
  } else if (commission.status === 'ready') {
    const parts: string[] = [];
    if (commission.missing) parts.push(`${commission.missing} HĐ thiếu phiếu`);
    if (commission.vouchers) parts.push(`${commission.vouchers} phiếu cần đối chiếu`);
    if (commission.unverified) parts.push(`${commission.unverified} HĐ chưa xác minh`);
    if (!commission.completeVisibility) parts.push('giới hạn quyền xem');
    if (parts.length > 0) {
      push({ key: 'commission', group: 'todo', title: 'Hoa hồng theo hợp đồng', sub: parts.join(' · '), value: null, detail: 'commission' });
    } else if (commission.contracts > 0) {
      // Không có gì cần đối chiếu nhưng vẫn giữ lối xem từng hợp đồng và kỳ phiếu như thẻ cũ.
      push({
        key: 'commission', group: 'info', title: 'Hoa hồng theo hợp đồng', sub: 'Không có phiếu cần đối chiếu',
        value: `${commission.contracts} HĐ`, detail: 'commission', counted: false,
      });
    }
  }
  if (!postLock.isError && postLock.count > 0) {
    push({
      key: 'post-lock', group: 'todo', title: 'Phát sinh sau chốt — chưa cộng',
      sub: `thu ${fmt(postLock.income)} · chi ${fmt(postLock.expense)}`, value: `${postLock.count} khoản`, detail: 'postLock',
    });
  }

  // ── Để biết ──
  if (room && !input.roomItems && room.vacantRooms > 0) {
    push({ key: 'vacant', group: 'info', title: 'Phòng trống', sub: 'Xem từng phòng và lý do trong danh sách khoản thu', value: `${room.vacantRooms} phòng`, detail: null });
  }
  if (pending.count > 0) {
    push({
      key: 'pending', group: 'info', title: `Phiếu ${pendingVoucherLabel(pending)} trong tổng`,
      sub: `thu ${fmt(pending.income)} · chi ${fmt(pending.expense)}`, value: `${pending.count} phiếu`, detail: null,
    });
  }

  const footnotes: string[] = [];
  if (checks?.fixedFees.historyIncomplete) {
    footnotes.push(FEE_HISTORY_NOTE);
  } else if (checks && checks.fixedFees.checkedBuildingCount > 0 && checks.fixedFees.issues.length === 0 && !checks.fixedFees.deferredCount) {
    footnotes.push(`Chi cố định đủ ở ${checks.fixedFees.checkedBuildingCount} toà`);
  }

  const counts: Record<MobileAlertGroup, number> = { skew: 0, todo: 0, info: 0 };
  for (const it of items) if (it.counted) counts[it.group]++;

  // Chưa kiểm xong thì không được im lặng như "không có gì" (thiết kế màn 5).
  const checking = input.pageLoading || commission.status === 'pending';
  let bar: MobileAlertBar;
  // Đã có kết luận nhưng bộ dò khác còn đang tải ⇒ ghi kèm, vì dải còn có thể đổi màu.
  const more = (rest: string | null) => (checking ? (rest ? `${rest} · đang kiểm tra thêm` : 'đang kiểm tra thêm') : rest);
  if (counts.skew > 0) {
    const rest = counts.todo > 0 ? `${counts.todo} nên đối chiếu` : counts.info > 0 ? `${counts.info} ghi chú` : null;
    bar = { kind: 'alerts', tone: 'red', lead: `${counts.skew} cần kiểm chứng`, rest: more(rest) };
  } else if (counts.todo > 0) {
    bar = { kind: 'alerts', tone: 'amber', lead: `${counts.todo} mục nên đối chiếu`, rest: more(counts.info > 0 ? `${counts.info} ghi chú` : null) };
  } else if (counts.info > 0) {
    bar = { kind: 'alerts', tone: 'neutral', lead: `${counts.info} ghi chú về số liệu`, rest: more(null) };
  } else if (checking) {
    bar = { kind: 'checking', text: 'Đang kiểm tra cảnh báo…' };
  } else if (checks?.fixedFees.historyIncomplete) {
    bar = { kind: 'alerts', tone: 'neutral', lead: 'Lưu ý về quy tắc của kỳ cũ', rest: null };
  } else if (items.length > 0 || footnotes.length > 0) {
    bar = { kind: 'ok', text: feeReview?.deferred || footnotes[0] || 'Không có cảnh báo' };
  } else {
    bar = { kind: 'none' };
  }
  return { items, counts, bar, footnotes };
}
