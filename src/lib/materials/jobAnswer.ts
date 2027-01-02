import type {
  FlowJob,
  FlowVoucher,
  JobAnswerInput,
  ReceiptDraftLine,
  ReceiveVoucherInput,
} from '@/types/materialFlow';
import type { JobMaterialSuggestion, JobSuggestions } from './jobSuggest';
import { formatQuantity, isValidQuantity, roundQuantity } from './quantity';
import { toReceiveInput } from './receiptDraft';

export interface PickedMaterial {
  key: string;
  material_id: string | null;
  quantity: number;
}

export interface JobAnswerArgs {
  job: FlowJob;
  vouchers: readonly FlowVoucher[];
  suggestions: JobSuggestions;
  picked: ReadonlyArray<PickedMaterial>;
  requestIdFor: (voucherId: string) => string;
}

/** Dùng một số lượng ở dòng phiếu chi thì phiếu nhập ghi mua mấy, dùng ngay mấy, lấy thêm từ kho mấy. */
export interface VoucherUse {
  bought: number;
  used: number;
  fromStock: number;
  /** Vì sao không ghi được; null là ghi được. */
  refused: string | null;
}

/** Màn hình và lời gửi lên máy chủ cùng dùng hàm này nên số đang thấy là số được ghi. Món lấy từ kho thì trả null. */
export function voucherUse(item: JobMaterialSuggestion, quantity: number, materialId: string | null): VoucherUse | null {
  const { bought } = item;
  if (!bought) return null;
  if (quantity <= bought.quantity) return { bought: bought.quantity, used: quantity, fromStock: 0, refused: null };
  // Đổi món rồi thì giá của món cũ không còn chứng minh được số mua.
  const sure = materialId === item.material_id ? bought.sure : bought.stated;
  if (!sure) return { bought: quantity, used: quantity, fromStock: 0, refused: null };
  return {
    bought: bought.quantity,
    used: bought.quantity,
    fromStock: roundQuantity(quantity - bought.quantity),
    refused: materialId ? null : `Phiếu chỉ mua ${formatQuantity(bought.quantity)}. Món mới nên kho chưa có để lấy thêm.`,
  };
}

interface Totals {
  byVoucher: Map<string, Map<string, PickedMaterial>>;
  voucher: Map<string, number>;
  stock: Map<string, number>;
}

function add(map: Map<string, number>, id: string, quantity: number): void {
  map.set(id, roundQuantity((map.get(id) ?? 0) + quantity));
}

function selectedLine(
  line: ReceiptDraftLine, item: JobMaterialSuggestion | undefined, picked: PickedMaterial | undefined, jobId: string,
): ReceiptDraftLine {
  const amounts = item && picked ? voucherUse(item, picked.quantity, picked.material_id) : null;
  if (!picked || !amounts) return { ...line, use: null };
  if (amounts.refused) throw new Error(amounts.refused);
  const next = { ...line, quantity: amounts.bought, use: { target: 'JOB' as const, job_id: jobId, quantity: amounts.used } };
  if (picked.material_id === line.material_id) return next;
  return { ...next, material_id: picked.material_id, new_material: null, match: 'manual' };
}

function receiveForVoucher(
  args: JobAnswerArgs,
  voucherId: string,
  selected: ReadonlyMap<string, PickedMaterial>,
): ReceiveVoucherInput | null {
  const voucher = args.vouchers.find(item => item.id === voucherId);
  const original = args.suggestions.drafts[voucherId];
  if (!voucher || !original) return null;
  const lines = original.lines.map(line => {
    const key = `voucher:${voucherId}:${line.key}`;
    return selectedLine(line, args.suggestions.items.find(item => item.key === key), selected.get(key), args.job.id);
  });
  const draft = { ...original, lines };
  if (!draft.lines.some(line => line.use)) return null;
  return toReceiveInput({
    voucher,
    draft,
    requestId: args.requestIdFor(voucher.id),
    expectedPurchaseId: null,
  });
}

function collectTotals(args: JobAnswerArgs): Totals {
  const totals: Totals = { byVoucher: new Map(), voucher: new Map(), stock: new Map() };
  const byKey = new Map(args.suggestions.items.map(item => [item.key, item]));
  for (const picked of args.picked) {
    const suggestion = byKey.get(picked.key);
    if (suggestion?.voucher_id) {
      const selected = totals.byVoucher.get(suggestion.voucher_id) ?? new Map<string, PickedMaterial>();
      const quantity = roundQuantity((selected.get(picked.key)?.quantity ?? 0) + picked.quantity);
      selected.set(picked.key, { ...picked, quantity });
      totals.byVoucher.set(suggestion.voucher_id, selected);
    }
    if (!picked.material_id) continue;
    const amounts = suggestion?.source === 'voucher' ? totals.voucher : totals.stock;
    add(amounts, picked.material_id, picked.quantity);
  }
  return totals;
}

function receiveVouchers(args: JobAnswerArgs, byVoucher: Totals['byVoucher']): ReceiveVoucherInput[] {
  const receive: ReceiveVoucherInput[] = [];
  for (const [voucherId, selected] of byVoucher) {
    if (args.suggestions.blocked_voucher_ids.includes(voucherId)) {
      throw new Error('Phiếu chi cần kiểm tra trước khi ghi vật tư cho công việc.');
    }
    const input = receiveForVoucher(args, voucherId, selected);
    if (input) receive.push(input);
  }
  return receive;
}

function answerLines(job: FlowJob, totals: Totals): JobAnswerInput['lines'] {
  const used = new Map(job.used.map(item => [item.material_id, item.quantity]));
  const ids = new Set([...used.keys(), ...totals.voucher.keys(), ...totals.stock.keys()]);
  return [...ids].flatMap(material_id => {
    const base = Math.max(used.get(material_id) ?? 0, totals.voucher.get(material_id) ?? 0);
    const quantity = roundQuantity(base + (totals.stock.get(material_id) ?? 0));
    return quantity > 0 ? [{ material_id, quantity }] : [];
  });
}

export function toJobAnswerInput(args: JobAnswerArgs): JobAnswerInput {
  for (const picked of args.picked) {
    if (!isValidQuantity(picked.quantity)) {
      throw new Error('Số lượng vật tư phải lớn hơn 0 và tối đa hai số lẻ.');
    }
  }
  const totals = collectTotals(args);
  return {
    job_id: args.job.id,
    expected_used: args.job.used.map(({ material_id, quantity }) => ({ material_id, quantity })),
    lines: answerLines(args.job, totals),
    receive: receiveVouchers(args, totals.byVoucher),
  };
}
