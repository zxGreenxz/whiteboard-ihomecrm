// Dựng bản nháp «Nhập kho» từ phiếu chi: món, số lượng, tiền, nơi dùng, và vì sao cần người xem lại.
import type { FlowReceipt, FlowVoucher, LineUse, MaterialAiReading, MaterialMatchData, ReceiptDraft, ReceiptDraftLine } from '@/types/materialFlow';
import { formatVND } from '@/lib/utils';
import { allocateAmounts, allocateLineAmounts, linePrice, splitEstimate } from './amounts';
import { buildDraftLines, classifyLines, genericTitleLine, imageBelongs, stripWorking, type WorkingLine } from './draftLines';
import { draftBalance, toReceiveInput, validateReceiptDraft } from './receiptValidation';
import { titleKind } from './titleKind';
import { defaultLineUse, jobFit, linesWords, pickJobForVoucher } from './voucherJob';

const SERVICE_ONLY = 'Đây là tiền công hoặc phí, không phải vật tư.';
const UNKNOWN_ITEM = 'Tên phiếu chưa cho biết mua món gì.';

const wholeAmount = (value: number): number => Math.max(0, Math.round(value));

interface DraftState {
  voucher: FlowVoucher;
  data: MaterialMatchData;
  ai: MaterialAiReading | null;
  lines: WorkingLine[];
  outside: number;
  suggested: ReceiptDraft['suggested'];
  assetOnly: boolean;
  waiting: boolean;
  imageUsed: boolean;
  imageIgnored: boolean;
}

/** Tiền công, phí: không có món nào, toàn bộ tiền nằm ngoài kho. */
function serviceDraft(voucher: FlowVoucher): ReceiptDraft {
  return {
    lines: [], outside_amount: wholeAmount(voucher.total_amount), vendor_name: null, purchase_date: voucher.voucher_date,
    notes: voucher.notes, suggested: 'skip', sure: false, reasons: [SERVICE_ONLY],
  };
}

/** Chưa biết mua gì: để sẵn một dòng trống mang đủ tiền, người dùng chỉ việc chọn món. */
function unknownDraft(voucher: FlowVoucher): ReceiptDraft {
  const line = {
    ...stripWorking(genericTitleLine(voucher)), line_total: wholeAmount(voucher.total_amount), amount_estimated: false,
    use: defaultLineUse(voucher, 1, pickJobForVoucher(voucher, [])),
  };
  return {
    lines: [line], outside_amount: 0, vendor_name: null, purchase_date: voucher.voucher_date,
    notes: voucher.notes, suggested: 'review', sure: false, reasons: [UNKNOWN_ITEM],
  };
}

/** Phần tiền không vào kho: phí, tiền công, tài sản; luôn chừa ít nhất 1 đ cho mỗi món. */
function outsideAmount(lines: readonly WorkingLine[], total: number, goodsCount: number): number {
  if (!goodsCount) return total;
  const read = lines.reduce((sum, line) => sum + wholeAmount(line.line_total ?? 0), 0);
  return Math.min(read, Math.max(0, total - goodsCount));
}

function withAmountsAndUse(voucher: FlowVoucher, lines: readonly WorkingLine[], total: number, data: MaterialMatchData): WorkingLine[] {
  const { values, estimated } = allocateLineAmounts(lines, total, data.materials);
  return lines.map((line, index) => ({
    ...line, line_total: values[index] ?? 0, amount_estimated: estimated[index] ?? true,
    use: defaultLineUse(voucher, line.quantity ?? 0, pickJobForVoucher(voucher, [line.source_text])),
  }));
}

function suggestion(lines: readonly WorkingLine[], assetOnly: boolean, outsideOnly: boolean, waiting: boolean): ReceiptDraft['suggested'] {
  if (assetOnly || outsideOnly) return 'skip';
  if (waiting) return 'waiting';
  return lines.length && lines.every(line => line.material_id || line.new_material) ? 'receive' : 'review';
}

function stateFor(voucher: FlowVoucher, data: MaterialMatchData, ai: MaterialAiReading | null): DraftState {
  const { lines: all, imageUsed, imageIgnored } = buildDraftLines(voucher, data, ai);
  const { goods, assets, outside } = classifyLines(all);
  const total = wholeAmount(voucher.total_amount);
  const assetOnly = !goods.length && assets.length > 0;
  const outsideTotal = assetOnly ? 0 : outsideAmount([...outside, ...assets], total, goods.length);
  const lines = withAmountsAndUse(voucher, assetOnly ? assets : goods, total - outsideTotal, data);
  const waiting = imageUsed && ai?.delivery === 'not_arrived' && voucher.review?.state !== 'WAITING';
  return {
    voucher, data, ai, lines, outside: outsideTotal, assetOnly, waiting, imageUsed, imageIgnored,
    suggested: suggestion(lines, assetOnly, !goods.length && outside.length > 0, waiting),
  };
}

/** Phiếu không ghi số lượng thì để 1. Tin được khi mua một món cho một phòng mà AI cũng thấy một cái, hoặc tiền hợp giá một cái. */
function quantityUnsure({ voucher, lines, ai, data }: DraftState): boolean {
  if (!lines.some(line => line.quantity_guessed)) return false;
  const only = lines.length === 1 && voucher.room_id ? lines[0] : undefined;
  if (!only) return true;
  if (ai?.lines.some(item => item.material_id === only.material_id && (item.quantity ?? 1) === 1)) return false;
  const price = linePrice(only, data.materials);
  const amount = only.line_total ?? 0;
  return price === null || amount < price * 0.6 || amount > price * 1.6;
}

function oddPrice(line: WorkingLine, data: MaterialMatchData): boolean {
  const price = linePrice(line, data.materials);
  const amount = line.line_total ?? 0;
  return price !== null && (amount < price * 0.5 || amount > price * 2);
}

