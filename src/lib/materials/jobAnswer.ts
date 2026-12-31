import type {
  FlowJob,
  FlowVoucher,
  JobAnswerInput,
  ReceiptDraft,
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
  voucherIds: Set<string>;
  voucher: Map<string, number>;
  stock: Map<string, number>;
}

function add(map: Map<string, number>, id: string, quantity: number): void {
  map.set(id, roundQuantity((map.get(id) ?? 0) + quantity));
}

function selectedForVoucher(args: JobAnswerArgs, voucherId: string): Map<string, number> {
  const selected = new Map<string, number>();
  for (const picked of args.picked) {
    const suggestion = args.suggestions.items.find(item => item.key === picked.key);
    if (suggestion?.voucher_id !== voucherId) continue;
    add(selected, picked.key, picked.quantity);
  }
  return selected;
}

function selectedLine(
  line: ReceiptDraft['lines'][number],
  selected: ReadonlyMap<string, number>,
  voucherId: string,
  jobId: string,
) {
  const picked = selected.get(`voucher:${voucherId}:${line.key}`) ?? 0;
  const quantity = Math.min(line.quantity ?? 0, picked);
  const use = quantity > 0 ? { target: 'JOB' as const, job_id: jobId, quantity } : null;
  return { ...line, use };
}

function receiveForVoucher(args: JobAnswerArgs, voucherId: string): ReceiveVoucherInput | null {
  const voucher = args.vouchers.find(item => item.id === voucherId);
  const original = args.suggestions.drafts[voucherId];
  if (!voucher || !original) return null;
  const selected = selectedForVoucher(args, voucherId);
  const lines = original.lines.map(line => selectedLine(line, selected, voucher.id, args.job.id));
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
  const totals: Totals = { voucherIds: new Set(), voucher: new Map(), stock: new Map() };
  const byKey = new Map(args.suggestions.items.map(item => [item.key, item]));
  for (const picked of args.picked) {
    const suggestion = byKey.get(picked.key);
    const materialId = suggestion?.material_id ?? picked.material_id;
    if (suggestion?.voucher_id) totals.voucherIds.add(suggestion.voucher_id);
    if (!materialId) continue;
    if (suggestion?.source === 'voucher') {
      add(totals.voucher, materialId, picked.quantity);
      continue;
    }
    add(totals.stock, materialId, picked.quantity);
  }
  return totals;
}

function receiveVouchers(args: JobAnswerArgs, voucherIds: ReadonlySet<string>): ReceiveVoucherInput[] {
  const receive: ReceiveVoucherInput[] = [];
  for (const voucherId of voucherIds) {
    if (args.suggestions.blocked_voucher_ids.includes(voucherId)) {
      throw new Error('Phiếu chi cần kiểm tra trước khi ghi vật tư cho công việc.');
    }
    const input = receiveForVoucher(args, voucherId);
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
    lines: answerLines(args.job, totals),
    receive: receiveVouchers(args, totals.voucherIds),
  };
}
