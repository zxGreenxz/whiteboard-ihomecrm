// Màn Chốt lợi nhuận: đổi các dấu hiệu đã dò thành VIỆC của từng nhà. Mỗi việc nói máy thấy gì, làm lợi nhuận sai theo chiều
// nào, xử lý theo các bước nào và bấm vào đâu. Hàm thuần, không gọi mạng.
//
// Ba mức (chủ chốt 30/12/2026):
//   1. Phải xử lý trước: máy chủ từ chối chốt khi còn.
//   2. Có thể làm sai lợi nhuận: sửa cho đúng, hoặc xác nhận giữ nguyên số. Xác nhận được lưu kèm người và lúc bấm.
//   3. Nên biết: công nợ, chỉ số công tơ, chưa khai tỷ lệ cổ đông. Không cản chốt, chỉ nhắc lại ở hộp xác nhận.
import type { ProfitBlockingVoucher } from '@/hooks/useShareholderProfit';
import type { ProfitReviewIssue } from './profitLockPrecheck';
import { fixedFeePrefillAmount, type FixedFeeCell } from './profitReportChecks';
import { formatCurrency } from './utils';

export type CloseTaskLevel = 1 | 2 | 3;

export type CloseTaskAction = { label: string } & (
  | { do: 'voucher' | 'invoice' | 'contract'; id: string }
  | { do: 'room'; id: string; name: string }
  | { do: 'expense'; fee: FixedFeeCell }
  | { do: 'open'; to: '/income-expense' | '/meter-readings' }
  | { do: 'verify' | 'shares' }
);

export interface CloseTaskRow {
  key: string;
  name: string;
  detail: string;
  actions: CloseTaskAction[];
}

export interface CloseTask {
  key: string;
  level: CloseTaskLevel;
  title: string;
  /** Một câu ngắn dưới tiêu đề: ảnh hưởng tới số chốt. */
  effect: string;
  see: string;
  why: string;
  steps: string[];
  rows: CloseTaskRow[];
  actions: CloseTaskAction[];
  /** Chữ trên nút giữ nguyên số. Mức 1 không có. */
  keep?: string;
  /** Lợi nhuận có thể đang CAO hơn thật chừng này vì thiếu chi. */
  over: number;
  /** Lợi nhuận có thể đang THẤP hơn thật chừng này vì tính dư chi. */
  under: number;
  /** Dấu nội dung. Số liệu đổi thì dấu đổi, lần xác nhận trước không còn dùng được. */
  stamp: string;
}

export const CLOSE_LEVELS: Record<CloseTaskLevel, { name: string; hint: string }> = {
  1: { name: 'Phải xử lý trước', hint: 'Còn mục này thì chưa chốt được' },
  2: { name: 'Có thể làm sai lợi nhuận', hint: 'Sửa cho đúng, hoặc xác nhận giữ nguyên số' },
  3: { name: 'Nên biết, không cản chốt', hint: '' },
};

const room = (name: string | undefined) => !name ? '' : /^phòng\b/i.test(name) ? name : 'Phòng ' + name;
const lowerRoom = (name: string | undefined) => room(name).replace(/^P/, 'p');
const count = (rows: readonly unknown[], one: string, many: string) => rows.length === 1 ? one : `${rows.length} ${many}`;

/** 64 bit từ hai lượt băm 32 bit. Chỉ để nhận ra nội dung đã đổi, không dùng cho bảo mật. */
export function closeTaskStamp(parts: readonly unknown[]): string {
  const text = JSON.stringify(parts);
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 2654435761);
    b = Math.imul(b ^ c, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (b >>> 0).toString(16).padStart(8, '0') + (a >>> 0).toString(16).padStart(8, '0');
}

/** Phần nội dung quyết định cảnh báo còn như cũ. Số ngày chờ và câu nhắc chưa tới ngày ghi tự đổi theo ngày nên bỏ ra. */
const facts = (i: ProfitReviewIssue): unknown[] => [
  i.kind, i.key, ...(i.kind === 'stale' || i.kind === 'meter' ? [] : [i.label, i.detail]), i.basis ?? '',
  ...(i.fee?.vouchers.map(v => v.voucherId).sort() ?? []),
];

