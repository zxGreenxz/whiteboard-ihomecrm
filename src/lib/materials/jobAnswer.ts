import type {
  FlowJob,
  FlowVoucher,
  JobAnswerInput,
  ReceiptDraftLine,
  ReceiveVoucherInput,
} from '@/types/materialFlow';
import type { JobSuggestions } from './jobSuggest';
import { isValidQuantity, roundQuantity } from './quantity';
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

interface Totals {
  byVoucher: Map<string, Map<string, PickedMaterial>>;
  voucher: Map<string, number>;
  stock: Map<string, number>;
}

function add(map: Map<string, number>, id: string, quantity: number): void {
  map.set(id, roundQuantity((map.get(id) ?? 0) + quantity));
}

function selectedLine(line: ReceiptDraftLine, picked: PickedMaterial | undefined, jobId: string): ReceiptDraftLine {
  if (!picked) return { ...line, use: null };
  const quantity = Math.min(line.quantity ?? 0, picked.quantity);
  const use = quantity > 0 ? { target: 'JOB' as const, job_id: jobId, quantity } : null;
  if (picked.material_id === line.material_id) return { ...line, use };
  return { ...line, material_id: picked.material_id, new_material: null, match: 'manual', use };
}

function receiveForVoucher(
  args: JobAnswerArgs,
  voucherId: string,
  selected: ReadonlyMap<string, PickedMaterial>,
): ReceiveVoucherInput | null {
  const voucher = args.vouchers.find(item => item.id === voucherId);
  const original = args.suggestions.drafts[voucherId];
  if (!voucher || !original) return null;
  const lines = original.lines.map(line => selectedLine(line, selected.get(`voucher:${voucherId}:${line.key}`), args.job.id));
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
