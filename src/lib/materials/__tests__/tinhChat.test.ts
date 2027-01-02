import assert from 'node:assert/strict';
import { it } from 'vitest';
import type { FlowVoucher, MatchMaterial, MaterialAiReading, MaterialMatchData, ReceiptDraft, ReceiveVoucherInput } from '@/types/materialFlow';
import { suggestJobMaterials, toJobAnswerInput } from '../jobSuggest';
import { buildReceiptDraft, toReceiveInput, validateReceiptDraft } from '../receiptDraft';
import { banDocAi, DANH_MUC, dongAi, duLieu, phieu, quyetDinh, viec, viecGan } from './mauKhoVatTu';

const SEED = 20261231;
const COUNT = 3_000;

// Mỗi phiếu có hạt riêng để chạy lại đúng ca hỏng mà không cần sinh các phiếu trước.
function randomFor(seed: number) {
  let state = seed;
  return (limit: number) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return Math.floor(state / 2 ** 32 * limit);
  };
}

type Random = ReturnType<typeof randomFor>;

function reading(random: Random, items: MatchMaterial[], total: number, mode: number): MaterialAiReading | null {
  if (mode === 0) return null;
  const quantities = [null, 0, -1, 1e9, 1.239, 0.001, 0.29, 1, NaN, Infinity, (1 + random(999)) / 100];
  const amounts = [null, 0, 1, -1, 1.5, total, total + 1, random(50_000_001)];
  const lines = items.map(item => dongAi({
    text: item.name, material_id: mode === 3 ? 'ma-khong-ton-tai' : item.id,
    source: mode === 4 ? 'title' : 'image', quantity: quantities[random(quantities.length)]!,
    line_total: amounts[random(amounts.length)]!,
  }));
  if (mode === 2) lines.push({ ...lines[0]! });
  if (mode === 5 || mode === 6) {
    lines.push(dongAi({ text: 'phí giao hàng', source: 'image', kind: 'fee', line_total: random(total + 2) }));
  }
  return banDocAi({
    doc_kind: mode === 4 ? 'bank_transfer' : 'shop_bill', delivery: random(6) === 0 ? 'not_arrived' : 'arrived',
    document_total: mode === 1 ? total + 50_000 : total, lines,
  });
}

function sample(seed: number) {
  const random = randomFor(seed);
  const mode = random(8);
  const items = Array.from({ length: 1 + random(4) }, () => DANH_MUC[random(DANH_MUC.length)]!);
  const name = items.map(item => random(2) ? item.name : `${1 + random(5)} ${item.name}`).join(random(2) ? ' + ' : ' và ');
  const total = [0, 1, 50_000_000, items[0]!.last_unit_price][random(12)] ?? random(50_000_001);
  const ai = reading(random, items, total, mode);
  const voucher = phieu({
    id: `pc-${seed}`, name: `mua ${name}`, total_amount: total, review: ai ? quyetDinh({ ai }) : null,
    building_is_virtual: random(6) === 0, jobs: random(2) ? [viecGan({ title: items[0]!.name })] : [],
    ...(!random(3) && { room_id: null, room_name: null }),
  });
  const materials = [...new Set([...items, DANH_MUC[random(DANH_MUC.length)]!])];
  return { voucher, data: duLieu({ materials }), ai };
}

function freeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) freeze(child);
  }
  return value;
}

function checkQuantity(value: number | null) {
  assert(value !== null && Number.isFinite(value) && value > 0);
  assert.equal(Number(value.toFixed(2)), value);
}

function checkLines(input: ReceiptDraft | ReceiveVoucherInput, total: number) {
  assert(Number.isSafeInteger(input.outside_amount) && input.outside_amount >= 0);
  let sum = input.outside_amount;
  for (const line of input.lines) {
    assert(line.line_total !== null && Number.isSafeInteger(line.line_total) && line.line_total >= 0);
    sum += line.line_total;
    if (line.quantity !== null || 'request_id' in input) checkQuantity(line.quantity);
    if (line.use) {
      checkQuantity(line.use.quantity);
      assert(line.use.quantity <= (line.quantity ?? 0));
    }
  }
  assert.equal(sum, total);
}

