import type { DraftProblem, FlowVoucher, ReceiptDraft, ReceiptDraftLine, ReceiveVoucherInput } from '@/types/materialFlow';
import { isValidQuantity } from './quantity';

const integer = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) ? value : null;
const clean = (value: string | null | undefined) => String(value ?? '').trim();

function lineProblems(line: ReceiptDraftLine): DraftProblem[] {
  const result: DraftProblem[] = [];
  const name = line.new_material?.name.trim() ?? '';
  const validName = name.length >= 2 && name.length <= 120;
  if (!line.material_id && !validName) result.push({ key: line.key, field: 'material', message: 'Chọn vật tư hoặc nhập tên món mới.' });
  if (!isValidQuantity(line.quantity)) {
    result.push({ key: line.key, field: 'quantity', message: 'Số lượng phải lớn hơn 0 và tối đa hai số lẻ.' });
  }
  if (integer(line.line_total) === null || (line.line_total ?? -1) < 0) {
    result.push({ key: line.key, field: 'amount', message: 'Tiền dòng phải là số nguyên không âm.' });
  }
  if (invalidUse(line)) result.push({ key: line.key, field: 'use', message: 'Dùng ngay phải lớn hơn 0 và không quá số lượng mua.' });
  return result;
}

function invalidUse(line: ReceiptDraftLine): boolean {
  return Boolean(line.use && (!isValidQuantity(line.use.quantity) || line.use.quantity > (line.quantity ?? 0)));
}

function validDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function draftBalance(draft: ReceiptDraft, voucherTotal: number): number {
  const amount = draft.lines.reduce((sum, line) => sum + (line.line_total ?? 0), 0);
  return voucherTotal - amount - draft.outside_amount;
}

export function validateReceiptDraft(draft: ReceiptDraft, voucherTotal: number): DraftProblem[] {
  const result: DraftProblem[] = [];
  if (!Array.isArray(draft.lines) || draft.lines.length === 0) result.push({ key: null, field: 'lines', message: 'Cần ít nhất một dòng vật tư.' });
  for (const line of draft.lines ?? []) result.push(...lineProblems(line));
  if (!Number.isInteger(draft.outside_amount) || draft.outside_amount < 0) {
    result.push({ key: null, field: 'amount', message: 'Tiền ngoài kho phải là số nguyên không âm.' });
  }
  if (!validDate(draft.purchase_date)) result.push({ key: null, field: 'date', message: 'Ngày phiếu không hợp lệ.' });
  const balance = draftBalance(draft, voucherTotal);
  if (balance !== 0) result.push(totalProblem(balance));
  return result;
}

function totalProblem(balance: number): DraftProblem {
  const message = balance > 0
    ? `Còn thiếu ${balance.toLocaleString('vi-VN')} đ.`
    : `Đang dư ${Math.abs(balance).toLocaleString('vi-VN')} đ.`;
  return { key: null, field: 'total', message };
}

export function toReceiveInput(args: {
  voucher: FlowVoucher; draft: ReceiptDraft; requestId: string; expectedPurchaseId: string | null;
}): ReceiveVoucherInput {
  const problems = validateReceiptDraft(args.draft, args.voucher.total_amount);
  if (problems.length) throw new Error(problems[0]!.message);
  return {
    request_id: args.requestId, voucher_id: args.voucher.id, expected_total: args.voucher.total_amount,
    expected_purchase_id: args.expectedPurchaseId, purchase_date: args.draft.purchase_date,
    vendor_name: clean(args.draft.vendor_name) || null, notes: clean(args.draft.notes) || null,
    outside_amount: args.draft.outside_amount, lines: args.draft.lines.map(receiveLine),
  };
}

function receiveLine(line: ReceiptDraftLine): ReceiveVoucherInput['lines'][number] {
  const newMaterial = line.new_material ? {
    ...line.new_material, name: clean(line.new_material.name), unit: clean(line.new_material.unit),
  } : null;
  return {
    material_id: line.material_id, new_material: newMaterial, quantity: line.quantity!,
    line_total: line.line_total!, source_text: clean(line.source_text) || null, use: line.use,
  };
}