type Draft = Omit<CloseTask, 'rows' | 'actions' | 'over' | 'under' | 'stamp'> &
  Partial<Pick<CloseTask, 'rows' | 'actions' | 'over' | 'under'>>;

function taskOf(draft: Draft, from: readonly ProfitReviewIssue[]): CloseTask {
  return {
    rows: [], actions: [], over: 0, under: 0, ...draft,
    stamp: closeTaskStamp(from.map(facts).sort((a, b) => String(a[1]).localeCompare(String(b[1])))),
  };
}

function linksOf(i: ProfitReviewIssue): CloseTaskAction[] {
  const out: CloseTaskAction[] = [];
  if (i.voucherId) out.push({ do: 'voucher', id: i.voucherId, label: 'Xem phiếu' });
  if (i.invoiceId) out.push({ do: 'invoice', id: i.invoiceId, label: 'Xem hoá đơn' });
  if (i.contractId) out.push({ do: 'contract', id: i.contractId, label: 'Xem hợp đồng' });
  if (i.roomId) out.push({ do: 'room', id: i.roomId, name: i.roomName ?? '', label: 'Xem phòng' });
  return out;
}

const rowsOf = (issues: readonly ProfitReviewIssue[]): CloseTaskRow[] => issues.map(i => ({
  key: i.key, name: room(i.roomName) || i.label, detail: room(i.roomName) ? `${i.label}. ${i.detail}` : i.detail, actions: linksOf(i),
}));

function fixedTask(issue: ProfitReviewIssue, fee: FixedFeeCell, thang: string): CloseTask {
  const key = 'fixed:' + fee.key;
  const seen: CloseTaskAction[] = fee.vouchers.map((v, i) => ({
    do: 'voucher', id: v.voucherId, label: fee.vouchers.length > 1 ? `Xem phiếu ${i + 1}` : 'Xem phiếu đã lập',
  }));
  const level = 2;
  if (fee.status === 'MISSING') {
    const amount = fixedFeePrefillAmount(fee);
    return taskOf({
      key, level, over: amount, title: `Chưa có phiếu ${fee.label}`,
      effect: `Lợi nhuận có thể cao hơn thật${amount ? ' ' + formatCurrency(amount) : ''}`,
      see: `${amount ? `Mức khai mỗi tháng là ${formatCurrency(amount)}.` : 'Nhà này chưa khai mức cho khoản này.'} ${thang} chưa có phiếu nào được tính.`,
      why: 'Thiếu khoản chi này thì lợi nhuận đang cao hơn thật và cổ đông được chia dư.',
      steps: [
        `Có phát sinh trong ${thang.toLowerCase()}: lập phiếu chi ngay. Chưa trả tiền cũng được, phiếu Chưa chi vẫn tính vào tháng.`,
        `Đã lập phiếu nhưng nằm ở tháng khác: mở phiếu, sửa kỳ phân bổ về ${thang.toLowerCase()}.`,
        `${thang} không có khoản này: bấm giữ nguyên.`,
      ],
      actions: [{ do: 'expense', fee, label: `Lập phiếu chi${amount ? ' ' + formatCurrency(amount) : ''}` }],
      keep: 'Tháng này không có khoản này',
    }, [issue]);
  }
  if (fee.status === 'SHORT') return taskOf({
    key, level, over: fee.gap, title: `${fee.label} mới có một phần`,
    effect: `Lợi nhuận có thể cao hơn thật ${formatCurrency(fee.gap)}`,
    see: `Mức khai ${formatCurrency(fee.expected ?? 0)}, ${thang.toLowerCase()} mới tính ${formatCurrency(fee.actual)}.`,
    why: 'Có thể còn một phiếu chưa lập, hoặc phiếu đang phân bổ một phần sang tháng khác.',
    steps: [
      'Xem phiếu đã lập, đối chiếu với hoá đơn của nhà cung cấp.',
      'Còn thiếu: lập thêm phiếu cho phần còn lại.',
      'Đúng là tháng này ít hơn: bấm giữ nguyên.',
    ],
    actions: [...seen, { do: 'expense', fee, label: `Lập phiếu phần còn thiếu ${formatCurrency(fee.gap)}` }],
    keep: 'Số này đúng',
  }, [issue]);
  const same = fee.duplicateReason === 'SAME_AMOUNT';
  // Chưa khai mức thì phần nghi dư là các phiếu cùng số tiền ngoài phiếu đầu.
  const amounts = fee.vouchers.map(v => v.amount);
  const extra = same ? Math.max(0, ...amounts.filter((n, i) => amounts.indexOf(n) !== i)) : fee.gap;
  return taskOf({
    key, level, under: extra, title: same ? `${fee.label} có thể bị ghi hai lần` : `${fee.label} cao hơn mức đã khai`,
    effect: `Lợi nhuận có thể thấp hơn thật${extra ? ' ' + formatCurrency(extra) : ''}`,
    see: same
      ? `${thang} có nhiều phiếu cùng số tiền, tổng đã tính ${formatCurrency(fee.actual)}.`
      : `Mức khai ${formatCurrency(fee.expected ?? 0)}, ${thang.toLowerCase()} đã tính ${formatCurrency(fee.actual)}.`,
    why: 'Nếu ghi trùng thì chi phí bị tính dư, lợi nhuận thấp hơn thật.',
    steps: [
      'Mở các phiếu, so ngày, người nhận và ảnh chứng từ.',
      'Trùng: huỷ phiếu lập sau và ghi lý do.',
      same ? 'Là các khoản khác nhau: bấm giữ tất cả.' : 'Đúng là tháng này nhiều hơn: bấm giữ nguyên.',
    ],
    actions: seen, keep: same ? 'Giữ tất cả phiếu' : 'Số này đúng',
  }, [issue]);
}