function jobNotAboutLine(voucher: FlowVoucher, line: WorkingLine): boolean {
  const jobId = line.use?.target === 'JOB' ? line.use.job_id : null;
  const job = voucher.jobs.find(item => item.id === jobId);
  const words = linesWords([line.source_text]);
  return Boolean(job && words.length && jobFit(job, words) === 0);
}

const weakMatch = (line: WorkingLine, imageUsed: boolean): boolean =>
  line.match === 'fuzzy' || line.match === 'none' || (line.match === 'ai' && !imageUsed);

/** Vì sao phiếu này cần người xem lại; danh sách trống nghĩa là đủ chắc để ghi ngay. */
function reasonsFor(state: DraftState): string[] {
  const { voucher, lines, data } = state;
  const note = state.imageUsed ? state.ai?.note?.trim().slice(0, 160) : null;
  // Phiếu một món lấy trọn tiền còn lại của phiếu, không dùng tiền dòng AI đọc.
  const weakAi = lines.some(({ ai }) => ai && ai.confidence < 0.6 && (!ai.amountOnly || lines.length > 1));
  const checks: ReadonlyArray<readonly [boolean, string]> = [
    [state.waiting, 'Hàng chưa giao.'],
    [state.imageIgnored, 'Ảnh là đơn khác nên không dùng.'],
    [Boolean(note), `AI nhắc: ${note}`],
    [weakAi, 'AI chưa chắc về món này.'],
    [lines.length > 0 && state.outside > 50_000, `Có ${formatVND(state.outside)} không vào kho, xem lại.`],
    [state.assetOnly, 'Món này là tài sản, không phải vật tư.'],
    [state.suggested === 'skip' && !state.assetOnly, SERVICE_ONLY],
    [lines.some(line => line.new_material), 'Món mới, chưa có trong kho.'],
    [lines.some(line => !line.material_id && !line.new_material), 'Chưa rõ là món nào.'],
    [lines.some(line => line.mismatch), 'AI và máy chọn hai món khác nhau.'],
    [quantityUnsure(state), 'Phiếu không ghi số lượng, đang để là 1.'],
    [lines.some(line => line.amount_estimated), 'Tiền từng món là ước tính.'],
    [lines.some(line => oddPrice(line, data)), 'Giá mỗi cái khác nhiều lần mua trước.'],
    [lines.some(line => jobNotAboutLine(voucher, line)), 'Việc này không nhắc tới món vừa mua.'],
    [voucher.review?.state === 'WAITING', 'Phiếu đã chờ hàng, cần xác nhận hàng đã về.'],
  ];
  const found = checks.filter(([applies]) => applies).map(([, reason]) => reason);
  return found.length || !lines.some(line => weakMatch(line, state.imageUsed)) ? found : ['Cần xem lại món.'];
}

/** Bản nháp máy dựng sẵn từ tên phiếu và bản đọc ảnh của AI; người dùng bấm mới ghi vào kho. */
export function buildReceiptDraft(voucher: FlowVoucher, data: MaterialMatchData, ai: MaterialAiReading | null): ReceiptDraft {
  const kind = titleKind(voucher.name);
  if (kind === 'service') return serviceDraft(voucher);
  if (kind === 'payee' && !(ai && imageBelongs(voucher, ai, data))) return unknownDraft(voucher);
  const state = stateFor(voucher, data, ai);
  if (state.suggested === 'review' && state.lines.every(line => !line.source_text)) return unknownDraft(voucher);
  const reasons = reasonsFor(state);
  return {
    lines: state.lines.map(stripWorking), outside_amount: state.outside,
    vendor_name: state.imageUsed ? ai?.vendor_name ?? null : null,
    purchase_date: voucher.voucher_date, notes: voucher.notes,
    suggested: state.suggested, sure: state.suggested === 'receive' && !reasons.length, reasons,
  };
}

function savedUse(line: FlowReceipt['lines'][number]): LineUse | null {
  if (line.used_quantity <= 0) return null;
  if (line.used_job_id) return { target: 'JOB', job_id: line.used_job_id, quantity: line.used_quantity };
  return line.used_at_place ? { target: 'PLACE', quantity: line.used_quantity } : null;
}

/** Mở lại phiếu nhập đã lưu để sửa; phiếu chi đổi tiền thì chia lại theo tỷ lệ cũ. */
export function draftFromReceipt(voucher: FlowVoucher, receipt: FlowReceipt): ReceiptDraft {
  const total = wholeAmount(voucher.total_amount);
  const saved = receipt.lines.map(line => line.line_total);
  const changed = saved.reduce((sum, value) => sum + value, receipt.outside_amount) !== total;
  const outside = changed ? Math.min(total, receipt.outside_amount) : receipt.outside_amount;
  const values = changed ? splitEstimate(total - outside, saved) : saved;
  const lines = receipt.lines.map((line, index): ReceiptDraftLine => ({
    key: line.id, source_text: line.source_text ?? line.material_name, origin: 'saved',
    material_id: line.material_id, new_material: null, match: 'manual', confidence: 1, quantity: line.quantity,
    quantity_guessed: false, line_total: values[index] ?? 0, amount_estimated: changed, use: savedUse(line),
  }));
  return {
    lines, outside_amount: outside, vendor_name: receipt.vendor_name, purchase_date: receipt.purchase_date,
    notes: receipt.notes, suggested: 'receive', sure: !changed, reasons: changed ? ['Tiền phiếu đã đổi, cần kiểm tra lại giá.'] : [],
  };
}

export { allocateAmounts, defaultLineUse, draftBalance, pickJobForVoucher, splitEstimate, toReceiveInput, validateReceiptDraft };