// Kiểm tra trước khi JSON có thể làm mất undefined hoặc đổi NaN thành null.
function checkPayload(value: unknown) {
  assert.notEqual(value, undefined);
  if (typeof value === 'number') assert(Number.isFinite(value));
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) checkPayload(child);
  }
}

function checkReceipt(voucher: FlowVoucher, draft: ReceiptDraft, data: MaterialMatchData) {
  const problems = validateReceiptDraft(draft, voucher.total_amount);
  checkLines(draft, voucher.total_amount);
  if (draft.sure) {
    assert.deepEqual(problems, []);
    assert(draft.lines.every(line => data.materials.some(item => item.id === line.material_id)));
  }
  const args = freeze({ voucher, draft, requestId: 'yc-1', expectedPurchaseId: null });
  if (problems.length) {
    assert.throws(() => toReceiveInput(args));
    return false;
  }
  const input = toReceiveInput(args);
  assert.deepEqual(toReceiveInput(args), input);
  checkPayload(input);
  checkLines(input, voucher.total_amount);
  assert.equal(input.lines.length, draft.lines.length);
  assert.equal(input.expected_total, voucher.total_amount);
  assert.equal(input.voucher_id, voucher.id);
  return true;
}

function checkJob(voucher: FlowVoucher, data: MaterialMatchData) {
  const job = viec({ voucher_ids: [voucher.id] });
  const suggestions = suggestJobMaterials(job, [voucher], data);
  const picked = suggestions.items.filter(item => item.source === 'voucher')
    .map(({ key, material_id, quantity }) => ({ key, material_id, quantity }));
  const count = picked.length;
  picked.push({ key: 'stock:day-dien', material_id: 'day-dien', quantity: 0.1 });
  const args = freeze({ job, vouchers: [voucher], suggestions, picked, requestIdFor: (id: string) => `yc-${id}` });
  const input = toJobAnswerInput(args);
  assert.deepEqual(toJobAnswerInput(args), input);
  checkPayload(input);
  assert.equal(input.receive.length, count ? 1 : 0);
  for (const receipt of input.receive) {
    assert.equal(receipt.voucher_id, voucher.id);
    assert.equal(receipt.lines.length, count);
    checkLines(receipt, voucher.total_amount);
    for (const line of receipt.lines) assert.deepEqual(line.use, { target: 'JOB', job_id: job.id, quantity: line.quantity });
  }
  const hundredths = new Map<string, number>();
  for (const { material_id, quantity } of picked) {
    if (material_id) hundredths.set(material_id, (hundredths.get(material_id) ?? 0) + Math.round(quantity * 100));
  }
  assert.equal(input.lines.length, hundredths.size);
  for (const line of input.lines) {
    checkQuantity(line.quantity);
    assert.equal(line.quantity, hundredths.get(line.material_id)! / 100);
    hundredths.delete(line.material_id);
  }
  return count;
}

it('3.000 phiếu ngẫu nhiên giữ nguyên đầu vào, khớp tiền, số lượng và lệnh ghi', () => {
  let sure = 0;
  let valid = 0;
  let multiple = 0;
  for (let seed = SEED; seed < SEED + COUNT; seed++) {
    const { voucher, data, ai } = freeze(structuredClone(sample(seed)));
    try {
      const draft = buildReceiptDraft(voucher, data, ai);
      assert.deepEqual(buildReceiptDraft(voucher, data, ai), draft);
      if (draft.sure) sure++;
      if (checkReceipt(voucher, draft, data)) valid++;
      if (checkJob(voucher, data) > 1) multiple++;
    } catch (error) {
      throw new Error(`Hạt ${seed}, phiếu «${voucher.name}», tổng ${voucher.total_amount}. ${error instanceof Error ? error.stack : error}`);
    }
  }
  assert(sure > 0 && valid > 0 && multiple > 0);
}, 120_000);