function blockerTask(type: ProfitBlockingVoucher['type'], items: readonly ProfitBlockingVoucher[], thang: string): CloseTask {
  const income = type === 'INCOME';
  const name = income ? 'Phiếu thu' : 'Phiếu chi';
  // Mã phiếu chỉ đi kèm khi người xem được mở phiếu.
  const open = (v: ProfitBlockingVoucher): CloseTaskAction => v.voucher_id
    ? { do: 'voucher', id: v.voucher_id, label: income ? 'Mở phiếu thu' : 'Mở phiếu chi' }
    : { do: 'open', to: '/income-expense', label: 'Mở Thu chi' };
  const code = (v: ProfitBlockingVoucher) => v.voucher_id && v.code ? ' ' + v.code : '';
  return {
    key: 'block:' + type.toLowerCase(), level: 1, over: 0, under: 0,
    title: income
      ? count(items, `Phiếu thu${code(items[0])} chưa bấm Thu`, 'phiếu thu chưa bấm Thu')
      : count(items, `Phiếu chi${code(items[0])} đang cần rà`, 'phiếu chi đang cần rà'),
    effect: 'Chưa xử lý thì không chốt được nhà này',
    see: income
      ? `${items.length} phiếu thu của ${thang.toLowerCase()} vẫn đang chờ.`
      : `${items.length} phiếu chi của ${thang.toLowerCase()} đang chờ kiểm tra, chưa tính vào chi phí.`,
    why: income
      ? `Tiền này chưa vào doanh thu ${thang.toLowerCase()}. Chốt xong thì phiếu bị khoá.`
      : `Khoản này chưa vào chi phí ${thang.toLowerCase()}. Chốt xong thì phiếu bị khoá.`,
    steps: income ? [
      'Mở phiếu, xem tiền đã về sổ quỹ chưa.', 'Tiền đã về: bấm Thu.', 'Phiếu nhập nhầm: bấm Huỷ và ghi lý do.',
    ] : [
      'Mở phiếu, so ngày, người nhận và ảnh chứng từ với các phiếu gần giống.', 'Khoản đúng: bấm Chi.',
      'Trùng hoặc nhập nhầm: bấm Huỷ và ghi lý do.',
    ],
    rows: items.length > 1 ? items.map((v, i) => ({
      key: v.voucher_id ?? String(i), name: name + (code(v) || ` ${i + 1}`), detail: '', actions: [open(v)],
    })) : [],
    actions: items.length === 1 ? [open(items[0])] : [],
    stamp: closeTaskStamp(items.map(v => v.voucher_id)),
  };
}

