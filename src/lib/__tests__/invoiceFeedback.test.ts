import { describe, expect, it } from 'vitest';
import { invoiceFailureMessage, invoiceLifecycleFeedback, confirmedInvoiceReceipt } from '../invoiceFeedback';
describe('phản hồi hoá đơn theo kết quả máy chủ',()=>{
 it('khôi phục không đoán về đã duyệt',()=>{expect(invoiceLifecycleFeedback({invoice:{id:'i1',invoice_number:'HD-01',status:'PARTIAL_PAID'}},'khôi phục').description).toContain('thu một phần');});
 it('no-op nói không thay đổi',()=>{expect(invoiceLifecycleFeedback({invoice:{id:'i1',status:'CANCELLED'},noop:true},'huỷ').title).toContain('không thay đổi');});
 it('không coi phản hồi thiếu mã là đã tạo',()=>{expect(()=>confirmedInvoiceReceipt(null)).toThrow(TypeError);});
});

it.each([
  ['PT409', 'invoice_debt_source_cancelled', 'tạo', 'Hoá đơn tháng 2026-12 đã huỷ. Tải lại trang rồi lập lại hoá đơn.'],
  ['PT409', 'invoice_debt_source_cancelled', 'sửa', 'Hoá đơn tháng 2026-12 đã huỷ. Tải lại trang rồi lập lại hoá đơn.'],
  ['PT409', 'invoice_debt_carried', 'huỷ', 'Nợ của hoá đơn này đã chuyển sang hoá đơn INV-MAU tháng 2027-01. Huỷ hoá đơn đó trước.'],
  ['P0001', 'invoice_restore_debt', 'khôi phục', 'Nợ cũ trong hoá đơn này đã được trả hoặc huỷ ở hoá đơn INV-MAU. Lập hoá đơn mới thay vì phục hồi.'],
  ['P0001', 'invoice_restore_debt', 'khôi phục', 'Tiền cọc trong hoá đơn này đã thu hoặc đã nằm ở hoá đơn khác. Lập hoá đơn mới thay vì phục hồi.'],
])('hiện đúng lý do %s %s khi %s hoá đơn', (code, reason, operation, message) => {
  expect(invoiceFailureMessage({ code, hint: `job_rule:${reason}`, message }, operation)).toBe(message);
});

it('khôi phục hoá đơn hiện nguyên lý do bị chặn theo lần bỏ cọc', () => {
  for (const message of [
    'Hoá đơn này thuộc lần bỏ cọc đã lùi, không phục hồi được.',
    'Hoá đơn này huỷ theo lần bỏ cọc. Muốn mở lại thì chủ bấm «Lùi lại bỏ cọc» trên hợp đồng.',
  ]) {
    expect(invoiceFailureMessage({ code: 'P0001', hint: 'job_rule:forfeit_invoice_restore', message }, 'khôi phục hoá đơn')).toBe(message);
  }
});

const invoiceId = 'ef2bf5f1-7306-4df2-bf7e-03e761b0912f';
const otherId = 'c60beb7e-cc19-4ef2-a419-ed91bfe3cba1';
describe('canonical invoice receipt identity', () => {
 it('normalizes the actual canonical invoice_id receipt without guessing status', () => {
  const receipt = { invoice_id: invoiceId, status: 'DRAFT', invoice_number: 'INV-2026-01012' };
  expect(confirmedInvoiceReceipt(receipt)).toEqual({ ...receipt, id: invoiceId });
  expect(receipt).not.toHaveProperty('id');
 });
 it('preserves existing row and nested receipt compatibility', () => {
  const row = { id: 'legacy-invoice', invoice_number: 'OLD', status: 'APPROVED' };
  expect(confirmedInvoiceReceipt(row)).toEqual(row);
  expect(confirmedInvoiceReceipt({ invoice: row, noop: true })).toEqual(row);
  expect(confirmedInvoiceReceipt({ id: invoiceId, invoice_id: invoiceId, invoice: { id: invoiceId, status: 'DRAFT' } })).toEqual({ id: invoiceId, status: 'DRAFT' });
 });
 it.each([
  null, [], {}, { status: 'DRAFT' }, { invoice_id: '' }, { invoice_id: 'not-an-invoice-id' },
  { invoice_id: 1 }, { invoice_id: null }, { id: ' ' }, { invoice: [] },
  { invoice_id: invoiceId, id: otherId }, { invoice_id: invoiceId, id: null },
  { invoice_id: invoiceId, invoice: { id: otherId } }, { id: invoiceId, invoice: { id: otherId } },
  { invoice_id: invoiceId, invoice: null }, { invoice_id: invoiceId, invoice: {} },
 ].map(receipt => [receipt]))('rejects missing, malformed or contradictory receipt identity: %j', receipt => {
  expect(() => confirmedInvoiceReceipt(receipt)).toThrow(TypeError);
 });
});

it('khôi phục hoá đơn báo rõ hợp đồng đã huỷ do lập nhầm', () => {
  const message = 'Hợp đồng này đã huỷ vì lập nhầm, không phục hồi hoá đơn được.';
  expect(invoiceFailureMessage({ code: 'P0001', hint: 'job_rule:mistaken_contract_invoice', message }, 'khôi phục hoá đơn')).toBe(message);
});