export interface CloseTaskInput {
  /** 'YYYY-MM-01' */
  period: string;
  blockers: readonly ProfitBlockingVoucher[];
  issues: readonly ProfitReviewIssue[];
  /** Câu báo nhóm lương chưa đủ nhà. Rỗng khi nhóm đủ hoặc nhà không thuộc nhóm nào. */
  groupMessage?: string;
}

/** Các việc của MỘT nhà, mức nặng đứng trước. */
export function closeTasksOf({ period, blockers, issues, groupMessage }: CloseTaskInput): CloseTask[] {
  const thang = 'Tháng ' + Number(period.slice(5, 7));
  const tasks: CloseTask[] = [];
  for (const type of ['INCOME', 'EXPENSE'] as const) {
    const items = blockers.filter(v => v.type === type);
    if (items.length) tasks.push(blockerTask(type, items, thang));
  }
  if (groupMessage) tasks.push({
    key: 'group', level: 1, title: 'Chưa đủ nhà chung lương điều hành', effect: 'Các nhà chung nhóm phải chốt cùng lúc',
    see: groupMessage, why: 'Lương điều hành chia theo lợi nhuận của cả nhóm. Chốt riêng một nhà thì phần lương bị chia sai.',
    steps: ['Mở lại đủ các nhà của nhóm rồi chốt cùng lúc.', 'Nhóm đã đổi: sửa quy tắc lương ở Cổ đông & tỷ lệ.'],
    rows: [], actions: [], over: 0, under: 0, stamp: closeTaskStamp([groupMessage]),
  });

  // Phiếu đã nằm ở mức phải xử lý thì không nhắc lại ở mục chờ lâu.
  const blocking = new Set(blockers.map(v => v.voucher_id));
  const pick = (test: (i: ProfitReviewIssue) => boolean) => issues.filter(test);
  const group = (items: readonly ProfitReviewIssue[], draft: (items: readonly ProfitReviewIssue[]) => Draft) => {
    if (items.length) tasks.push(taskOf(draft(items), items));
  };

  for (const i of pick(i => i.kind === 'fixed')) if (i.fee) tasks.push(fixedTask(i, i.fee, thang));
  for (const i of pick(i => i.kind === 'expense' || i.kind === 'pending')) tasks.push(taskOf({
    key: i.key.slice(0, 120), level: 2, title: i.label, effect: 'Lợi nhuận có thể cao hơn thật', see: i.detail,
    why: 'Khoản này lặp theo kỳ. Thiếu phiếu thì chi phí của tháng bị thiếu.',
    steps: ['Xem phiếu gốc và chứng từ của kỳ này.', `Có phát sinh: lập phiếu cho ${thang.toLowerCase()}.`,
      'Đã ngừng dùng: dừng lịch lặp ở phiếu gốc rồi bấm giữ nguyên.'],
    actions: linksOf(i).map(a => a.do === 'voucher' ? { ...a, label: 'Xem phiếu gốc' } : a), keep: 'Kỳ này không phát sinh',
  }, [i]));

  group(pick(i => i.kind === 'rent' && !i.key.endsWith(':overlap')), rows => ({
    key: 'rent', level: 2, title: count(rows, `${room(rows[0].roomName) || 'Một phòng'} chưa tính đủ tiền thuê`, 'phòng chưa tính đủ tiền thuê'),
    effect: 'Doanh thu có thể thấp hơn thật', see: 'Phòng đang có hợp đồng nhưng hoá đơn thiếu ngày tính tiền thuê.',
    why: `Thiếu ngày nào thì doanh thu ${thang.toLowerCase()} thiếu tiền thuê ngày đó.`,
    steps: ['Mở hợp đồng, xem phòng có được miễn giảm không.', 'Không miễn giảm: lập hoá đơn bổ sung cho các ngày thiếu.',
      'Có miễn giảm: bấm giữ nguyên.'],
    rows: rowsOf(rows), keep: rows.length === 1 ? 'Phòng này được miễn giảm' : 'Các phòng này được miễn giảm',
  }));
  group(pick(i => i.kind === 'rent' && i.key.endsWith(':overlap')), rows => ({
    key: 'rent-overlap', level: 2, title: count(rows, `${room(rows[0].roomName) || 'Một phòng'} bị tính tiền thuê hai lần`, 'phòng bị tính tiền thuê hai lần'),
    effect: 'Doanh thu có thể cao hơn thật', see: 'Nhiều hoá đơn cùng tính tiền thuê cho một ngày.',
    why: 'Khách bị tính dư, lợi nhuận cao hơn thật và cổ đông được chia dư.',
    steps: ['Mở hợp đồng, so ngày tính tiền trên từng hoá đơn.', 'Trùng thật: sửa hoặc huỷ hoá đơn lập sau.', 'Đúng như thoả thuận: bấm giữ nguyên.'],
    rows: rowsOf(rows), keep: 'Ngày tính tiền đúng',
  }));
  group(pick(i => i.kind === 'return'), rows => ({
    key: 'return', level: 2, title: count(rows, `${room(rows[0].roomName) || 'Một phòng'} đã trả, chưa thanh lý xong`, 'phòng đã trả, chưa thanh lý xong'),
    effect: 'Tiền cọc và tiền phòng lẻ ngày có thể chưa vào lợi nhuận', see: `Hợp đồng kết thúc trong ${thang.toLowerCase()} nhưng chưa quyết toán xong với khách.`,
    why: `Thanh lý sau khi chốt thì các khoản này không cộng vào ${thang.toLowerCase()} nữa.`,
    steps: ['Mở hợp đồng, lập hoặc hoàn tất biên bản thanh lý.', 'Chốt tiền cọc, tiền phòng lẻ ngày và công nợ với khách.',
      'Khách chưa chốt được: bấm để sang tháng sau.'],
    rows: rowsOf(rows), keep: 'Để sang tháng sau',
  }));
  group(pick(i => i.kind === 'commission' && i.key.startsWith('commission:MISSING:')), rows => ({
    key: 'commission-missing', level: 2, title: count(rows, `${room(rows[0].roomName)} chưa có phiếu hoa hồng`, 'phòng chưa có phiếu hoa hồng'),
    effect: 'Lợi nhuận có thể cao hơn thật', see: `Hợp đồng bắt đầu trong ${thang.toLowerCase()}, chưa thấy phiếu hoa hồng nào gắn với hợp đồng.`,
    why: 'Hoa hồng là chi phí của tháng ký. Chốt rồi mới lập thì tháng này thiếu chi.',
    steps: ['Tìm xem đã có phiếu hoa hồng nhưng chưa gắn hợp đồng không.', 'Chưa có: mở hợp đồng, lập phiếu hoa hồng.',
      'Khách tự tới, không có hoa hồng: bấm giữ nguyên.'],
    rows: rowsOf(rows), keep: rows.length === 1 ? 'Hợp đồng này không có hoa hồng' : 'Các hợp đồng này không có hoa hồng',
  }));
  group(pick(i => i.kind === 'commission' && i.key.startsWith('commission:DUPLICATE:')), rows => ({
    key: 'commission-duplicate', level: 2, title: count(rows, `${room(rows[0].roomName)} có nhiều phiếu hoa hồng`, 'phòng có nhiều phiếu hoa hồng'),
    effect: 'Lợi nhuận có thể thấp hơn thật', see: 'Nhiều phiếu hoa hồng cùng gắn một hợp đồng.',
    why: 'Nếu trùng thì đã tính dư chi phí và có thể trả dư cho sale.',
    steps: ['Mở hợp đồng, so người nhận và lần trả trên từng phiếu.', 'Trả làm nhiều đợt: giữ tất cả.', 'Trùng: huỷ phiếu lập sau và ghi lý do.'],
    rows: rowsOf(rows), keep: 'Trả nhiều đợt, giữ tất cả',
  }));
  group(pick(i => i.kind === 'commission' && !/^commission:(MISSING|DUPLICATE):/.test(i.key)), rows => ({
    key: 'commission-orphan', level: 2, title: count(rows, 'Một phiếu hoa hồng chưa gắn hợp đồng', 'phiếu hoa hồng chưa gắn hợp đồng'),
    effect: 'Chưa biết hoa hồng này của hợp đồng nào', see: 'Phiếu hoa hồng có phòng nhưng không gắn hợp đồng.',
    why: 'Không gắn hợp đồng thì máy không biết khoản này đã trả cho ai, dễ lập thêm phiếu thứ hai.',
    steps: ['Mở phiếu, xem phòng và người nhận.', 'Đúng hợp đồng của phòng: gắn phiếu vào hợp đồng.', 'Không gắn được nhưng số đúng: bấm giữ nguyên.'],
    rows: rowsOf(rows), keep: 'Phiếu này đúng',
  }));
  for (const i of pick(i => i.kind === 'difference')) tasks.push(taskOf({
    key: i.key, level: 2, title: i.key === 'diff-income' ? 'Tổng doanh thu lệch chi tiết' : 'Tổng chi phí lệch chi tiết',
    effect: 'Số chốt chưa khớp danh sách phiếu', see: i.detail,
    why: 'Thường do một phiếu sai kỳ phân bổ, hoặc phiếu bạn không có quyền xem.',
    steps: ['Mở Kiểm chứng, tìm phiếu có dấu lệch.', 'Sai kỳ: sửa kỳ phân bổ của phiếu.', 'Không thấy phiếu: nhờ người có quyền xem kiểm tra.'],
    actions: [{ do: 'verify', label: 'Mở Kiểm chứng' }], keep: 'Đã rõ lý do lệch',
  }, [i]));
  group(pick(i => i.kind === 'adjustment'), rows => ({
    key: 'adjustment', level: 2, title: count(rows, `Hoá đơn ${lowerRoom(rows[0].roomName)} đã sửa, chưa ai kiểm`.replace('  ', ' '), 'hoá đơn đã sửa, chưa ai kiểm'),
    effect: 'Doanh thu có thể chưa đúng', see: `Hoá đơn ${thang.toLowerCase()} đã sửa số tiền sau khi phát hành.`,
    why: 'Số mới đã nằm trong doanh thu nhưng chưa có người xác nhận.',
    steps: ['Mở hoá đơn, xem chỗ đã sửa và lý do.', 'Đúng: bấm Xác nhận kiểm tra trên hoá đơn.', 'Sai: sửa lại hoá đơn trước khi chốt.'],
    rows: rowsOf(rows), keep: 'Đã xem, số mới đúng',
  }));
  group(pick(i => i.kind === 'stale' && !blocking.has(i.voucherId ?? '')), rows => ({
    key: 'stale', level: 2, title: count(rows, 'Một phiếu chờ quá 30 ngày', 'phiếu chờ quá 30 ngày'),
    effect: 'Lợi nhuận chưa tính các phiếu này', see: `Phiếu thuộc ${thang.toLowerCase()} nhưng vẫn chưa thu hoặc chưa chi.`,
    why: 'Phiếu treo lâu thường là phiếu nhập nhầm, hoặc tiền đã xong mà quên bấm.',
    steps: ['Mở phiếu, xem tiền đã thu hoặc đã trả chưa.', 'Đã xong: bấm Thu hoặc Chi.', 'Nhập nhầm: bấm Huỷ và ghi lý do.'],
    rows: rowsOf(rows), keep: 'Vẫn chờ, chưa tính tháng này',
  }));

  group(pick(i => i.kind === 'debt'), rows => {
    const total = rows.reduce((sum, i) => sum + (i.amount ?? 0), 0);
    return {
      key: 'debt', level: 3, title: `${rows.length} hoá đơn còn nợ ${formatCurrency(total)}`, effect: 'Không cản chốt',
      see: `Khách chưa trả hết hoá đơn ${thang.toLowerCase()}.`,
      why: `Khách trả sau khi chốt thì tiền đó không cộng vào ${thang.toLowerCase()}. Muốn cộng phải mở khoá rồi chốt lại.`,
      steps: ['Khách hẹn trả vài ngày tới: đợi thu xong hãy chốt.', 'Nợ lâu hoặc khó đòi: cứ chốt.'],
      rows: rows.map(i => ({ key: i.key, name: room(i.roomName) || 'Hoá đơn', detail: formatCurrency(i.amount ?? 0), actions: linksOf(i).filter(a => a.do === 'invoice') })),
      keep: 'Đã xem, vẫn chốt',
    };
  });
  group(pick(i => i.kind === 'meter'), rows => {
    const names = rows.map(i => [room(i.roomName).replace(/^phòng /i, ''), i.what && `(${i.what})`].filter(Boolean).join(' ')).filter(Boolean);
    return {
      key: 'meter', level: 3, title: `${rows.length} công tơ chưa có chỉ số ${thang.toLowerCase()}`, effect: 'Không cản chốt',
      see: names.length ? `Công tơ của: ${names.join(', ')}.` : 'Chưa thấy chỉ số nào của các công tơ này.',
      why: 'Chưa có chỉ số thì chưa tính được tiền điện nước của các phòng này.',
      steps: ['Đã đến ngày ghi: ghi một lượt cho cả nhà.', 'Phòng trống hoặc công tơ hỏng: bỏ qua.'],
      actions: [{ do: 'open', to: '/meter-readings', label: 'Ghi chỉ số' }], keep: 'Đã xem, bỏ qua',
    };
  });
  group(pick(i => i.kind === 'share'), () => ({
    key: 'share', level: 3, title: 'Nhà chưa khai tỷ lệ cổ đông', effect: 'Toàn bộ phần sau lương sẽ vào Quỹ lợi nhuận',
    see: 'Chưa có ai góp vốn ở nhà này.', why: 'Chốt xong mới khai tỷ lệ thì phải chốt lại mới chia được.',
    steps: ['Nhà có cổ đông: khai tỷ lệ ở Cổ đông & tỷ lệ trước khi chốt.', 'Nhà không chia: cứ chốt.'],
    actions: [{ do: 'shares', label: 'Mở Cổ đông & tỷ lệ' }],
    keep: 'Đúng, nhà này không chia',
  }));
  return tasks.sort((a, b) => a.level - b.level);
}

export interface CloseMark { building_id: string; key: string; stamp: string; answer: string | null; by: string | null; at: string }

export type MarkedTask = CloseTask & {
  /** Lần xác nhận còn đúng với nội dung hiện tại. */
  mark?: CloseMark;
  /** Đã xác nhận nhưng số liệu đổi sau đó nên phải xem lại. */
  outdated?: CloseMark;
};

export function withMarks(buildingId: string, tasks: readonly CloseTask[], marks: readonly CloseMark[]): MarkedTask[] {
  const own = new Map(marks.filter(m => m.building_id === buildingId).map(m => [m.key, m]));
  return tasks.map(task => {
    const mark = task.keep ? own.get(task.key) : undefined;
    return !mark ? task : mark.stamp === task.stamp ? { ...task, mark } : { ...task, outdated: mark };
  });
}

/** Việc còn cản chốt: mọi mục mức 1, và mục mức 2 chưa xác nhận. */
export const openTasks = (tasks: readonly MarkedTask[]) => tasks.filter(t => t.level === 1 || (t.level === 2 && !t.mark));

export type CloseHouseState = 'dong' | 'kiem' | 'chan' | 'xem' | 'cho' | 'thieu' | 'xong';

export const CLOSE_STATES: Record<CloseHouseState, string> = {
  dong: 'Đã chốt', kiem: 'Đang kiểm tra', chan: 'Phải xử lý', xem: 'Cần đối chiếu', cho: 'Chờ nhà cùng nhóm',
  thieu: 'Chưa kiểm đủ', xong: 'Chốt được',
};

/** Trạng thái một nhà. `mates` là việc còn lại của các nhà phải chốt cùng lúc. */
export function closeHouseState(input: {
  locked: boolean; checking: boolean; tasks: readonly MarkedTask[]; mates: readonly (readonly MarkedTask[])[]; incomplete: boolean;
}): CloseHouseState {
  if (input.locked) return 'dong';
  const open = openTasks(input.tasks);
  if (open.some(t => t.level === 1)) return 'chan';
  if (input.checking) return 'kiem';
  if (open.length) return 'xem';
  if (input.mates.some(tasks => openTasks(tasks).length)) return 'cho';
  return input.incomplete ? 'thieu' : 'xong';
}
